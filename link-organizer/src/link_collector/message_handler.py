from __future__ import annotations

from dataclasses import dataclass
import logging
from typing import Any

from link_collector.url_utils import extract_urls_from_message_content, normalize_url

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class IncomingLinkMessage:
    sender_open_id: str
    sender_name: str
    chat_type: str
    chat_id: str
    message_id: str
    create_time: str
    raw_content: str
    urls: list[str]
    normalized_urls: list[str]
    is_push_request: bool = False


def build_incoming_link_message(event: Any) -> IncomingLinkMessage | None:
    message = _get_path(event, "event.message") or _get_attr(event, "message")
    sender = _get_path(event, "event.sender") or _get_attr(event, "sender")

    if _is_bot_sender(sender):
        logger.info("检测到机器人或应用消息，跳过处理。message_id=%s", _get_attr(message, "message_id", ""))
        return None

    raw_content = str(_get_attr(message, "content", "") or "")
    urls = extract_urls_from_message_content(raw_content)
    is_push_request = _is_push_request(raw_content)

    if not _should_process_message(message):
        logger.info("群聊消息未检测到 @机器人，跳过处理。message_id=%s", _get_attr(message, "message_id", ""))
        return None

    if not urls and not is_push_request:
        return None

    normalized_urls = [normalize_url(url) for url in urls]

    sender_id = _get_attr(sender, "sender_id")
    sender_open_id = _get_attr(sender_id, "open_id", "") or _get_attr(sender, "open_id", "")

    incoming = IncomingLinkMessage(
        sender_open_id=str(sender_open_id or ""),
        sender_name=str(_get_attr(sender, "sender_name", "") or ""),
        chat_type=str(_get_attr(message, "chat_type", "") or ""),
        chat_id=str(_get_attr(message, "chat_id", "") or ""),
        message_id=str(_get_attr(message, "message_id", "") or ""),
        create_time=str(_get_attr(message, "create_time", "") or ""),
        raw_content=raw_content,
        urls=urls,
        normalized_urls=normalized_urls,
        is_push_request=is_push_request,
    )

    logger.info(
        "收到消息：提交人=%s，姓名=%s，会话类型=%s，会话ID=%s，消息ID=%s，链接数=%s，是否推送请求=%s，链接=%s",
        incoming.sender_open_id,
        incoming.sender_name or "未知",
        incoming.chat_type,
        incoming.chat_id,
        incoming.message_id,
        len(incoming.urls),
        incoming.is_push_request,
        incoming.urls,
    )
    return incoming


def build_receipt_text(link_count: int) -> str:
    if link_count <= 1:
        return "已收到，我正在阅读并整理这个链接。"
    return f"已收到 {link_count} 个链接，我会逐个阅读并整理。"


def _is_push_request(raw_content: str) -> bool:
    text = raw_content.lower()
    keywords = ["推送", "汇总", "日报", "未推送", "发我", "发一下", "总结一下", "收藏汇总"]
    return any(keyword in text for keyword in keywords)


def _is_bot_sender(sender: Any) -> bool:
    sender_type = str(_get_attr(sender, "sender_type", "") or "").lower()
    return sender_type in {"app", "bot"}


def _should_process_message(message: Any) -> bool:
    chat_type = str(_get_attr(message, "chat_type", "") or "").lower()
    if chat_type in {"p2p", "private"}:
        return True

    mentions = _get_attr(message, "mentions", None)
    return bool(mentions)


def _get_path(obj: Any, path: str) -> Any:
    current = obj
    for part in path.split("."):
        current = _get_attr(current, part)
        if current is None:
            return None
    return current


def _get_attr(obj: Any, name: str, default: Any = None) -> Any:
    if obj is None:
        return default
    if isinstance(obj, dict):
        return obj.get(name, default)
    return getattr(obj, name, default)
