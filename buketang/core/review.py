"""Local recall cards. No provider, network or model calls in this module.

A card is scoped to one lesson and one answer. Identical re-exports retain
progress; a changed definition or formula must not inherit a passing grade.
"""
from __future__ import annotations

import re
import uuid
from datetime import date, timedelta
from typing import Iterator

from flask import Blueprint, jsonify, request

from shared.transcript import clock, fingerprint
from .courses import courses
from .store import store

bp = Blueprint("review", __name__)
INTERVALS = (1, 3, 7, 14, 30)


def _entries(lesson: dict) -> Iterator[tuple[str, dict]]:
    seen = set()
    for point in (lesson.get("analysis") or {}).get("key_points", []):
        if not isinstance(point, dict) or not point.get("title"):
            continue
        if not (point.get("detail") or point.get("formulas") or point.get("tables")):
            continue
        key = fingerprint([point.get(k) for k in ("title", "detail", "formulas", "tables")])[:24]
        if key not in seen:
            seen.add(key)
            yield key, point
    manual = lesson.get("manual_cards", {})
    if isinstance(manual, dict):
        for key, point in manual.items():
            if (isinstance(point, dict) and re.fullmatch(r"m_[0-9a-f]{16}", key)
                    and isinstance(point.get("title"), str) and isinstance(point.get("detail"), str)):
                yield key, point


def _progress(lesson: dict, key: str, today: date) -> dict:
    records = lesson.get("review", {})
    item = records.get(key) if isinstance(records, dict) else None
    if not isinstance(item, dict):
        item = {}
    grade = item.get("grade") if item.get("grade") in ("again", "known") else ""
    try:
        due = date.fromisoformat(item["due"]) if grade else today
    except (KeyError, TypeError, ValueError):
        due = today
    return {
        "grade": grade, "due": due.isoformat() if grade else "", "ready": due <= today,
        "last": str(item.get("last") or "")[:10],
        "level": max(0, min(len(INTERVALS), item["level"])) if type(item.get("level")) is int else 0,
        "starred": bool(item.get("starred")), "note": str(item.get("note") or "")[:2000],
        "version": str(item.get("version") or "")[:32],
    }


def counts(lesson: dict) -> dict:
    today = date.today()
    result = {"total": 0, "ready": 0, "again": 0, "known": 0, "starred": 0}
    for key, _ in _entries(lesson):
        record = _progress(lesson, key, today)
        result["total"] += 1
        result["ready"] += int(record["ready"])
        result["starred"] += int(record["starred"])
        if record["grade"]:
            result[record["grade"]] += 1
    return result


def _sources(lesson: dict):
    pages, clips = {}, {}
    if lesson.get("stale"):
        return pages, clips
    for material in lesson.get("materials", []):
        for page in material.get("pages", []):
            number = len(pages) + 1
            pages[number] = {"page": number, "name": material.get("filename", ""), "local": page.get("index")}
    recordings = {a.get("id"): a for a in lesson.get("audios", [])}
    for seg in lesson.get("transcript", []):
        # Never seek using an unverified model time, or a merged offset in audio #2.
        audio = recordings.get(seg.get("audio_id"))
        offset = seg.get("local_start")
        if (not audio or not audio.get("id") or not isinstance(offset, (float, int))
                or not 0 <= offset < (audio.get("duration") or 0)
                or not isinstance(seg.get("start"), (float, int))):
            continue
        stamp = clock(seg["start"])
        clip = {"audio_id": audio["id"], "offset": offset, "timestamp": stamp,
                "name": audio.get("filename", ""), "estimated": bool(seg.get("estimated_time"))}
        # Multiple sentences at an identical whole second are ambiguous.
        clips[stamp] = None if stamp in clips else clip
    return pages, clips


def cards(lesson: dict, today: date):
    pages, clips = _sources(lesson)
    for key, point in _entries(lesson):
        manual = key.startswith("m_")
        stamp = point.get("timestamp") or ""
        if isinstance(stamp, str) and re.fullmatch(r"\d\d:\d\d", stamp):
            stamp = "00:" + stamp
        links = [pages[n] for n in (point.get("pages") or []) if type(n) is int and n in pages]
        yield {
            "id": key, "lesson": lesson["id"], "name": lesson["name"], "manual": manual,
            "question": point["title"], "answer": point.get("detail", ""),
            "type": "手写卡" if manual else (point.get("type") or "要点"),
            "importance": point.get("importance", 3), "hint": point.get("exam_hint", ""),
            "formulas": point.get("formulas", []), "tables": point.get("tables", []),
            "pages": links, "clip": clips.get(stamp) if isinstance(stamp, str) else None,
            "stale": bool(lesson.get("stale")) and not manual,
            "progress": _progress(lesson, key, today),
        }


@bp.get("/api/review")
def deck():
    lesson_id = request.args.get("lesson")
    course_id = request.args.get("course")
    if lesson_id is not None and course_id is not None:
        return jsonify(ok=False, error="请选择单堂课或整门课"), 400
    if lesson_id is not None:
        lesson = store.get(lesson_id)
        if not lesson:
            return jsonify(ok=False, error="课堂不存在"), 404
        lessons = [lesson]
    elif course_id is not None:
        if not courses.get(course_id):
            return jsonify(ok=False, error="课程不存在"), 404
        lessons = [l for l in store.all() if l.get("course_id") == course_id]
    else:
        lessons = store.all()
    today = date.today()
    result = [c for l in lessons for c in cards(l, today)]
    return jsonify(ok=True, cards=result, today=today.isoformat())


def _write(lesson, **changes):
    try:
        store.save_review(lesson["id"], **changes)
    except OSError:
        return jsonify(ok=False, error="进度未保存，请检查数据目录权限或磁盘空间后重试"), 507
    return None


def _manual_content(data):
    question, answer = data.get("question"), data.get("answer")
    if (not all(isinstance(v, str) and v.strip() for v in (question, answer))
            or len(question) > 180 or len(answer) > 4000):
        return None
    return {"title": question.strip(), "detail": answer.strip()}


@bp.post("/api/lessons/<lesson_id>/review")
def create_card(lesson_id: str):
    lesson = store.get(lesson_id)
    if not lesson:
        return jsonify(ok=False, error="课堂不存在"), 404
    data = request.get_json(silent=True) or {}
    item = _manual_content(data)
    if not item:
        return jsonify(ok=False, error="请填写问题（180 字以内）和答案（4000 字以内）"), 400
    manual = dict(lesson.get("manual_cards") or {})
    if len(manual) >= 500:
        return jsonify(ok=False, error="每堂课最多 500 张手写卡"), 400
    if item in manual.values():
        return jsonify(ok=False, error="本课堂已有相同的手写卡"), 409
    key = "m_" + uuid.uuid4().hex[:16]
    manual[key] = item
    error = _write(lesson, manual_cards=manual)
    if error:
        return error
    return jsonify(ok=True, id=key, counts=counts(lesson))


@bp.patch("/api/lessons/<lesson_id>/review/<key>")
@bp.delete("/api/lessons/<lesson_id>/review/<key>")
def change_card(lesson_id: str, key: str):
    # All mutations also pass the application's session and running-task guards.
    lesson = store.get(lesson_id)
    if not lesson:
        return jsonify(ok=False, error="课堂不存在"), 404
    if not any(card_id == key for card_id, _ in _entries(lesson)):
        return jsonify(ok=False, error="这张卡片已变更，请重新打开自测"), 409
    data = request.get_json(silent=True) or {}
    today = date.today()
    record = _progress(lesson, key, today)
    if data.get("version") != record["version"]:
        return jsonify(ok=False, error="进度已在其他窗口修改，请重新打开自测"), 409
    records = dict(lesson.get("review") or {})
    if request.method == "DELETE":
        if not key.startswith("m_"):
            return jsonify(ok=False, error="只能删除手写卡"), 400
        manual = dict(lesson["manual_cards"])
        manual.pop(key)
        records.pop(key, None)
        error = _write(lesson, manual_cards=manual, review=records)
        if error:
            return error
        return jsonify(ok=True, counts=counts(lesson))
    changes = set(data) - {"version"}
    if changes == {"question", "answer"}:
        if not key.startswith("m_"):
            return jsonify(ok=False, error="只能修改手写卡"), 400
        item = _manual_content(data)
        if not item:
            return jsonify(ok=False, error="请填写问题（180 字以内）和答案（4000 字以内）"), 400
        manual = dict(lesson["manual_cards"])
        if any(other == item for ident, other in manual.items() if ident != key):
            return jsonify(ok=False, error="本课堂已有相同的手写卡"), 409
        if manual[key] != item:
            # Preserve annotations, but do not carry a passing score to a new answer.
            manual[key] = item
            record.update(grade="", last="", due="", level=0, version=uuid.uuid4().hex)
            record.pop("ready")
            records[key] = record
            error = _write(lesson, manual_cards=manual, review=records)
            if error:
                return error
        return jsonify(ok=True, progress=_progress(lesson, key, today), counts=counts(lesson))
    if not changes or not changes <= {"starred", "note", "grade"}:
        return jsonify(ok=False, error="自测操作无效"), 400
    if "starred" in changes:
        if type(data["starred"]) is not bool:
            return jsonify(ok=False, error="收藏状态无效"), 400
        record["starred"] = data["starred"]
    if "note" in changes:
        if not isinstance(data["note"], str) or len(data["note"]) > 2000:
            return jsonify(ok=False, error="笔记不能超过 2000 字"), 400
        record["note"] = data["note"].strip()
    if "grade" in changes:
        if data["grade"] not in ("again", "known"):
            return jsonify(ok=False, error="请选择再练或已掌握"), 400
        if data["grade"] == "again":
            record.update(level=0, due=today.isoformat())
        elif record["ready"]:
            level = min(len(INTERVALS), record["level"] + 1)
            record.update(level=level, due=(today + timedelta(days=INTERVALS[level - 1])).isoformat())
        record.update(grade=data["grade"], last=today.isoformat())
    record.pop("ready")
    record["version"] = uuid.uuid4().hex
    records[key] = record
    error = _write(lesson, review=records)
    if error:
        return error
    return jsonify(ok=True, progress=_progress(lesson, key, today), counts=counts(lesson))
