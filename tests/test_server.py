"""Run from the project folder with python -m unittest discover -s tests."""

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, call, patch

import server


class FolderTests(unittest.TestCase):
    def setUp(self):
        self.gen = server.next_index()
        self.addCleanup(server.next_index)

    def pick(self, platform, output, code=0):
        proc = Mock(returncode=code)
        proc.communicate.return_value = (output, None)
        proc.poll.return_value = code
        with patch.object(sys, "platform", platform), patch.object(subprocess, "Popen", return_value=proc) as popen:
            result = server.pick_folder(self.gen)
        return result, popen.call_args[0][0]

    def test_windows_picker(self):
        with tempfile.TemporaryDirectory(prefix="Clips & \u00c9t\u00e9 ") as folder:
            result, command = self.pick("win32", folder)
            self.assertEqual(command, [sys.executable, str(Path(server.ROOT) / "windows_picker.py")])
            self.assertEqual(result, folder)

    def test_windows_cancel_and_error_are_distinct(self):
        self.assertIsNone(self.pick("win32", "")[0])
        with self.assertRaisesRegex(RuntimeError, "Windows folder chooser"):
            self.pick("win32", "", code=1)

    def test_mac_path(self):
        folder = "/Volumes/Clips & photos/Et\u00e9 '26/  take 1  /"
        result, command = self.pick("darwin", folder + "\n")
        self.assertEqual(command, ["/usr/bin/osascript", "-e", server.MAC_PICK_SCRIPT])
        self.assertEqual(result, folder)

    def test_mac_cancel_and_error_are_distinct(self):
        self.assertIsNone(self.pick("darwin", "\n")[0])
        with self.assertRaisesRegex(RuntimeError, "folder chooser"):
            self.pick("darwin", "", code=1)

    def test_replacing_request_closes_picker(self):
        proc = Mock()
        proc.poll.return_value = None
        self.assertTrue(server.claim_picker(proc, self.gen))
        server.next_index()
        proc.kill.assert_called_once_with()
        self.assertFalse(server.claim_picker(proc, self.gen))

    def test_mac_scan_external_drive(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(server, "INDEX", []):
            clips = Path(folder) / "Nested"
            clips.mkdir()
            for name in ["clip.MOV", "._clip.MOV", "cover.png", ".DS_Store"]:
                (clips / name).touch()
            messages = []
            with patch.object(sys, "platform", "darwin"):
                self.assertEqual(server.scan(folder, messages.append), 2)
            self.assertEqual({Path(p).name for p in server.INDEX}, {"clip.MOV", "cover.png"})
            self.assertEqual(messages[-1]["type"], "done")

    def test_mac_denied_access(self):
        with patch.object(sys, "platform", "darwin"), patch.object(server.os, "scandir", side_effect=PermissionError):
            with self.assertRaisesRegex(RuntimeError, "permissions"):
                server.scan(server.ROOT, Mock())

    def test_mac_browser_fallback(self):
        url = "http://127.0.0.1:8766"
        with patch.object(subprocess, "run", side_effect=[Mock(returncode=1), Mock(returncode=0)]) as run:
            server.open_mac_browser(url)
        self.assertEqual(run.call_args_list, [
            call(["/usr/bin/open", "-b", app, url], stderr=subprocess.DEVNULL)
            for app in ["com.google.Chrome", "com.microsoft.edgemac"]
        ])

    @unittest.skipUnless(sys.platform == "darwin", "requires macOS")
    def test_mac_native_script_syntax(self):
        launcher = Path(server.ROOT) / "Start UltiPMV.command"
        subprocess.run(["/bin/sh", "-n", str(launcher)], check=True)
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / "picker.scpt"
            subprocess.run(["/usr/bin/osacompile", "-o", str(target), "-e", server.MAC_PICK_SCRIPT], check=True)
