from link_collector.config import load_settings
from link_collector.employee import LinkCollectorEmployee
from link_collector.logger import setup_logging


def main() -> None:
    settings = load_settings()
    setup_logging(settings.log_level)
    employee = LinkCollectorEmployee(settings)
    employee.push_daily()


if __name__ == "__main__":
    main()
