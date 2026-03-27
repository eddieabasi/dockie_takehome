import uuid

from fastapi import APIRouter, HTTPException

from shipment_copilot.integrations.aisstream.manager import get_aisstream_manager

router = APIRouter(prefix="/aisstream", tags=["aisstream"])


def _as_dict(status):
    return {
        "shipment_id": status.shipment_id,
        "running": status.running,
        "mmsi": status.mmsi,
        "started_at": status.started_at,
        "last_message_at": status.last_message_at,
        "last_position_write_at": status.last_position_write_at,
        "last_error": status.last_error,
    }


@router.post("/start")
async def start(shipment_id: uuid.UUID):
    st = await get_aisstream_manager().start(shipment_id=shipment_id)
    if st.last_error and not st.running:
        raise HTTPException(status_code=400, detail=st.last_error)
    return _as_dict(st)


@router.post("/stop")
async def stop(shipment_id: uuid.UUID):
    st = await get_aisstream_manager().stop(shipment_id=shipment_id)
    return _as_dict(st)


@router.post("/refresh")
async def refresh(shipment_id: uuid.UUID):
    st = await get_aisstream_manager().refresh(shipment_id=shipment_id)
    if st.last_error and not st.running:
        raise HTTPException(status_code=400, detail=st.last_error)
    return _as_dict(st)


@router.get("/status")
async def status(shipment_id: uuid.UUID):
    st = await get_aisstream_manager().status(shipment_id=shipment_id)
    return _as_dict(st)


@router.get("/status/all")
async def status_all():
    statuses = await get_aisstream_manager().status_all()
    return [_as_dict(st) for st in statuses]

