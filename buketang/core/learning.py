"""Local, source-backed connections and past-paper study additions."""
from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections import defaultdict
from pathlib import Path

from flask import Blueprint, jsonify, request

from shared.storage import write_json
from shared.transcript import fingerprint
from . import config, exams, note_visuals, review
from .courses import courses
from .store import store

bp = Blueprint("learning", __name__)
MAX_PAPER = 12 * 1024 * 1024
MAX_PAPERS = 20
MAX_POINTS = 720


def text(value, limit=240):
    return value[:limit] if isinstance(value, str) else ""


def norm(value):
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def contains(needle, haystack):
    return bool(re.search(r"(?<![a-z0-9_])" + re.escape(needle)
                          + r"(?![a-z0-9_])", haystack)) if needle.isascii() else needle in haystack


def course_points(course_id, lessons):
    result = []
    ordered = sorted((x for x in lessons if x.get("course_id") == course_id and not x.get("stale")),
                     key=lambda x: (x.get("sequence") or 0, x.get("created", 0), x["id"]))
    for lesson in ordered:
        pages, clips = review._sources(lesson)
        for point in (lesson.get("analysis") or {}).get("key_points", [])[:100]:
            if not isinstance(point, dict):
                continue
            term = text(point.get("title")).strip()
            detail = text(point.get("detail"), 1600).strip()
            if len(norm(term)) < 2 or not detail or not re.search(r"[\w\u4e00-\u9fff]", term):
                continue
            refs = [pages[i] for i in (point.get("pages") or []) if type(i) is int and i in pages][:4]
            stamp = text(point.get("timestamp"), 12)
            if re.fullmatch(r"\d\d:\d\d", stamp):
                stamp = "00:" + stamp
            aliases = re.findall(r"(?<![A-Za-z0-9])(?:[A-Z][A-Z0-9-]{1,11})(?![A-Za-z0-9])", term)[:4]
            title_alias = re.split(r"[（(：:]", term, 1)[0].strip()
            if 2 <= len(title_alias) < len(term):
                aliases.append(title_alias)
            result.append(dict(term=term, aliases=aliases, lesson_id=lesson["id"], lesson_name=lesson["name"],
                               detail=detail, pages=refs, clip=clips.get(stamp), timestamp=stamp))
            if len(result) >= MAX_POINTS:
                return result
    return result


def connections(points, lesson_id=None, limit=24):
    groups = defaultdict(list)
    for point in points:
        groups[norm(point["term"])].append(point)
    output = []
    detail_index = [(norm(point["detail"]), point) for point in points]
    for term, origins in groups.items():
        seen = {p["lesson_id"] for p in origins}
        same = len(seen) > 1
        related = []
        if len(term) >= 3 and len(term) <= 64:
            for detail, point in detail_index:
                if point["lesson_id"] not in seen and contains(term, detail):
                    related.append(point)
                    seen.add(point["lesson_id"])
        if len(seen) < 2 or (lesson_id and lesson_id not in seen):
            continue
        unique = {p["lesson_id"]: p for p in reversed(origins + related)}
        # Always include the selected lesson alongside its counterpart.
        chosen = list(reversed(list(unique.values())))
        if lesson_id:
            chosen = sorted(chosen, key=lambda p: p["lesson_id"] != lesson_id)
        output.append(dict(term=origins[0]["term"], relation="同名考点" if same else "另一课堂提到此概念",
                           lesson_count=len(seen), evidence=chosen[:6]))
    return sorted(output, key=lambda row: (row["relation"] != "同名考点", -row["lesson_count"], row["term"]))[:limit]


def _paper_path(course_id):
    return config.DATA_DIR / "courses" / course_id / "past-papers.json"


def _visual_path(lesson_id):
    return config.DATA_DIR / "lessons" / lesson_id / "note-visuals.json"


def _read(path: Path, default):
    if not path.exists():
        return default
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, type(default)):
        raise ValueError("本地扩展数据格式异常")
    return value


def _write(path: Path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    write_json(path, value)


@bp.errorhandler(OSError)
@bp.errorhandler(ValueError)
def _bad(error):
    if isinstance(error, OSError):
        return jsonify(ok=False, error="无法读写本地复习数据，请检查目录权限或磁盘空间"), 507
    if isinstance(error, json.JSONDecodeError):
        return jsonify(ok=False, error="本地复习数据已损坏，未覆盖原数据"), 400
    return jsonify(ok=False, error=str(error)), 400


def _context(cid):
    points = course_points(cid, store.all())
    papers = _read(_paper_path(cid), [])
    report = exams.analyze_papers(papers, points)
    return points, papers, report


@bp.get("/api/courses/<course_id>/learning")
def course_learning(course_id):
    if not courses.get(course_id):
        return jsonify(ok=False, error="课程不存在"), 404
    points, papers, report = _context(course_id)
    # Never include whole examination text in a course overview.
    listing = [{k: p.get(k) for k in ("id", "title", "year", "filename")} |
               {"question_count": len(p.get("questions", []))} for p in papers]
    return jsonify(ok=True, connections=connections(points), papers=listing, report=report)


@bp.post("/api/courses/<course_id>/papers")
def upload_paper(course_id):
    if not courses.get(course_id):
        return jsonify(ok=False, error="课程不存在"), 404
    if request.content_length and request.content_length > MAX_PAPER + 65536:
        return jsonify(ok=False, error="每份试卷最多 12 MiB"), 413
    upload = request.files.get("file")
    if not upload or not upload.filename:
        return jsonify(ok=False, error="请选择试卷"), 400
    data = upload.stream.read(MAX_PAPER + 1)
    if len(data) > MAX_PAPER:
        return jsonify(ok=False, error="每份试卷最多 12 MiB"), 413
    path = _paper_path(course_id)
    papers = _read(path, [])
    digest = hashlib.sha256(data).hexdigest()
    if any(p.get("id") == digest for p in papers):
        return jsonify(ok=False, error="同一份真题已经导入"), 409
    if len(papers) >= MAX_PAPERS:
        return jsonify(ok=False, error="每门课程最多导入 20 份试卷"), 400
    year_str = request.form.get("year", "").strip()
    if year_str and (not re.fullmatch(r"[0-9]{4}", year_str) or not 1900 <= int(year_str) <= 2100):
        return jsonify(ok=False, error="年份需在 1900 到 2100 之间"), 400
    paper = exams.import_paper(upload.filename, data, title=request.form.get("title") or None,
                               year=int(year_str) if year_str else None)
    _write(path, papers + [paper])
    return jsonify(ok=True, title=paper["title"], count=len(paper["questions"])), 201


@bp.get("/api/courses/<course_id>/papers/<paper_id>/questions/<question_id>")
def source_question(course_id, paper_id, question_id):
    if not courses.get(course_id):
        return jsonify(ok=False, error="课程不存在"), 404
    paper = next((p for p in _read(_paper_path(course_id), []) if p["id"] == paper_id), None)
    question = next((q for q in paper["questions"] if q["id"] == question_id), None) if paper else None
    if not question:
        return jsonify(ok=False, error="真题或题目已移除"), 404
    return jsonify(ok=True, question=question)


@bp.delete("/api/courses/<course_id>/papers/<paper_id>")
def remove_paper(course_id, paper_id):
    if not courses.get(course_id):
        return jsonify(ok=False, error="课程不存在"), 404
    path = _paper_path(course_id)
    papers = _read(path, [])
    remaining = [p for p in papers if p["id"] != paper_id]
    if len(remaining) == len(papers):
        return jsonify(ok=False, error="试卷不存在"), 404
    _write(path, remaining)
    return jsonify(ok=True)


@bp.get("/api/lessons/<lesson_id>/learning")
def lesson_learning(lesson_id):
    lesson = store.get(lesson_id)
    if not lesson:
        return jsonify(ok=False, error="课堂不存在"), 404
    course_id = lesson.get("course_id")
    points, papers, report = _context(course_id) if course_id and courses.get(course_id) else ([], [], {})
    own = {norm(p["term"]): p for p in points if p["lesson_id"] == lesson_id}
    topics = []
    for match in report.get("topics", []):
        point = own.get(norm(match["term"]))
        if point and lesson_id in match["lesson_ids"]:
            topics.append(dict(match, answer=point["detail"], pages=point["pages"],
                               clip=point["clip"], card=exam_card_id(course_id, match["term"])))
    visuals = note_visuals.normalize_visuals(_read(_visual_path(lesson_id), []))
    return jsonify(ok=True, connections=connections(points, lesson_id, 8), topics=topics[:16],
                   paper_count=len(papers), visuals=visuals, visual_version=fingerprint(visuals))


@bp.put("/api/lessons/<lesson_id>/learning/visuals")
def save_visuals(lesson_id):
    if not store.get(lesson_id):
        return jsonify(ok=False, error="课堂不存在"), 404
    if request.content_length and request.content_length > 131072:
        return jsonify(ok=False, error="图解数据过大"), 413
    path = _visual_path(lesson_id)
    current = note_visuals.normalize_visuals(_read(path, []))
    data = request.get_json(silent=True) or {}
    if data.get("version") != fingerprint(current):
        return jsonify(ok=False, error="图解已在另一窗口更新，请重新打开"), 409
    items = note_visuals.normalize_visuals(data.get("items"))
    _write(path, items)
    return jsonify(ok=True, items=items, version=fingerprint(items))


def exam_card_id(course_id, term):
    return "m_" + fingerprint(["exam", course_id, norm(term)])[:16]


@bp.post("/api/lessons/<lesson_id>/learning/card")
def add_exam_card(lesson_id):
    lesson = store.get(lesson_id)
    if not lesson:
        return jsonify(ok=False, error="课堂不存在"), 404
    course_id = lesson.get("course_id")
    if not course_id or not courses.get(course_id):
        return jsonify(ok=False, error="请先把课堂归到一门课程"), 400
    term = (request.get_json(silent=True) or {}).get("term")
    points, _, report = _context(course_id)
    topic = next((m for m in report.get("topics", []) if m["term"] == term
                  and lesson_id in m["lesson_ids"]), None)
    point = next((p for p in points if p["lesson_id"] == lesson_id and topic
                  and norm(p["term"]) == norm(topic["term"])), None)
    if not point:
        return jsonify(ok=False, error="此考点已变更或缺少课堂依据，请刷新"), 409
    key = exam_card_id(course_id, term)
    manual = dict(lesson.get("manual_cards") or {})
    if key in manual:
        return jsonify(ok=True, id=key, existing=True, counts=review.counts(lesson))
    if len(manual) >= 500:
        return jsonify(ok=False, error="每堂课最多 500 张手写卡"), 400
    refs = "；".join(f"{e['paper_title']} · {e['number']}" for e in topic["evidence"][:4])
    item = {"title": "解释并复述：" + term[:155],
            "detail": point["detail"] + "\n\n真题出现位置：" + refs + "。答案依据本课堂笔记，不是官方评分标准。"}
    manual[key] = item
    store.save_review(lesson_id, manual_cards=manual)
    return jsonify(ok=True, id=key, existing=False, counts=review.counts(lesson)), 201
