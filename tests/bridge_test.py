import asyncio
import importlib.util
import pathlib
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

SPEC = importlib.util.spec_from_file_location(
    "iterm_bridge", pathlib.Path(__file__).parents[1] / "client/bridge/iterm_bridge.py"
)
bridge = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(bridge)


class SnapshotTests(unittest.TestCase):
    def test_unicode_snapshot_is_bounded_and_strips_control_characters(self):
        session = SimpleNamespace(session_id="s1", grid_size=SimpleNamespace(width=80, height=3))
        lines = ["你好 👋", "<script>\x1b\x00"]
        contents = SimpleNamespace(
            number_of_lines=2, line=lambda index: SimpleNamespace(string=lines[index]),
            cursor_coord=SimpleNamespace(x=2, y=1),
        )
        result = bridge.snapshot(session, contents)
        self.assertEqual(result["lines"], ["你好 👋", "<script>", ""])
        self.assertEqual(result["cursor"], {"x": 2, "y": 1})
        session.grid_size.width = 3000
        with self.assertRaises(ValueError):
            bridge.snapshot(session, contents)


class InputTests(unittest.IsolatedAsyncioTestCase):
    async def test_input_targets_only_selected_pane_even_if_broadcast_is_enabled(self):
        session = SimpleNamespace(async_send_text=AsyncMock())
        adapter = bridge.Bridge(None, SimpleNamespace(get_session_by_id=lambda _id: session))
        with patch.object(bridge, "emit") as emit:
            await adapter.send_input({"sessionId": "s1", "requestId": "r1", "text": "你好\r"})
        session.async_send_text.assert_awaited_once_with("你好\r", suppress_broadcast=True)
        self.assertIsNone(emit.call_args.args[0]["error"])

    async def test_missing_session_and_oversize_input_return_errors_without_execution(self):
        session = SimpleNamespace(async_send_text=AsyncMock())
        for target, text in [(None, "ls\r"), (session, "中" * 6000)]:
            adapter = bridge.Bridge(None, SimpleNamespace(get_session_by_id=lambda _id: target))
            with patch.object(bridge, "emit") as emit:
                await adapter.send_input({"sessionId": "s1", "requestId": "r1", "text": text})
            self.assertIsNotNone(emit.call_args.args[0]["error"])
        session.async_send_text.assert_not_awaited()

    async def test_new_viewer_receives_cached_screen_without_second_subscription(self):
        adapter = bridge.Bridge(None, None)
        task = asyncio.create_task(asyncio.sleep(60))
        adapter.watchers["s1"] = task
        adapter.cache["s1"] = {"type": "screen", "sessionId": "s1"}
        with patch.object(bridge, "emit") as emit:
            await adapter.set_watches(["s1"])
            self.assertEqual(len(adapter.watchers), 1)
            emit.assert_called_once_with(adapter.cache["s1"])
        await adapter.set_watches([])
        self.assertTrue(task.cancelled())


if __name__ == "__main__":
    unittest.main()
