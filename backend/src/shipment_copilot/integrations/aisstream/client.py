from __future__ import annotations

import asyncio
import json
import ssl
from collections.abc import AsyncIterator
from typing import Any

import certifi
import websockets


class AisstreamClient:
    def __init__(
        self,
        *,
        ws_url: str,
        api_key: str,
        bounding_boxes: list[list[list[float]]],
        filter_message_types: list[str] | None = None,
        ssl_verify: bool = True,
    ) -> None:
        self._ws_url = ws_url
        self._api_key = api_key
        self._bounding_boxes = bounding_boxes
        self._filter_message_types = filter_message_types or ["PositionReport"]
        self._ssl_verify = ssl_verify

    async def stream_for_mmsi(self, *, mmsi: str) -> AsyncIterator[dict[str, Any]]:
        ssl_ctx: ssl.SSLContext | bool | None
        if self._ws_url.startswith("wss://"):
            if self._ssl_verify:
                # Some local Python installs lack a usable system CA store; certifi is reliable.
                ssl_ctx = ssl.create_default_context(cafile=certifi.where())
            else:
                ssl_ctx = ssl._create_unverified_context()
        else:
            ssl_ctx = None

        # AISStream requires subscription JSON within ~3 seconds of connect.
        async with websockets.connect(
            self._ws_url,
            ssl=ssl_ctx,
            proxy=None,
            ping_interval=20,
            ping_timeout=20,
            close_timeout=5,
            max_queue=64,
        ) as websocket:
            sub = {
                "APIKey": self._api_key,
                "BoundingBoxes": self._bounding_boxes,
                "FiltersShipMMSI": [str(mmsi)],
                "FilterMessageTypes": self._filter_message_types,
            }
            await websocket.send(json.dumps(sub))

            async for raw in websocket:
                # websockets yields str for text frames
                if not raw:
                    continue
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                if isinstance(msg, dict):
                    yield msg
                await asyncio.sleep(0)

