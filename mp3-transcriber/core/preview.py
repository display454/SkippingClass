"""Structured preview for new transcripts, with a read-only fallback for older exports."""
from __future__ import annotations

import json
import math
import re
from pathlib import Path
from zipfile import BadZipFile

from docx import Document
from docx.opc.exceptions import PackageNotFoundError
from lxml.etree import XMLSyntaxError

from .render import clock

SIDECAR = ".preview-v1.json"
_TIMESTAMP = re.compile(r"^(?:- \x60)?\[(\d{1,4}:\d\d(?::\d\d)?)\]\s*(.*?)$")
_SUPPORTED_PLAYER_TYPES = {
    ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4",
    ".aac": "audio/aac", ".ogg": "audio/ogg", ".oga": "audio/ogg",
    ".flac": "audio/flac", ".opus": "audio/ogg", ".webm": "video/webm",
    ".mp4": "video/mp4", ".mov": "video/quicktime",
}


def player_source(job, upload_dir: Path) -> tuple[Path, str] | None:
    if not job.src_path:
        return None
    source = Path(job.src_path).resolve()
    mime = _SUPPORTED_PLAYER_TYPES.get(source.suffix.lower())
    if mime and source.is_relative_to(upload_dir.resolve()) and source.is_file():
        return source, mime
    return None


def preview_data(paragraphs, segments, note: str) -> dict:
    timeline = []
    for seg in segments:
        if not seg.text.strip() or not math.isfinite(seg.start):
            continue
        seconds = max(0, seg.start)
        timeline.append({"start": seconds, "stamp": clock(seconds),
                         "speaker": str(seg.speaker or ""), "text": seg.text.strip()})
    return {"version": 1, "paragraphs": [text for _, text in paragraphs],
            "segments": timeline, "note": re.sub(r"(?m)^> ?$", "", note.replace("\n> ", "\n"))}


def _legacy_lines(lines) -> dict:
    paragraphs, timeline, notes = [], [], []
    section, front = "", False
    for i, value in enumerate(lines):
        line = value.strip()
        if i == 0 and line == "---":
            front = True
            continue
        if front:
            if line == "---":
                front = False
            continue
        if line in ("## 文字稿", "文字稿"):
            section = "body"
            continue
        if line in ("## 时间轴", "时间轴"):
            section = "timeline"
            continue
        if not line or all(c == "=" for c in line):
            continue
        if section == "timeline":
            match = _TIMESTAMP.match(line)
            if match:
                stamp, copy = match.groups()
                source = copy.split("\x60", 1)
                text = source[-1].strip()
                speaker = ""
                if len(source) == 2 and source[0].startswith("说话人 "):
                    speaker = source[0][len("说话人 "):].rstrip("：:").strip()
                if len(source) == 1 and text.startswith("说话人 ") and "：" in text:
                    speaker, text = text[len("说话人 "):].split("：", 1)
                seconds = 0
                for item in stamp.split(":"):
                    seconds = seconds * 60 + int(item)
                timeline.append({"start": seconds, "stamp": stamp, "text": text, "speaker": speaker})
            elif timeline:
                timeline[-1]["text"] += "\n" + line
        elif section == "body":
            paragraphs.append(line)
        elif line.startswith(("> ⚠", "> ℹ")):
            notes.append(line[2:])
    return {"paragraphs": paragraphs, "segments": timeline, "note": "\n".join(notes)}


def load_preview(path: Path) -> dict:
    sidecar = path.parent / SIDECAR
    try:
        data = json.loads(sidecar.read_text(encoding="utf-8"))
        if data.get("version") == 1 and isinstance(data.get("paragraphs"), list) and isinstance(data.get("segments"), list):
            return data
    except (OSError, ValueError, AttributeError):
        pass
    if path.suffix == ".docx":
        return _legacy_lines(p.text for p in Document(str(path)).paragraphs)
    return _legacy_lines(path.read_text(encoding="utf-8", errors="replace").splitlines())


PREVIEW_ERRORS = (OSError, ValueError, BadZipFile, PackageNotFoundError, XMLSyntaxError)
