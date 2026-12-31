import test from "node:test";
import assert from "node:assert/strict";
import * as lib from "../js/library.js";

globalThis.window = new EventTarget();
lib.pauseProbing(true);
test.beforeEach(() => lib.clear());

const clip = name => new File(["sample"], name, { lastModified: 1 });
const drop = (...files) => lib.consumeDrop({files, items: []});

test("dropping clips during an open folder scan keeps both imports", async t => {
  let stream;
  const body = new ReadableStream({start(ctrl) { stream = ctrl; }});
  t.mock.method(globalThis, "fetch", async () => new Response(body));
  const status = Promise.withResolvers();
  const scan = lib.ingestFast(() => status.resolve());
  const send = msg => stream.enqueue(new TextEncoder().encode(JSON.stringify(msg) + "\n"));
  send({type: "status", status: "Waiting for selection"});
  await status.promise;
  assert.equal(await drop(clip("one.mp4"), clip("ignore.txt")), 1);
  assert.equal(await drop(clip("one.mp4"), clip("two.mov")), 1);
  send({type: "batch", clips: [{name: "three.webm", path: "folder/three.webm", id: 9}]});
  stream.close();
  assert.equal((await scan).added, 1);
  assert.equal(lib.summary().videos, 3);
});

test("a second drop works while the first yields between batches", async () => {
  const files = Array.from({length: 502}, (_, i) => clip(i + ".mp4"));
  const first = lib.consumeDrop({files});
  files.length = 0; // the drag data store no longer exposes files after the event
  assert.equal(await drop(clip("extra.mp4")), 1);
  assert.equal(await first, 502);
  assert.equal(lib.summary().total, 503);
});

test("mixed folders and files preserve paths and read all directory batches", async () => {
  const entry = path => ({isFile: true, fullPath: path, file: done => done(clip(path.split("/").pop()))});
  const batches = [[entry("/A/a.mp4")], [entry("/A/b.png")], []];
  const folder = {isDirectory: true, createReader: () => ({readEntries: cb => cb(batches.shift())})};
  const items = [folder, entry("/c.mov")].map(e => ({webkitGetAsEntry: () => e}));
  assert.equal(await lib.consumeDrop({items, files: [clip("c.mov")]}), 3);
  assert.deepEqual(lib.all().map(x => x.path), ["A/a.mp4", "A/b.png", "c.mov"]);
});

test("Remove all cancels a pending scan and stale batches cannot overwrite a fresh drop", async t => {
  let signal;
  t.mock.method(globalThis, "fetch", (_, opts) => new Promise((resolve, reject) => {
    signal = opts.signal;
    signal.addEventListener("abort", () => reject(signal.reason));
  }));
  const scan = lib.ingestFast();
  const stale = drop(...Array.from({length: 501}, (_, i) => clip(i + ".mp4")));
  lib.clear();
  assert.ok(signal.aborted);
  assert.equal(await drop(clip("new.mp4")), 1);
  assert.equal((await scan).replaced, true);
  assert.equal(await stale, null);
  assert.deepEqual(lib.all().map(x => x.name), ["new.mp4"]);
});
