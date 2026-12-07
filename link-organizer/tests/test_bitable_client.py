import unittest

from link_collector.bitable_client import BitableClient
from link_collector.models import LinkRecord


class BitableClientTest(unittest.TestCase):
    def test_fields_from_record_uses_readable_headers(self) -> None:
        record = LinkRecord(
            id=1,
            user_open_id="ou_123",
            user_name="牟伟",
            chat_type="p2p",
            chat_id="oc_123",
            message_id="om_123",
            submitted_at="2026-07-03 09:30:00",
            original_url="https://example.com/a",
            normalized_url="https://example.com/a",
            title="文章标题",
            source_platform="网页",
            summary="一句话摘要",
            key_points=["要点一", "要点二"],
            tags=["AI", "知识管理"],
            reading_time="约 3 分钟",
            process_status="成功",
        )

        fields = BitableClient._fields_from_record(record)

        self.assertEqual(fields["收藏人"], "牟伟")
        self.assertEqual(fields["收藏人 open_id"], "ou_123")
        self.assertEqual(fields["收藏时间"], "2026-07-03 09:30:00")
        self.assertEqual(fields["摘要"], "一句话摘要")
        self.assertEqual(fields["标签"], "AI，知识管理")
        self.assertEqual(fields["原文链接"], "https://example.com/a")
        self.assertEqual(fields["原始消息 ID"], "om_123")
        self.assertNotIn("提交人", fields)
        self.assertNotIn("一句话摘要", fields)


if __name__ == "__main__":
    unittest.main()
