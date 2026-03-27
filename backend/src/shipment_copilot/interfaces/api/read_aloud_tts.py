"""Assistant message read-aloud via Gemini text-to-speech (generateContent).

Uses the dedicated TTS models and SpeechConfig from:
https://ai.google.dev/gemini-api/docs/speech-generation
"""

from __future__ import annotations

import asyncio
import base64
import logging
import threading

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from google import genai
from google.genai import types
from pydantic import BaseModel, Field

from shipment_copilot.config import get_settings, is_genai_configured

logger = logging.getLogger(__name__)

router = APIRouter(tags=["tts"])

# Short prompt = fewer input tokens and faster TTS time-to-first-byte.
_READ_ALOUD_PREFIX = "Read verbatim, no preamble:\n\n"

_genai_client: genai.Client | None = None
_genai_client_lock = threading.Lock()


def _get_genai_client() -> genai.Client:
    global _genai_client
    if _genai_client is None:
        with _genai_client_lock:
            if _genai_client is None:
                _genai_client = genai.Client()
    return _genai_client


class ReadAloudRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=28_000)


def _extract_pcm_from_response(response: types.GenerateContentResponse) -> bytes:
    if not response.candidates:
        raise ValueError("TTS returned no candidates (blocked or empty).")
    c0 = response.candidates[0]
    if not c0.content or not c0.content.parts:
        raise ValueError("TTS candidate has no content parts.")
    chunks: list[bytes] = []
    for part in c0.content.parts:
        if not part.inline_data or not part.inline_data.data:
            continue
        raw = part.inline_data.data
        if isinstance(raw, str):
            chunks.append(base64.b64decode(raw))
        else:
            chunks.append(bytes(raw))
    if not chunks:
        raise ValueError("TTS response has no inline audio data.")
    return b"".join(chunks)


def _generate_read_aloud_pcm(text: str) -> bytes:
    settings = get_settings()
    client = _get_genai_client()
    prompt = _READ_ALOUD_PREFIX + text
    response = client.models.generate_content(
        model=settings.read_aloud_tts_model,
        contents=prompt,
        config=types.GenerateContentConfig(
            response_modalities=["AUDIO"],
            speech_config=types.SpeechConfig(
                voice_config=types.VoiceConfig(
                    prebuilt_voice_config=types.PrebuiltVoiceConfig(
                        voice_name=settings.gemini_output_voice,
                    ),
                ),
            ),
        ),
    )
    return _extract_pcm_from_response(response)


@router.post("/read-aloud")
async def read_aloud_synthesize(body: ReadAloudRequest) -> Response:
    if not is_genai_configured():
        raise HTTPException(status_code=503, detail="GenAI credentials not configured")
    try:
        pcm = await asyncio.to_thread(_generate_read_aloud_pcm, body.text.strip())
    except ValueError as e:
        logger.warning("read-aloud TTS: %s", e)
        raise HTTPException(status_code=422, detail=str(e)) from e
    except Exception as e:
        logger.exception("read-aloud TTS failed")
        raise HTTPException(status_code=502, detail=f"TTS request failed: {e!s}") from e
    if not pcm:
        raise HTTPException(status_code=422, detail="TTS returned empty audio")
    return Response(
        content=pcm,
        media_type="application/octet-stream",
        headers={"X-Audio-Sample-Rate": "24000"},
    )
