from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import logging

from link_collector.bitable_client import BitableClient
from link_collector.config import Settings
from link_collector.fetcher import PageFetcher
from link_collector.message_handler import IncomingLinkMessage, build_incoming_link_message, build_receipt_text
from link_collector.models import OrganizedContent
from link_collector.organizer import ContentOrganizer
from link_collector.receipt import ReceiptSender
from link_collector.storage import StateStore
from link_collector.time_utils import now_iso

logger = logging.getLogger(__name__)


class LinkCollectorEmployee:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.store = StateStore(settings.db_path, settings.timezone)
        self.organizer = ContentOrganizer(
            settings.deepseek_api_key,
            settings.deepseek_base_url,
            settings.deepseek_model,
            thinking=settings.deepseek_thinking,
            timeout_seconds=settings.deepseek_timeout_seconds,
            max_content_chars=settings.max_content_chars,
        )
        self.fetcher = PageFetcher(max_fetch_bytes=settings.max_fetch_bytes)
        self.bitable = BitableClient(settings)
        self.sender = ReceiptSender(settings)
        self.executor = ThreadPoolExecutor(max_workers=settings.max_workers)

    def prepare(self) -> None:
        try:
            self.bitable.ensure_fields()
        except Exception:
            logger.exception("多维表格字段检查失败。请确认应用权限、app_token 和 table_id。")
        pending = self.store.list_pending_records()
        for record in pending:
            logger.warning("恢复上次未完成的链接任务：id=%s url=%s", record.id, record.normalized_url)
            self.executor.submit(self._process_one_link, record.id, record.normalized_url)

    def handle_feishu_event(self, event: object) -> None:
        incoming = build_incoming_link_message(event)
        if incoming is None:
            logger.info("收到消息但未提取到需要处理的链接。")
            return

        if not self.store.mark_event_seen(incoming.message_id):
            return

        if incoming.is_push_request and not incoming.urls:
            self.executor.submit(self._push_unpushed_for_request, incoming)
            return

        self.sender.reply_text(incoming.message_id, build_receipt_text(len(incoming.urls)))
        self.executor.submit(self._process_message_links, incoming)

    def push_daily(self) -> None:
        grouped = self.store.list_unpushed_grouped()
        if not grouped:
            logger.info("今天没有新的收藏内容，不发送每日推送。")
            return

        for open_id, records in grouped.items():
            try:
                success = self.sender.send_daily_card(open_id, records)
                if not success:
                    logger.error("用户每日推送失败，不更新推送状态：open_id=%s", open_id)
                    continue

                pushed_at = now_iso(self.settings.timezone)
                self.store.mark_pushed([record.id for record in records], pushed_at)
                try:
                    self.bitable.mark_records_pushed(records, pushed_at)
                except Exception:
                    logger.exception("每日推送已发出，但回写多维表格推送状态失败：open_id=%s", open_id)
            except Exception:
                logger.exception("处理用户每日推送异常：open_id=%s", open_id)

    def _push_unpushed_for_request(self, incoming: IncomingLinkMessage) -> None:
        records = self.store.list_unpushed_for_user(incoming.sender_open_id)
        if not records:
            self.sender.reply_text(incoming.message_id, "你目前没有未推送的收藏内容。")
            return

        chat_type = incoming.chat_type.lower()
        is_group = chat_type not in {"p2p", "private"}
        if is_group:
            self.sender.reply_text(incoming.message_id, f"我会把 {len(records)} 条未推送收藏私聊发给你。")
            success = self.sender.send_daily_card(incoming.sender_open_id, records)
        else:
            success = self.sender.reply_push_card(incoming.message_id, records)

        if not success:
            logger.error("手动推送失败，不更新推送状态：open_id=%s", incoming.sender_open_id)
            return

        pushed_at = now_iso(self.settings.timezone)
        self.store.mark_pushed([record.id for record in records], pushed_at)
        try:
            self.bitable.mark_records_pushed(records, pushed_at)
        except Exception:
            logger.exception("手动推送已发出，但回写多维表格推送状态失败：open_id=%s", incoming.sender_open_id)

    def _process_message_links(self, incoming: IncomingLinkMessage) -> None:
        for original_url, normalized_url in zip(incoming.urls, incoming.normalized_urls):
            record = None
            try:
                record, created = self.store.create_pending_record(incoming, original_url, normalized_url)
                if not created:
                    if record and record.process_status == "抓取失败":
                        self.sender.reply_text(incoming.message_id, "这条链接之前抓取失败，我会重新整理一次。")
                        self._process_one_link(record.id, normalized_url, reply_message_id=incoming.message_id)
                        continue
                    self.sender.reply_text(incoming.message_id, "这条链接你之前已经收藏过了，我不会重复入库。")
                    continue
                if record is None:
                    logger.error("创建本地记录失败：url=%s", original_url)
                    continue

                self._process_one_link(record.id, normalized_url)
            except Exception as exc:
                logger.exception("单条链接处理异常，已继续处理同消息中的其他链接：url=%s", original_url)
                if record is not None:
                    failed = OrganizedContent(
                        title=record.title or record.original_url,
                        source_platform=record.source_platform or "网页",
                        summary="处理过程发生异常，已保留链接，可稍后重试。",
                        key_points=[],
                        tags=["待整理"],
                        reading_time="未知",
                        status="抓取失败",
                        failure_reason=str(exc)[:500],
                    )
                    self.store.update_processed(record.id, failed)
                    self.sender.reply_text(incoming.message_id, "这条链接处理失败了，链接已保留；你可以稍后重新发送。")

    def _process_one_link(self, record_id: int, normalized_url: str, reply_message_id: str | None = None) -> None:
        record = self.store.get_record(record_id)
        if record is None:
            logger.error("找不到待处理记录：id=%s", record_id)
            return

        fetch_result = self.fetcher.fetch(normalized_url)
        organized = self.organizer.organize(fetch_result)
        record = self.store.update_processed(record_id, organized)

        try:
            bitable_record_id = self.bitable.save_record(record)
            self.store.mark_bitable_result(record.id, bitable_record_id, "成功")
            if bitable_record_id:
                record = self.store.get_record(record.id) or record
        except Exception as exc:
            logger.exception("写入多维表格失败，本地记录已保留：local_id=%s", record.id)
            self.store.mark_bitable_result(record.id, "", "失败", str(exc))

        self.sender.reply_record_card(reply_message_id or record.message_id, record)
