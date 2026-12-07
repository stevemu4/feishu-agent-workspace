from __future__ import annotations

import json
import logging
import uuid
from typing import Any

import lark_oapi as lark
from lark_oapi.api.im.v1 import (
    CreateMessageRequest,
    CreateMessageRequestBody,
    ReplyMessageRequest,
    ReplyMessageRequestBody,
)

from link_collector.config import Settings
from link_collector.models import LinkRecord

logger = logging.getLogger(__name__)


class ReceiptSender:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.client = (
            lark.Client.builder()
            .app_id(settings.feishu_app_id)
            .app_secret(settings.feishu_app_secret)
            .build()
        )

    def reply_text(self, message_id: str, text: str) -> bool:
        return self._reply(message_id, "text", json.dumps({"text": text}, ensure_ascii=False))

    def reply_record_card(self, message_id: str, record: LinkRecord) -> bool:
        card = _build_record_card(record, self.settings)
        return self._reply(message_id, "interactive", json.dumps(card, ensure_ascii=False))

    def send_daily_card(self, open_id: str, records: list[LinkRecord]) -> bool:
        if not open_id:
            logger.error("每日推送失败：缺少 open_id。")
            return False
        card = _build_push_card(records, self.settings, title="链接收藏汇总")
        request = (
            CreateMessageRequest.builder()
            .receive_id_type("open_id")
            .request_body(
                CreateMessageRequestBody.builder()
                .receive_id(open_id)
                .msg_type("interactive")
                .content(json.dumps(card, ensure_ascii=False))
                .uuid(str(uuid.uuid4()))
                .build()
            )
            .build()
        )

        try:
            response: Any = self.client.im.v1.message.create(request)
        except Exception:
            logger.exception("每日私聊推送异常：open_id=%s", open_id)
            return False

        if not response.success():
            logger.error(
                "每日私聊推送失败：open_id=%s，code=%s，msg=%s，request_id=%s",
                open_id,
                response.code,
                response.msg,
                response.get_request_id(),
            )
            return False

        logger.info("每日私聊推送成功：open_id=%s，数量=%s", open_id, len(records))
        return True

    def reply_push_card(self, message_id: str, records: list[LinkRecord]) -> bool:
        card = _build_push_card(records, self.settings, title="链接收藏汇总")
        return self._reply(message_id, "interactive", json.dumps(card, ensure_ascii=False))

    def _reply(self, message_id: str, msg_type: str, content: str) -> bool:
        if not message_id:
            logger.error("发送回执失败：缺少 message_id。")
            return False

        request = (
            ReplyMessageRequest.builder()
            .message_id(message_id)
            .request_body(
                ReplyMessageRequestBody.builder()
                .msg_type(msg_type)
                .content(content)
                .uuid(str(uuid.uuid4()))
                .build()
            )
            .build()
        )

        try:
            response: Any = self.client.im.v1.message.reply(request)
        except Exception:
            logger.exception("发送回执异常：message_id=%s", message_id)
            return False

        if not response.success():
            logger.error(
                "发送回执失败：message_id=%s，code=%s，msg=%s，request_id=%s",
                message_id,
                response.code,
                response.msg,
                response.get_request_id(),
            )
            return False

        logger.info("已发送飞书回复：message_id=%s，类型=%s", message_id, msg_type)
        return True


def _build_record_card(record: LinkRecord, settings: Settings | None = None) -> dict:
    success = record.process_status == "成功"
    title = "已整理完成，并保存到你的链接收藏表。" if success else "我暂时没有成功读取正文，但已经帮你保存了原链接。"
    points = record.key_points or []
    tags = "、".join(record.tags or [])
    collection_url = _build_collection_url(record, settings)
    body_lines = [
        f"**标题：** {record.title or record.original_url}",
        f"**摘要：** {record.summary}",
    ]
    if points:
        body_lines.append("**要点：**")
        body_lines.extend([f"{index}. {point}" for index, point in enumerate(points, start=1)])
    if tags:
        body_lines.append(f"**标签：** {tags}")
    body_lines.append(f"**入库状态：** {record.process_status}")
    if collection_url:
        body_lines.append(f"**收藏库链接：** [点击打开]({collection_url})")

    return {
        "config": {"wide_screen_mode": True},
        "header": {
            "template": "green" if success else "yellow",
            "title": {"tag": "plain_text", "content": title},
        },
        "elements": [
            {"tag": "div", "text": {"tag": "lark_md", "content": "\n".join(body_lines)}},
            {
                "tag": "action",
                "actions": [
                    {
                        "tag": "button",
                        "text": {"tag": "plain_text", "content": "打开原文"},
                        "url": record.original_url,
                        "type": "primary",
                    }
                ],
            },
        ],
    }


def _build_push_card(records: list[LinkRecord], settings: Settings | None = None, title: str = "链接收藏汇总") -> dict:
    count = len(records)
    success_count = sum(1 for record in records if record.process_status == "成功")
    failed_count = count - success_count
    lines = [
        f"你有 **{count} 条**未推送收藏",
        f"成功整理 {success_count} 条，待读取/待整理 {failed_count} 条。",
    ]
    for index, record in enumerate(records[:10], start=1):
        tags = "、".join((record.tags or [])[:4])
        key_points = record.key_points or []
        meta_parts = [part for part in [record.source_platform, record.reading_time, record.process_status] if part]
        collection_url = _build_collection_url(record, settings)
        lines.append("")
        lines.append(f"**{index}. {record.title or record.original_url}**")
        if record.summary:
            lines.append(f"摘要：{record.summary}")
        if key_points:
            lines.append(f"要点：{'；'.join(key_points[:2])}")
        if tags:
            lines.append(f"标签：{tags}")
        if meta_parts:
            lines.append(f"信息：{' · '.join(meta_parts)}")
        link_parts = [f"[打开原文]({record.original_url})"]
        if collection_url:
            link_parts.append(f"[收藏库]({collection_url})")
        lines.append(" ｜ ".join(link_parts))
    if count > 10:
        lines.append("")
        lines.append(f"还有 {count - 10} 条已保存到你的链接收藏表。")

    return {
        "config": {"wide_screen_mode": True},
        "header": {
            "template": "blue",
            "title": {"tag": "plain_text", "content": title},
        },
        "elements": [{"tag": "div", "text": {"tag": "lark_md", "content": "\n".join(lines)}}],
    }


def _build_collection_url(record: LinkRecord, settings: Settings | None) -> str:
    if not settings or not settings.bitable_app_token or not settings.bitable_table_id or not record.bitable_record_id:
        return ""
    base_url = settings.bitable_base_url.rstrip("/")
    return f"{base_url}/{settings.bitable_app_token}?table={settings.bitable_table_id}&record={record.bitable_record_id}"
