import unittest

from link_collector.message_handler import build_incoming_link_message


class MessageHandlerTest(unittest.TestCase):
    def test_group_link_without_bot_mention_is_ignored(self) -> None:
        incoming = build_incoming_link_message(
            {
                "event": {
                    "message": {
                        "content": '{"text":"https://example.com"}',
                        "chat_type": "group",
                        "chat_id": "oc_123",
                        "message_id": "om_group",
                        "create_time": "1780000000000",
                    },
                    "sender": {"sender_id": {"open_id": "ou_123"}},
                }
            }
        )
        self.assertIsNone(incoming)

    def test_group_link_with_bot_mention_is_handled(self) -> None:
        incoming = build_incoming_link_message(
            {
                "event": {
                    "message": {
                        "content": '{"text":"@机器人 https://example.com"}',
                        "chat_type": "group",
                        "chat_id": "oc_123",
                        "message_id": "om_group_mention",
                        "create_time": "1780000000000",
                        "mentions": [{"name": "机器人"}],
                    },
                    "sender": {"sender_id": {"open_id": "ou_123"}},
                }
            }
        )
        self.assertIsNotNone(incoming)

    def test_private_push_request_without_url_is_handled(self) -> None:
        incoming = build_incoming_link_message(
            {
                "event": {
                    "message": {
                        "content": '{"text":"帮我推送未推送收藏"}',
                        "chat_type": "p2p",
                        "chat_id": "oc_123",
                        "message_id": "om_123",
                        "create_time": "1780000000000",
                    },
                    "sender": {"sender_id": {"open_id": "ou_123"}, "sender_name": "牟伟"},
                }
            }
        )

        self.assertIsNotNone(incoming)
        self.assertEqual(incoming.urls, [])
        self.assertTrue(incoming.is_push_request)

    def test_plain_message_without_url_or_push_request_is_ignored(self) -> None:
        incoming = build_incoming_link_message(
            {
                "event": {
                    "message": {
                        "content": '{"text":"早上好"}',
                        "chat_type": "p2p",
                        "chat_id": "oc_123",
                        "message_id": "om_123",
                        "create_time": "1780000000000",
                    },
                    "sender": {"sender_id": {"open_id": "ou_123"}, "sender_name": "牟伟"},
                }
            }
        )

        self.assertIsNone(incoming)

    def test_bot_sender_is_ignored(self) -> None:
        incoming = build_incoming_link_message(
            {
                "event": {
                    "message": {
                        "content": '{"text":"https://example.com"}',
                        "chat_type": "group",
                        "chat_id": "oc_123",
                        "message_id": "om_123",
                        "create_time": "1780000000000",
                    },
                    "sender": {
                        "sender_id": {"open_id": "ou_bot"},
                        "sender_name": "机器人",
                        "sender_type": "app",
                    },
                }
            }
        )

        self.assertIsNone(incoming)


if __name__ == "__main__":
    unittest.main()
