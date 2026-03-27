from __future__ import annotations

import asyncio
import logging
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select

from shipment_copilot.config import get_settings
from shipment_copilot.db import SessionLocal
from shipment_copilot.infrastructure.models import Position, RawIngest, Shipment, SourceRecord
from shipment_copilot.integrations.aisstream.client import AisstreamClient
from shipment_copilot.integrations.aisstream.parse import parse_aisstream_position_message

logger = logging.getLogger(__name__)

_RECONNECT_INITIAL_DELAY_S = 5
_RECONNECT_MAX_DELAY_S = 120


@dataclass
class AisstreamStreamStatus:
    shipment_id: str
    running: bool
    mmsi: str | None
    started_at: str | None
    last_message_at: str | None
    last_position_write_at: str | None
    last_error: str | None


class AisstreamManager:
    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._status: dict[str, AisstreamStreamStatus] = {}

    async def start(self, *, shipment_id: uuid.UUID) -> AisstreamStreamStatus:
        sid = str(shipment_id)
        async with self._lock:
            existing = self._tasks.get(sid)
            if existing and not existing.done():
                return self._status.get(sid) or AisstreamStreamStatus(
                    shipment_id=sid,
                    running=True,
                    mmsi=None,
                    started_at=None,
                    last_message_at=None,
                    last_position_write_at=None,
                    last_error=None,
                )
            task = asyncio.create_task(self._run_stream(shipment_id=shipment_id))
            self._tasks[sid] = task
            return self._status.get(sid) or AisstreamStreamStatus(
                shipment_id=sid,
                running=True,
                mmsi=None,
                started_at=datetime.now(timezone.utc).isoformat(),
                last_message_at=None,
                last_position_write_at=None,
                last_error=None,
            )

    async def stop(self, *, shipment_id: uuid.UUID) -> AisstreamStreamStatus:
        sid = str(shipment_id)
        async with self._lock:
            t = self._tasks.get(sid)
            if t and not t.done():
                t.cancel()
            st = self._status.get(sid) or AisstreamStreamStatus(
                shipment_id=sid,
                running=False,
                mmsi=None,
                started_at=None,
                last_message_at=None,
                last_position_write_at=None,
                last_error=None,
            )
            st.running = False
            self._status[sid] = st
            return st

    async def refresh(self, *, shipment_id: uuid.UUID) -> AisstreamStreamStatus:
        await self.stop(shipment_id=shipment_id)
        return await self.start(shipment_id=shipment_id)

    async def status(self, *, shipment_id: uuid.UUID) -> AisstreamStreamStatus:
        sid = str(shipment_id)
        async with self._lock:
            t = self._tasks.get(sid)
            st = self._status.get(sid)
            if not st:
                return AisstreamStreamStatus(
                    shipment_id=sid,
                    running=bool(t and not t.done()),
                    mmsi=None,
                    started_at=None,
                    last_message_at=None,
                    last_position_write_at=None,
                    last_error=None,
                )
            st.running = bool(t and not t.done())
            self._status[sid] = st
            return st

    async def status_all(self) -> list[AisstreamStreamStatus]:
        """Return current status for every tracked shipment."""
        async with self._lock:
            result = []
            for sid, st in self._status.items():
                t = self._tasks.get(sid)
                st.running = bool(t and not t.done())
                result.append(st)
            return list(result)

    async def _set_source_health(
        self, *, status: str, last_success_at: datetime | None, degraded_reason: str | None
    ) -> None:
        async with SessionLocal() as session:
            row = await session.get(SourceRecord, "aisstream")
            if row is None:
                row = SourceRecord(
                    name="aisstream",
                    source_class="public_api_terms",
                    automation_safety="moderate",
                    business_safe_default="yes_with_caution",
                    role="Live AIS websocket positions (on-demand)",
                    health_expectation="Best-effort; may drop or throttle; no SLA",
                    fallback_behavior="Use last known position and label stale; allow manual refresh.",
                    source_status=status,
                    last_success_at=last_success_at,
                    degraded_reason=degraded_reason,
                )
                session.add(row)
            else:
                row.source_status = status
                row.last_success_at = last_success_at or row.last_success_at
                row.degraded_reason = degraded_reason
            await session.commit()

    async def _run_stream(self, *, shipment_id: uuid.UUID) -> None:
        """Outer loop: reconnects with exponential backoff until cancelled."""
        sid = str(shipment_id)
        retry_delay = _RECONNECT_INITIAL_DELAY_S
        attempt = 0

        while True:
            attempt += 1
            try:
                await self._run_stream_once(shipment_id=shipment_id)
                # Stream ended cleanly (WebSocket closed by server) — reconnect.
                logger.info("aisstream shipment=%s attempt=%d stream closed cleanly, reconnecting in %ds", sid, attempt, retry_delay)
            except asyncio.CancelledError:
                async with self._lock:
                    st = self._status.get(sid)
                    if st:
                        st.running = False
                        self._status[sid] = st
                raise
            except Exception as exc:
                logger.warning("aisstream shipment=%s attempt=%d error=%r, reconnecting in %ds", sid, attempt, exc, retry_delay)

            async with self._lock:
                st = self._status.get(sid)
                if st:
                    st.running = False
                    self._status[sid] = st

            await asyncio.sleep(retry_delay)
            retry_delay = min(retry_delay * 2, _RECONNECT_MAX_DELAY_S)

            async with self._lock:
                st = self._status.get(sid)
                if st:
                    st.running = True
                    self._status[sid] = st

    async def _run_stream_once(self, *, shipment_id: uuid.UUID) -> None:
        """Single connection attempt: connect, stream messages, return when closed."""
        sid = str(shipment_id)
        now_iso = datetime.now(timezone.utc).isoformat()
        async with self._lock:
            self._status[sid] = AisstreamStreamStatus(
                shipment_id=sid,
                running=True,
                mmsi=None,
                started_at=now_iso,
                last_message_at=None,
                last_position_write_at=(
                    self._status[sid].last_position_write_at
                    if sid in self._status else None
                ),
                last_error=None,
            )

        async with SessionLocal() as session:
            sh = await session.get(Shipment, shipment_id)
            mmsi = (sh.mmsi or "").strip() if sh else ""
        if not mmsi:
            async with self._lock:
                st = self._status[sid]
                st.running = False
                st.last_error = "Shipment has no MMSI; cannot subscribe to AISStream."
                self._status[sid] = st
            await self._set_source_health(
                status="degraded",
                last_success_at=None,
                degraded_reason="No MMSI configured for shipment; cannot stream AIS.",
            )
            # No point retrying without MMSI — cancel the outer loop.
            raise asyncio.CancelledError("No MMSI; stopping reconnect loop.")

        settings = get_settings()
        if not getattr(settings, "aisstream_api_key", "").strip():
            async with self._lock:
                st = self._status[sid]
                st.running = False
                st.mmsi = mmsi
                st.last_error = "AISSTREAM_API_KEY is not configured."
                self._status[sid] = st
            await self._set_source_health(
                status="degraded",
                last_success_at=None,
                degraded_reason="Missing AISSTREAM_API_KEY env var.",
            )
            raise asyncio.CancelledError("No API key; stopping reconnect loop.")

        client = AisstreamClient(
            ws_url=settings.aisstream_ws_url,
            api_key=settings.aisstream_api_key,
            bounding_boxes=settings.aisstream_bounding_boxes,
            filter_message_types=settings.aisstream_filter_message_types,
            ssl_verify=settings.aisstream_ssl_verify,
        )

        async with self._lock:
            st = self._status[sid]
            st.mmsi = mmsi
            self._status[sid] = st

        await self._set_source_health(
            status="healthy", last_success_at=datetime.now(timezone.utc), degraded_reason=None
        )

        async for msg in client.stream_for_mmsi(mmsi=mmsi):
            now = datetime.now(timezone.utc)
            async with self._lock:
                st = self._status[sid]
                st.last_message_at = now.isoformat()
                st.last_error = None
                self._status[sid] = st

            parsed = parse_aisstream_position_message(shipment_id=sid, message=msg)
            async with SessionLocal() as session:
                raw_row = RawIngest(
                    id=uuid.uuid4(),
                    source="aisstream",
                    payload=msg,
                    capture_method="aisstream_live",
                    parse_status="ok" if parsed else "quarantine",
                    quarantine_reason=None if parsed else "unparseable_or_missing_lat_lon",
                )
                session.add(raw_row)

                if parsed:
                    # De-dupe: skip if we already wrote a very recent point.
                    from datetime import timedelta

                    min_interval = max(
                        1, int(getattr(get_settings(), "aisstream_min_write_interval_seconds", 15))
                    )
                    since = now - timedelta(seconds=min_interval)

                    r = await session.execute(
                        select(Position)
                        .where(
                            Position.shipment_id == shipment_id,
                            Position.source == "aisstream",
                            Position.observed_at >= since,
                        )
                        .order_by(Position.observed_at.desc())
                        .limit(1)
                    )
                    recent = r.scalar_one_or_none()
                    if not recent:
                        pos = Position(
                            id=uuid.uuid4(),
                            shipment_id=shipment_id,
                            latitude=parsed.lat,
                            longitude=parsed.lon,
                            speed_knots=parsed.speed_knots,
                            course_degrees=parsed.course_degrees,
                            observed_at=parsed.observed_at,
                            source="aisstream",
                            destination_text=parsed.destination_text,
                            raw_ingest_id=raw_row.id,
                        )
                        session.add(pos)
                        async with self._lock:
                            st = self._status[sid]
                            st.last_position_write_at = now.isoformat()
                            self._status[sid] = st

                await session.commit()
            await self._set_source_health(
                status="healthy", last_success_at=now, degraded_reason=None
            )
            if parsed and not recent:
                asyncio.create_task(
                    _notify_subscribers(shipment_id=shipment_id, parsed=parsed)
                )


async def _notify_subscribers(
    *,
    shipment_id: uuid.UUID,
    parsed: Any,
) -> None:
    """Fire-and-forget: email every active subscriber for this shipment."""
    from sqlalchemy import select as sa_select

    from shipment_copilot.infrastructure.models import EmailSubscription
    from shipment_copilot.integrations.email.sender import send_position_update

    try:
        settings = get_settings()
        async with SessionLocal() as session:
            r = await session.execute(
                sa_select(EmailSubscription, Shipment)
                .join(Shipment, Shipment.id == EmailSubscription.shipment_id)
                .where(
                    EmailSubscription.shipment_id == shipment_id,
                    EmailSubscription.active.is_(True),
                )
            )
            rows = r.all()

        for sub, ship in rows:
            await send_position_update(
                to_email=sub.email,
                ref_code=ship.ref_code,
                vehicle=ship.vehicle_descriptor,
                vessel_name=ship.vessel_name,
                lat=parsed.lat,
                lon=parsed.lon,
                speed_knots=parsed.speed_knots,
                course_degrees=parsed.course_degrees,
                observed_at=parsed.observed_at.isoformat()
                if hasattr(parsed.observed_at, "isoformat")
                else str(parsed.observed_at),
                from_address=settings.email_from or "Dockie Updates <updates@dockie.io>",
                api_key=settings.resend_api_key or "",
            )
    except Exception:
        logger.exception("email event=notify_error shipment=%s", shipment_id)


_manager = AisstreamManager()


def get_aisstream_manager() -> AisstreamManager:
    return _manager

