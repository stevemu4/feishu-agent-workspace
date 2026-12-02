from __future__ import annotations

import logging
import time
from collections.abc import Callable
from typing import TypeVar

T = TypeVar("T")


def retry_call(
    action: Callable[[], T],
    *,
    label: str,
    logger: logging.Logger,
    attempts: int = 3,
    base_delay: float = 1.0,
) -> T:
    last_error: Exception | None = None
    for attempt in range(1, attempts + 1):
        try:
            return action()
        except Exception as exc:
            last_error = exc
            if attempt >= attempts:
                break
            delay = base_delay * (2 ** (attempt - 1))
            logger.warning("%s失败，准备重试：第%s次，等待%.1f秒，原因=%s", label, attempt, delay, exc)
            time.sleep(delay)

    raise last_error or RuntimeError(f"{label}失败")
