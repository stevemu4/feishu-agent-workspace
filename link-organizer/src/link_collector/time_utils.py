from __future__ import annotations

from datetime import datetime, timezone
from zoneinfo import ZoneInfo


def now_iso(timezone_name: str = "Asia/Shanghai") -> str:
    return datetime.now(_zone(timezone_name)).strftime("%Y-%m-%d %H:%M:%S")


def format_feishu_time(raw_time: str, timezone_name: str = "Asia/Shanghai") -> str:
    if not raw_time:
        return now_iso(timezone_name)

    value = str(raw_time).strip()
    if value.isdigit():
        number = int(value)
        seconds = number / 1000 if number > 10_000_000_000 else number
        return datetime.fromtimestamp(seconds, _zone(timezone_name)).strftime("%Y-%m-%d %H:%M:%S")

    return value


def _zone(timezone_name: str) -> ZoneInfo:
    try:
        return ZoneInfo(timezone_name)
    except Exception:
        return ZoneInfo("UTC")
