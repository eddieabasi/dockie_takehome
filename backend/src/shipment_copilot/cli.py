"""CLI workflows: fixture ingest, diagnostics."""

from __future__ import annotations

import argparse
import asyncio
import logging
import os
from pathlib import Path

from sqlalchemy import text

from shipment_copilot.application.ingest import ingest_malicious_sample, ingest_resource_pack
from shipment_copilot.db import SessionLocal, engine

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


async def cmd_ingest_fixtures(path: Path, replace: bool) -> None:
    async with SessionLocal() as session:
        counts = await ingest_resource_pack(session, path, replace=replace)
        await session.commit()
    logger.info("ingested: %s", counts)


async def cmd_ingest_malicious(path: Path) -> None:
    async with SessionLocal() as session:
        rid = await ingest_malicious_sample(session, path)
        await session.commit()
    logger.info("stored malicious fixture raw_ingest id=%s", rid)


async def cmd_diagnose() -> None:
    async with engine.connect() as conn:
        await conn.execute(text("SELECT 1"))
    logger.info("database connectivity OK")
    async with SessionLocal() as session:
        from sqlalchemy import func, select

        from shipment_copilot.infrastructure.models import RawIngest, Shipment

        sc = await session.scalar(select(func.count()).select_from(Shipment))
        rc = await session.scalar(select(func.count()).select_from(RawIngest))
    logger.info("shipments=%s raw_ingest=%s", sc, rc)


def main() -> None:
    parser = argparse.ArgumentParser(description="Shipment copilot CLI")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_ing = sub.add_parser("ingest-fixtures")
    p_ing.add_argument("--path", type=Path, required=True)
    p_ing.add_argument(
        "--replace",
        action="store_true",
        help="Truncate normalized + raw tables before import (demo reset).",
    )

    p_mal = sub.add_parser("ingest-malicious")
    p_mal.add_argument("--path", type=Path, required=True)

    sub.add_parser("diagnose-sources")

    args = parser.parse_args()
    if os.getenv("DATABASE_URL"):
        pass

    if args.cmd == "ingest-fixtures":
        asyncio.run(cmd_ingest_fixtures(args.path, args.replace))
    elif args.cmd == "ingest-malicious":
        asyncio.run(cmd_ingest_malicious(args.path))
    elif args.cmd == "diagnose-sources":
        asyncio.run(cmd_diagnose())


if __name__ == "__main__":
    main()
