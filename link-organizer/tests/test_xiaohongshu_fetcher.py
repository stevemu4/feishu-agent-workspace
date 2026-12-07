import unittest

from link_collector.fetcher import PageFetcher


class XiaoHongShuFetcherTest(unittest.TestCase):
    def test_detects_short_link_as_xiaohongshu(self) -> None:
        self.assertEqual(PageFetcher.detect_platform("http://xhslink.com/o/abc"), "小红书")


if __name__ == "__main__":
    unittest.main()
