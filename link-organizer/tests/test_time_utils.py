import unittest

from link_collector.time_utils import format_feishu_time


class TimeUtilsTest(unittest.TestCase):
    def test_format_feishu_millisecond_time(self) -> None:
        self.assertEqual(
            format_feishu_time("1719820800000", "Asia/Shanghai"),
            "2024-07-01 16:00:00",
        )


if __name__ == "__main__":
    unittest.main()
