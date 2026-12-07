import unittest

from link_collector.url_utils import extract_urls_from_message_content, normalize_url


class UrlUtilsTest(unittest.TestCase):
    def test_extract_urls_from_plain_text(self) -> None:
        text = "收藏 https://example.com/a?utm_source=x 和 https://open.feishu.cn/doc。"
        self.assertEqual(
            extract_urls_from_message_content(text),
            [
                "https://example.com/a?utm_source=x",
                "https://open.feishu.cn/doc",
            ],
        )

    def test_extract_urls_from_json_content(self) -> None:
        raw = '{"text":"看这个 https://example.com/a","content":[[{"text":"https://b.com/x"}]]}'
        self.assertEqual(
            extract_urls_from_message_content(raw),
            [
                "https://example.com/a",
                "https://b.com/x",
            ],
        )

    def test_normalize_url_removes_tracking_params(self) -> None:
        self.assertEqual(
            normalize_url("HTTPS://Example.com/a/?utm_source=x&keep=1&fbclid=abc#top"),
            "https://example.com/a?keep=1",
        )


if __name__ == "__main__":
    unittest.main()
