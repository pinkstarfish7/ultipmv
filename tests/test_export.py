import http.client
import json
import shutil
import subprocess
import threading
import unittest
from unittest.mock import patch

import server


class ExportTests(unittest.TestCase):
    def setUp(self):
        httpd = server.ThreadingHTTPServer((server.HOST, 0), server.Handler)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        self.conn = http.client.HTTPConnection(server.HOST, httpd.server_port, timeout=30)
        self.addCleanup(self.conn.close)
        self.headers = {"Origin": f"http://{server.HOST}:{httpd.server_port}",
                        "Content-Type": "video/webm"}

    def test_missing_ffmpeg(self):
        with patch.object(shutil, "which", return_value=None):
            self.conn.request("GET", "/api/export")
            self.assertEqual(json.loads(self.conn.getresponse().read()), [])
            self.conn.request("POST", "/api/export/mp4", b"test", self.headers)
            self.assertEqual(self.conn.getresponse().status, 503)

    def test_reject_unknown_format_and_external_origin(self):
        self.conn.request("POST", "/api/export/bad", b"test", self.headers)
        self.assertEqual(self.conn.getresponse().status, 415)
        self.conn.request("POST", "/api/export/mp4", b"test",
                          dict(self.headers, Origin="https://example.org"))
        self.assertEqual(self.conn.getresponse().status, 403)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "needs FFmpeg")
    def test_video_and_audio(self):
        source = subprocess.check_output([
            "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=30",
            "-f", "lavfi", "-i", "sine=frequency=440", "-t", "1", "-c:v", "libvpx",
            "-c:a", "libopus", "-f", "webm", "pipe:1"])
        for fmt, brand in (("mp4", "isom"), ("mov", "qt"), ("mkv", None)):
            with self.subTest(fmt=fmt):
                self.conn.request("POST", "/api/export/" + fmt, source, self.headers)
                response = self.conn.getresponse()
                self.assertEqual(response.status, 200)
                self.assertEqual(response.getheader("Content-Type"), server.EXPORT_TYPES[fmt])
                info = json.loads(subprocess.check_output([
                    "ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json",
                    "pipe:0"], input=response.read()))
                codecs = [s["codec_name"] for s in info["streams"]]
                self.assertEqual(codecs, ["h264", "aac"] if brand else ["vp8", "opus"])
                if brand:
                    self.assertEqual(info["format"]["tags"]["major_brand"].strip(), brand)
                else:
                    self.assertIn("matroska", info["format"]["format_name"])
