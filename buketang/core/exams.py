"""Local-only import of past papers and literal, source-linked topic analysis."""
from __future__ import annotations

import hashlib
from io import BytesIO
from pathlib import PurePosixPath
import re
import unicodedata
from zipfile import BadZipFile, ZipFile

MAX_FILE_BYTES = 12 * 1024 * 1024
MAX_TEXT_CHARS = 200_000
MAX_PAGES = 150
MAX_QUESTIONS = 400
MAX_QUESTION_CHARS = 8_000
MAX_PAPERS = 30
MAX_TOPIC_EVIDENCE = 30
MAX_CONCEPTS = 180

# Match Arabic-numbered questions, not common multiple-choice options (A–D).
_MARKER = re.compile(
    r"^\s*(?:\#{1,6}\s+)?(?:\*\*)?(?:"
    r"第\s*(?P<q>\d{1,3})\s*(?:题|小题)\s*[.、:：)）]?\s*|"
    r"[（(]\s*(?P<paren>\d{1,3})\s*[）)]\s*|"
    r"(?P<num>\d{1,3})\s*(?:[、)）:：]|[.．](?!\d))\s*)"
    r"(?:\*\*)?(?P<body>.*)$"
)
_ANSWERS = re.compile(
    r"^\s*(?:#+\s*)?(?:\*\*)?(?:附录[:：\s]*)?"
    r"(?:参考答案(?:及解析)?|标准答案|答案与解析|答案及解析|答案|参考解答|答案解析|"
    r"answer\s+key|answers|solutions|sample\s+answers)"
    r"(?:[:：]\s*)?(?:\*\*)?\s*(?:[:：]\s*)?$", re.IGNORECASE
)
_SECTION = re.compile(
    r"^\s*(?:#+\s*)?(?:\*\*)?(?:(?:[一二三四五六七八九十]+[、.．]|第[一二三四五六七八九十0-9]+部分[:：]?)\s*"
    r"(?:单项选择|多项选择|单选|多选|选择|填空|判断|简答|论述|计算|分析|综合|应用|解答|阅读|作图|问答|证明)[^。]{0,80}"
    r"|(?:section|part)\s+[A-Z0-9IVX]+[\s.:：-].{0,80})\s*$", re.IGNORECASE
)
_SCORE = re.compile(r"^[\s（(\[]*\d+(?:\.\d+)?\s*(?:分|points?|marks?)[\s）)\]]*$", re.I)
_ALLOWED = {".md", ".markdown", ".txt", ".docx", ".pdf"}


class ExamImportError(ValueError):
    """A recoverable issue with a local exam file."""


def _clean_text(raw: str) -> str:
    # Strip control/formatting control characters except supported whitespace.
    # Preserve line structure before splitting and quoted wording for evidence.
    return "".join(
        ch if ch in "\n\t" or not unicodedata.category(ch).startswith("C") else " "
        for ch in raw.replace("\r\n", "\n").replace("\r", "\n")
    )


def _text_payload(data: bytes) -> str:
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            raw = data.decode(encoding)
        except UnicodeDecodeError:
            continue
        if "\x00" not in raw:
            return raw
    raise ExamImportError("无法读取文本编码，请另存为 UTF-8 后重新导入。")


def _pages(ext: str, data: bytes) -> list[tuple[int | None, str]]:
    if ext in {".txt", ".md", ".markdown"}:
        return [(None, _text_payload(data))]
    if ext == ".pdf":
        try:
            import pymupdf

            pages = []
            total = 0
            with pymupdf.open(stream=data, filetype="pdf") as doc:
                if doc.needs_pass:
                    raise ExamImportError("PDF 已加密，请先另存无密码版。")
                if doc.page_count > MAX_PAGES:
                    raise ExamImportError(f"每份试卷最多 {MAX_PAGES} 页，请分卷导入。")
                for index, page in enumerate(doc, 1):
                    raw = page.get_text("text", sort=True)
                    total += len(raw)
                    if total > MAX_TEXT_CHARS:
                        raise ExamImportError("试卷文字过多，请分卷导入。")
                    pages.append((index, raw))
            if not any(raw.strip() for _, raw in pages):
                raise ExamImportError("这份 PDF 没有可提取的文字；请先 OCR，再导入带文字的 PDF 或 TXT。")
            return pages
        except ExamImportError:
            raise
        except (ImportError, RuntimeError, ValueError, TypeError, OSError) as exc:
            raise ExamImportError("无法读取 PDF；请确认文件完整，或另存为 TXT 后导入。") from exc
    try:
        from docx import Document

        # Refuse oversized expanded archives even when their upload is small.
        with ZipFile(BytesIO(data)) as archive:
            entries = archive.infolist()
            if len(entries) > 4_000 or sum(item.file_size for item in entries) > 48 * 1024 * 1024:
                raise ExamImportError("DOCX 解压后过大，请移除大图或拆分试卷。")
        doc = Document(BytesIO(data))
        lines: list[str] = []
        for block in doc.iter_inner_content():
            if hasattr(block, "text"):
                lines.append(block.text)
            else:
                for row in block.rows:
                    lines.append("\t".join(cell.text for cell in row.cells))
        return [(None, "\n".join(lines))]
    except ExamImportError:
        raise
    except (ImportError, BadZipFile, ValueError, RuntimeError, TypeError, KeyError, OSError, AttributeError) as exc:
        raise ExamImportError("无法读取 DOCX；请确认文件完整，或另存为 TXT 后导入。") from exc
    except Exception as exc:
        # XML and OPC readers expose additional format-specific exceptions.
        # Present a local import error without exposing uploaded content.
        raise ExamImportError("DOCX 结构无效，请另存为 TXT 后导入。") from exc


def import_paper(
    filename: str, data: bytes, *, title: str | None = None, year: int | str | None = None
) -> dict:
    """Extract explicitly numbered questions; never invent questions or dates."""
    filename = PurePosixPath(str(filename).replace("\\", "/")).name
    filename = " ".join(_clean_text(filename).split())
    ext = PurePosixPath(filename).suffix.lower()
    if ext not in _ALLOWED:
        raise ExamImportError("支持 PDF、DOCX、TXT 和 Markdown（.md）。")
    if len(filename) > 200:
        raise ExamImportError("文件名过长，请缩短后导入。")
    if not data:
        raise ExamImportError("文件为空。")
    if len(data) > MAX_FILE_BYTES:
        raise ExamImportError("单份试卷最多 12 MiB，请分卷导入。")
    title = " ".join(_clean_text(str(title or PurePosixPath(filename).stem)).split())
    if not title or len(title) > 160:
        raise ExamImportError("试卷标题须为 1–160 个字符。")
    if year in ("", None):
        year = None
    else:
        if not re.fullmatch(r"[0-9]{4}", str(year).strip()) or not 1900 <= int(year) <= 2100:
            raise ExamImportError("请填写 1900–2100 之间的四位年份，或留空。")
        year = int(year)

    pages = _pages(ext, data)
    if sum(len(raw) for _, raw in pages) > MAX_TEXT_CHARS:
        raise ExamImportError("试卷文字过多，请分卷导入。")
    # Paper identity intentionally ignores title/year and format metadata.
    # Reimporting identical bytes with a different name must not overcount.
    paper_id = hashlib.sha256(data).hexdigest()
    questions: list[dict] = []
    active: dict | None = None
    section = ""
    found_answer_key = False

    def finish() -> None:
        nonlocal active
        if active is None:
            return
        body = "\n".join(active.pop("lines")).strip()
        if body:
            if len(body) > MAX_QUESTION_CHARS:
                raise ExamImportError("识别到超长题目；请检查题号换行格式，再分卷导入。")
            if len(questions) >= MAX_QUESTIONS:
                raise ExamImportError(f"每份试卷最多 {MAX_QUESTIONS} 道题，请分卷导入。")
            questions.append({"id": f"{paper_id[:16]}-{len(questions) + 1}", **active, "text": body})
        active = None

    for page, raw in pages:
        if found_answer_key:
            break
        for line in _clean_text(raw).splitlines():
            line = line.strip()
            if _ANSWERS.fullmatch(line):
                finish()
                found_answer_key = True
                break
            if _SECTION.fullmatch(line):
                finish()
                section = line[:100]
                continue
            # Parenthesized markers often denote sub-questions; keep them with
            # their parent unless there was no numbered parent in this section.
            match = _MARKER.match(line)
            if match and match.group("paren") and active and not active["parenthesized"]:
                match = None
            if match and not _SCORE.fullmatch(match.group("body")):
                finish()
                number = match.group("q") or match.group("num") or match.group("paren")
                active = dict(number=str(int(number)), page=page, end_page=page,
                              section=section, parenthesized=bool(match.group("paren")),
                              lines=[match.group("body").strip()])
            elif active is not None:
                active["lines"].append(line)
                if line:
                    active["end_page"] = page
    finish()
    if not questions:
        raise ExamImportError("没有识别到题号。请在每道题开头使用独立行，例如“1. 题干”或“第 1 题：题干”。")
    for question in questions:
        question.pop("parenthesized")
    return {"id": paper_id, "title": title, "year": year, "filename": filename,
            "questions": questions}


def _normal(text: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split())


def _literal(term: str) -> re.Pattern:
    # Surround ASCII acronym/word with ASCII word boundaries. Unlike \b, this
    # still matches acronyms adjacent to Han text (e.g. “关于TCP连接”).
    left = r"(?<![a-z0-9_])" if re.match(r"[a-z0-9_]", term) else ""
    right = r"(?![a-z0-9_])" if re.search(r"[a-z0-9_]$", term) else ""
    return re.compile(left + re.escape(term) + right)


def analyze_papers(papers: list[dict], concepts: list[dict]) -> dict:
    """Count literal known-topic mentions, not model-inferred questions or predictions."""
    known: dict[str, dict] = {}
    for concept in concepts:
        if not isinstance(concept, dict):
            continue
        label = str(concept.get("term") or "").strip()
        canonical = _normal(label)
        if not 2 <= len(canonical) <= 100 or not re.search(r"[^\W\d_]", canonical):
            continue
        if canonical not in known and len(known) >= MAX_CONCEPTS:
            continue
        item = known.setdefault(canonical, {"term": label, "lesson_ids": set(), "phrases": {canonical}})
        if concept.get("lesson_id") is not None:
            item["lesson_ids"].add(str(concept["lesson_id"]))
        aliases = concept.get("aliases")
        if isinstance(aliases, (tuple, list)):
            for alias in aliases[:6]:
                phrase = _normal(str(alias or ""))
                if 2 <= len(phrase) <= 100 and len(item["phrases"]) < 12 and re.search(r"[^\W\d_]", phrase):
                    item["phrases"].add(phrase)

    topic_counts = {
        canonical: {"term": item["term"], "lesson_ids": sorted(item["lesson_ids"]),
                    "patterns": [(phrase, _literal(phrase)) for phrase in sorted(item["phrases"], key=lambda x: (-len(x), x))],
                    "papers": set(), "question_count": 0, "evidence": []}
        for canonical, item in known.items()
    }
    paper_ids: set[str] = set()
    question_count = matched_question_count = 0
    for paper in papers[:MAX_PAPERS]:
        paper_id = paper["id"]
        if paper_id in paper_ids:
            continue
        paper_ids.add(paper_id)
        for question in paper["questions"][:MAX_QUESTIONS]:
            question_count += 1
            body = question["text"]
            normalized = _normal(body)
            matched = False
            for topic in topic_counts.values():
                match = None
                for phrase, pattern in topic["patterns"]:
                    # Cheap exact substring prefilter ahead of boundary regex.
                    if phrase in normalized:
                        match = pattern.search(normalized)
                        if match:
                            break
                if not match:
                    continue
                matched = True
                topic["papers"].add(paper_id)
                topic["question_count"] += 1
                if len(topic["evidence"]) < MAX_TOPIC_EVIDENCE:
                    # Pick a quote in normalized text so the matched wording is
                    # visible even when it was near the end of a long question.
                    left, right = max(0, match.start() - 70), min(len(normalized), match.end() + 120)
                    topic["evidence"].append({
                        "paper_id": paper_id, "paper_title": paper["title"], "year": paper.get("year"),
                        "question_id": question["id"], "number": question["number"],
                        "page": question.get("page"), "end_page": question.get("end_page"),
                        "section": question.get("section", ""),
                        "excerpt": ("…" if left else "") + normalized[left:right] + ("…" if right < len(normalized) else ""),
                    })
            matched_question_count += int(matched)

    topics = [
        {"term": topic["term"], "lesson_ids": topic["lesson_ids"], "paper_count": len(topic["papers"]),
         "question_count": topic["question_count"], "evidence": topic["evidence"]}
        for topic in topic_counts.values() if topic["question_count"]
    ]
    topics.sort(key=lambda t: (-t["paper_count"], -t["question_count"], t["term"]))
    return {"paper_count": len(paper_ids), "question_count": question_count,
            "matched_question_count": matched_question_count, "topics": topics}
