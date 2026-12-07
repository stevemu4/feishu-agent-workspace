from __future__ import annotations

import logging
import uuid

import lark_oapi as lark
from lark_oapi.api.bitable.v1 import (
    AppTableField,
    AppTableRecord,
    CreateAppTableFieldRequest,
    CreateAppTableRecordRequest,
    ListAppTableFieldRequest,
    UpdateAppTableRecordRequest,
)

from link_collector.config import Settings
from link_collector.models import LinkRecord
from link_collector.retry import retry_call

logger = logging.getLogger(__name__)

DISPLAY_FIELDS = [
    "收藏人",
    "收藏时间",
    "来源平台",
    "标题",
    "摘要",
    "关键要点",
    "标签",
    "阅读时长",
    "原文链接",
    "处理状态",
    "推送状态",
    "推送时间",
    "失败原因",
]

TECHNICAL_FIELDS = [
    "收藏人 open_id",
    "来源会话类型",
    "来源会话 ID",
    "原始消息 ID",
    "规范化链接",
]

REQUIRED_FIELDS = DISPLAY_FIELDS + TECHNICAL_FIELDS

FIELD_RENAMES = {
    "提交人": "收藏人",
    "提交时间": "收藏时间",
    "原始链接": "原文链接",
    "一句话摘要": "摘要",
    "分类标签": "标签",
}


class BitableClient:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.enabled = bool(settings.bitable_app_token and settings.bitable_table_id)
        self.client = (
            lark.Client.builder()
            .app_id(settings.feishu_app_id)
            .app_secret(settings.feishu_app_secret)
            .build()
        )

    def ensure_fields(self) -> None:
        if not self.enabled or not self.settings.bitable_auto_create_fields:
            return

        existing = self._list_field_names()
        missing = [field for field in REQUIRED_FIELDS if field not in existing]
        for field_name in missing:
            logger.info("多维表格缺少字段，准备自动创建文本字段：%s", field_name)
            self._create_text_field(field_name)

    def create_record(self, record: LinkRecord) -> str:
        if not self.enabled:
            logger.warning("未配置多维表格 app_token/table_id，跳过飞书入库。")
            return ""

        request = (
            CreateAppTableRecordRequest.builder()
            .app_token(self.settings.bitable_app_token)
            .table_id(self.settings.bitable_table_id)
            .client_token(str(uuid.uuid4()))
            .request_body(AppTableRecord.builder().fields(self._fields_from_record(record)).build())
            .build()
        )
        response = retry_call(
            lambda: self.client.bitable.v1.app_table_record.create(request),
            label="写入多维表格",
            logger=logger,
        )
        self._raise_if_failed(response, "写入多维表格")
        created = response.data.record if response.data else None
        record_id = getattr(created, "record_id", "") or ""
        logger.info("多维表格写入成功：local_id=%s，record_id=%s", record.id, record_id)
        return record_id

    def save_record(self, record: LinkRecord) -> str:
        if record.bitable_record_id:
            self.update_record(record)
            return record.bitable_record_id
        return self.create_record(record)

    def update_record(self, record: LinkRecord) -> None:
        if not self.enabled:
            return
        if not record.bitable_record_id:
            raise RuntimeError("缺少多维表格 record_id，无法更新记录")

        request = (
            UpdateAppTableRecordRequest.builder()
            .app_token(self.settings.bitable_app_token)
            .table_id(self.settings.bitable_table_id)
            .record_id(record.bitable_record_id)
            .request_body(AppTableRecord.builder().fields(self._fields_from_record(record)).build())
            .build()
        )
        response = retry_call(
            lambda: self.client.bitable.v1.app_table_record.update(request),
            label="更新多维表格记录",
            logger=logger,
        )
        self._raise_if_failed(response, "更新多维表格记录")
        logger.info("多维表格记录更新成功：local_id=%s，record_id=%s", record.id, record.bitable_record_id)

    def mark_records_pushed(self, records: list[LinkRecord], pushed_at: str) -> None:
        if not self.enabled:
            return
        for record in records:
            if not record.bitable_record_id:
                continue
            self.update_push_status(record.bitable_record_id, "已推送", pushed_at)

    def update_push_status(self, bitable_record_id: str, push_status: str, pushed_at: str) -> None:
        request = (
            UpdateAppTableRecordRequest.builder()
            .app_token(self.settings.bitable_app_token)
            .table_id(self.settings.bitable_table_id)
            .record_id(bitable_record_id)
            .request_body(
                AppTableRecord.builder()
                .fields({"推送状态": push_status, "推送时间": pushed_at})
                .build()
            )
            .build()
        )
        response = retry_call(
            lambda: self.client.bitable.v1.app_table_record.update(request),
            label="回写多维表格推送状态",
            logger=logger,
        )
        self._raise_if_failed(response, "回写多维表格推送状态")

    def _list_field_names(self) -> set[str]:
        names: set[str] = set()
        page_token = ""
        while True:
            builder = (
                ListAppTableFieldRequest.builder()
                .app_token(self.settings.bitable_app_token)
                .table_id(self.settings.bitable_table_id)
                .page_size(100)
            )
            if page_token:
                builder.page_token(page_token)
            response = self.client.bitable.v1.app_table_field.list(builder.build())
            self._raise_if_failed(response, "读取多维表格字段")
            data = response.data
            for item in data.items or []:
                if item.field_name:
                    names.add(item.field_name)
            if not data.has_more:
                break
            page_token = data.page_token or ""
        return names

    def _create_text_field(self, field_name: str) -> None:
        request = (
            CreateAppTableFieldRequest.builder()
            .app_token(self.settings.bitable_app_token)
            .table_id(self.settings.bitable_table_id)
            .client_token(str(uuid.uuid4()))
            .request_body(AppTableField.builder().field_name(field_name).type(1).build())
            .build()
        )
        response = self.client.bitable.v1.app_table_field.create(request)
        self._raise_if_failed(response, f"创建多维表格字段 {field_name}")

    @staticmethod
    def _fields_from_record(record: LinkRecord) -> dict:
        tags = record.tags or []
        key_points = record.key_points or []
        submitter = record.user_name or record.user_open_id
        return {
            "收藏人": submitter,
            "收藏时间": record.submitted_at,
            "来源平台": record.source_platform,
            "标题": record.title,
            "摘要": record.summary,
            "关键要点": "\n".join(key_points),
            "标签": "，".join(tags),
            "阅读时长": record.reading_time,
            "原文链接": record.original_url,
            "处理状态": record.process_status,
            "推送状态": record.push_status,
            "推送时间": record.pushed_at,
            "失败原因": record.failure_reason,
            "收藏人 open_id": record.user_open_id,
            "来源会话类型": record.chat_type,
            "来源会话 ID": record.chat_id,
            "原始消息 ID": record.message_id,
            "规范化链接": record.normalized_url,
        }

    @staticmethod
    def _raise_if_failed(response: object, action: str) -> None:
        if response.success():
            return
        raise RuntimeError(
            f"{action}失败：code={response.code} msg={response.msg} request_id={response.get_request_id()}"
        )
