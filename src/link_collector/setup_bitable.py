from __future__ import annotations

from dataclasses import replace
from pathlib import Path
import sys

import lark_oapi as lark
from lark_oapi.api.bitable.v1 import CreateAppRequest, ReqApp

from link_collector.bitable_client import BitableClient
from link_collector.config import load_settings
from link_collector.logger import setup_logging


BITABLE_NAME = "链接整理员收藏库"


def main() -> None:
    settings = load_settings()
    setup_logging(settings.log_level)

    env_path = Path(".env")
    if not env_path.exists():
        print("未找到 .env，请先复制 .env.example 为 .env 并填写 FEISHU_APP_ID 和 FEISHU_APP_SECRET。")
        sys.exit(1)

    if settings.bitable_app_token and settings.bitable_table_id and "--force" not in sys.argv:
        print("检测到 .env 里已经有 BITABLE_APP_TOKEN 和 BITABLE_TABLE_ID。")
        print("如果要重新创建，请运行：PYTHONPATH=src python -m link_collector.setup_bitable --force")
        return

    client = (
        lark.Client.builder()
        .app_id(settings.feishu_app_id)
        .app_secret(settings.feishu_app_secret)
        .build()
    )

    request = (
        CreateAppRequest.builder()
        .request_body(
            ReqApp.builder()
            .name(BITABLE_NAME)
            .time_zone(settings.timezone)
            .build()
        )
        .build()
    )

    response = client.bitable.v1.app.create(request)
    if not response.success():
        print(f"创建多维表格失败：code={response.code} msg={response.msg} request_id={response.get_request_id()}")
        print("请确认飞书应用已开通多维表格读写权限，并已发布到企业内使用。")
        sys.exit(1)

    app = response.data.app
    app_token = app.app_token
    table_id = app.default_table_id
    if not app_token or not table_id:
        print("创建成功但没有拿到 app_token 或 table_id，请到飞书后台检查。")
        sys.exit(1)

    updated_settings = replace(
        settings,
        bitable_app_token=app_token,
        bitable_table_id=table_id,
    )
    BitableClient(updated_settings).ensure_fields()
    _update_env(env_path, "BITABLE_APP_TOKEN", app_token)
    _update_env(env_path, "BITABLE_TABLE_ID", table_id)

    print("多维表格已创建并写入 .env。")
    print(f"名称：{BITABLE_NAME}")
    print(f"BITABLE_APP_TOKEN={app_token}")
    print(f"BITABLE_TABLE_ID={table_id}")
    if app.url:
        print(f"打开地址：{app.url}")


def _update_env(env_path: Path, key: str, value: str) -> None:
    lines = env_path.read_text(encoding="utf-8").splitlines()
    updated = False
    for index, line in enumerate(lines):
        if line.startswith(f"{key}="):
            lines[index] = f"{key}={value}"
            updated = True
            break
    if not updated:
        lines.append(f"{key}={value}")
    env_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
