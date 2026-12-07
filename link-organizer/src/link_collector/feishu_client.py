from __future__ import annotations

import logging

import lark_oapi as lark

from link_collector.config import Settings
from link_collector.employee import LinkCollectorEmployee

logger = logging.getLogger(__name__)


def run_ws_client(settings: Settings, employee: LinkCollectorEmployee) -> None:
    def on_message_receive(event: object) -> None:
        try:
            employee.handle_feishu_event(event)
        except Exception:
            logger.exception("处理飞书消息事件异常。")

    event_handler = (
        lark.EventDispatcherHandler.builder("", "")
        .register_p2_im_message_receive_v1(on_message_receive)
        .build()
    )

    client = lark.ws.Client(
        settings.feishu_app_id,
        settings.feishu_app_secret,
        event_handler=event_handler,
        log_level=_to_lark_log_level(settings.log_level),
    )

    logger.info("链接整理员已启动，正在通过飞书长连接监听消息。")
    client.start()


def _to_lark_log_level(log_level: str) -> lark.LogLevel:
    normalized = log_level.upper()
    if normalized == "DEBUG":
        return lark.LogLevel.DEBUG
    if normalized in {"ERROR", "CRITICAL"}:
        return lark.LogLevel.ERROR
    # SDK 的 INFO 日志会输出包含临时 access_key/ticket 的 WebSocket URL。
    # 业务日志仍按 LOG_LEVEL 输出，SDK 自身最低使用 WARNING。
    return lark.LogLevel.WARNING
