import unittest
from unittest.mock import patch

from link_collector.fetcher import PageFetcher


class FetcherTest(unittest.TestCase):
    def test_rejects_loopback_url(self) -> None:
        with self.assertRaises(ValueError):
            PageFetcher._assert_public_url("http://127.0.0.1/private")

    def test_rejects_hostname_resolving_to_private_ip(self) -> None:
        with patch("socket.getaddrinfo", return_value=[(2, 1, 6, "", ("192.168.1.2", 80))]):
            with self.assertRaises(ValueError):
                PageFetcher._assert_public_url("http://internal.example/test")

    def test_accepts_public_ip_url(self) -> None:
        PageFetcher._assert_public_url("https://8.8.8.8/test")

    def test_opencli_fields_to_dict(self) -> None:
        raw = '[{"field":"title","value":"标题"},{"field":"content","value":"正文"}]'
        self.assertEqual(
            PageFetcher._opencli_fields_to_dict(raw),
            {"title": "标题", "content": "正文"},
        )

    def test_load_opencli_json_ignores_update_notice(self) -> None:
        raw = '[{"title":"标题","status":"success"}]\n\n  Update available: v1 -> v2'
        self.assertEqual(
            PageFetcher._load_opencli_json(raw),
            [{"title": "标题", "status": "success"}],
        )

    def test_detect_weixin_captcha(self) -> None:
        self.assertTrue(PageFetcher._looks_like_weixin_captcha("https://mp.weixin.qq.com/mp/wappoc_appmsgcaptcha"))

    def test_summarize_xiaohongshu_security_block(self) -> None:
        message = PageFetcher._summarize_opencli_error("code: SECURITY_BLOCK", "")
        self.assertIn("小红书触发风控", message)


if __name__ == "__main__":
    unittest.main()
