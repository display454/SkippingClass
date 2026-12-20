"""Validate the small declarative visual schema; never fetch external URLs here."""

import re
from urllib.parse import unquote, urlsplit


MAX_VISUALS = 16
RASTER = re.compile(r"\.(?:jpe?g|png|gif|webp)$", re.I)
LICENSES = ("CC BY 4.0", "CC BY-SA 4.0", "CC BY 3.0", "CC BY-SA 3.0", "CC BY 2.5",
            "CC BY-SA 2.5", "CC BY 2.0", "CC BY-SA 2.0", "CC0 1.0", "公有领域",
            "其他（以来源页为准）")
BAD_URL_CHAR = re.compile(r"[\x00-\x20\x7f\\]")
BAD_VALUE_CHAR = re.compile(r"[\x00-\x1f\x7f]")


def _word(raw, label, limit):
    value = raw.strip() if isinstance(raw, str) else ""
    if not value or len(value) > limit or BAD_VALUE_CHAR.search(value):
        raise ValueError(f"{label}须为 1–{limit} 个字符")
    return value


def _address(raw, host, prefix):
    if not isinstance(raw, str) or not raw or len(raw) > 1000 or BAD_URL_CHAR.search(raw):
        raise ValueError("链接格式无效")
    try:
        value = urlsplit(raw)
    except ValueError:
        raise ValueError("链接格式无效") from None
    if not raw.startswith(f"https://{host}/") or value.netloc != host or not value.path.startswith(prefix):
        raise ValueError("只接受 Wikimedia Commons 的 HTTPS 图片和文件来源页")
    if value.query or value.fragment or "?" in raw or "#" in raw:
        raise ValueError("请使用不带参数或片段的文件链接")
    if re.search(r"%(?![0-9a-fA-F]{2})", value.path):
        raise ValueError("链接百分号编码无效")
    try:
        decoded = unquote(value.path, errors="strict")
    except UnicodeDecodeError:
        raise ValueError("链接编码无效") from None
    if BAD_VALUE_CHAR.search(decoded) or "\\" in decoded or any(p in {".", ".."} for p in decoded.split("/")):
        raise ValueError("链接路径无效")
    return raw, value.path


def _name(encoded):
    return unquote(encoded).replace("_", " ").strip()


def _picture(item):
    image_url, image_path = _address(item.get("imageUrl"), "upload.wikimedia.org", "/wikipedia/commons/")
    source_url, source_path = _address(item.get("sourceUrl"), "commons.wikimedia.org", "/wiki/File")
    path = image_path[len("/wikipedia/commons/"):].split("/")
    source = source_path[len("/wiki/File"):]
    match = re.fullmatch(r"(?::|%3[aA])(.+)", source)
    source = match.group(1) if match else ""
    if not source or "/" in unquote(source):
        raise ValueError("请填写单个 Commons 文件来源页")
    thumbnail = len(path) == 5 and path[0] == "thumb"
    if thumbnail:
        _, bucket, short_hash, original, derivative = path
    elif len(path) == 3:
        bucket, short_hash, original = path
        derivative = original
    else:
        raise ValueError("请使用 Commons 图片原始链接或其光栅缩略图")
    if (
        not re.fullmatch(r"[0-9a-f]", bucket)
        or not re.fullmatch(r"[0-9a-f]{2}", short_hash)
        or not short_hash.startswith(bucket)
        or not _name(original)
        or "/" in unquote(original)
        or "/" in unquote(derivative)
        or not RASTER.search(unquote(derivative))
    ):
        raise ValueError("只接受 JPEG、PNG、GIF、WebP 图片或相应缩略图")
    if _name(original) != _name(source):
        raise ValueError("图片和来源页必须指向同一个 Commons 文件")
    author = _word(item.get("author"), "作者", 120)
    license_name = _word(item.get("license"), "许可", 40)
    if license_name not in LICENSES:
        raise ValueError("请选择来源页列出的许可")
    return {"kind": "image", "title": _word(item.get("title"), "图片说明", 120),
            "imageUrl": image_url, "sourceUrl": source_url, "author": author, "license": license_name}


def _flow(item):
    steps = item.get("steps")
    if not isinstance(steps, list) or not 2 <= len(steps) <= 8:
        raise ValueError("流程图需要 2–8 个节点")
    return {"kind": "flow", "title": _word(item.get("title"), "流程图标题", 120),
            "steps": [_word(step, "节点", 60) for step in steps]}


def normalize_visuals(raw):
    """Return a new normalized list of note visuals or raise ValueError."""
    if not isinstance(raw, list) or len(raw) > MAX_VISUALS:
        raise ValueError(f"每份笔记最多插入 {MAX_VISUALS} 个图示")
    validated = []
    for item in raw:
        if not isinstance(item, dict):
            raise ValueError("图示数据格式无效")
        kind = item.get("kind")
        if kind == "flow":
            validated.append(_flow(item))
        elif kind == "image":
            validated.append(_picture(item))
        else:
            raise ValueError("不支持的图示类型")
    return validated
