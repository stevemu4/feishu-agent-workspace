import unittest

from link_collector.models import FetchResult
from link_collector.organizer import ContentOrganizer


class OrganizerTest(unittest.TestCase):
    def test_fetch_failure_returns_structured_failure(self) -> None:
        organizer = ContentOrganizer("", "https://api.deepseek.com", "test-model")
        result = organizer.organize(
            FetchResult(
                url="https://example.com",
                title="https://example.com",
                text="",
                source_platform="网页",
                status="抓取失败",
                failure_reason="无法访问",
            )
        )

        self.assertEqual(result.status, "抓取失败")
        self.assertEqual(result.summary, "暂时无法读取正文，已保存链接。")
        self.assertEqual(result.tags, ["待整理"])


if __name__ == "__main__":
    unittest.main()
