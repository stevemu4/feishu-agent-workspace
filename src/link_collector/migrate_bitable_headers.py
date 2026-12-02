from __future__ import annotations

import logging
import uuid

import lark_oapi as lark
from lark_oapi.api.bitable.v1 import (
    AppTableField,
    CreateAppTableFieldRequest,
    ListAppTableFieldRequest,
    UpdateAppTableFieldRequest,
)

from link_collector.bitable_client import FIELD_RENAMES, REQUIRED_FIELDS
from link_collector.config import load_settings

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s - %(message)s")
logger = logging.getLogger(__name__)


def main() -> None:
    settings = load_settings()
    if not settings.bitable_app_token or not settings.bitable_table_id:
        raise RuntimeError("缺少 BITABLE_APP_TOKEN 或 BITABLE_TABLE_ID，无法迁移多维表格字段")

    client = (
        lark.Client.builder()
        .app_id(settings.feishu_app_id)
        .app_secret(settings.feishu_app_secret)
        .build()
    )

    fields = _list_fields(client, settings.bitable_app_token, settings.bitable_table_id)
    fields_by_name = {field.field_name: field for field in fields if field.field_name}

    for old_name, new_name in FIELD_RENAMES.items():
        if new_name in fields_by_name:
            logger.info("多维表格字段已存在，跳过改名：%s", new_name)
            continue
        old_field = fields_by_name.get(old_name)
        if not old_field:
            logger.info("未找到旧字段，跳过改名：%s -> %s", old_name, new_name)
            continue
        _rename_field(client, settings.bitable_app_token, settings.bitable_table_id, old_field, new_name)
        logger.info("多维表格字段已改名：%s -> %s", old_name, new_name)

    fields = _list_fields(client, settings.bitable_app_token, settings.bitable_table_id)
    existing_names = {field.field_name for field in fields if field.field_name}
    for field_name in REQUIRED_FIELDS:
        if field_name in existing_names:
            continue
        _create_text_field(client, settings.bitable_app_token, settings.bitable_table_id, field_name)
        logger.info("多维表格字段已补齐：%s", field_name)

    logger.info("多维表格表头迁移完成")


def _list_fields(client: lark.Client, app_token: str, table_id: str) -> list[AppTableField]:
    fields: list[AppTableField] = []
    page_token = ""
    while True:
        builder = (
            ListAppTableFieldRequest.builder()
            .app_token(app_token)
            .table_id(table_id)
            .page_size(100)
        )
        if page_token:
            builder.page_token(page_token)
        response = client.bitable.v1.app_table_field.list(builder.build())
        _raise_if_failed(response, "读取多维表格字段")
        data = response.data
        fields.extend(data.items or [])
        if not data.has_more:
            break
        page_token = data.page_token or ""
    return fields


def _rename_field(client: lark.Client, app_token: str, table_id: str, field: AppTableField, new_name: str) -> None:
    request = (
        UpdateAppTableFieldRequest.builder()
        .app_token(app_token)
        .table_id(table_id)
        .field_id(field.field_id)
        .client_token(str(uuid.uuid4()))
        .request_body(
            AppTableField.builder()
            .field_name(new_name)
            .type(field.type or 1)
            .build()
        )
        .build()
    )
    response = client.bitable.v1.app_table_field.update(request)
    _raise_if_failed(response, f"修改多维表格字段 {field.field_name}")


def _create_text_field(client: lark.Client, app_token: str, table_id: str, field_name: str) -> None:
    request = (
        CreateAppTableFieldRequest.builder()
        .app_token(app_token)
        .table_id(table_id)
        .client_token(str(uuid.uuid4()))
        .request_body(AppTableField.builder().field_name(field_name).type(1).build())
        .build()
    )
    response = client.bitable.v1.app_table_field.create(request)
    _raise_if_failed(response, f"创建多维表格字段 {field_name}")


def _raise_if_failed(response: object, action: str) -> None:
    if response.success():
        return
    raise RuntimeError(
        f"{action}失败：code={response.code} msg={response.msg} request_id={response.get_request_id()}"
    )


if __name__ == "__main__":
    main()
