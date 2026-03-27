from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from shipment_copilot.integrations.aisstream.types import AisstreamParsedPosition


def _coerce_dt(value: Any) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    if isinstance(value, (int, float)):
        # epoch seconds
        return datetime.fromtimestamp(float(value), tz=timezone.utc)
    if isinstance(value, str):
        s = value.strip()
        if not s:
            return None
        # AISStream sometimes emits Go-style timestamps like:
        # "2026-03-26 13:20:59.340739062 +0000 UTC"
        if s.endswith(" UTC") and " +" in s:
            s2 = s[: -len(" UTC")]
            # Truncate fractional seconds to microseconds if present.
            if "." in s2:
                left, right = s2.split(".", 1)
                frac, rest = right.split(" ", 1)
                frac = (frac[:6]).ljust(6, "0")
                s2 = f"{left}.{frac} {rest}"
            try:
                dt = datetime.strptime(s2, "%Y-%m-%d %H:%M:%S.%f %z")
            except ValueError:
                try:
                    dt = datetime.strptime(s2, "%Y-%m-%d %H:%M:%S %z")
                except ValueError:
                    dt = None
            if dt:
                return dt.astimezone(timezone.utc)
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        try:
            dt = datetime.fromisoformat(s)
        except ValueError:
            return None
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    return None


def _extract_observed_at(message: dict[str, Any]) -> datetime:
    md = message.get("Metadata") or message.get("MetaData") or {}
    # AISStream metadata formats have varied; try several candidates.
    for key in (
        "TimeUTC",
        "time_utc",
        "timestamp",
        "Timestamp",
        "MsgTime",
        "msgtime",
    ):
        dt = _coerce_dt(md.get(key))
        if dt:
            return dt
    return datetime.now(timezone.utc)


def _float_or_none(v: Any) -> float | None:
    if v is None:
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def parse_aisstream_position_message(
    *, shipment_id: str, message: dict[str, Any]
) -> AisstreamParsedPosition | None:
    """
    Parse AISStream websocket message into a normalized position.

    Expected envelope:
    {
      "MessageType": "PositionReport",
      "Metadata": {...},
      "Message": {"PositionReport": {...}}
    }
    """

    msg_type = str(message.get("MessageType") or "").strip()
    if not msg_type:
        return None
    body = (message.get("Message") or {}).get(msg_type) or {}
    if not isinstance(body, dict):
        return None

    # Common fields across position-like messages.
    mmsi = body.get("UserID")
    lat = body.get("Latitude")
    lon = body.get("Longitude")
    if mmsi is None or lat is None or lon is None:
        return None
    try:
        lat_f = float(lat)
        lon_f = float(lon)
    except (TypeError, ValueError):
        return None

    sog = _float_or_none(body.get("Sog"))
    cog = _float_or_none(body.get("Cog"))
    dest = body.get("Destination") or body.get("DestinationText") or body.get(
        "Destination_text"
    )
    if dest is not None:
        dest = str(dest)[:256]

    observed_at = _extract_observed_at(message)

    return AisstreamParsedPosition(
        shipment_id=str(shipment_id),
        mmsi=str(mmsi),
        lat=lat_f,
        lon=lon_f,
        speed_knots=sog,
        course_degrees=cog,
        observed_at=observed_at,
        destination_text=dest,
        raw_message=message,
        message_type=msg_type,
    )

