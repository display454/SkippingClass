from io import BytesIO
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core import exams


class ExamImportTests(unittest.TestCase):
    def test_numbering_sections_and_answer_key(self):
        text = """# 计算机网络
一、选择题
1． 关于 TCP 连接，哪项正确？
A. 有连接
B. 无连接
2、 解释分组交换。
二、简答题
第 1 题：什么是拥塞控制？
（1）举出一个例子。
（2）比较两种方法。
**参考答案：**
1. 不应计入的讨论。
"""
        paper = exams.import_paper(r"C:\synthetic\例题.md", text.encode(), year="2022")
        self.assertEqual(paper["filename"], "例题.md")
        self.assertEqual(paper["year"], 2022)
        q = paper["questions"]
        self.assertEqual([el["number"] for el in q], ["1", "2", "1"])
        self.assertIn("A. 有连接", q[0]["text"])
        self.assertIn("（2）比较", q[2]["text"])
        self.assertNotIn("不应计入", q[2]["text"])
        self.assertEqual(q[2]["section"], "二、简答题")
        self.assertEqual(len({el["id"] for el in q}), 3)
        self.assertIsNone(q[0]["page"])

    def test_markdown_and_legacy_chinese_text(self):
        data = "## 1. **解释分组交换**\n**2.** 网络层有什么作用？".encode("gb18030")
        paper = exams.import_paper("demo.txt", data)
        self.assertEqual(len(paper["questions"]), 2)
        self.assertIn("分组交换", paper["questions"][0]["text"])
        self.assertIsNone(paper["year"])

    def test_decimal_continuation_is_not_a_question(self):
        paper = exams.import_paper("p.txt", b"1. Calculate the delay.\n2.5 ms transmission.\n2)\nNext question.")
        self.assertEqual(len(paper["questions"]), 2)
        self.assertIn("2.5 ms", paper["questions"][0]["text"])
        self.assertEqual(paper["questions"][1]["text"], "Next question.")

    def test_refuse_empty_unsupported_oversize_and_unstructured(self):
        for filename, payload in [
            ("blank.txt", b""), ("p.html", b"1. nope"), ("p.txt", b"A paragraph."),
            ("p.docx", b"invalid zip"), ("p.pdf", b"invalid PDF"),
        ]:
            with self.subTest(filename=filename), self.assertRaises(exams.ExamImportError):
                exams.import_paper(filename, payload)
        with patch.object(exams, "MAX_FILE_BYTES", 1), self.assertRaisesRegex(exams.ExamImportError, "12 MiB"):
            exams.import_paper("p.txt", b"1. no")
        with self.assertRaisesRegex(exams.ExamImportError, "年份"):
            exams.import_paper("p.txt", b"1. Test", year="definitely not a year")

    def test_docx_input_including_tabular_question(self):
        from docx import Document
        doc = Document()
        doc.add_paragraph("1. Explain TCP.")
        table = doc.add_table(rows=1, cols=2)
        table.cell(0, 0).text = "2."
        table.cell(0, 1).text = "Name a network layer."
        stream = BytesIO()
        doc.save(stream)
        paper = exams.import_paper("questions.docx", stream.getvalue())
        self.assertEqual([x["text"] for x in paper["questions"]],
                         ["Explain TCP.", "Name a network layer."])
        self.assertIsNone(paper["questions"][1]["page"])

    def test_pdf_page_span_and_scan_guidance(self):
        import pymupdf
        with pymupdf.open() as doc:
            p1 = doc.new_page()
            p1.insert_text((50, 50), "1. Explain TCP.")
            p2 = doc.new_page()
            p2.insert_text((50, 50), "Use a concrete example.\n2. Explain UDP.")
            paper = exams.import_paper("p.pdf", doc.tobytes())
        self.assertEqual([(x["page"], x["end_page"]) for x in paper["questions"]], [(1, 2), (2, 2)])
        self.assertIn("concrete example", paper["questions"][0]["text"])
        with pymupdf.open() as doc:
            doc.new_page()
            with self.assertRaisesRegex(exams.ExamImportError, "OCR"):
                exams.import_paper("scan.pdf", doc.tobytes())


class ExamEvidenceTests(unittest.TestCase):
    def test_exact_terms_mixed_language_and_paper_vs_question_counts(self):
        p1 = exams.import_paper("a.txt", "1. 关于ＴＣＰ连接和分组交换。\n2. explain tcp.\n3. TCPish is not TCPishx.".encode(), year=2023)
        p2 = exams.import_paper("b.md", "1. 传输控制协议。\n2. 分组交换。".encode(), year=2022)
        concepts = [
            {"term": "TCP", "lesson_id": "L2", "aliases": ["传输控制协议"]},
            {"term": "tcp", "lesson_id": "L1"},
            {"term": "分组交换", "lesson_id": "L3"},
            {"term": "IP", "lesson_id": "L4"},
        ]
        report = exams.analyze_papers([p1, p2], concepts)
        self.assertEqual((report["paper_count"], report["question_count"], report["matched_question_count"]), (2, 5, 4))
        tcp, switching = report["topics"]
        self.assertEqual(tcp["lesson_ids"], ["L1", "L2"])
        self.assertEqual((tcp["paper_count"], tcp["question_count"]), (2, 3))
        self.assertEqual((switching["paper_count"], switching["question_count"]), (2, 2))
        self.assertEqual(tcp["evidence"][-1]["paper_id"], p2["id"])
        self.assertEqual(tcp["evidence"][-1]["year"], 2022)
        self.assertIn("传输控制协议", tcp["evidence"][-1]["excerpt"])

    def test_identical_bytes_do_not_inflate_appearances(self):
        a = exams.import_paper("old.txt", b"1. TCP.")
        b = exams.import_paper("new.md", b"1. TCP.", year=2023)
        self.assertEqual(a["id"], b["id"])
        report = exams.analyze_papers([a, b], [{"term": "TCP", "lesson_id": "one"}])
        self.assertEqual((report["paper_count"], report["question_count"]), (1, 1))
        self.assertEqual(report["topics"][0]["question_count"], 1)

    def test_evidence_excerpt_includes_late_mention_and_does_not_inflate_repeats(self):
        question = b"1. " + b"irrelevant " * 60 + b"now TCP, TCP, TCP"
        paper = exams.import_paper("sample.txt", question)
        report = exams.analyze_papers([paper], [{"term": "TCP", "lesson_id": "one"}])
        self.assertEqual(report["topics"][0]["question_count"], 1)
        self.assertIn("tcp", report["topics"][0]["evidence"][0]["excerpt"])
        self.assertTrue(report["topics"][0]["evidence"][0]["excerpt"].startswith("…"))

    def test_unlinked_questions_are_counted_but_not_explained_away(self):
        paper = exams.import_paper("sample.txt", b"1. Give an example.")
        report = exams.analyze_papers([paper], [{"term": "TCP", "lesson_id": "one"}])
        self.assertEqual(report, {"paper_count": 1, "question_count": 1, "matched_question_count": 0, "topics": []})


if __name__ == "__main__":
    unittest.main()
