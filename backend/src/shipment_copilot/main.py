import logging
from contextlib import asynccontextmanager

from ag_ui_adk import ADKAgent
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import select

from shipment_copilot.agent.factory import build_shipment_copilot_agent
from shipment_copilot.config import get_settings
from shipment_copilot.db import SessionLocal, engine
from shipment_copilot.infrastructure.models import Shipment
from shipment_copilot.integrations.aisstream.manager import get_aisstream_manager
from shipment_copilot.interfaces.api.aisstream import router as aisstream_router
from shipment_copilot.interfaces.api.agui_copilot import create_agui_copilot_router
from shipment_copilot.interfaces.api.health import router as health_router
from shipment_copilot.interfaces.api.live_voice import router as live_voice_router
from shipment_copilot.interfaces.api.read_aloud_tts import router as read_aloud_router
from shipment_copilot.interfaces.api.shipments import router as shipments_router

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)
_settings = get_settings()


async def _auto_start_ais_streams() -> None:
    """Start AIS streams for every shipment that has an MMSI configured."""
    if not (_settings.aisstream_api_key or "").strip():
        logger.warning("aisstream event=skip_auto_start reason=no_api_key")
        return
    try:
        async with SessionLocal() as session:
            result = await session.execute(
                select(Shipment).where(Shipment.mmsi.isnot(None), Shipment.mmsi != "")
            )
            shipments = result.scalars().all()

        manager = get_aisstream_manager()
        for s in shipments:
            mmsi = (s.mmsi or "").strip()
            if mmsi:
                logger.info("aisstream event=auto_start shipment=%s mmsi=%s", s.id, mmsi)
                await manager.start(shipment_id=s.id)
    except Exception:
        logger.exception("aisstream event=auto_start_failed")


@asynccontextmanager
async def lifespan(app: FastAPI):
    await _auto_start_ais_streams()
    yield
    await engine.dispose()


app = FastAPI(title=_settings.app_name, lifespan=lifespan)

origins = [o.strip() for o in _settings.cors_origins.split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(health_router)
app.include_router(shipments_router)
app.include_router(aisstream_router)
app.include_router(live_voice_router)
app.include_router(read_aloud_router)

_adk_agent = ADKAgent(
    adk_agent=build_shipment_copilot_agent(),
    app_name="dockie_copilot",
    user_id="demo-user",
    use_in_memory_services=True,
)

app.include_router(create_agui_copilot_router(_adk_agent))
