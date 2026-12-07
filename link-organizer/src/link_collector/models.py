from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class FetchResult:
    url: str
    title: str
    text: str
    source_platform: str
    status: str
    failure_reason: str = ""


@dataclass(frozen=True)
class OrganizedContent:
    title: str
    source_platform: str
    summary: str
    key_points: list[str]
    tags: list[str]
    reading_time: str
    status: str
    failure_reason: str = ""


@dataclass(frozen=True)
class LinkRecord:
    id: int
    user_open_id: str
    user_name: str
    chat_type: str
    chat_id: str
    message_id: str
    submitted_at: str
    original_url: str
    normalized_url: str
    title: str = ""
    source_platform: str = ""
    summary: str = ""
    key_points: list[str] | None = None
    tags: list[str] | None = None
    reading_time: str = ""
    process_status: str = "处理中"
    failure_reason: str = ""
    push_status: str = "未推送"
    pushed_at: str = ""
    bitable_record_id: str = ""
