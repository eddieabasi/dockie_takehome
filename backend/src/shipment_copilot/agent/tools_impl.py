"""ADK tools: grounded reads from Postgres. Active shipment comes from request state (header)."""

from __future__ import annotations

import asyncio
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from google.adk.tools import ToolContext
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from shipment_copilot.application.progress import estimate_progress_from_position_count
from shipment_copilot.config import get_settings
from shipment_copilot.db import SessionLocal
from shipment_copilot.infrastructure.models import (
    EmailSubscription,
    Position,
    Shipment,
    SourceRecord,
    TrackingEvent,
    VoyageSignal,
)
from shipment_copilot.integrations.aisstream.manager import get_aisstream_manager

# Age threshold above which a missing or old AIS DB row triggers a stream refresh recommendation.
STALE_THRESHOLD_S = 24 * 3600  # 24 hours


def _require_shipment_id(ctx: ToolContext) -> uuid.UUID:
    state = ctx.state or {}
    headers = state.get("headers") or {}
    raw = headers.get("shipment_id") or state.get("shipment_id")
    if not raw:
        raise ValueError(
            "No active shipment in session. The UI must send x-shipment-id header."
        )
    return uuid.UUID(str(raw))


async def get_active_shipment_facts(tool_context: ToolContext) -> dict[str, Any]:
    """Return structured, database-backed facts for the active shipment (vessel, route, latest AIS, voyage, sources)."""

    sid = _require_shipment_id(tool_context)
    async with SessionLocal() as session:
        return await _facts(session, sid)


async def _facts(session: AsyncSession, sid: uuid.UUID) -> dict[str, Any]:
    r = await session.execute(
        select(Shipment)
        .options(
            selectinload(Shipment.positions),
            selectinload(Shipment.voyage_signals),
            selectinload(Shipment.events),
        )
        .where(Shipment.id == sid)
    )
    s = r.scalar_one_or_none()
    if not s:
        return {"error": "Shipment not found", "shipment_id": str(sid)}

    positions = sorted(s.positions, key=lambda p: p.observed_at, reverse=True)
    latest = positions[0] if positions else None
    voyages = sorted(s.voyage_signals, key=lambda v: v.observed_at, reverse=True)
    latest_v = voyages[0] if voyages else None
    now = datetime.now(timezone.utc)

    pos_note = None
    if latest:
        age = (now - latest.observed_at).total_seconds()
        if age > 3600 * 72:
            pos_note = (
                f"Latest position is {int(age // 3600)}h old — may be stale for tactical navigation."
            )

    settings = get_settings()
    key_ok = bool((settings.aisstream_api_key or "").strip())
    aisstream_db_rows = sorted(
        [p for p in s.positions if p.source == "aisstream"],
        key=lambda p: p.observed_at,
        reverse=True,
    )
    latest_ais_db = aisstream_db_rows[0] if aisstream_db_rows else None
    st = await get_aisstream_manager().status(shipment_id=sid)

    live_notes: list[str] = []
    if not key_ok:
        live_notes.append(
            "AISSTREAM_API_KEY is not set on this API server — live AIS ingestion is off. "
            "Running aisstream_smoke.py (or any external script) only prints AIS; it does not update this database."
        )
    elif st.last_error:
        live_notes.append(f"Live AIS worker last error: {st.last_error}")
    elif not st.running:
        live_notes.append(
            "Live AIS stream task is not running; refresh_aisstream_updates may have exited. "
            "Database positions may remain demo/fixture data until the stream connects and writes."
        )
    elif st.running and latest_ais_db and (now - latest_ais_db.observed_at).total_seconds() > 3600:
        live_notes.append(
            "Stream reports running but the newest aisstream-sourced row in DB is over 1h old — "
            "MMSI may be wrong, AIS may be quiet, or writes may be throttled."
        )

    sub_result = await session.execute(
        select(EmailSubscription.email).where(
            EmailSubscription.shipment_id == sid,
            EmailSubscription.active.is_(True),
        )
    )
    active_subscribers: list[str] = list(sub_result.scalars().all())

    out: dict[str, Any] = {
        "shipment_id": str(s.id),
        "ref_code": s.ref_code,
        "vehicle": s.vehicle_descriptor,
        "status": s.status,
        "origin": s.origin_label,
        "destination": s.dest_label,
        "vessel": {
            "name": s.vessel_name,
            "imo": s.imo,
            "mmsi": s.mmsi,
        },
        "latest_position": (
            {
                "lat": latest.latitude,
                "lon": latest.longitude,
                "speed_knots": latest.speed_knots,
                "course_degrees": latest.course_degrees,
                "observed_at": latest.observed_at.isoformat(),
                "source": latest.source,
                "destination_text": latest.destination_text,
                "freshness_note": pos_note,
            }
            if latest
            else None
        ),
        "latest_voyage_signal": (
            {
                "destination_text": latest_v.destination_text,
                "eta": latest_v.eta.isoformat() if latest_v.eta else None,
                "status": latest_v.status,
                "source": latest_v.source,
                "observed_at": latest_v.observed_at.isoformat(),
            }
            if latest_v
            else None
        ),
        "recent_events": [
            {
                "type": e.event_type,
                "at": e.observed_at.isoformat(),
                "source": e.source,
            }
            for e in sorted(s.events, key=lambda x: x.observed_at, reverse=True)[:6]
        ],
        "position_history": [
            {"lat": p.latitude, "lon": p.longitude, "at": p.observed_at.isoformat()}
            for p in positions[:12]
        ],
        "aisstream_live": {
            "api_key_configured": key_ok,
            "stream_running": st.running,
            "stream_mmsi": st.mmsi,
            "last_message_at": st.last_message_at,
            "last_position_write_at": st.last_position_write_at,
            "stream_last_error": st.last_error,
            "newest_aisstream_sourced_row_in_database": (
                {
                    "lat": latest_ais_db.latitude,
                    "lon": latest_ais_db.longitude,
                    "speed_knots": latest_ais_db.speed_knots,
                    "course_degrees": latest_ais_db.course_degrees,
                    "observed_at": latest_ais_db.observed_at.isoformat(),
                }
                if latest_ais_db
                else None
            ),
            "ais_position_age_seconds": (
                round((now - latest_ais_db.observed_at).total_seconds())
                if latest_ais_db
                else None
            ),
            "recommended_action": (
                "call_refresh_aisstream_updates"
                if key_ok and (
                    latest_ais_db is None
                    or (now - latest_ais_db.observed_at).total_seconds() > STALE_THRESHOLD_S
                )
                else None
            ),
            "ingestion_note": (
                "Live positions are written only by this API's AisstreamManager. "
                "External CLI/WebSocket tests do not update Postgres for the copilot."
            ),
            "interpretation": " ".join(live_notes) if live_notes else None,
        },
        "active_email_subscriptions": active_subscribers,
    }
    return out


async def describe_reliability_and_sources(tool_context: ToolContext) -> dict[str, Any]:
    """Explain how much to trust automation for AIS vs schedule sources (policy metadata)."""

    _require_shipment_id(tool_context)
    return {
        "aisstream": {
            "source_class": "public_api_terms",
            "automation_safety": "moderate",
            "business_safe_default": "yes_with_caution",
            "guidance": "Best-effort movement; can lag or drop; never treat as sole navigation authority.",
        },
        "sallaum_schedules": {
            "source_class": "public_api_terms",
            "automation_safety": "fragile_scraper",
            "business_safe_default": "yes_if_monitored",
            "guidance": "Route intent / ETA hints; parsers break; corroborate with operational updates.",
        },
        "fixture_shipments": {
            "source_class": "open_data",
            "automation_safety": "high",
            "guidance": "Synthetic demo data for this MVP.",
        },
    }


async def get_aisstream_update_status(tool_context: ToolContext) -> dict[str, Any]:
    """Return AISStream live status + latest stored AIS position age for the active shipment."""

    sid = _require_shipment_id(tool_context)
    st = await get_aisstream_manager().status(shipment_id=sid)

    now = datetime.now(timezone.utc)
    async with SessionLocal() as session:
        pr = await session.execute(
            select(Position)
            .where(Position.shipment_id == sid, Position.source == "aisstream")
            .order_by(Position.observed_at.desc())
            .limit(1)
        )
        latest = pr.scalar_one_or_none()
        src = await session.get(SourceRecord, "aisstream")

    latest_age = None
    latest_pos = None
    if latest:
        latest_age = max(0.0, (now - latest.observed_at).total_seconds())
        latest_pos = {
            "lat": latest.latitude,
            "lon": latest.longitude,
            "speed_knots": latest.speed_knots,
            "course_degrees": latest.course_degrees,
            "observed_at": latest.observed_at.isoformat(),
        }

    src_snapshot = None
    if src:
        src_snapshot = {
            "name": src.name,
            "source_status": src.source_status,
            "last_success_at": src.last_success_at.isoformat() if src.last_success_at else None,
            "degraded_reason": src.degraded_reason,
        }

    return {
        "shipment_id": str(sid),
        "stream": {
            "running": st.running,
            "mmsi": st.mmsi,
            "started_at": st.started_at,
            "last_message_at": st.last_message_at,
            "last_position_write_at": st.last_position_write_at,
            "last_error": st.last_error,
        },
        "latest_ais_position": latest_pos,
        "latest_ais_position_age_seconds": latest_age,
        "source_health": src_snapshot,
    }


async def refresh_aisstream_updates(tool_context: ToolContext) -> dict[str, Any]:
    """Stop+start AISStream subscription for the active shipment (best-effort)."""

    sid = _require_shipment_id(tool_context)
    key_ok = bool((get_settings().aisstream_api_key or "").strip())
    await get_aisstream_manager().refresh(shipment_id=sid)
    # Let the background task hit API-key / MMSI checks so status reflects reality.
    if key_ok:
        await asyncio.sleep(0.3)
    st = await get_aisstream_manager().status(shipment_id=sid)
    return {
        "shipment_id": str(sid),
        "api_key_configured": key_ok,
        "refreshed": True,
        "stream": {
            "running": st.running,
            "mmsi": st.mmsi,
            "started_at": st.started_at,
            "last_message_at": st.last_message_at,
            "last_position_write_at": st.last_position_write_at,
            "last_error": st.last_error,
        },
        "follow_up": (
            "If stream.running is false, no live AIS is being written — get_active_shipment_facts will "
            "still show database/demo positions. Set AISSTREAM_API_KEY for the API process (e.g. Docker .env)."
            if not st.running
            else "Stream task is running; new positions appear in DB as messages arrive (may take seconds). "
            "Call get_active_shipment_facts again after a short wait."
        ),
    }


async def get_changes_since(tool_context: ToolContext, hours: int = 24) -> dict[str, Any]:
    """List tracking events and new positions in the last N hours (default 24)."""

    sid = _require_shipment_id(tool_context)
    since = datetime.now(timezone.utc) - timedelta(hours=max(1, min(hours, 168)))
    async with SessionLocal() as session:
        ev = await session.execute(
            select(TrackingEvent)
            .where(
                TrackingEvent.shipment_id == sid,
                TrackingEvent.observed_at >= since,
            )
            .order_by(TrackingEvent.observed_at.desc())
        )
        events = ev.scalars().all()
        pr = await session.execute(
            select(Position)
            .where(
                Position.shipment_id == sid,
                Position.observed_at >= since,
            )
            .order_by(Position.observed_at.desc())
        )
        pos = pr.scalars().all()
    return {
        "since_iso": since.isoformat(),
        "events": [
            {"type": e.event_type, "at": e.observed_at.isoformat(), "source": e.source}
            for e in events
        ],
        "positions": [
            {
                "at": p.observed_at.isoformat(),
                "lat": p.latitude,
                "lon": p.longitude,
                "source": p.source,
            }
            for p in pos
        ],
    }


async def show_shipment_map_card(tool_context: ToolContext) -> dict[str, Any]:
    """Prepare map payload for the UI (Generative UI). Uses DB only — do not invent coordinates."""

    sid = _require_shipment_id(tool_context)
    async with SessionLocal() as session:
        facts = await _facts(session, sid)
        if "error" in facts:
            return facts
        hist = facts.get("position_history") or []
        route = [[p["lon"], p["lat"]] for p in reversed(hist)]
        lp = facts.get("latest_position") or {}
        center_lon = lp.get("lon")
        center_lat = lp.get("lat")
        if center_lon is None and route:
            center_lon, center_lat = route[-1][0], route[-1][1]
        pos_src = (lp.get("source") or "").lower()
        # AIS reports the carrying vessel’s position; other sources imply ground / yard tracking.
        marker_icon = "vessel" if pos_src == "aisstream" else "vehicle"

        return {
            "component": "ShipmentMapCard",
            "title": facts.get("vehicle"),
            "status": facts.get("status"),
            "vessel_name": (facts.get("vessel") or {}).get("name"),
            "marker_icon": marker_icon,
            "center": {"lat": center_lat, "lon": center_lon},
            "route_geojson": {
                "type": "LineString",
                "coordinates": route,
            },
            "marker": {"lat": center_lat, "lon": center_lon},
            "caption": lp.get("destination_text"),
            "observed_at": lp.get("observed_at"),
            "freshness_note": lp.get("freshness_note"),
            "progress_percent": _estimate_progress(route),
            "sources_mentioned": [
                lp.get("source"),
                (facts.get("latest_voyage_signal") or {}).get("source"),
            ],
        }


def _estimate_progress(route: list[list[float]]) -> int | None:
    return estimate_progress_from_position_count(len(route))


# ── Email subscription tools ───────────────────────────────────────────────

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


async def subscribe_to_position_updates(
    email: str,
    tool_context: ToolContext,
) -> dict[str, Any]:
    """Subscribe the user to email notifications when a new live AIS position is written for this shipment.

    Call this when the user provides their email and agrees to receive AIS position alerts.
    Returns a confirmation or an error message.
    """
    sid = _require_shipment_id(tool_context)
    email = email.strip().lower()
    if not _EMAIL_RE.match(email):
        return {"error": "Invalid email address. Please ask the user to provide a valid email."}

    async with SessionLocal() as session:
        from sqlalchemy import select as sa_select

        from shipment_copilot.infrastructure.models import EmailSubscription

        existing = (
            await session.execute(
                sa_select(EmailSubscription).where(
                    EmailSubscription.shipment_id == sid,
                    EmailSubscription.email == email,
                )
            )
        ).scalar_one_or_none()

        if existing:
            if existing.active:
                return {
                    "already_subscribed": True,
                    "email": email,
                    "message": f"{email} is already subscribed to updates for this shipment.",
                }
            existing.active = True
            await session.commit()
            return {
                "reactivated": True,
                "email": email,
                "message": f"Reactivated email updates for {email}.",
            }

        sub = EmailSubscription(
            id=uuid.uuid4(),
            shipment_id=sid,
            email=email,
            active=True,
        )
        session.add(sub)
        await session.commit()

    return {
        "subscribed": True,
        "email": email,
        "message": (
            f"Subscribed. {email} will receive an email each time a new live AIS position "
            "is recorded for this shipment. To unsubscribe, just ask."
        ),
    }


async def unsubscribe_from_position_updates(
    email: str,
    tool_context: ToolContext,
) -> dict[str, Any]:
    """Unsubscribe an email address from AIS position notifications for this shipment."""
    sid = _require_shipment_id(tool_context)
    email = email.strip().lower()

    async with SessionLocal() as session:
        from sqlalchemy import select as sa_select

        from shipment_copilot.infrastructure.models import EmailSubscription

        sub = (
            await session.execute(
                sa_select(EmailSubscription).where(
                    EmailSubscription.shipment_id == sid,
                    EmailSubscription.email == email,
                    EmailSubscription.active.is_(True),
                )
            )
        ).scalar_one_or_none()

        if not sub:
            return {"not_found": True, "message": f"{email} is not subscribed for this shipment."}

        sub.active = False
        await session.commit()

    return {
        "unsubscribed": True,
        "email": email,
        "message": f"{email} has been unsubscribed from position updates for this shipment.",
    }
