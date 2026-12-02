from dataclasses import dataclass
import os

from dotenv import load_dotenv


@dataclass(frozen=True)
class Settings:
    feishu_app_id: str
    feishu_app_secret: str
    bitable_app_token: str
    bitable_table_id: str
    bitable_base_url: str
    deepseek_api_key: str
    deepseek_base_url: str
    deepseek_model: str
    push_cron_hour: int
    push_cron_minute: int
    timezone: str
    db_path: str
    log_level: str
    bitable_auto_create_fields: bool
    max_workers: int
    deepseek_thinking: str = "disabled"
    deepseek_timeout_seconds: int = 90
    max_content_chars: int = 32000
    max_fetch_bytes: int = 8 * 1024 * 1024


def _get_int(name: str, default: int) -> int:
    raw_value = os.getenv(name, str(default)).strip()
    try:
        return int(raw_value)
    except ValueError as exc:
        raise ValueError(f"环境变量 {name} 必须是整数，当前值：{raw_value}") from exc


def _get_bool(name: str, default: bool) -> bool:
    raw_value = os.getenv(name, str(default)).strip().lower()
    return raw_value in {"1", "true", "yes", "y", "on"}


def load_settings() -> Settings:
    load_dotenv()

    feishu_app_id = os.getenv("FEISHU_APP_ID", "").strip()
    feishu_app_secret = os.getenv("FEISHU_APP_SECRET", "").strip()

    missing = [
        name
        for name, value in {
            "FEISHU_APP_ID": feishu_app_id,
            "FEISHU_APP_SECRET": feishu_app_secret,
        }.items()
        if not value
    ]
    if missing:
        joined = "、".join(missing)
        raise RuntimeError(f"缺少必要环境变量：{joined}")

    thinking = os.getenv("DEEPSEEK_THINKING", "disabled").strip().lower()
    if thinking not in {"enabled", "disabled"}:
        raise ValueError("环境变量 DEEPSEEK_THINKING 只能是 enabled 或 disabled")

    return Settings(
        feishu_app_id=feishu_app_id,
        feishu_app_secret=feishu_app_secret,
        bitable_app_token=os.getenv("BITABLE_APP_TOKEN", "").strip(),
        bitable_table_id=os.getenv("BITABLE_TABLE_ID", "").strip(),
        bitable_base_url=os.getenv("BITABLE_BASE_URL", "https://feishu.cn/base").strip(),
        deepseek_api_key=os.getenv("DEEPSEEK_API_KEY", "").strip(),
        deepseek_base_url=os.getenv("DEEPSEEK_BASE_URL", "https://api.deepseek.com").strip(),
        deepseek_model=os.getenv("DEEPSEEK_MODEL", "deepseek-v4-flash").strip(),
        push_cron_hour=_get_int("PUSH_CRON_HOUR", 9),
        push_cron_minute=_get_int("PUSH_CRON_MINUTE", 0),
        timezone=os.getenv("TIMEZONE", "Asia/Shanghai").strip(),
        db_path=os.getenv("DB_PATH", "./data/state.db").strip(),
        log_level=os.getenv("LOG_LEVEL", "INFO").strip().upper(),
        bitable_auto_create_fields=_get_bool("BITABLE_AUTO_CREATE_FIELDS", True),
        max_workers=_get_int("MAX_WORKERS", 4),
        deepseek_thinking=thinking,
        deepseek_timeout_seconds=_get_int("DEEPSEEK_TIMEOUT_SECONDS", 90),
        max_content_chars=_get_int("MAX_CONTENT_CHARS", 32000),
        max_fetch_bytes=_get_int("MAX_FETCH_BYTES", 8 * 1024 * 1024),
    )
