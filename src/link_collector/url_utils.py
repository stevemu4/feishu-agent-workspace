from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit


URL_RE = re.compile(r"https?://[^\s<>'\"，。、“”‘’（）()]+", re.IGNORECASE)

TRACKING_PARAM_PREFIXES = ("utm_",)
TRACKING_PARAM_NAMES = {
    "fbclid",
    "gclid",
    "yclid",
    "mc_cid",
    "mc_eid",
    "spm",
    "from",
    "share_token",
    "share_source",
}


def extract_urls_from_text(text: str) -> list[str]:
    if not text:
        return []
    urls: list[str] = []
    for match in URL_RE.finditer(text):
        urls.append(_strip_trailing_punctuation(match.group(0)))
    return _dedupe_keep_order(urls)


def extract_urls_from_message_content(raw_content: str) -> list[str]:
    if not raw_content:
        return []

    candidates = extract_urls_from_text(raw_content)

    try:
        content = json.loads(raw_content)
    except json.JSONDecodeError:
        return candidates

    candidates.extend(_extract_urls_from_json(content))
    return _dedupe_keep_order(candidates)


def normalize_url(url: str) -> str:
    parts = urlsplit(_strip_trailing_punctuation(url.strip()))
    scheme = (parts.scheme or "https").lower()
    netloc = parts.netloc.lower()
    path = parts.path or "/"

    if path != "/" and path.endswith("/"):
        path = path.rstrip("/")

    filtered_query = []
    for key, value in parse_qsl(parts.query, keep_blank_values=True):
        lower_key = key.lower()
        if lower_key in TRACKING_PARAM_NAMES:
            continue
        if any(lower_key.startswith(prefix) for prefix in TRACKING_PARAM_PREFIXES):
            continue
        filtered_query.append((key, value))

    query = urlencode(filtered_query, doseq=True)
    return urlunsplit((scheme, netloc, path, query, ""))


def _extract_urls_from_json(value: Any) -> list[str]:
    urls: list[str] = []

    if isinstance(value, str):
        urls.extend(extract_urls_from_text(value))
    elif isinstance(value, list):
        for item in value:
            urls.extend(_extract_urls_from_json(item))
    elif isinstance(value, dict):
        for item in value.values():
            urls.extend(_extract_urls_from_json(item))

    return urls


def _strip_trailing_punctuation(url: str) -> str:
    return url.rstrip(".,;:!?)]}）】，。！？；：")


def _dedupe_keep_order(values: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for value in values:
        if value in seen:
            continue
        seen.add(value)
        result.append(value)
    return result
