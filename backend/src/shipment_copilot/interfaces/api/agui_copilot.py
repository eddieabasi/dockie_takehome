from __future__ import annotations

import logging
from typing import AsyncGenerator

from ag_ui.core import EventType, RunAgentInput
from ag_ui.encoder import EventEncoder
from ag_ui_adk import ADKAgent
from ag_ui_adk.endpoint import make_extract_headers
from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse

logger = logging.getLogger(__name__)

_EXTRACT_HEADERS = make_extract_headers(["x-shipment-id", "x-request-id", "traceparent"])


def _safe_preview(s: str, max_chars: int = 240) -> str:
    s = (s or "").replace("\n", "\\n")
    if len(s) <= max_chars:
        return s
    return f"{s[:max_chars]}…"


def create_agui_copilot_router(agent: ADKAgent) -> APIRouter:
    router = APIRouter(tags=["agui"])

    @router.post("/agui/copilot")
    async def agui_copilot(input_data: RunAgentInput, request: Request):
        extracted_state_dict = await _EXTRACT_HEADERS(request, input_data)
        if extracted_state_dict:
            existing_state = input_data.state if isinstance(input_data.state, dict) else {}
            merged_state = {**existing_state, **extracted_state_dict}
            input_data = input_data.model_copy(update={"state": merged_state})

        accept_header = request.headers.get("accept")
        encoder = EventEncoder(accept=accept_header)

        shipment_id = request.headers.get("x-shipment-id", "").strip()
        request_id = request.headers.get("x-request-id", "").strip()
        traceparent = request.headers.get("traceparent", "").strip()
        thread_id = getattr(input_data, "threadId", "") or ""
        run_id = getattr(input_data, "runId", "") or ""

        prefix = (
            f"shipment={shipment_id or '-'} "
            f"thread={thread_id or '-'} "
            f"run={run_id or '-'} "
            f"request_id={request_id or '-'}"
        )
        if traceparent:
            prefix = f"{prefix} traceparent={traceparent}"

        tool_args_logged: set[str] = set()
        thinking_logged = False

        async def event_generator() -> AsyncGenerator[str, None]:
            nonlocal thinking_logged
            try:
                async for event in agent.run(input_data):
                    try:
                        et = str(getattr(event, "type", "") or "")
                        if et == EventType.TOOL_CALL_START:
                            tool_call_id = getattr(event, "tool_call_id", None) or getattr(
                                event, "toolCallId", None
                            )
                            tool_name = getattr(event, "tool_call_name", None) or getattr(
                                event, "toolCallName", None
                            )
                            logger.info(
                                "%s event=tool_start tool=%s tool_call=%s",
                                prefix,
                                tool_name or "-",
                                tool_call_id or "-",
                            )
                        elif et == EventType.TOOL_CALL_ARGS:
                            tool_call_id = getattr(event, "tool_call_id", None) or getattr(
                                event, "toolCallId", None
                            )
                            if tool_call_id and tool_call_id not in tool_args_logged:
                                tool_args_logged.add(tool_call_id)
                                delta = getattr(event, "delta", "") or ""
                                logger.info(
                                    "%s event=tool_args tool_call=%s bytes=%d preview=%r",
                                    prefix,
                                    tool_call_id,
                                    len(delta.encode("utf-8")),
                                    _safe_preview(delta),
                                )
                        elif et == EventType.TOOL_CALL_RESULT:
                            tool_call_id = getattr(event, "tool_call_id", None) or getattr(
                                event, "toolCallId", None
                            )
                            content = getattr(event, "content", "") or ""
                            logger.info(
                                "%s event=tool_result tool_call=%s bytes=%d",
                                prefix,
                                tool_call_id or "-",
                                len(content.encode("utf-8")),
                            )
                        elif "THINKING" in et and not thinking_logged:
                            delta = getattr(event, "delta", "") or ""
                            if delta:
                                thinking_logged = True
                                logger.info(
                                    "%s event=thinking bytes=%d preview=%r",
                                    prefix,
                                    len(delta.encode("utf-8")),
                                    _safe_preview(delta, max_chars=160),
                                )

                        encoded = encoder.encode(event)
                        yield encoded
                    except Exception:
                        logger.exception("%s event=stream_error stage=encode_or_log", prefix)
                        raise
            except Exception:
                logger.exception("%s event=stream_error stage=agent_run", prefix)
                raise

        return StreamingResponse(event_generator(), media_type=encoder.get_content_type())

    return router

