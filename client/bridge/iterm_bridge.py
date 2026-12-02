"""Local iTerm2 adapter. Stdout is a JSONL protocol, never application logging."""
import asyncio
import contextlib
import json
import sys
import time

import iterm2

PROTOCOL_OUT = sys.stdout
MAX_INPUT_BYTES = 16 * 1024
FRAME_INTERVAL = 0.1


def emit(message):
    PROTOCOL_OUT.write(json.dumps(message, ensure_ascii=False, separators=(",", ":")) + "\n")
    PROTOCOL_OUT.flush()


def snapshot(session, contents):
    size = session.grid_size
    if size is None:
        raise ValueError("iTerm2 未提供终端尺寸")
    cols, rows = int(size.width), int(size.height)
    if not 1 <= cols <= 2000 or not 1 <= rows <= 1000:
        raise ValueError("终端尺寸超过本版本支持的范围")
    lines = [contents.line(i).string for i in range(min(contents.number_of_lines, rows))]
    # Terminal text is data, not HTML or executable control sequences.
    lines = ["".join(char for char in line if ord(char) >= 32 and ord(char) != 127) for line in lines]
    lines += [""] * (rows - len(lines))
    if len("\n".join(lines).encode("utf-8")) > 512 * 1024:
        raise ValueError("终端屏幕超过 512 KiB")
    return {
        "type": "screen", "sessionId": session.session_id,
        "cols": cols, "rows": rows, "lines": lines,
        "cursor": {
            "x": max(0, min(cols, contents.cursor_coord.x)),
            "y": max(0, min(rows - 1, contents.cursor_coord.y)),
        },
    }


class Bridge:
    def __init__(self, connection, app):
        self.connection = connection
        self.app = app
        self.watchers = {}
        self.cache = {}

    async def list_sessions(self):
        previous = None
        while True:
            await self.app.async_refresh()
            sessions = []
            for window_index, window in enumerate(self.app.terminal_windows, 1):
                for tab_index, tab in enumerate(window.tabs, 1):
                    for session in tab.all_sessions:
                        sessions.append({
                            "id": session.session_id,
                            "title": (session.name or "Shell")[:512],
                            "window": str(window_index), "tab": str(tab_index),
                        })
            if len(sessions) > 512:
                raise ValueError("会话数量超过 512，本版本无法完整同步")
            if sessions != previous:
                emit({"type": "sessions", "sessions": sessions})
                previous = sessions
            await asyncio.sleep(2)

    async def watch_screen(self, session_id):
        dirty = asyncio.Event()
        dirty.set()

        async def changed(_connection, _message):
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
                await asyncio.sleep(max(0, FRAME_INTERVAL - (time.monotonic() - last_sent)))
                dirty.clear()
                session = self.app.get_session_by_id(session_id)
                if session is None:
                    raise ValueError("此 iTerm2 会话已关闭")
                contents = await session.async_get_screen_contents()
                message = snapshot(session, contents)
                if self.cache.get(session_id) != message:
                    self.cache[session_id] = message
                    emit(message)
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
                elif message.get("type") == "input":
                    await self.send_input(message)
                else:
                    raise ValueError("未知的 client 消息")
        finally:
            transport.close()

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
    iterm2.run_until_complete(main, retry=False)
