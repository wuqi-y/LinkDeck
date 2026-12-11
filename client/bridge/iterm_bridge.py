"""Local iTerm2 adapter. Stdout is a JSONL protocol, never application logging."""
import asyncio
import contextlib
import json
import sys
import time

import iterm2

PROTOCOL_OUT = sys.stdout
MAX_INPUT_BYTES = 16 * 1024
MAX_HISTORY_LINES = 1000
SCROLLBACK_PAGE_LINES = 500
MAX_SCROLL_STEPS = 10
MAX_FRAME_BYTES = 1024 * 1024
FRAME_INTERVAL = 0.1
# Right after a forwarded wheel event the program redraws; follow it closely.
SCROLL_FRAME_INTERVAL = 1 / 30
SCROLL_FAST_SECONDS = 1.0
# Full-screen and mouse modes change rarely; reading them on every frame doubles its RPCs.
MODE_REFRESH = 0.5
# Last activity is reported in coarse steps so busy panes do not resend the catalog
# every refresh, and equally recent panes keep their relative order in the list.
ACTIVITY_STEP_MS = 15_000


def emit(message):
    PROTOCOL_OUT.write(wire_json(message) + "\n")
    PROTOCOL_OUT.flush()


def wire_json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


ANSI_BASE = (
    "393b40", "ed777d", "92cb97", "e4c786", "82a9e4", "c09cdb", "83c7c9", "d9dadd",
    "85878c", "ff999e", "ade1ac", "f4dba0", "a2c2f4", "d5b1ed", "a2dedf", "f4f4f5",
)


def terminal_color(color):
    if color is None:
        return ""
    if color.is_rgb:
        rgb = color.rgb
        return f"#{rgb.red:02x}{rgb.green:02x}{rgb.blue:02x}"
    if not color.is_standard:
        return ""
    index = color.standard
    if index < 16:
        return "#" + ANSI_BASE[index]
    if index < 232:
        levels = (0, 95, 135, 175, 215, 255)
        cube = index - 16
        return "#" + "".join(f"{levels[v]:02x}" for v in (cube // 36, cube // 6 % 6, cube % 6))
    return "#" + f"{8 + 10 * (index - 232):02x}" * 3


def clean_text(value):
    return "".join(char for char in value if ord(char) >= 32 and ord(char) != 127)


def screen_styles(contents, cols, rows):
    runs = []
    for row in range(min(contents.number_of_lines, rows)):
        line = contents.line(row)
        column = offset = 0
        while column < cols:
            style = line.style_at(column)
            if style is None:
                break
            end = min(cols, column + max(1, style.repeats))
            # Cells can contain a combining sequence or the trailing half of a wide glyph.
            # The browser slices UTF-16 strings, so cell counts cannot serve as string offsets.
            value = clean_text("".join(line.string_at(x) for x in range(column, end)))
            length = len(value.encode("utf-16-le")) // 2
            fg, bg = terminal_color(style.fg_color), terminal_color(style.bg_color)
            flags = int(style.bold) | int(style.italic) << 1 | int(style.faint) << 2
            if style.inverse:
                fg, bg = bg or "#17181a", fg or "#dedee1"
            if length and (fg or bg or flags):
                runs.append([row, offset, offset + length, fg, bg, flags])
                # Preserve a readable text frame even for extremely fragmented color output.
                if len(runs) > 4096:
                    return []
            offset += length
            column = end
    return runs


def snapshot(session, contents):
    size = session.grid_size
    if size is None:
        raise ValueError("iTerm2 未提供终端尺寸")
    cols, rows = int(size.width), int(size.height)
    if not 1 <= cols <= 2000 or not 1 <= rows <= 1000:
        raise ValueError("终端尺寸超过本版本支持的范围")
    lines = [contents.line(i).string for i in range(min(contents.number_of_lines, rows))]
    # Terminal text is data, not HTML or executable control sequences.
    lines = [clean_text(line) for line in lines]
    lines += [""] * (rows - len(lines))
    if len("\n".join(lines).encode("utf-8")) > 512 * 1024:
        raise ValueError("终端屏幕超过 512 KiB")
    styles = screen_styles(contents, cols, rows)
    return {
        **({"styles": styles} if styles else {}),
        "type": "screen", "sessionId": session.session_id,
        "cols": cols, "rows": rows, "lines": lines,
        "cursor": {
            "x": max(0, min(cols, contents.cursor_coord.x)),
            "y": max(0, min(rows - 1, contents.cursor_coord.y - contents.windowed_coord_range.start.y)),
        },
    }


def variable_flag(value):
    return str(value).strip().lower() in ("1", "true")


def mouse_reporting(value):
    # iTerm2 reports -1 when the program has not asked for mouse events.
    try:
        return int(value) >= 0
    except (TypeError, ValueError):
        return False


def history_suffix(lines, frame):
    # Keep the newest contiguous rows that fit. Count escaped UTF-8 on the wire,
    # and reserve space for history coordinates and the relay's device ID.
    budget = MAX_FRAME_BYTES - len(wire_json(frame).encode("utf-8")) - 1024
    if budget < 0:
        raise ValueError("终端屏幕超过传输上限")
    for index in range(len(lines) - 1, -1, -1):
        line = lines[index]
        budget -= len(wire_json(line).encode("utf-8")) + 1
        if budget < 0 or len(line.encode("utf-16-le")) > 32000:
            return lines[index + 1:]
    return lines


class Bridge:
    def __init__(self, connection, app):
        self.connection = connection
        self.app = app
        self.watchers = {}
        self.cache = {}
        self.modes = {}
        self.fast_until = {}
        self.activity = {}
        # iTerm2 transactions are connection-wide, including when several panes are watched.
        self.screen_lock = asyncio.Lock()

    async def read_frame(self, session):
        previous = self.cache.get(session.session_id)
        async with self.screen_lock, iterm2.Transaction(self.connection):
            contents = await session.async_get_screen_contents()
            info = await session.async_get_line_info()
            # Full-screen programs (Claude Code, vim, less, tmux) draw on the alternate
            # screen, which has no scrollback; their own history scrolls with the wheel.
            alternate, mouse = await self.screen_mode(session)
            top = contents.windowed_coord_range.start.y
            first = max(info.overflow, top - MAX_HISTORY_LINES)
            fetch_from = first
            old_lines = []
            if previous and session.grid_size and previous["cols"] == session.grid_size.width:
                old = previous["history"]
                old_top = old["top"]
                if first <= old_top <= top:
                    first = max(first, old["first"])
                    old_lines = old["lines"][first - old["first"]:]
                    fetch_from = old_top
            # The range and the live screen must describe the same instant during fast output.
            added = await session.async_get_contents(fetch_from, top - fetch_from) if fetch_from < top else []
        if len(added) != top - fetch_from:
            raise ValueError("iTerm2 返回的历史行数与请求范围不符")
        frame = snapshot(session, contents)
        if alternate:
            frame["alternate"] = True
        if mouse:
            frame["mouse"] = True
        lines = history_suffix(old_lines + [clean_text(line.string) for line in added], frame)
        first = top - len(lines)
        frame["history"] = {"first": first, "top": top, "lines": lines}
        # Keep a complete frame for new viewers. Existing viewers only need the new suffix.
        delta = {**frame, "history": {**frame["history"], "lines": lines[max(0, fetch_from - first):]}}
        return frame, delta

    async def screen_mode(self, session, max_age=MODE_REFRESH):
        cached = self.modes.get(session.session_id)
        now = time.monotonic()
        if cached and now - cached[0] < max_age:
            return cached[1], cached[2]
        alternate = variable_flag(await session.async_get_variable("showingAlternateScreen"))
        mouse = mouse_reporting(await session.async_get_variable("mouseReportingMode"))
        self.modes[session.session_id] = (now, alternate, mouse)
        return alternate, mouse

    async def session_catalog(self):
        sessions = []
        for window_index, window in enumerate(self.app.terminal_windows, 1):
            for tab_index, tab in enumerate(window.tabs, 1):
                panes = tab.all_sessions
                # Read the evaluated tab-bar title once for all splits in this tab.
                try:
                    title, *paths = await asyncio.gather(
                        tab.async_get_variable("title"),
                        *(pane.async_get_variable("path") for pane in panes),
                    )
                except iterm2.rpc.RPCException as error:
                    # A tab or pane may disappear between refresh and metadata lookup.
                    if str(error) in ("SESSION_NOT_FOUND", "TAB_NOT_FOUND"):
                        continue
                    raise
                for pane, path in zip(panes, paths):
                    active = self.activity.get(pane.session_id)
                    sessions.append({
                        "id": pane.session_id, "title": (pane.name or "Shell")[:512],
                        "window": str(window_index), "tab": str(tab_index),
                        "tabTitle": (title or "")[:512], "cwd": (path or "")[:4096],
                        **({"activeAt": int(active * 1000) // ACTIVITY_STEP_MS * ACTIVITY_STEP_MS} if active else {}),
                    })
        return sessions

    def touch(self, session_id):
        if session_id:
            self.activity[session_id] = time.time()

    async def track_activity(self):
        # Output or local focus marks a pane as recently used. A pane that is being
        # watched gets its own notifications, which touch it in watch_screen.
        async def output(_connection, message):
            self.touch(message.session)

        async def focus(_connection, message):
            if message.HasField("session"):
                self.touch(message.session)

        notifications = iterm2.notifications
        tokens = []
        try:
            tokens.append(await notifications.async_subscribe_to_screen_update_notification(self.connection, output, None))
            tokens.append(await notifications.async_subscribe_to_focus_change_notification(self.connection, focus))
        except Exception as error:
            # Recency only orders the list; the bridge works without it.
            print(f"无法订阅会话活动: {error}", file=sys.stderr)
        return tokens

    async def list_sessions(self):
        previous = None
        await self.track_activity()
        while True:
            await self.app.async_refresh()
            sessions = await self.session_catalog()
            if len(sessions) > 512:
                raise ValueError("会话数量超过 512，本版本无法完整同步")
            if sessions != previous:
                emit({"type": "sessions", "sessions": sessions})
                previous = sessions
            else:
                emit({"type": "catalog-heartbeat"})
            await asyncio.sleep(2)

    async def watch_screen(self, session_id):
        dirty = asyncio.Event()
        dirty.set()

        async def changed(_connection, _message):
            self.touch(session_id)
            dirty.set()

        token = None
        try:
            token = await iterm2.notifications.async_subscribe_to_screen_update_notification(
                self.connection, changed, session_id
            )
            last_sent = 0.0
            while True:
                await dirty.wait()
                # Coalesce busy terminal notifications; never read inactive screens.
                interval = SCROLL_FRAME_INTERVAL if time.monotonic() < self.fast_until.get(session_id, 0) else FRAME_INTERVAL
                await asyncio.sleep(max(0, interval - (time.monotonic() - last_sent)))
                dirty.clear()
                session = self.app.get_session_by_id(session_id)
                if session is None:
                    raise ValueError("此 iTerm2 会话已关闭")
                # Switching panes can cancel this watcher while iTerm2 acknowledges
                # the transaction. Let the read release the host before unsubscribing.
                read = asyncio.create_task(self.read_frame(session))
                try:
                    message, delta = await asyncio.shield(read)
                except asyncio.CancelledError:
                    await read
                    raise
                if self.cache.get(session_id) != message:
                    self.cache[session_id] = message
                    emit(delta)
                last_sent = time.monotonic()
        except asyncio.CancelledError:
            raise
        except Exception as error:
            emit({"type": "session-error", "sessionId": session_id, "error": str(error)[:1000] or type(error).__name__})
        finally:
            if token is not None:
                try:
                    await iterm2.notifications.async_unsubscribe(self.connection, token)
                except Exception as error:
                    print(f"取消屏幕订阅失败: {error}", file=sys.stderr)
            self.cache.pop(session_id, None)
            self.modes.pop(session_id, None)
            self.fast_until.pop(session_id, None)

    async def set_watches(self, ids):
        if not isinstance(ids, list) or len(ids) > 32 or any(not isinstance(value, str) for value in ids):
            raise ValueError("屏幕订阅无效")
        wanted = set(ids)
        for session_id in list(self.watchers):
            if session_id not in wanted or self.watchers[session_id].done():
                task = self.watchers.pop(session_id)
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task
        for session_id in wanted:
            if session_id in self.cache:
                emit(self.cache[session_id])
            if session_id not in self.watchers:
                self.watchers[session_id] = asyncio.create_task(self.watch_screen(session_id))

    async def commands(self):
        reader = asyncio.StreamReader(limit=128 * 1024)
        transport, _protocol = await asyncio.get_running_loop().connect_read_pipe(
            lambda: asyncio.StreamReaderProtocol(reader), sys.stdin
        )
        try:
            while True:
                raw = await reader.readline()
                if not raw:
                    return
                message = json.loads(raw)
                if message.get("type") == "watch":
                    await self.set_watches(message["sessionIds"])
                elif message.get("type") == "terminal-create":
                    await self.create_session(message)
                elif message.get("type") == "input":
                    await self.send_input(message)
                elif message.get("type") == "scrollback":
                    await self.read_scrollback(message)
                elif message.get("type") == "scroll":
                    await self.scroll(message)
                else:
                    raise ValueError("未知的 client 消息")
        finally:
            transport.close()

    async def create_session(self, message):
        result = {"type": "terminal-create-result", "requestId": message["requestId"]}
        try:
            profile = iterm2.LocalWriteOnlyProfile()
            if message.get("cwd"):
                profile.set_initial_directory_mode(iterm2.InitialWorkingDirectory.INITIAL_WORKING_DIRECTORY_CUSTOM)
                profile.set_custom_directory(message["cwd"])
            window = self.app.current_terminal_window
            if window:
                tab = await window.async_create_tab(profile_customizations=profile)
            else:
                window = await iterm2.Window.async_create(self.connection, profile_customizations=profile)
                tab = window.current_tab if window else None
            if not tab or not tab.current_session:
                raise ValueError("新建的 iTerm2 会话已退出")
            result["value"] = {"sessionId": tab.current_session.session_id}
        except Exception as error:
            result["error"] = str(error)[:1000] or type(error).__name__
        emit(result)

    async def read_scrollback(self, message):
        # Older rows than the live 1000-line window, read when a viewer scrolls to the top.
        request_id = message["requestId"]
        try:
            before = message["before"]
            if not isinstance(before, int) or isinstance(before, bool) or before < 0:
                raise ValueError("终端历史位置无效")
            session = self.app.get_session_by_id(message["sessionId"])
            if session is None:
                raise ValueError("此 iTerm2 会话已关闭")
            async with self.screen_lock, iterm2.Transaction(self.connection):
                contents = await session.async_get_screen_contents()
                info = await session.async_get_line_info()
                end = min(before, contents.windowed_coord_range.start.y)
                start = min(end, max(info.overflow, end - SCROLLBACK_PAGE_LINES))
                rows = await session.async_get_contents(start, end - start) if start < end else []
            if len(rows) != end - start:
                raise ValueError("iTerm2 返回的历史行数与请求范围不符")
            size = session.grid_size
            if size is None:
                raise ValueError("iTerm2 未提供终端尺寸")
            envelope = {"type": "scrollback-result", "requestId": request_id, "error": None}
            lines = history_suffix([clean_text(row.string) for row in rows], envelope)
            value = {"first": end - len(lines), "top": end, "floor": min(info.overflow, end - len(lines)),
                     "cols": int(size.width), "lines": lines}
            emit({**envelope, "value": value})
        except Exception as exception:
            emit({"type": "scrollback-result", "requestId": request_id, "error": str(exception)[:1000] or type(exception).__name__})

    async def scroll(self, message):
        # The wheel in iTerm2 reaches a program that enabled mouse reporting as SGR
        # wheel events; send the same events at the pointer's cell.
        request_id = message["requestId"]
        try:
            steps = message["lines"]
            if not isinstance(steps, int) or isinstance(steps, bool) or not 0 < abs(steps) <= MAX_SCROLL_STEPS:
                raise ValueError("滚动请求无效")
            session = self.app.get_session_by_id(message["sessionId"])
            if session is None:
                raise ValueError("此 iTerm2 会话已关闭")
            # The watcher refreshes the mode on every frame; a recent value saves a round trip.
            _alternate, mouse = await self.screen_mode(session, max_age=2.0)
            if not mouse:
                raise ValueError("当前程序没有开启鼠标滚动")
            size = session.grid_size
            if size is None:
                raise ValueError("iTerm2 未提供终端尺寸")
            cols, rows = int(size.width), int(size.height)

            def cell(value, limit):
                return value if isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= limit else (limit + 1) // 2

            x, y = cell(message.get("x"), cols), cell(message.get("y"), rows)
            button = 64 if steps < 0 else 65
            await session.async_send_text(f"\x1b[<{button};{x};{y}M" * abs(steps), suppress_broadcast=True)
            self.fast_until[session.session_id] = time.monotonic() + SCROLL_FAST_SECONDS
            emit({"type": "scroll-result", "requestId": request_id, "error": None})
        except Exception as exception:
            emit({"type": "scroll-result", "requestId": request_id, "error": str(exception)[:1000] or type(exception).__name__})

    async def send_input(self, message):
        error = None
        try:
            text = message["text"]
            if not isinstance(text, str) or not text or len(text.encode("utf-8")) > MAX_INPUT_BYTES:
                raise ValueError("输入格式无效或超过 16 KiB")
            session = self.app.get_session_by_id(message["sessionId"])
            if session is None:
                raise ValueError("此 iTerm2 会话已关闭")
            # iTerm2 may have broadcast input enabled; remote input must stay in its selected pane.
            await session.async_send_text(text, suppress_broadcast=True)
        except Exception as exception:
            error = str(exception)[:1000] or type(exception).__name__
        emit({"type": "input-result", "requestId": message["requestId"], "error": error})


async def main(connection):
    app = await iterm2.async_get_app(connection)
    bridge = Bridge(connection, app)
    emit({"type": "status", "status": "ready", "detail": "iTerm2 已连接"})
    tasks = [asyncio.create_task(bridge.list_sessions()), asyncio.create_task(bridge.commands())]
    try:
        done, _pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await bridge.set_watches([])


if __name__ == "__main__":
    # The SDK can print authentication diagnostics; keep them away from JSONL stdout.
    sys.stdout = sys.stderr
    emit({"type": "status", "status": "connecting", "detail": "正在连接 iTerm2，请留意本机授权提示"})
    try:
        iterm2.Connection().run_until_complete(main, retry=False)
    except ConnectionRefusedError as error:
        # Temporary transport loss is retryable. Native authorization errors require user action.
        print(error, file=sys.stderr)
        sys.exit(75)
