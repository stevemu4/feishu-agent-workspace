from __future__ import annotations

import logging

from apscheduler.schedulers.background import BackgroundScheduler
from zoneinfo import ZoneInfo

from link_collector.config import Settings
from link_collector.employee import LinkCollectorEmployee

logger = logging.getLogger(__name__)


def start_scheduler(settings: Settings, employee: LinkCollectorEmployee) -> BackgroundScheduler:
    scheduler = BackgroundScheduler(timezone=ZoneInfo(settings.timezone))
    scheduler.add_job(
        employee.push_daily,
        trigger="cron",
        hour=settings.push_cron_hour,
        minute=settings.push_cron_minute,
        id="daily_link_push",
        replace_existing=True,
        max_instances=1,
        coalesce=True,
    )
    scheduler.start()
    logger.info("每日推送定时任务已启动：%02d:%02d", settings.push_cron_hour, settings.push_cron_minute)
    return scheduler
