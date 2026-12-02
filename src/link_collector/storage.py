from __future__ import annotations

import json
import logging
import sqlite3
from pathlib import Path
from typing import Any

from link_collector.message_handler import IncomingLinkMessage
from link_collector.models import LinkRecord, OrganizedContent
from link_collector.time_utils import format_feishu_time, now_iso

logger = logging.getLogger(__name__)


class StateStore:
    def __init__(self, db_path: str, timezone: str) -> None:
        self.db_path = db_path
        self.timezone = timezone
        Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self.init_db()

    def init_db(self) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS events (
                    message_id TEXT PRIMARY KEY,
                    seen_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS link_records (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_open_id TEXT NOT NULL,
                    user_name TEXT NOT NULL,
                    chat_type TEXT NOT NULL,
                    chat_id TEXT NOT NULL,
                    message_id TEXT NOT NULL,
                    submitted_at TEXT NOT NULL,
                    original_url TEXT NOT NULL,
                    normalized_url TEXT NOT NULL,
                    title TEXT DEFAULT '',
                    source_platform TEXT DEFAULT '',
                    summary TEXT DEFAULT '',
                    key_points_json TEXT DEFAULT '[]',
                    tags_json TEXT DEFAULT '[]',
                    reading_time TEXT DEFAULT '',
                    process_status TEXT DEFAULT '处理中',
                    failure_reason TEXT DEFAULT '',
                    push_status TEXT DEFAULT '未推送',
                    pushed_at TEXT DEFAULT '',
                    bitable_record_id TEXT DEFAULT '',
                    bitable_write_status TEXT DEFAULT '',
                    bitable_error TEXT DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    UNIQUE(user_open_id, normalized_url)
                )
                """
            )
            conn.commit()

    def mark_event_seen(self, message_id: str) -> bool:
        if not message_id:
            return True
        try:
            with self._connect() as conn:
                conn.execute(
                    "INSERT INTO events (message_id, seen_at) VALUES (?, ?)",
                    (message_id, now_iso(self.timezone)),
                )
                conn.commit()
            return True
        except sqlite3.IntegrityError:
            logger.info("检测到飞书重复投递事件，跳过：message_id=%s", message_id)
            return False

    def create_pending_record(
        self,
        incoming: IncomingLinkMessage,
        original_url: str,
        normalized_url: str,
    ) -> tuple[LinkRecord | None, bool]:
        current_time = now_iso(self.timezone)
        submitted_at = format_feishu_time(incoming.create_time, self.timezone)
        try:
            with self._connect() as conn:
                cursor = conn.execute(
                    """
                    INSERT INTO link_records (
                        user_open_id, user_name, chat_type, chat_id, message_id,
                        submitted_at, original_url, normalized_url, created_at, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        incoming.sender_open_id,
                        incoming.sender_name or incoming.sender_open_id,
                        incoming.chat_type,
                        incoming.chat_id,
                        incoming.message_id,
                        submitted_at,
                        original_url,
                        normalized_url,
                        current_time,
                        current_time,
                    ),
                )
                conn.commit()
                record_id = int(cursor.lastrowid)
            return self.get_record(record_id), True
        except sqlite3.IntegrityError:
            logger.info("检测到用户重复提交链接：user=%s url=%s", incoming.sender_open_id, normalized_url)
            return self.get_record_by_user_url(incoming.sender_open_id, normalized_url), False

    def update_processed(self, record_id: int, content: OrganizedContent) -> LinkRecord:
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE link_records
                SET title = ?, source_platform = ?, summary = ?, key_points_json = ?,
                    tags_json = ?, reading_time = ?, process_status = ?, failure_reason = ?,
                    updated_at = ?
                WHERE id = ?
                """,
                (
                    content.title,
                    content.source_platform,
                    content.summary,
                    json.dumps(content.key_points, ensure_ascii=False),
                    json.dumps(content.tags, ensure_ascii=False),
                    content.reading_time,
                    content.status,
                    content.failure_reason,
                    now_iso(self.timezone),
                    record_id,
                ),
            )
            conn.commit()
        record = self.get_record(record_id)
        if record is None:
            raise RuntimeError(f"记录不存在：id={record_id}")
        return record

    def mark_bitable_result(self, record_id: int, bitable_record_id: str, status: str, error: str = "") -> None:
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE link_records
                SET bitable_record_id = ?, bitable_write_status = ?, bitable_error = ?, updated_at = ?
                WHERE id = ?
                """,
                (bitable_record_id, status, error, now_iso(self.timezone), record_id),
            )
            conn.commit()

    def list_unpushed_grouped(self) -> dict[str, list[LinkRecord]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT * FROM link_records
                WHERE push_status = '未推送'
                  AND process_status IN ('成功', '抓取失败')
                ORDER BY user_open_id, submitted_at ASC, id ASC
                """
            ).fetchall()

        grouped: dict[str, list[LinkRecord]] = {}
        for row in rows:
            record = self._row_to_record(row)
            grouped.setdefault(record.user_open_id, []).append(record)
        return grouped

    def list_pending_records(self) -> list[LinkRecord]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM link_records WHERE process_status = '处理中' ORDER BY id ASC"
            ).fetchall()
        return [self._row_to_record(row) for row in rows]

    def list_unpushed_for_user(self, user_open_id: str) -> list[LinkRecord]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT * FROM link_records
                WHERE user_open_id = ?
                  AND push_status = '未推送'
                  AND process_status IN ('成功', '抓取失败')
                ORDER BY submitted_at ASC, id ASC
                """,
                (user_open_id,),
            ).fetchall()
        return [self._row_to_record(row) for row in rows]

    def mark_pushed(self, record_ids: list[int], pushed_at: str) -> None:
        if not record_ids:
            return
        placeholders = ",".join("?" for _ in record_ids)
        with self._connect() as conn:
            conn.execute(
                f"""
                UPDATE link_records
                SET push_status = '已推送', pushed_at = ?, updated_at = ?
                WHERE id IN ({placeholders})
                """,
                [pushed_at, now_iso(self.timezone), *record_ids],
            )
            conn.commit()

    def get_record(self, record_id: int) -> LinkRecord | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM link_records WHERE id = ?", (record_id,)).fetchone()
        return self._row_to_record(row) if row else None

    def get_record_by_user_url(self, user_open_id: str, normalized_url: str) -> LinkRecord | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM link_records WHERE user_open_id = ? AND normalized_url = ?",
                (user_open_id, normalized_url),
            ).fetchone()
        return self._row_to_record(row) if row else None

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=30)
        conn.row_factory = sqlite3.Row
        return conn

    @staticmethod
    def _row_to_record(row: sqlite3.Row) -> LinkRecord:
        def load_list(value: Any) -> list[str]:
            try:
                loaded = json.loads(value or "[]")
            except json.JSONDecodeError:
                return []
            return loaded if isinstance(loaded, list) else []

        return LinkRecord(
            id=int(row["id"]),
            user_open_id=row["user_open_id"],
            user_name=row["user_name"],
            chat_type=row["chat_type"],
            chat_id=row["chat_id"],
            message_id=row["message_id"],
            submitted_at=row["submitted_at"],
            original_url=row["original_url"],
            normalized_url=row["normalized_url"],
            title=row["title"],
            source_platform=row["source_platform"],
            summary=row["summary"],
            key_points=load_list(row["key_points_json"]),
            tags=load_list(row["tags_json"]),
            reading_time=row["reading_time"],
            process_status=row["process_status"],
            failure_reason=row["failure_reason"],
            push_status=row["push_status"],
            pushed_at=row["pushed_at"],
            bitable_record_id=row["bitable_record_id"],
        )
