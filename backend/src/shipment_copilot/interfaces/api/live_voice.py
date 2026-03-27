"""Bidirectional voice: browser WebSocket ↔ ADK `run_live` ↔ Gemini Live API.

Architecture matches the ADK Gemini Live API Toolkit lifecycle (Runner, SessionService,
LiveRequestQueue, RunConfig BIDI + AUDIO). See:
https://google.github.io/adk-docs/streaming/dev-guide/part1/
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import uuid
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from google.adk import Runner
from google.adk.agents.live_request_queue import LiveRequestQueue
from google.adk.agents.run_config import RunConfig, StreamingMode
from google.adk.sessions import InMemorySessionService
from google.genai import types

from shipment_copilot.agent.factory import build_shipment_copilot_live_agent
from shipment_copilot.config import get_settings, is_genai_configured

logger = logging.getLogger(__name__)
logger.setLevel(logging.DEBUG)

APP_NAME = "dockie_copilot"

_session_service = InMemorySessionService()
_live_runner = Runner(
    app_name=APP_NAME,
    agent=build_shipment_copilot_live_agent(),
    session_service=_session_service,
)

router = APIRouter(tags=["live"])


def _live_run_config() -> RunConfig:
    s = get_settings()
    speech = types.SpeechConfig(
        voice_config=types.VoiceConfig(
            prebuilt_voice_config=types.PrebuiltVoiceConfig(
                voice_name=s.gemini_output_voice,
            ),
        ),
    )
    return RunConfig(
        streaming_mode=StreamingMode.BIDI,
        response_modalities=[types.Modality.AUDIO],
        speech_config=speech,
        input_audio_transcription=types.AudioTranscriptionConfig(),
        output_audio_transcription=types.AudioTranscriptionConfig(),
        session_resumption=types.SessionResumptionConfig(),
    )


@router.websocket("/ws/live")
async def live_voice_websocket(websocket: WebSocket) -> None:
    await websocket.accept()
    shipment_id = (websocket.query_params.get("shipment_id") or "").strip()
    user_id = (websocket.query_params.get("user_id") or "demo-user").strip() or "demo-user"
    live_session_id = (websocket.query_params.get("live_session_id") or "").strip()
    if not shipment_id:
        await websocket.close(code=4400, reason="shipment_id query parameter is required")
        return
    try:
        uuid.UUID(shipment_id)
    except ValueError:
        await websocket.close(code=4400, reason="invalid shipment_id")
        return
    if not live_session_id:
        live_session_id = str(uuid.uuid4())

    if not is_genai_configured():
        await websocket.close(code=4401, reason="GenAI credentials not configured")
        return

    session = await _session_service.get_session(
        app_name=APP_NAME,
        user_id=user_id,
        session_id=live_session_id,
    )
    if session is None:
        await _session_service.create_session(
            app_name=APP_NAME,
            user_id=user_id,
            session_id=live_session_id,
            state={"headers": {"shipment_id": shipment_id}},
        )

    live_request_queue = LiveRequestQueue()

    async def upstream_task() -> None:
        try:
            while True:
                raw = await websocket.receive_text()
                try:
                    msg: dict[str, Any] = json.loads(raw)
                except json.JSONDecodeError:
                    logger.warning("live voice: ignored non-JSON frame")
                    continue
                mtype = msg.get("type")
                if mtype == "text":
                    text = (msg.get("text") or "").strip()
                    if text:
                        content = types.Content(role="user", parts=[types.Part(text=text)])
                        live_request_queue.send_content(content)
                elif mtype == "pcm":
                    mime = msg.get("mime_type") or "audio/pcm;rate=16000"
                    data_b64 = msg.get("data") or ""
                    if not data_b64:
                        continue
                    try:
                        data = base64.b64decode(data_b64)
                    except (ValueError, TypeError):
                        continue
                    blob = types.Blob(mime_type=mime, data=data)
                    live_request_queue.send_realtime(blob)
                elif mtype == "activity_start":
                    live_request_queue.send_activity_start()
                elif mtype == "activity_end":
                    live_request_queue.send_activity_end()
        except WebSocketDisconnect:
            pass
        except Exception:
            logger.exception("live voice upstream failed")

    async def downstream_task() -> None:
        try:
            async for event in _live_runner.run_live(
                user_id=user_id,
                session_id=live_session_id,
                live_request_queue=live_request_queue,
                run_config=_live_run_config(),
            ):
                # Debug: log audio parts so we can verify audio is being sent
                if event.content and event.content.parts:
                    for part in event.content.parts:
                        if part.inline_data:
                            logger.debug(
                                "live audio chunk: mime=%s bytes=%d",
                                part.inline_data.mime_type,
                                len(part.inline_data.data or b""),
                            )
                try:
                    await websocket.send_text(
                        event.model_dump_json(exclude_none=True, by_alias=True)
                    )
                except Exception:
                    # Client disconnected mid-stream; stop gracefully
                    logger.debug("live voice: client disconnected mid-stream")
                    break
        except Exception as e:
            logger.exception("live voice downstream failed")
            try:
                await websocket.send_text(
                    json.dumps({"type": "error", "message": str(e)})
                )
            except Exception:
                pass

    try:
        await asyncio.gather(
            upstream_task(),
            downstream_task(),
            return_exceptions=True,
        )
    finally:
        live_request_queue.close()
