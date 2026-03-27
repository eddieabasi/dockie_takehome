from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from shipment_copilot.application.views import list_source_health
from shipment_copilot.db import get_session

router = APIRouter(tags=["health"])


@router.get("/health")
async def health():
    return {"status": "ok"}


@router.get("/ready")
async def ready(session: AsyncSession = Depends(get_session)):
    await session.execute(text("SELECT 1"))
    return {"status": "ready", "database": "connected"}


@router.get("/source-health")
async def source_health(session: AsyncSession = Depends(get_session)):
    return await list_source_health(session)
