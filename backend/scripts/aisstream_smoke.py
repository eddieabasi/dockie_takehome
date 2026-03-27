"""
AISStream Live smoke test.

Connects to AISStream (server-side websocket), subscribes to one of the shipments in our DB
that has an MMSI, and prints a few raw messages plus a parsed position summary.

Usage (from repo root):

  source backend/.venv/bin/activate
  export AISSTREAM_API_KEY=...
  export DATABASE_URL=postgresql+asyncpg://dockie:dockie@localhost:5432/dockie_copilot

  python backend/scripts/aisstream_smoke.py --count 5

  (PYTHONPATH=backend/src is optional — the script adds backend/src automatically.)
  python backend/scripts/aisstream_smoke.py --shipment-id <uuid> --count 5
  python backend/scripts/aisstream_smoke.py --mmsi 368207620 --count 5
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from datetime import datetime, timezone
from typing import Any

# Repo layout: backend/scripts/this_file.py → package root is backend/src
_backend_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_src = os.path.join(_backend_dir, "src")
if os.path.isdir(_src):
    sys.path.insert(0, _src)

from sqlalchemy import select

from shipment_copilot.config import get_settings
from shipment_copilot.db import SessionLocal
from shipment_copilot.infrastructure.models import Shipment
from shipment_copilot.integrations.aisstream.client import AisstreamClient
from shipment_copilot.integrations.aisstream.parse import parse_aisstream_position_message


async def _pick_shipment_with_mmsi(shipment_id: str | None) -> tuple[str, str]:
    async with SessionLocal() as session:
        if shipment_id:
            sh = await session.get(Shipment, shipment_id)
            if not sh:
                raise SystemExit(f"Shipment not found: {shipment_id}")
            mmsi = (sh.mmsi or "").strip()
            if not mmsi:
                raise SystemExit(f"Shipment has no MMSI: {shipment_id}")
            return str(sh.id), mmsi

        r = await session.execute(
            select(Shipment).where(Shipment.mmsi.is_not(None)).order_by(Shipment.updated_at.desc())
        )
        for sh in r.scalars().all():
            mmsi = (sh.mmsi or "").strip()
            if mmsi:
                return str(sh.id), mmsi

    raise SystemExit("No shipments with MMSI found in DB.")


def _print_header(*, shipment_id: str, mmsi: str, ws_url: str) -> None:
    print("AISStream smoke test")
    print(f"- shipment_id: {shipment_id}")
    print(f"- mmsi: {mmsi}")
    print(f"- ws_url: {ws_url}")
    print("")


async def main_async(args: argparse.Namespace) -> None:
    s = get_settings()
    api_key = (args.api_key or s.aisstream_api_key or os.environ.get("AISSTREAM_API_KEY") or "").strip()
    if not api_key:
        raise SystemExit("Missing AISSTREAM_API_KEY (set env var or pass --api-key).")

    if args.mmsi:
        shipment_id = args.shipment_id or "manual-mmsi"
        mmsi = str(args.mmsi).strip()
    else:
        shipment_id, mmsi = await _pick_shipment_with_mmsi(args.shipment_id)

    client = AisstreamClient(
        ws_url=s.aisstream_ws_url,
        api_key=api_key,
        bounding_boxes=s.aisstream_bounding_boxes,
        filter_message_types=s.aisstream_filter_message_types,
        ssl_verify=not args.insecure,
    )

    _print_header(shipment_id=shipment_id, mmsi=mmsi, ws_url=s.aisstream_ws_url)

    received = 0
    async for msg in client.stream_for_mmsi(mmsi=mmsi):
        received += 1
        print(f"--- message {received} @ {datetime.now(timezone.utc).isoformat()} ---")
        print(json.dumps(msg, indent=2)[:4000])

        parsed = parse_aisstream_position_message(shipment_id=shipment_id, message=msg)
        if parsed:
            print("parsed_position:", {
                "message_type": parsed.message_type,
                "mmsi": parsed.mmsi,
                "lat": parsed.lat,
                "lon": parsed.lon,
                "sog": parsed.speed_knots,
                "cog": parsed.course_degrees,
                "observed_at": parsed.observed_at.isoformat(),
            })
        else:
            print("parsed_position: None (not a position-like message or missing fields)")

        print("")
        if received >= args.count:
            break


def main() -> None:
    parser = argparse.ArgumentParser(description="AISStream websocket smoke test")
    parser.add_argument("--count", type=int, default=5)
    parser.add_argument("--shipment-id", type=str, default=None)
    parser.add_argument("--mmsi", type=str, default=None)
    parser.add_argument("--api-key", type=str, default=None)
    parser.add_argument(
        "--insecure",
        action="store_true",
        help="Disable SSL certificate verification (local debugging only).",
    )
    args = parser.parse_args()

    if args.count < 1 or args.count > 50:
        raise SystemExit("--count must be between 1 and 50")

    try:
        asyncio.run(main_async(args))
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    # Make it slightly easier to run from random cwd.
    if "PYTHONPATH" not in os.environ:
        sys.stderr.write("Tip: set PYTHONPATH=backend/src when running from repo root.\n")
    main()

