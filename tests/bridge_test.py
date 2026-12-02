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
    def test_color_offsets_use_browser_string_units_after_wide_glyphs(self):
        proto = bridge.iterm2.api_pb2.LineContents(text="中😀x")
        for count in (1, 0, 1, 0, 1):
            proto.code_points_per_cell.add(num_code_points=count, repeats=1)
        proto.style.add(repeats=4)
        proto.style.add(repeats=1, fgStandard=2, bold=True)
        line = bridge.iterm2.screen.LineContents(proto)
        screen = SimpleNamespace(number_of_lines=1, line=lambda _row: line)
        self.assertEqual(bridge.screen_styles(screen, 80, 1), [[0, 3, 4, "#92cb97", "", 1]])

    def test_unicode_snapshot_is_bounded_and_strips_control_characters(self):
        session = SimpleNamespace(session_id="s1", grid_size=SimpleNamespace(width=80, height=3))
        lines = ["你好 👋", "<script>\x1b\x00"]
        contents = SimpleNamespace(
            number_of_lines=2, line=lambda index: SimpleNamespace(string=lines[index], style_at=lambda _x: None),
            windowed_coord_range=SimpleNamespace(start=SimpleNamespace(y=1200)),
            cursor_coord=SimpleNamespace(x=2, y=1201),
        )
        result = bridge.snapshot(session, contents)
        self.assertEqual(result["lines"], ["你好 👋", "<script>", ""])
        self.assertEqual(result["cursor"], {"x": 2, "y": 1})
        session.grid_size.width = 3000
        with self.assertRaises(ValueError):
            bridge.snapshot(session, contents)

    def test_history_trims_oldest_whole_lines_to_fit_encoded_frame(self):
        lines = ['"中' * 2000] * bridge.MAX_HISTORY_LINES + ["latest"]
        frame = {"lines": ["中" * 5000] * 32}
        kept = bridge.history_suffix(lines, frame)
        self.assertTrue(1 < len(kept) < len(lines))
        self.assertEqual(kept, lines[-len(kept):])
        frame["history"] = {"first": len(lines) - len(kept), "top": len(lines), "lines": kept}
        self.assertLess(len(bridge.wire_json(frame).encode()), bridge.MAX_FRAME_BYTES)


class HistoryTests(unittest.IsolatedAsyncioTestCase):
    async def test_detach_finishes_current_read_before_unsubscribing(self):
        adapter = bridge.Bridge(None, SimpleNamespace(get_session_by_id=lambda _id: object()))
        entered, release = asyncio.Event(), asyncio.Event()
        async def read(_session):
            entered.set()
            await release.wait()
            return {}, {}
        notifications = bridge.iterm2.notifications
        with patch.object(adapter, "read_frame", side_effect=read), \
                patch.object(notifications, "async_subscribe_to_screen_update_notification", return_value="token"), \
                patch.object(notifications, "async_unsubscribe", new_callable=AsyncMock) as unsubscribe, \
                patch.object(bridge, "emit") as emit:
            await adapter.set_watches(["s1"])
            await asyncio.wait_for(entered.wait(), 1)
            task = asyncio.create_task(adapter.set_watches([]))
            await asyncio.sleep(0)
            unsubscribe.assert_not_awaited()
            release.set()
            await asyncio.wait_for(task, 1)
            unsubscribe.assert_awaited_once_with(None, "token")
            emit.assert_not_called()

    async def test_history_includes_existing_lines_then_only_fetches_new_output(self):
        top = 1500
        overflow = 120
        def row(text):
            return SimpleNamespace(string=text, style_at=lambda _col: None)
        def contents():
            return SimpleNamespace(number_of_lines=1, line=lambda _i: row("live"),
                                   windowed_coord_range=SimpleNamespace(start=SimpleNamespace(y=top)),
                                   cursor_coord=SimpleNamespace(x=2, y=top))
        session = SimpleNamespace(
            session_id="s1", grid_size=SimpleNamespace(width=80, height=1),
            async_get_screen_contents=AsyncMock(side_effect=contents),
            async_get_line_info=AsyncMock(side_effect=lambda: SimpleNamespace(overflow=overflow)),
            async_get_contents=AsyncMock(side_effect=lambda start, n: [row(str(i)) for i in range(start, start + n)]),
        )
        adapter = bridge.Bridge(None, None)
        with patch.object(bridge.iterm2, "Transaction", return_value=AsyncMock()):
            frame, delta = await adapter.read_frame(session)
            self.assertEqual(frame["history"], delta["history"])
            self.assertEqual(frame["history"]["lines"], [str(i) for i in range(500, 1500)])
            adapter.cache["s1"] = frame
            top += 2
            frame, delta = await adapter.read_frame(session)
            session.async_get_contents.assert_awaited_with(1500, 2)
            self.assertEqual(delta["history"], {"first": 502, "top": 1502, "lines": ["1500", "1501"]})
            self.assertEqual(len(frame["history"]["lines"]), 1000)
            adapter.cache["s1"] = frame
            _, delta = await adapter.read_frame(session)
            self.assertEqual(delta["history"]["lines"], [])
            self.assertEqual(session.async_get_contents.await_count, 2)
            session.grid_size.width = 65
            _, delta = await adapter.read_frame(session)
            session.async_get_contents.assert_awaited_with(502, 1000)
            self.assertEqual(len(delta["history"]["lines"]), 1000)
            overflow = top
            _, delta = await adapter.read_frame(session)
            self.assertEqual(delta["history"], {"first": top, "top": top, "lines": []})


class InputTests(unittest.IsolatedAsyncioTestCase):
    async def test_split_catalog_preserves_tab_title_and_individual_paths(self):
        panes = [SimpleNamespace(session_id=key, name="-zsh", async_get_variable=AsyncMock(return_value=path))
                 for key, path in [("s1", "/src/api"), ("s2", None)]]
        tab = SimpleNamespace(all_sessions=panes, async_get_variable=AsyncMock(return_value="Work"))
        adapter = bridge.Bridge(None, SimpleNamespace(terminal_windows=[SimpleNamespace(tabs=[tab])]))
        result = await adapter.session_catalog()
        tab.async_get_variable.assert_awaited_once_with("title")
        self.assertEqual([(s["id"], s["tabTitle"], s["cwd"]) for s in result],
                         [("s1", "Work", "/src/api"), ("s2", "Work", "")])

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
