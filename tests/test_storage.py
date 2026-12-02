import tempfile
import unittest
from pathlib import Path

from link_collector.message_handler import IncomingLinkMessage
from link_collector.storage import StateStore


class StorageTest(unittest.TestCase):
    def test_pending_records_can_be_recovered(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            store = StateStore(str(Path(temp_dir) / "state.db"), "Asia/Shanghai")
            incoming = IncomingLinkMessage(
                sender_open_id="ou_123",
                sender_name="测试用户",
                chat_type="p2p",
                chat_id="oc_123",
                message_id="om_123",
                create_time="1780000000000",
                raw_content='{"text":"https://example.com"}',
                urls=["https://example.com"],
                normalized_urls=["https://example.com/"],
            )
            record, created = store.create_pending_record(
                incoming,
                "https://example.com",
                "https://example.com/",
            )

            self.assertTrue(created)
            self.assertIsNotNone(record)
            self.assertEqual([item.id for item in store.list_pending_records()], [record.id])


if __name__ == "__main__":
    unittest.main()
