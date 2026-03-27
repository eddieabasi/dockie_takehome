from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from shipment_copilot.application.progress import estimate_progress_for_list_row
from shipment_copilot.application.sanitize import api_text
from shipment_copilot.infrastructure.models import (
    Position,
    Shipment,
    SourceRecord,
    TrackingEvent,
    VoyageSignal,
)


def _age_seconds(ts: datetime | None) -> float | None:
    if ts is None:
        return None
    now = datetime.now(timezone.utc)
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=timezone.utc)
    return max(0.0, (now - ts).total_seconds())


async def list_shipments(session: AsyncSession) -> list[dict[str, Any]]:
    r = await session.execute(select(Shipment).order_by(Shipment.updated_at.desc()))
    rows = r.scalars().all()
    ids = [s.id for s in rows]
    pos_counts: dict[uuid.UUID, int] = {}
    if ids:
        cnt_r = await session.execute(
            select(Position.shipment_id, func.count(Position.id))
            .where(Position.shipment_id.in_(ids))
            .group_by(Position.shipment_id)
        )
        pos_counts = {row[0]: int(row[1]) for row in cnt_r.all()}

    return [
        {
            "id": str(s.id),
            "ref_code": s.ref_code,
            "vehicle_descriptor": api_text(s.vehicle_descriptor, max_len=512) or "",
            "vin": api_text(s.vin),
            "status": s.status,
            "origin_label": api_text(s.origin_label) or "",
            "dest_label": api_text(s.dest_label) or "",
            "vessel_name": api_text(s.vessel_name),
            "updated_at": s.updated_at.isoformat() if s.updated_at else None,
            "progress_percent": estimate_progress_for_list_row(
                s.status, pos_counts.get(s.id, 0)
            ),
        }
        for s in rows
    ]


async def get_shipment_detail(session: AsyncSession, sid: uuid.UUID) -> dict[str, Any] | None:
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
        return None

    positions = sorted(s.positions, key=lambda p: p.observed_at, reverse=True)
    latest = positions[0] if positions else None
    voyages = sorted(s.voyage_signals, key=lambda v: v.observed_at, reverse=True)
    latest_v = voyages[0] if voyages else None

    sources_r = await session.execute(select(SourceRecord))
    sources = {x.name: x for x in sources_r.scalars().all()}
    ais = sources.get("aisstream")
    sched = sources.get("sallaum_schedules")

    pos_fresh = _age_seconds(latest.observed_at) if latest else None
    pos_stale_hint = None
    if pos_fresh is not None and pos_fresh > 3600 * 48:
        pos_stale_hint = "Last AIS-style position is older than 48h; treat as possibly stale."

    return {
        "id": str(s.id),
        "ref_code": s.ref_code,
        "vehicle_descriptor": api_text(s.vehicle_descriptor, max_len=512) or "",
        "vin": api_text(s.vin),
        "status": s.status,
        "origin_label": api_text(s.origin_label) or "",
        "dest_label": api_text(s.dest_label) or "",
        "booked_at": s.booked_at.isoformat() if s.booked_at else None,
        "vessel_name": api_text(s.vessel_name),
        "imo": s.imo,
        "mmsi": s.mmsi,
        "latest_position": (
            {
                "latitude": latest.latitude,
                "longitude": latest.longitude,
                "speed_knots": latest.speed_knots,
                "course_degrees": latest.course_degrees,
                "observed_at": latest.observed_at.isoformat(),
                "source": latest.source,
                "destination_text": api_text(latest.destination_text),
                "age_seconds": pos_fresh,
                "staleness_note": pos_stale_hint,
            }
            if latest
            else None
        ),
        "latest_voyage": (
            {
                "destination_text": api_text(latest_v.destination_text) or "",
                "eta": latest_v.eta.isoformat() if latest_v.eta else None,
                "status": latest_v.status,
                "source": latest_v.source,
                "observed_at": latest_v.observed_at.isoformat(),
            }
            if latest_v
            else None
        ),
        "source_health": {
            "aisstream": _source_snapshot(ais),
            "sallaum_schedules": _source_snapshot(sched),
        },
        "recent_events": [
            {
                "event_type": e.event_type,
                "observed_at": e.observed_at.isoformat(),
                "source": e.source,
            }
            for e in sorted(s.events, key=lambda x: x.observed_at, reverse=True)[:8]
        ],
        "position_history": [
            {
                "latitude": p.latitude,
                "longitude": p.longitude,
                "observed_at": p.observed_at.isoformat(),
                "source": p.source,
            }
            for p in positions[:20]
        ],
    }


def _source_snapshot(src: SourceRecord | None) -> dict[str, Any] | None:
    if not src:
        return None
    return {
        "name": src.name,
        "source_class": src.source_class,
        "automation_safety": src.automation_safety,
        "business_safe_default": src.business_safe_default,
        "last_success_at": src.last_success_at.isoformat()
        if src.last_success_at
        else None,
        "source_status": src.source_status,
        "degraded_reason": src.degraded_reason,
    }


async def list_source_health(session: AsyncSession) -> list[dict[str, Any]]:
    r = await session.execute(select(SourceRecord).order_by(SourceRecord.name))
    return [
        {
            "name": s.name,
            "source_class": s.source_class,
            "automation_safety": s.automation_safety,
            "business_safe_default": s.business_safe_default,
            "role": s.role,
            "health_expectation": s.health_expectation,
            "fallback_behavior": s.fallback_behavior,
            "source_status": s.source_status,
            "last_success_at": s.last_success_at.isoformat()
            if s.last_success_at
            else None,
            "degraded_reason": s.degraded_reason,
        }
        for s in r.scalars().all()
    ]
