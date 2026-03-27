import uuid

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from shipment_copilot.application.views import get_shipment_detail, list_shipments, list_source_health
from shipment_copilot.db import get_session

router = APIRouter(prefix="/shipments", tags=["shipments"])


@router.get("")
async def shipments_list(session: AsyncSession = Depends(get_session)):
    return await list_shipments(session)


@router.get("/{shipment_id}")
async def shipment_detail(
    shipment_id: uuid.UUID, session: AsyncSession = Depends(get_session)
):
    data = await get_shipment_detail(session, shipment_id)
    if not data:
        raise HTTPException(status_code=404, detail="Shipment not found")
    return data
