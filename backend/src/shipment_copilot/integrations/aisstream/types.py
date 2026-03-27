from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any


@dataclass(frozen=True)
class AisstreamParsedPosition:
    shipment_id: str
    mmsi: str
    lat: float
    lon: float
    speed_knots: float | None
    course_degrees: float | None
    observed_at: datetime
    destination_text: str | None
    raw_message: dict[str, Any]
    message_type: str

