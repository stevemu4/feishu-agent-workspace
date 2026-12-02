import unittest

from link_collector.models import LinkRecord
from link_collector.config import Settings
from link_collector.receipt import _build_push_card, _build_record_card


class ReceiptCardTest(unittest.TestCase):
    def test_record_card_contains_collection_link_as_last_line(self) -> None:
        record = LinkRecord(
            id=1,
            user_open_id="ou_123",
            user_name="牟伟",
            chat_type="p2p",
            chat_id="oc_123",
            message_id="om_123",
            submitted_at="2026-07-03 10:00:00",
            original_url="https://example.com/article",
            normalized_url="https://example.com/article",
            title="文章标题",
            summary="一句话摘要",
            process_status="成功",
            bitable_record_id="rec123",
        )

        card = _build_record_card(record, _settings())
        content = card["elements"][0]["text"]["content"]

        self.assertIn("**收藏库链接：** [点击打开](https://feishu.cn/base/app123?table=tbl123&record=rec123)", content)
        self.assertNotIn("原文档链接", content)
        self.assertLess(content.index("**入库状态：**"), content.index("**收藏库链接：**"))

    def test_push_card_contains_summary_and_links(self) -> None:
        record = LinkRecord(
            id=1,
            user_open_id="ou_123",
            user_name="牟伟",
            chat_type="p2p",
            chat_id="oc_123",
            message_id="om_123",
            submitted_at="2026-07-03 10:00:00",
            original_url="https://example.com/article",
            normalized_url="https://example.com/article",
            title="文章标题",
            source_platform="网页",
            summary="一句话摘要",
            key_points=["要点一", "要点二", "要点三"],
            tags=["AI", "知识管理"],
            reading_time="约 3 分钟",
            process_status="成功",
            bitable_record_id="rec123",
        )

        card = _build_push_card([record], _settings())
        content = card["elements"][0]["text"]["content"]

        self.assertIn("你有 **1 条**未推送收藏", content)
        self.assertIn("摘要：一句话摘要", content)
        self.assertIn("[打开原文](https://example.com/article)", content)
        self.assertIn("[收藏库](https://feishu.cn/base/app123?table=tbl123&record=rec123)", content)


def _settings() -> Settings:
    return Settings(
        feishu_app_id="app",
        feishu_app_secret="secret",
        bitable_app_token="app123",
        bitable_table_id="tbl123",
        bitable_base_url="https://feishu.cn/base",
        deepseek_api_key="",
        deepseek_base_url="https://api.deepseek.com",
        deepseek_model="deepseek-v4-flash",
        push_cron_hour=9,
        push_cron_minute=0,
        timezone="Asia/Shanghai",
        db_path="./data/state.db",
        log_level="INFO",
        bitable_auto_create_fields=True,
        max_workers=4,
    )


if __name__ == "__main__":
    unittest.main()
