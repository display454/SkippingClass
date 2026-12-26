"""First launch of the optional course edition."""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.backup import install_example


class ExampleTests(unittest.TestCase):
    def test_first_launch_only_and_portable_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            src, dest = Path(tmp) / "example-os", Path(tmp) / "data"
            self.assertFalse(install_example(src, dest))
            lesson = src / "lessons" / "intro"
            lesson.mkdir(parents=True)
            (src / "courses").mkdir()
            (src / "courses.json").write_text('{"courses":[]}', encoding="utf-8")
            (src / "config.json").write_text("{}", encoding="utf-8")
            manifest = src / "manifest.json"
            manifest.write_text("{}", encoding="utf-8")
            with self.assertRaises(ValueError):
                install_example(src, dest)
            self.assertFalse(dest.exists())
            manifest.write_text('{"app":"buketang"}', encoding="utf-8")
            record = {"id": "intro", "guides": {"detailed_md": "lessons/intro/note.md"}}
            (lesson / "lesson.json").write_text(json.dumps(record), encoding="utf-8")
            self.assertTrue(install_example(src, dest))
            self.assertFalse((dest / "config.json").exists())
            path = dest / "lessons" / "intro" / "lesson.json"
            guide = json.loads(path.read_text(encoding="utf-8"))["guides"]["detailed_md"]
            self.assertEqual(Path(guide), path.resolve().with_name("note.md"))
            path.write_text("user edits", encoding="utf-8")
            self.assertFalse(install_example(src, dest))
            self.assertEqual(path.read_text(encoding="utf-8"), "user edits")


if __name__ == "__main__":
    unittest.main(verbosity=2)
