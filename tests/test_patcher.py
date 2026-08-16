import importlib.util
import tempfile
import unittest
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("face_mosaic_patcher", PROJECT_ROOT / "patch.py")
PATCHER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PATCHER)


class PatcherTest(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.canvas_root = Path(self.temp_dir.name) / "Infinite-Canvas"
        static = self.canvas_root / "static"
        static.mkdir(parents=True)
        (self.canvas_root / "main.py").write_text("# host\n", encoding="utf-8")
        self.original = "<!doctype html>\n<html><head><title>Host</title></head><body><main>keep me</main></body></html>\n"
        for name in ("canvas.html", "smart-canvas.html"):
            (static / name).write_text(self.original, encoding="utf-8")

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_install_is_idempotent_and_uninstall_is_surgical(self):
        first = PATCHER.install(self.canvas_root)
        second = PATCHER.install(self.canvas_root)

        self.assertEqual(first["pages"], 2)
        self.assertEqual(second["pages"], 2)
        self.assertEqual(first["version"], "0.3.0")
        for name in ("canvas.html", "smart-canvas.html"):
            text = (self.canvas_root / "static" / name).read_text(encoding="utf-8")
            self.assertEqual(text.count(PATCHER.CSS_START), 1)
            self.assertEqual(text.count(PATCHER.SCRIPT_START), 1)
            self.assertIn("<main>keep me</main>", text)
        self.assertTrue((self.canvas_root / "static" / "face-mosaic" / "face-mosaic.js").is_file())
        self.assertTrue((self.canvas_root / "static" / "face-mosaic" / "models" / "face_landmarker.task").is_file())
        self.assertEqual((self.canvas_root / "main.py").read_text(encoding="utf-8"), "# host\n")
        self.assertTrue(PATCHER.verify(self.canvas_root)["ok"])

        removed = PATCHER.uninstall(self.canvas_root)
        self.assertEqual(removed["pages"], 2)
        for name in ("canvas.html", "smart-canvas.html"):
            self.assertEqual((self.canvas_root / "static" / name).read_text(encoding="utf-8"), self.original)
        self.assertFalse((self.canvas_root / "static" / "face-mosaic").exists())

    def test_invalid_canvas_root_is_rejected(self):
        with self.assertRaises(PATCHER.PatchError):
            PATCHER.install(Path(self.temp_dir.name) / "not-a-canvas")

    def test_all_pages_are_validated_before_the_host_is_modified(self):
        broken = self.canvas_root / "static" / "smart-canvas.html"
        broken.write_text("<!doctype html><html><head></head><body>", encoding="utf-8")

        with self.assertRaises(PATCHER.PatchError):
            PATCHER.install(self.canvas_root)

        self.assertEqual(
            (self.canvas_root / "static" / "canvas.html").read_text(encoding="utf-8"),
            self.original,
        )
        self.assertFalse((self.canvas_root / "static" / "face-mosaic").exists())


if __name__ == "__main__":
    unittest.main()
