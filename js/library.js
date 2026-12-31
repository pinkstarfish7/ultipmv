// Local clip library: the videos and images you pick or drop – instead of a Stash library.
// Nothing is uploaded: files are played straight from disk through object URLs.
// Width, height and duration are read in the background (needed for "Portrait only" etc.).

const VIDEO = /\.(mp4|m4v|webm|mkv|mov|ogv)$/i;
const IMAGE = /\.(jpe?g|png|webp|gif|avif|bmp)$/i;
const LOOSE = "Single files";

const items = []; // { id, kind, file|handle, name, path, folder, w, h, dur, url, probed, bad }
const byKey = new Set();
let nextId = 1;
const BIG = 2500; // above this, index names only — do not open every file
const stats = { videos: 0, images: 0, bad: 0, roots: new Set() };
let generation = 0;

export const summary = () => ({ videos: stats.videos, images: stats.images, bad: stats.bad, folders: stats.roots.size, total: items.length });

function markBad(it) {
  if (it.bad) return;
  it.bad = true;
  stats.bad++;
  if (it.kind === "video") stats.videos = Math.max(0, stats.videos - 1);
  else stats.images = Math.max(0, stats.images - 1);
}

export function noteBad(it) {
  if (!it) return;
  markBad(it);
  it.probed = true;
}

// pmv:library = files added/removed (folder tree changes), pmv:probe = sizes measured (counts change)
const changed = () => window.dispatchEvent(new Event("pmv:library"));
const measured = () => window.dispatchEvent(new Event("pmv:probe"));

const kindOfName = (name, file) =>
  VIDEO.test(name) || (file && String(file.type || "").startsWith("video/"))
    ? "video"
    : IMAGE.test(name) || (file && String(file.type || "").startsWith("image/"))
      ? "image"
      : null;

export const kindOf = (f) => kindOfName(f.name, f);

// files: [{ file, path }] or [{ handle, path, name }] from a directory handle.
// silent: keep indexing without rebuilding the folder list (used while a huge folder is still being read)
export function addFiles(list, opts = {}) {
  let added = 0;
  for (const rec of list) {
    const file = rec.file || null;
    const handle = rec.handle || null;
    const name = (file && file.name) || rec.name || "";
    const kind = kindOfName(name, file);
    if (!kind) continue;
    const p = String(rec.path || name).replace(/\\/g, "/").replace(/^\/+/, "");
    const key = file ? p + "|" + file.size + "|" + file.lastModified : rec.src ? "s|" + p : "h|" + p;
    if (byKey.has(key)) continue;
    byKey.add(key);
    const cut = p.lastIndexOf("/");
    const folder = cut > 0 ? p.slice(0, cut) : LOOSE;
    items.push({ id: String(nextId++), kind, file, handle, src: rec.src || "", name: name || p, path: p, folder });
    if (kind === "video") stats.videos++;
    else stats.images++;
    stats.roots.add(folder.split("/")[0]);
    added++;
  }
    if (added && !opts.silent) {
    invalidateTree();
    changed();
    if (items.length <= BIG) probeAll();
  }
  return added;
}

export function clear() {
  generation++;
  indexSerial++;
  indexAbort?.abort();
  indexAbort = null;
  items.forEach((it) => it.url && URL.revokeObjectURL(it.url));
  items.length = 0;
  byKey.clear();
  stats.videos = 0;
  stats.images = 0;
  stats.bad = 0;
  stats.roots = new Set();
  invalidateTree();
  changed();
}

export const all = () => items;
export const videos = () => items.filter((it) => it.kind === "video" && !it.bad);

export async function fileOf(it) {
  if (it.src) {
    if (it.file instanceof Blob && !(it.file instanceof File)) return it.file;
    const r = await fetch(it.src);
    if (!r.ok) throw new Error("unreadable");
    it.file = await r.blob();
    return it.file;
  }
  if (it.file) return it.file;
  if (!it.handle) return null;
  it.file = await it.handle.getFile();
  return it.file;
}

const videoType = (name) => {
  const n = String(name || "").toLowerCase();
  if (n.endsWith(".webm")) return "video/webm";
  if (n.endsWith(".mov")) return "video/quicktime";
  if (n.endsWith(".mkv")) return "video/x-matroska";
  if (n.endsWith(".ogv")) return "video/ogg";
  return "video/mp4";
};

// A copy the page owns. Indexed clips are read from the local server, so a cleared file picker cannot revoke them.
export async function bytesOf(it) {
  const type = videoType(it.name);
  if (it.src) {
    const r = await fetch(it.src);
    if (!r.ok) throw new Error("That video could not be opened");
    return new Blob([await r.arrayBuffer()], { type });
  }
  let file = it.file;
  if (!file && it.handle) file = it.file = await it.handle.getFile();
  if (!file) throw new Error("That video could not be opened");
  try {
    return new Blob([await file.arrayBuffer()], { type: file.type || type });
  } catch (e) {
    if (!it.handle || e.name !== "NotReadableError") throw e;
    it.file = await it.handle.getFile();
    return new Blob([await it.file.arrayBuffer()], { type: it.file.type || type });
  }
}

export async function urlOf(it) {
  if (it.url) return it.url;
  if (it.src) return (it.url = it.src);
  const file = await fileOf(it);
  if (!file) throw new Error("unreadable");
  it.url = URL.createObjectURL(file);
  return it.url;
}

// ---------- Filters (same meaning as the Stash filters before) ----------

const inFolder = (it, folders) => !folders.length || folders.some((f) => it.folder === f.id || it.folder.startsWith(f.id + "/"));
function shapeOk(it, shape) {
  if (shape === "all" || !it.w) return true; // not measured yet → decided when it's prepared
  return shape === "portrait" ? it.h > it.w : it.w > it.h;
}
const kindOk = (it, source) => source === "both" || (source === "scene" ? it.kind === "video" : it.kind === "image");
const longEnough = (it) => it.kind !== "video" || !it.dur || it.dur > 4;

export function matching(S) {
  const folders = S.folders || [];
  return items.filter((it) => !it.bad && kindOk(it, S.source) && inFolder(it, folders) && shapeOk(it, S.shape) && longEnough(it));
}

// Does a measured clip fit? (after loading, with its real size)
export const fits = (it, S) => shapeOk(it, S.shape) && longEnough(it);

export function count(S) {
  const folders = S.folders || [];
  // A huge library is not measured file by file, so shape does not remove anything yet.
  const shapeMatters = S.shape && S.shape !== "all" && items.length <= BIG;
  if (!folders.length && !shapeMatters) {
    return {
      videos: S.source === "image" ? 0 : stats.videos,
      images: S.source === "scene" ? 0 : stats.images,
      pending: 0,
    };
  }
  const list = matching(S);
  return {
    videos: list.filter((it) => it.kind === "video").length,
    images: list.filter((it) => it.kind === "image").length,
    pending: S.shape !== "all" && items.length <= BIG ? list.filter((it) => !it.probed).length : 0,
  };
}

// ---------- Folder tree (for the folder picker) ----------

let folderCache = null;
let treeGen = 0;
function invalidateTree() {
  folderCache = null;
  treeGen++;
}
// Give the page a frame to paint and take clicks, without pausing a small add.
let nextBreath = 0;
function breathe() {
  const now = typeof performance !== "undefined" ? performance.now() : 0;
  if (now < nextBreath) return Promise.resolve();
  nextBreath = now + 12;
  return new Promise((resolve) => setTimeout(resolve, 0));
}
export function loadFolders() {
  if (folderCache) return folderCache;
  const gen = treeGen;
  folderCache = (async () => {
    const nodes = new Map();
    const node = (path) => {
      if (nodes.has(path)) return nodes.get(path);
      const cut = path.lastIndexOf("/");
      const n = { id: path, path, name: cut >= 0 ? path.slice(cut + 1) : path, parent: cut > 0 ? path.slice(0, cut) : null, kids: [], img: 0, vid: 0 };
      nodes.set(path, n);
      if (n.parent) node(n.parent);
      return n;
    };
    for (let i = 0; i < items.length; i++) {
      if (gen !== treeGen) return null;
      const it = items[i];
      if (!it.bad) node(it.folder)[it.kind === "video" ? "vid" : "img"]++;
      if (i > 0 && i % 4000 === 0) await breathe();
    }
    if (gen !== treeGen) return null;
    for (const n of nodes.values()) if (n.parent) nodes.get(n.parent).kids.push(n);
    const total = (n) => {
      n.timg = n.img;
      n.tvid = n.vid;
      n.kids.forEach((k) => {
        total(k);
        n.timg += k.timg;
        n.tvid += k.tvid;
      });
    };
    const roots = [...nodes.values()].filter((n) => !n.parent);
    roots.forEach(total);
    const cmp = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    const sortRec = (n) => {
      n.kids.sort(cmp);
      n.kids.forEach(sortRec);
    };
    roots.forEach(sortRec);
    roots.sort(cmp);
    return { nodes, roots };
  })();
  return folderCache;
}

// ---------- Measure in the background ----------

let probing = false;
let treeDirty = false;
let paused = false;
// While a show runs, measuring waits – the show needs the disk and decoder more
export function pauseProbing(on) {
  paused = on;
  if (!on) probeAll();
}

async function probeAll() {
  if (probing || items.length > BIG) return;
  probing = true;
  let lastNote = performance.now();
  try {
    for (;;) {
      if (paused) return;
      const todo = items.filter((it) => !it.probed).slice(0, 3);
      if (!todo.length) return;
      await Promise.all(todo.map(probe));
      if (performance.now() - lastNote > 700) {
        lastNote = performance.now();
        measured();
      }
    }
  } finally {
    probing = false;
    measured();
    // Files the browser can't open drop out of the folder counts
    if (treeDirty) {
      treeDirty = false;
      invalidateTree();
      changed();
    }
  }
}

export async function probe(it) {
  if (it.probed) return it;
  try {
    if (it.kind === "image") {
      const file = await fileOf(it);
      const bmp = await withTimeout(createImageBitmap(file), 8000);
      it.w = bmp.width;
      it.h = bmp.height;
      bmp.close();
    } else {
      const v = document.createElement("video");
      v.muted = true;
      v.preload = "metadata";
      try {
        v.src = await urlOf(it);
        await withTimeout(
          new Promise((res, rej) => {
            v.onloadedmetadata = res;
            v.onerror = () => rej(new Error("unplayable"));
          }),
          8000
        );
        it.w = v.videoWidth;
        it.h = v.videoHeight;
        it.dur = isFinite(v.duration) ? v.duration : 0;
        if (!it.w || !it.h) markBad(it); // audio only
      } finally {
        v.removeAttribute("src");
        v.load();
      }
    }
  } catch (e) {
    markBad(it); // the browser can't open it – leave it out
    treeDirty = true;
  }
  it.probed = true;
  return it;
}

function withTimeout(p, ms) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("Timed out")), ms))]);
}

// ---------- Reading picked / dropped folders ----------

const tick = () => new Promise((r) => setTimeout(r, 0));
const CHUNK = 500;

// Read a FileList in slices so a hundred thousand files do not freeze the page in one turn.
export async function addFromFileList(fileList, onProgress) {
  const gen = generation;
  const total = fileList.length;
  let added = 0;
  let seen = 0;
  const batch = [];
  const flush = async (done) => {
    if (gen !== generation) return;
    if (batch.length) added += addFiles(batch.splice(0, batch.length), { silent: true });
    if (onProgress) onProgress({ seen, total, added, done });
    if (!done) await tick();
  };
  try {
    for (let i = 0; i < total; i++) {
      if (gen !== generation) break;
      const file = fileList[i];
      seen++;
      batch.push({ file, path: file.webkitRelativePath || file.name });
      if (batch.length >= CHUNK) await flush(false);
    }
    await flush(true);
  } finally {
    if (gen === generation) finishIngest();
  }
  return gen === generation ? added : null;
}

// File System Access API: the picker returns at once, then the tree is walked without opening every file.
export async function ingestDirectory(dirHandle, onProgress) {
  const gen = generation;
  let seen = 0;
  let added = 0;
  const batch = [];
  const root = dirHandle.name || "Folder";
  const flush = async (done) => {
    if (gen !== generation) return;
    if (batch.length) added += addFiles(batch.splice(0, batch.length), { silent: true });
    if (onProgress) onProgress({ seen, total: seen, added, done });
    if (!done) await tick();
  };
  async function walk(handle, prefix) {
    for await (const entry of handle.entries()) {
      if (gen !== generation) return;
      const child = Array.isArray(entry) ? entry[1] : entry;
      const name = Array.isArray(entry) ? entry[0] : child.name;
      if (child.kind === "directory") await walk(child, prefix ? prefix + "/" + name : name);
      else {
        seen++;
        batch.push({ handle: child, name, path: prefix ? prefix + "/" + name : name });
        if (batch.length >= CHUNK) await flush(false);
      }
    }
  }
  try {
    await walk(dirHandle, root);
    await flush(true);
  } finally {
    if (gen === generation) finishIngest();
  }
  return gen === generation ? added : null;
}

// The local server lists the folder with a fast disk scan, then the page plays clips by id.
// A newer call cancels the one still waiting on the folder window.
// Returns { added, cancelled, replaced }. Throws { code: "no-server" } when this page is not served by server.py.
let indexAbort = null;
let indexSerial = 0;
export async function ingestFast(onProgress) {
  const mine = ++indexSerial;
  if (indexAbort) indexAbort.abort();
  const ctrl = new AbortController();
  indexAbort = ctrl;
  const gen = generation;
  let res;
  try {
    res = await fetch("/api/index", { method: "POST", signal: ctrl.signal });
  } catch (e) {
    if (mine !== indexSerial || e.name === "AbortError") return { added: 0, cancelled: true, replaced: true };
    throw Object.assign(new Error("no server"), { code: "no-server" });
  }
  if (mine !== indexSerial) return { added: 0, cancelled: true, replaced: true };
  if (res.status === 404) throw Object.assign(new Error("no server"), { code: "no-server" });
  if (!res.ok || !res.body) throw new Error("The folder could not be indexed");
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let added = 0;
  let cancelled = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || mine !== indexSerial) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line || gen !== generation || mine !== indexSerial) continue;
        const msg = JSON.parse(line);
        if (msg.type === "status") {
          if (onProgress) onProgress({ seen: msg.seen || 0, added, done: false, status: msg.status });
        } else if (msg.type === "batch") {
          added += addFiles(
            (msg.clips || []).map((c) => ({ name: c.name, path: c.path, src: "/api/media/" + c.id })),
            { silent: true }
          );
          if (onProgress) onProgress({ seen: msg.seen || added, added, done: false, status: msg.status });
        } else if (msg.type === "cancel") cancelled = true;
        else if (msg.type === "error") throw new Error(msg.message || "The folder could not be indexed");
        if (msg.type === "batch") {
          await breathe();
          if (mine !== indexSerial) break;
        }
      }
    }
  } catch (e) {
    if (mine !== indexSerial || e.name === "AbortError") return { added, cancelled: true, replaced: true };
    throw e;
  } finally {
    if (mine === indexSerial) {
      if (indexAbort === ctrl) indexAbort = null;
      if (gen === generation) finishIngest();
    }
  }
  return { added, cancelled, replaced: mine !== indexSerial };
}

function finishIngest() {
  invalidateTree();
  changed();
  if (items.length <= BIG) probeAll();
}

// Drag & drop: walk folders in batches and index them as they arrive.
export async function consumeDrop(dataTransfer, onProgress) {
  // The browser protects DataTransfer after the drop event. Capture everything
  // synchronously, even if another scan is waiting for the native folder picker.
  const files = Array.from(dataTransfer.files || []);
  const entries = Array.from(dataTransfer.items || [], item => item.webkitGetAsEntry?.()).filter(Boolean);
  if (files.length && !entries.some(entry => entry.isDirectory)) return addFromFileList(files, onProgress);
  const gen = generation;
  let seen = 0;
  let added = 0;
  const batch = [];
  const flush = async (done) => {
    if (gen !== generation) return;
    if (batch.length) added += addFiles(batch.splice(0, batch.length), { silent: true });
    if (onProgress) onProgress({ seen, total: seen, added, done });
    if (!done) await tick();
  };
  const walk = async (entry) => {
    if (gen !== generation) return;
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej));
      seen++;
      const path = String(entry.fullPath || file.name).replace(/^\/+/, "");
      batch.push({ file, path });
      if (batch.length >= CHUNK) await flush(false);
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const chunk = await new Promise((res, rej) => reader.readEntries(res, rej));
        if (gen !== generation || !chunk.length) break;
        for (const e of chunk) await walk(e);
      }
    }
  };
  try {
    for (const e of entries) {
      if (gen !== generation) break;
      await walk(e);
    }
    await flush(true);
  } finally {
    if (gen === generation) finishIngest();
  }
  return gen === generation ? added : null;
}
