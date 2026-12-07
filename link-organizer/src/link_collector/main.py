from link_collector.config import load_settings
from link_collector.employee import LinkCollectorEmployee
from link_collector.feishu_client import run_ws_client
from link_collector.logger import setup_logging
from link_collector.scheduler import start_scheduler


def main() -> None:
    settings = load_settings()
    setup_logging(settings.log_level)
    employee = LinkCollectorEmployee(settings)
    employee.prepare()
    start_scheduler(settings, employee)
    run_ws_client(settings, employee)


if __name__ == "__main__":
    main()
