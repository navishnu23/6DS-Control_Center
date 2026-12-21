"""WebSocket fan-out. Mutating endpoints call notify(); clients re-fetch authoritative state."""
import asyncio
import json
from typing import Optional

from . import clock


class Hub:
    def __init__(self):
        self.clients: set = set()
        self.loop: Optional[asyncio.AbstractEventLoop] = None
        self.queue: Optional[asyncio.Queue] = None

    async def start(self):
        self.loop = asyncio.get_running_loop()
        self.queue = asyncio.Queue()
        self._task = asyncio.create_task(self._pump())
        self._tick = asyncio.create_task(self._ticker())

    async def stop(self):
        for t in (getattr(self, "_task", None), getattr(self, "_tick", None)):
            if t:
                t.cancel()

    def notify(self, kind: str, **data):
        """Thread-safe; callable from sync endpoints running in the threadpool."""
        if self.loop and self.queue:
            self.loop.call_soon_threadsafe(self.queue.put_nowait, {"type": kind, **data})

    async def _pump(self):
        while True:
            msg = await self.queue.get()
            await self._broadcast(msg)

    async def _ticker(self):  # heartbeat lets clients detect a dead socket and re-sync the clock
        while True:
            await asyncio.sleep(15)
            await self._broadcast({"type": "tick"})

    async def _broadcast(self, msg):
        msg = {**msg, "server_now": clock.now_iso()}
        text = json.dumps(msg)
        for ws in list(self.clients):
            try:
                await ws.send_text(text)
            except Exception:
                self.clients.discard(ws)


hub = Hub()
