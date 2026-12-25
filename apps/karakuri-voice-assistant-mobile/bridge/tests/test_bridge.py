from __future__ import annotations

import asyncio
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from hermes_mobile_bridge.config import BridgeConfig
from hermes_mobile_bridge.hermes_subscriber import BotChatEventFilter, SubscribedSession
from hermes_mobile_bridge.hub import NodeHub
from hermes_mobile_bridge.karakuri_subscriber import (
    KarakuriBotEventFilter,
    query_karakuri_sqlite_latest_messages,
)
from hermes_mobile_bridge.protocol import (
    clean_for_speech,
    normalize_profile,
    strip_path_prefix,
    to_mcp_call_result,
    truncate_for_speech,
)
from hermes_mobile_bridge.queue_store import EventQueueStore
from hermes_mobile_bridge.state_db_watcher import (
    poll_new_bot_chat_messages,
    query_latest_bot_chat_messages,
)


class ProtocolTests(unittest.TestCase):
    def test_clean_and_truncate_for_speech(self) -> None:
        raw = "# タイトル\n**重要** `foo()` の結果です。https://example.com/a/b\n```python\nprint(1)\n```"
        cleaned = clean_for_speech(raw)
        self.assertIn("タイトル", cleaned)
        self.assertIn("重要", cleaned)
        self.assertIn("（URL省略）", cleaned)
        self.assertIn("（コード省略）", cleaned)
        self.assertNotIn("```", cleaned)

        long_text = "あいうえお。" * 40
        short, truncated = truncate_for_speech(long_text, max_chars=50)
        self.assertTrue(truncated)
        self.assertTrue(short.endswith("…（続きは通知欄へ）"))
        self.assertLessEqual(len(short), 70)

    def test_normalize_profile(self) -> None:
        self.assertEqual(normalize_profile("default"), "")
        self.assertEqual(normalize_profile("__main__"), "")
        self.assertEqual(normalize_profile(" robo-kanon "), "robo-kanon")

    def test_strip_path_prefix(self) -> None:
        self.assertEqual(strip_path_prefix("/mobile-bridge/ws/node", "/mobile-bridge"), "/ws/node")
        self.assertEqual(strip_path_prefix("/mobile-bridge/health", "/mobile-bridge"), "/health")
        self.assertEqual(strip_path_prefix("/mobile-bridge", "/mobile-bridge"), "/")
        self.assertEqual(strip_path_prefix("/ws/node", "/mobile-bridge"), "/ws/node")


class EventQueueStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.store = EventQueueStore(os.path.join(self.tmpdir.name, "test.db"))

    def tearDown(self) -> None:
        self.store.close()
        self.tmpdir.cleanup()

    def test_enqueue_ttl_ack_and_history(self) -> None:
        e1 = self.store.enqueue_notification(
            profile="robo-kanon",
            profile_label="ロボ花音",
            session_id="s1",
            source="bot_chat",
            title="ロボ花音",
            body="1件目",
            spoken_text="1件目",
            truncated=False,
            priority="normal",
            channels=["android_notification", "even_g2"],
            reply_window_sec=25,
            expect_reply=False,
            ttl_sec=60,
            created_at_ms=1_000,
        )
        e2 = self.store.enqueue_notification(
            profile="robo-kanon",
            profile_label="ロボ花音",
            session_id="s1",
            source="bot_chat",
            title="ロボ花音",
            body="2件目",
            spoken_text="2件目",
            truncated=False,
            priority="normal",
            channels=["android_notification", "even_g2"],
            reply_window_sec=25,
            expect_reply=False,
            ttl_sec=600,
            created_at_ms=2_000,
        )

        # At t=70_000, e1 (expires 61_000) is expired, e2 (expires 602_000) is valid
        pending = self.store.get_unacked_events(after_event_id=0, current_time_ms=70_000)
        self.assertEqual([p["event_id"] for p in pending], [e2["event_id"]])

        # Ack e2 -> no unacked remaining
        self.store.mark_acked(e2["event_id"])
        pending_after = self.store.get_unacked_events(after_event_id=0, current_time_ms=70_000)
        self.assertEqual(pending_after, [])

        # Recent history retains both in reverse order
        hist = self.store.get_recent_history(profile="robo-kanon", limit=5)
        self.assertEqual([h["event_id"] for h in hist], [e2["event_id"], e1["event_id"]])


class BotChatEventFilterTests(unittest.TestCase):
    def test_ignores_reasoning_tool_delta_and_forwards_only_complete(self) -> None:
        flt = BotChatEventFilter(forward_pc_replies=False)
        sessions = {
            "sess-1": SubscribedSession(
                profile="robo-kanon",
                profile_label="ロボ花音",
                runtime_session_id="sess-1",
            )
        }

        for ev_type, payload in [
            ("reasoning.delta", {"text": "考え中"}),
            ("tool.start", {"name": "web_search"}),
            ("tool.complete", {"name": "web_search"}),
            ("message.delta", {"text": "途中"}),
            ("message.interim", {"text": "調べますね"}),
            ("status.update", {"text": "実行中"}),
        ]:
            res = flt.observe_event(event_type=ev_type, session_id="sess-1", payload=payload, session_lookup=sessions)
            self.assertIsNone(res)

        final = flt.observe_event(
            event_type="message.complete",
            session_id="sess-1",
            payload={"text": "16時の会議、あと10分だよ。"},
            session_lookup=sessions,
        )
        self.assertIsNotNone(final)
        self.assertEqual(final["profile"], "robo-kanon")
        self.assertEqual(final["text"], "16時の会議、あと10分だよ。")

    def test_suppresses_pc_user_initiated_turn_by_default(self) -> None:
        flt = BotChatEventFilter(forward_pc_replies=False)
        sessions = {
            "sess-1": SubscribedSession(
                profile="robo-kanon",
                profile_label="ロボ花音",
                runtime_session_id="sess-1",
            )
        }
        flt.observe_event(
            event_type="prompt.submitted",
            session_id="sess-1",
            payload={"surface": "web"},
            session_lookup=sessions,
        )
        suppressed = flt.observe_event(
            event_type="message.complete",
            session_id="sess-1",
            payload={"text": "PCへの返答"},
            session_lookup=sessions,
        )
        self.assertIsNone(suppressed)

        # Next autonomous turn (no prompt.submitted) IS forwarded
        autonomous = flt.observe_event(
            event_type="message.complete",
            session_id="sess-1",
            payload={"text": "cronからの自律通知"},
            session_lookup=sessions,
        )
        self.assertIsNotNone(autonomous)
        self.assertEqual(autonomous["text"], "cronからの自律通知")


class NodeHubAsyncTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.store = EventQueueStore(os.path.join(self.tmpdir.name, "hub.db"))
        self.cfg = BridgeConfig(db_path=os.path.join(self.tmpdir.name, "hub.db"), tool_timeout_seconds=5.0)

    def tearDown(self) -> None:
        self.store.close()
        self.tmpdir.cleanup()

    def test_register_replay_and_tool_invoke_roundtrip(self) -> None:
        async def scenario() -> None:
            hub = NodeHub(self.cfg, self.store)

            # Enqueue one notification while offline
            offline_res = await hub.publish_notification(
                body="オフライン中に届いた通知",
                profile="robo-kanon",
                profile_label="ロボ花音",
                session_id="sess-1",
            )
            self.assertEqual(offline_res["delivered_nodes"], 0)

            sent_frames: list[dict] = []

            async def fake_send(raw: str) -> None:
                frame = json.loads(raw)
                sent_frames.append(frame)
                # Auto-respond to tool.invoke
                if frame.get("method") == "tool.invoke":
                    req_id = frame["id"]
                    await hub.handle_incoming_text(
                        "pixel-1",
                        json.dumps({"jsonrpc": "2.0", "id": req_id, "result": {"ok": True, "battery": 88}}),
                    )

            await hub.attach_connection("tmp-1", fake_send)
            reg_frame = json.dumps(
                {
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "node.register",
                    "params": {
                        "device_id": "pixel-1",
                        "subscribed_profiles": ["robo-kanon"],
                        "last_ack_event_id": 0,
                        "capabilities": {"even_g2_connected": True, "earphone_connected": True},
                        "tools": [
                            {
                                "name": "android_device_status",
                                "description": "Get Android battery and device state",
                                "inputSchema": {"type": "object", "properties": {}},
                                "risk_level": "read_only",
                            }
                        ],
                    },
                }
            )
            new_id = await hub.handle_incoming_text("tmp-1", reg_frame)
            self.assertEqual(new_id, "pixel-1")

            # Verify register ack + replayed offline notification were sent
            methods = [f.get("method") for f in sent_frames]
            self.assertIn("device.notify", methods)

            # Verify dynamic tool appears in MCP tools/list
            tool_names = [t["name"] for t in hub.list_mcp_tools()]
            self.assertIn("mobile_notify", tool_names)
            self.assertIn("android_device_status", tool_names)

            # Invoke Android tool via MCP
            tool_res = await hub.call_mcp_tool("android_device_status", {})
            self.assertEqual(tool_res, {"ok": True, "battery": 88})

            # Explicit mobile_notify marks dedup window
            notify_res = await hub.call_mcp_tool(
                "mobile_notify",
                {"message": "テスト通知", "profile": "robo-kanon", "session_id": "sess-1"},
            )
            self.assertTrue(notify_res["ok"])
            self.assertEqual(notify_res["delivered_nodes"], 1)
            self.assertTrue(hub.was_recently_explicitly_notified("robo-kanon", "sess-1"))

        asyncio.run(scenario())


class StateDbWatcherTests(unittest.TestCase):
    def test_polls_only_final_autonomous_bot_chat_messages(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            db_path = Path(td) / "state.db"
            conn = sqlite3.connect(db_path)
            conn.execute("CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT)")
            conn.execute(
                """
                CREATE TABLE messages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    session_id TEXT NOT NULL,
                    role TEXT NOT NULL,
                    content TEXT,
                    tool_calls TEXT,
                    finish_reason TEXT,
                    timestamp REAL NOT NULL,
                    display_kind TEXT,
                    _compressed_summary INTEGER NOT NULL DEFAULT 0,
                    active INTEGER NOT NULL DEFAULT 1
                )
                """
            )
            conn.execute("INSERT INTO sessions(id, title) VALUES ('bot-1', 'Bot Chat')")
            conn.execute("INSERT INTO sessions(id, title) VALUES ('other-1', 'Other Chat')")
            # 1) Manual PC user turn -> assistant reply (should be skipped when forward_pc_replies=False)
            conn.execute("INSERT INTO messages(session_id, role, content, timestamp, display_kind) VALUES ('bot-1', 'user', 'hello', 100.0, NULL)")
            conn.execute("INSERT INTO messages(session_id, role, content, finish_reason, timestamp) VALUES ('bot-1', 'assistant', 'PC reply', 'stop', 101.0)")
            # 2) Autonomous internal_notification -> tool call -> final stop reply (only final stop should emit!)
            conn.execute("INSERT INTO messages(session_id, role, content, timestamp, display_kind) VALUES ('bot-1', 'user', 'cron tick', 200.0, 'internal_notification')")
            conn.execute("INSERT INTO messages(session_id, role, content, tool_calls, finish_reason, timestamp) VALUES ('bot-1', 'assistant', '', '[{\"name\":\"web\"}]', 'tool_calls', 201.0)")
            conn.execute("INSERT INTO messages(session_id, role, content, finish_reason, timestamp) VALUES ('bot-1', 'assistant', '16時の会議あと10分だよ', 'stop', 202.0)")
            # 3) Other session -> ignored
            conn.execute("INSERT INTO messages(session_id, role, content, finish_reason, timestamp) VALUES ('other-1', 'assistant', 'ignore me', 'stop', 203.0)")
            conn.commit()
            conn.close()

            new_hw, msgs = poll_new_bot_chat_messages(db_path, after_message_id=0, forward_pc_replies=False)
            self.assertEqual(new_hw, 5)
            self.assertEqual(len(msgs), 1)
            self.assertEqual(msgs[0]["text"], "16時の会議あと10分だよ")

            latest = query_latest_bot_chat_messages(db_path, profile="robo-kanon", profile_label="ロボ花音", limit=2)
            self.assertEqual(len(latest), 2)
            self.assertEqual(latest[0]["body"], "16時の会議あと10分だよ")
            self.assertEqual(latest[0]["profile_label"], "ロボ花音")


class KarakuriBridgeTests(unittest.TestCase):
    def test_karakuri_event_filter_suppresses_voice_and_pc_turns_but_forwards_autonomous_and_approvals(self) -> None:
        flt = KarakuriBotEventFilter(forward_pc_replies=False)
        bots = {"dog": "アルゴリズムの犬"}

        # 1) Voice call turn -> suppressed
        flt.observe_server_event(
            {
                "sessionId": "ses_1",
                "agentId": "dog",
                "event": {
                    "type": "run.started",
                    "runId": "run_voice",
                    "sessionId": "ses_1",
                    "userMessage": {"role": "user", "meta": {"voice": True}, "parts": [{"type": "text", "text": "音声"}]},
                },
            },
            bot_names=bots,
        )
        flt.observe_server_event(
            {
                "sessionId": "ses_1",
                "agentId": "dog",
                "event": {
                    "type": "message.completed",
                    "runId": "run_voice",
                    "message": {"role": "assistant", "parts": [{"type": "text", "text": "音声返答"}]},
                },
            },
            bot_names=bots,
        )
        self.assertIsNone(
            flt.observe_server_event(
                {"sessionId": "ses_1", "agentId": "dog", "event": {"type": "run.completed", "runId": "run_voice"}},
                bot_names=bots,
            )
        )

        # 2) Schedule autonomous turn -> forwarded!
        flt.observe_server_event(
            {
                "sessionId": "ses_1",
                "agentId": "dog",
                "event": {
                    "type": "run.started",
                    "runId": "run_sched",
                    "sessionId": "ses_1",
                    "userMessage": {
                        "role": "user",
                        "author": {"type": "event", "name": "朝の確認", "scheduleId": "sch_1"},
                        "meta": {},
                        "parts": [{"type": "text", "text": "定時チェック"}],
                    },
                },
            },
            bot_names=bots,
        )
        flt.observe_server_event(
            {
                "sessionId": "ses_1",
                "agentId": "dog",
                "event": {
                    "type": "message.completed",
                    "runId": "run_sched",
                    "message": {"role": "assistant", "parts": [{"type": "text", "text": "動画の維持率が上がっています！"}]},
                },
            },
            bot_names=bots,
        )
        out = flt.observe_server_event(
            {"sessionId": "ses_1", "agentId": "dog", "event": {"type": "run.completed", "runId": "run_sched"}},
            bot_names=bots,
        )
        self.assertIsNotNone(out)
        self.assertEqual(out["profile"], "dog")
        self.assertEqual(out["profile_label"], "アルゴリズムの犬")
        self.assertEqual(out["text"], "動画の維持率が上がっています！")

        # 3) Approval requested -> urgent alert
        apr = flt.observe_server_event(
            {
                "sessionId": "ses_1",
                "agentId": "dog",
                "event": {
                    "type": "approval.requested",
                    "runId": "run_apr",
                    "approval": {"id": "apr_1", "sessionId": "ses_1", "tool": "run_command"},
                },
            },
            bot_names=bots,
        )
        self.assertIsNotNone(apr)
        self.assertEqual(apr["priority"], "urgent")
        self.assertIn("run_command", apr["text"])

    def test_cached_android_tools_persist_across_disconnect_and_restart(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            db_file = os.path.join(td, "cache.db")
            store1 = EventQueueStore(db_file)
            hub1 = NodeHub(BridgeConfig(db_path=db_file), store1)

            async def register_and_disconnect() -> None:
                async def noop_send(_raw: str) -> None:
                    pass

                await hub1.attach_connection("tmp-1", noop_send)
                await hub1.handle_incoming_text(
                    "tmp-1",
                    json.dumps(
                        {
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "node.register",
                            "params": {
                                "device_id": "pixel-9",
                                "tools": [
                                    {
                                        "name": "android_battery_info",
                                        "description": "Battery status",
                                        "inputSchema": {"type": "object", "properties": {}},
                                    }
                                ],
                            },
                        }
                    ),
                )
                await hub1.detach_connection("pixel-9")

            asyncio.run(register_and_disconnect())
            # Disconnected, yet tools/list still exposes android_battery_info!
            self.assertIn("android_battery_info", [t["name"] for t in hub1.list_mcp_tools()])
            store1.close()

            # Restarted hub loads cached tools from SQLite!
            store2 = EventQueueStore(db_file)
            hub2 = NodeHub(BridgeConfig(db_path=db_file), store2)
            self.assertIn("android_battery_info", [t["name"] for t in hub2.list_mcp_tools()])
            store2.close()

    def test_register_replaces_cached_tools(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            db_file = os.path.join(td, "cache.db")
            store = EventQueueStore(db_file)
            hub = NodeHub(BridgeConfig(db_path=db_file), store)

            def names() -> list[str]:
                return [t["name"] for t in hub.list_mcp_tools() if t["name"].startswith("android_")]

            async def register(params: dict) -> None:
                async def noop_send(_raw: str) -> None:
                    pass

                await hub.attach_connection("tmp-1", noop_send)
                frame = {"jsonrpc": "2.0", "id": 1, "method": "node.register", "params": {"device_id": "p", **params}}
                await hub.handle_incoming_text("tmp-1", json.dumps(frame))
                await hub.detach_connection("p")

            asyncio.run(register({"tools": [{"name": "android_old"}, {"name": "android_keep"}]}))
            self.assertEqual(names(), ["android_old", "android_keep"])
            asyncio.run(register({"tools": [{"name": "android_keep"}]}))
            self.assertEqual(names(), ["android_keep"])
            self.assertEqual([t["name"] for t in store.load_cached_tools()], ["android_keep"])
            asyncio.run(register({}))
            self.assertEqual(names(), ["android_keep"])
            asyncio.run(register({"tools": []}))
            self.assertEqual(names(), [])
            store.close()

    def test_mcp_call_result_conversion(self) -> None:
        text = '画面 s1｜LINE\n[s1-1] ボタン「送信」'
        self.assertEqual(
            to_mcp_call_result({"ok": True, "text": text, "summary": "x"}),
            {"content": [{"type": "text", "text": text}], "isError": False},
        )
        failed = to_mcp_call_result({"ok": False, "text": "だめ"})
        self.assertTrue(failed["isError"])
        self.assertEqual(
            to_mcp_call_result({"ok": False, "error": "x"}),
            {"content": [{"type": "text", "text": "x"}], "isError": True},
        )
        plain = to_mcp_call_result({"ok": True, "battery": 88})
        self.assertEqual(json.loads(plain["content"][0]["text"]), {"ok": True, "battery": 88})
        self.assertFalse(plain["isError"])
        image = to_mcp_call_result({"ok": True, "text": "s2", "image": {"mimeType": "image/jpeg", "data": "QUJD"}})
        self.assertEqual(image["content"][1], {"type": "image", "mimeType": "image/jpeg", "data": "QUJD"})

    def test_karakuri_sqlite_latest_messages_skips_call_markers(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            db_path = Path(td) / "karakuri.db"
            conn = sqlite3.connect(db_path)
            conn.execute("CREATE TABLE agents (id TEXT PRIMARY KEY, doc TEXT NOT NULL)")
            conn.execute("CREATE TABLE settings (id TEXT PRIMARY KEY, doc TEXT NOT NULL)")
            conn.execute("CREATE TABLE sessions (id TEXT PRIMARY KEY, doc TEXT NOT NULL)")
            conn.execute("CREATE TABLE messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT, session_id TEXT, doc TEXT)")
            conn.execute("INSERT INTO agents VALUES ('dog', ?)", (json.dumps({"id": "dog", "kind": "bot", "name": "犬秘書"}),))
            conn.execute("INSERT INTO settings VALUES ('global', ?)", (json.dumps({"mainBotId": "dog"}),))
            conn.execute("INSERT INTO sessions VALUES ('ses_dog', ?)", (json.dumps({"id": "ses_dog", "kind": "bot", "agentId": "dog"}),))
            conn.execute(
                "INSERT INTO messages(id, session_id, doc) VALUES ('m1', 'ses_dog', ?)",
                (json.dumps({"id": "m1", "role": "assistant", "parts": [{"type": "text", "text": "最新の報告です"}], "meta": {}}),),
            )
            conn.execute(
                "INSERT INTO messages(id, session_id, doc) VALUES ('m2', 'ses_dog', ?)",
                (json.dumps({"id": "m2", "role": "assistant", "parts": [], "meta": {"call": {"event": "ended", "durationSeconds": 42}}}),),
            )
            conn.commit()
            conn.close()

            items = query_karakuri_sqlite_latest_messages(db_path, limit=3)
            self.assertEqual(len(items), 1)
            self.assertEqual(items[0]["body"], "最新の報告です")
            self.assertEqual(items[0]["profile_label"], "犬秘書")


if __name__ == "__main__":
    unittest.main()
