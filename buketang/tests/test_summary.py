"""Cross-lesson summary rendering."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


class SummaryTests(unittest.TestCase):
    def test_shared_point_below_must_list_renders_as_markdown_lines(self):
        from core import summarize

        point = {"title": "分页", "detail": "页内偏移保持不变", "importance": 3}
        lessons = [
            {"id": name, "name": name, "analysis": {"key_points": [point]}}
            for name in ("甲", "乙")
        ]
        md = summarize.render_summary_md(
            {"name": "示例"}, lessons, summarize.collect(lessons)
        )
        self.assertIn("### 1. 分页", md)
        self.assertIn("\n页内偏移保持不变\n", md)
        self.assertIn("出现于 2 堂课：甲、乙", md)


if __name__ == "__main__":
    unittest.main(verbosity=2)
