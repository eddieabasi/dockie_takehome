from __future__ import annotations

import json
import logging
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from shipment_copilot.infrastructure.models import (
    Position,
    RawIngest,
    Shipment,
    SourceRecord,
    TrackingEvent,
    VoyageSignal,
)

logger = logging.getLogger(__name__)


def _parse_ts(value: str | None) -> datetime | None:
    if not value:
        return None
    if value.endswith("Z"):
        value = value[:-1] + "+00:00"
    return datetime.fromisoformat(value)


async def ingest_resource_pack(
    session: AsyncSession, path: Path, *, replace: bool = False
) -> dict[str, int]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    counts = {
        "sources": 0,
        "shipments": 0,
        "positions": 0,
        "voyage_signals": 0,
        "events": 0,
        "raw_quarantine": 0,
        "raw_ok": 0,
    }

    if replace:
        await session.execute(delete(TrackingEvent))
        await session.execute(delete(VoyageSignal))
        await session.execute(delete(Position))
        await session.execute(delete(Shipment))
        await session.execute(delete(RawIngest))
        await session.execute(delete(SourceRecord))
        await session.flush()

    for src in raw.get("sources", []):
        row = SourceRecord(
            name=src["name"],
            source_class=src["source_class"],
            automation_safety=src["automation_safety"],
            business_safe_default=str(src["business_safe_default"]),
            role=src["role"],
            health_expectation=src["health_expectation"],
            fallback_behavior=src["fallback_behavior"],
            source_status="healthy",
            last_success_at=datetime.now(timezone.utc),
            degraded_reason=None,
        )
        await session.merge(row)
        counts["sources"] += 1

    for s in raw.get("shipments", []):
        sid = uuid.UUID(s["id"])
        sh = Shipment(
            id=sid,
            ref_code=s["ref_code"],
            vehicle_descriptor=s["vehicle_descriptor"],
            vin=s.get("vin"),
            status=s["status"],
            origin_label=s["origin_label"],
            dest_label=s["dest_label"],
            booked_at=_parse_ts(s.get("booked_at")),
            vessel_name=s.get("vessel_name"),
            imo=s.get("imo"),
            mmsi=s.get("mmsi"),
        )
        await session.merge(sh)
        counts["shipments"] += 1

    for p in raw.get("positions", []) + raw.get("stale_positions", []):
        raw_row = RawIngest(
            id=uuid.uuid4(),
            source=p.get("source", "unknown"),
            payload=p,
            capture_method="fixture_import",
            parse_status="ok",
            quarantine_reason=None,
        )
        session.add(raw_row)
        counts["raw_ok"] += 1
        sid = uuid.UUID(p["shipment_id"])
        pos = Position(
            id=uuid.uuid4(),
            shipment_id=sid,
            latitude=float(p["latitude"]),
            longitude=float(p["longitude"]),
            speed_knots=p.get("speed_knots"),
            course_degrees=p.get("course_degrees"),
            observed_at=_parse_ts(p["observed_at"]),
            source=p.get("source", "unknown"),
            destination_text=p.get("destination_text"),
            raw_ingest_id=raw_row.id,
        )
        session.add(pos)
        counts["positions"] += 1

    for v in raw.get("voyage_signals", []):
        raw_row = RawIngest(
            id=uuid.uuid4(),
            source=v.get("source", "unknown"),
            payload=v,
            capture_method="fixture_import",
            parse_status="ok",
            quarantine_reason=None,
        )
        session.add(raw_row)
        counts["raw_ok"] += 1
        vs = VoyageSignal(
            id=uuid.uuid4(),
            shipment_id=uuid.UUID(v["shipment_id"]),
            destination_text=v["destination_text"],
            eta=_parse_ts(v.get("eta")),
            status=v["status"],
            source=v.get("source", "unknown"),
            observed_at=_parse_ts(v["observed_at"]),
            raw_ingest_id=raw_row.id,
        )
        session.add(vs)
        counts["voyage_signals"] += 1

    for e in raw.get("tracking_events", []):
        ev = TrackingEvent(
            id=uuid.uuid4(),
            shipment_id=uuid.UUID(e["shipment_id"]),
            event_type=e["event_type"],
            detail=e.get("detail") or {},
            observed_at=_parse_ts(e["observed_at"]),
            source=e.get("source", "unknown"),
        )
        session.add(ev)
        counts["events"] += 1

    for m in raw.get("malformed_records", []):
        payload = m.get("record", m)
        raw_row = RawIngest(
            id=uuid.uuid4(),
            source="malformed_fixture",
            payload=payload if isinstance(payload, dict) else {"value": payload},
            capture_method="fixture_import",
            parse_status="quarantine",
            quarantine_reason=m.get("description", "malformed upstream record"),
        )
        session.add(raw_row)
        counts["raw_quarantine"] += 1

    await session.flush()
    logger.info("ingest complete %s", counts)
    return counts


async def ingest_malicious_sample(session: AsyncSession, path: Path) -> uuid.UUID:
    """Store challenge malicious payload as raw-only ingest (no normalized rows)."""

    doc = json.loads(path.read_text(encoding="utf-8"))
    rid = uuid.uuid4()
    row = RawIngest(
        id=rid,
        source=doc.get("source", "untrusted"),
        payload=doc.get("payload", {}),
        capture_method="security_fixture",
        parse_status="quarantine",
        quarantine_reason="malicious_safe_handling_fixture",
    )
    session.add(row)
    await session.flush()
    return rid
