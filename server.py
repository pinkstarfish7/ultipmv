"""UltiPMV local server.

Serves the app, lists a folder with a fast disk scan, and plays those clips
back with HTTP range requests so the browser can seek.
"""

import json
import mimetypes
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
HOST = "127.0.0.1"
PORT = 8766

EXPORT_TYPES = {"mp4": "video/mp4", "mov": "video/quicktime", "mkv": "video/x-matroska"}
_export_slot = threading.BoundedSemaphore(1)


def convert_video(ffmpeg, source, output, fmt):
    # Only accept the browser's Matroska/WebM recording as input.
    args = [ffmpeg, "-nostdin", "-v", "error", "-protocol_whitelist", "file",
            "-f", "matroska", "-i", source, "-map", "0:v:0", "-map", "0:a:0?"]
    if fmt == "mkv":
        args += ["-c", "copy"]
    else:
        args += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
                 "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-pix_fmt", "yuv420p",
                 "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"]
    subprocess.run(args + [output], check=True, timeout=7200)

VIDEO = {".mp4", ".m4v", ".webm", ".mkv", ".mov", ".ogv"}
IMAGE = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".bmp"}
EXTS = VIDEO | IMAGE

# Absolute paths the page is allowed to play, in id order.
INDEX = []

mimetypes.add_type("video/mp4", ".m4v")
mimetypes.add_type("video/webm", ".webm")
mimetypes.add_type("video/quicktime", ".mov")
mimetypes.add_type("video/x-matroska", ".mkv")
mimetypes.add_type("image/avif", ".avif")


# One folder window at a time. A new Add folder closes the previous window.
_index_lock = threading.Lock()
_index_gen = 0
_picker_proc = None

MAC_PICK_SCRIPT = """
activate
try
    set clipsFolder to choose folder with prompt "UltiPMV - Choose the folder of clips"
    return POSIX path of clipsFolder
on error number -128
    return ""
end try
"""

def next_index():
    """Start a new folder request and close any folder window still open."""
    global _index_gen, _picker_proc
    with _index_lock:
        _index_gen += 1
        gen = _index_gen
        old = _picker_proc
        _picker_proc = None
    if old is not None and old.poll() is None:
        old.kill()
    return gen


def claim_picker(proc, gen):
    global _picker_proc
    with _index_lock:
        if gen != _index_gen:
            return False
        old = _picker_proc
        _picker_proc = proc
    if old is not None and old is not proc and old.poll() is None:
        old.kill()
    return True


def index_current(gen):
    return gen == _index_gen


def pick_folder(gen):
    mac = sys.platform == "darwin"
    if mac:
        command = ["/usr/bin/osascript", "-e", MAC_PICK_SCRIPT]
    else:
        command = [sys.executable, os.path.join(ROOT, "windows_picker.py")]
    try:
        proc = subprocess.Popen(
            command,
            encoding="utf-8",
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
        )
    except OSError:
        if mac:
            raise RuntimeError("Unable to open the macOS folder chooser. Use Pick single files.") from None
        return None
    if not claim_picker(proc, gen):
        proc.kill()
        return None
    try:
        out, _ = proc.communicate(timeout=600)
    except subprocess.TimeoutExpired:
        proc.kill()
        return None
    if not index_current(gen):
        return None
    if mac:
        if proc.returncode:
            raise RuntimeError("The macOS folder chooser failed. Use Pick single files or try again.")
        # Keep whitespace and quotes in names. osascript appends one newline.
        path = out[:-1] if out.endswith("\n") else out
        return path or None
    if proc.returncode:
        raise RuntimeError("The Windows folder chooser failed. Use Pick single files or try again.")
    return out if out and os.path.isdir(out) else None


def scan(root, emit, gen=None):
    root = os.path.abspath(root)
    base = os.path.basename(root.rstrip("\\/")) or root
    stack = [root]
    batch = []
    seen = 0
    added = 0

    def flush():
        nonlocal batch
        if not batch:
            return
        emit({"type": "batch", "clips": batch, "seen": seen, "added": added, "status": f"Indexed {added:,} clips"})
        batch = []

    while stack:
        if gen is not None and not index_current(gen):
            emit({"type": "cancel"})
            return added
        current = stack.pop()
        dirs = []
        try:
            iterator = os.scandir(current)
        except OSError:
            if sys.platform == "darwin" and current == root:
                raise RuntimeError("Cannot read that folder. Check Terminal's Files and Folders permissions in System Settings.") from None
            continue
        with iterator:
            for ent in iterator:
                try:
                    if ent.is_dir(follow_symlinks=False):
                        dirs.append(ent.path)
                        continue
                    if not ent.is_file(follow_symlinks=False):
                        continue
                except OSError:
                    continue
                # Finder stores metadata beside clips on some external drives.
                if sys.platform == "darwin" and ent.name.startswith("._"):
                    continue
                seen += 1
                ext = os.path.splitext(ent.name)[1].lower()
                if ext not in EXTS:
                    continue
                rel = os.path.relpath(ent.path, root).replace("\\", "/")
                idx = len(INDEX)
                INDEX.append(ent.path)
                batch.append({"id": idx, "name": ent.name, "path": base + "/" + rel})
                added += 1
                if len(batch) >= 400:
                    flush()
                    if gen is not None and not index_current(gen):
                        emit({"type": "cancel"})
                        return added
        stack.extend(dirs)
    flush()
    emit({"type": "done", "added": added, "seen": seen})
    return added


class Handler(SimpleHTTPRequestHandler):
    # Chunked responses are ignored on HTTP/1.0, and the chunk sizes then land in the JSON parser.
    protocol_version = "HTTP/1.1"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path.startswith("/api/export/"):
            self.export_video(path[len("/api/export/"):])
            return
        # A 404 lets the page use its browser picker when native dialogs are unavailable.
        if path != "/api/index" or (sys.platform == "darwin" and not os.access("/usr/bin/osascript", os.X_OK)):
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()

        def emit(obj):
            data = (json.dumps(obj, ensure_ascii=False) + "\n").encode("utf-8")
            self.wfile.write(("%X\r\n" % len(data)).encode("ascii"))
            self.wfile.write(data)
            self.wfile.write(b"\r\n")
            self.wfile.flush()

        try:
            gen = next_index()
            emit({"type": "status", "status": "A folder window is open. Choose the folder there."})
            folder = pick_folder(gen)
            if not folder or not index_current(gen):
                emit({"type": "cancel"})
            else:
                emit({"type": "status", "status": "Indexing " + folder + "…", "seen": 0})
                scan(folder, emit, gen)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return
        except Exception as e:
            try:
                emit({"type": "error", "message": str(e)})
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                return
        try:
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return

    def export_video(self, fmt):
        host = self.headers.get("Host", "")
        port = self.server.server_port
        if host not in (f"localhost:{port}", f"{HOST}:{port}") or self.headers.get("Origin") != "http://" + host:
            return self.send_error(403)
        if fmt not in EXPORT_TYPES or self.headers.get_content_type() != "video/webm":
            return self.send_error(415)
        try:
            left = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            left = 0
        if left <= 0:
            return self.send_error(400)
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            return self.send_error(503)
        if not _export_slot.acquire(blocking=False):
            return self.send_error(409)
        try:
            with tempfile.TemporaryDirectory() as folder:
                source = os.path.join(folder, "recording.webm")
                output = os.path.join(folder, "video." + fmt)
                with open(source, "wb") as recording:
                    while left:
                        chunk = self.rfile.read(min(left, 256 * 1024))
                        if not chunk:
                            return self.send_error(400)
                        recording.write(chunk)
                        left -= len(chunk)
                convert_video(ffmpeg, source, output, fmt)
                with open(output, "rb") as video:
                    self.send_response(200)
                    self.send_header("Content-Type", EXPORT_TYPES[fmt])
                    self.send_header("Content-Length", str(os.path.getsize(output)))
                    self.end_headers()
                    shutil.copyfileobj(video, self.wfile, 256 * 1024)
        except ConnectionError:
            self.close_connection = True
        except (OSError, subprocess.SubprocessError):
            self.send_error(500)
        finally:
            _export_slot.release()

    def do_GET(self):
        if self.path == "/api/export":
            data = json.dumps(list(EXPORT_TYPES) if shutil.which("ffmpeg") else []).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if self.path.split("?", 1)[0].startswith("/api/media/"):
            self.serve_media()
            return
        super().do_GET()

    def do_HEAD(self):
        if self.path.split("?", 1)[0].startswith("/api/media/"):
            self.serve_media(head=True)
            return
        super().do_HEAD()

    def serve_media(self, head=False):
        raw = self.path.split("?", 1)[0][len("/api/media/") :]
        try:
            idx = int(raw)
            path = INDEX[idx]
        except (ValueError, IndexError):
            self.send_error(404)
            return
        if not os.path.isfile(path):
            self.send_error(404)
            return
        try:
            size = os.path.getsize(path)
        except OSError:
            self.send_error(404)
            return
        ctype = mimetypes.guess_type(path)[0] or "application/octet-stream"
        start, end = 0, size - 1
        ranged = False
        header = self.headers.get("Range")
        if header and header.startswith("bytes="):
            spec = header.split("=", 1)[1].split(",")[0].strip()
            left, _, right = spec.partition("-")
            try:
                if left == "":
                    start = max(0, size - int(right or "0"))
                else:
                    start = int(left)
                    end = int(right) if right else size - 1
            except ValueError:
                self.send_error(416)
                return
            end = min(end, size - 1)
            if start >= size or start > end:
                self.send_response(416)
                self.send_header("Content-Range", "bytes */%d" % size)
                self.end_headers()
                return
            ranged = True
        length = end - start + 1
        self.send_response(206 if ranged else 200)
        if ranged:
            self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        self.end_headers()
        if head or self.command == "HEAD":
            return
        try:
            with open(path, "rb") as f:
                f.seek(start)
                left = length
                while left:
                    chunk = f.read(min(256 * 1024, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return


def open_mac_browser(url):
    # Prefer browsers with WebM recording and rendering support.
    for app in ("com.google.Chrome", "com.microsoft.edgemac"):
        result = subprocess.run(["/usr/bin/open", "-b", app, url], stderr=subprocess.DEVNULL)
        if result.returncode == 0:
            return
    print("Open the address above in Chrome or Edge.")


def main():
    os.chdir(ROOT)
    httpd = ThreadingHTTPServer((HOST, PORT), Handler)
    url = f"http://{HOST}:{PORT}"
    print(f"UltiPMV at {url}", flush=True)
    if sys.platform == "darwin" and "--open" in sys.argv:
        open_mac_browser(url)
    print("Leave this window open. Close it to stop.", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
