import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    DateTime,
    Float,
    ForeignKey,
    String,
    Text,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    pass


class RawIngest(Base):
    __tablename__ = "raw_ingest"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    source: Mapped[str] = mapped_column(String(128), index=True)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    received_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    capture_method: Mapped[str] = mapped_column(String(64), default="fixture_import")
    parse_status: Mapped[str] = mapped_column(String(32), default="ok")
    quarantine_reason: Mapped[str | None] = mapped_column(Text, nullable=True)


class SourceRecord(Base):
    """Policy + runtime health per upstream source."""

    __tablename__ = "sources"

    name: Mapped[str] = mapped_column(String(128), primary_key=True)
    source_class: Mapped[str] = mapped_column(String(64), nullable=False)
    automation_safety: Mapped[str] = mapped_column(String(64), nullable=False)
    business_safe_default: Mapped[str] = mapped_column(String(32), nullable=False)
    role: Mapped[str] = mapped_column(Text, nullable=False)
    health_expectation: Mapped[str] = mapped_column(Text, nullable=False)
    fallback_behavior: Mapped[str] = mapped_column(Text, nullable=False)
    source_status: Mapped[str] = mapped_column(String(32), default="healthy")
    last_success_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    degraded_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class Shipment(Base):
    __tablename__ = "shipments"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    ref_code: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    vehicle_descriptor: Mapped[str] = mapped_column(String(512), nullable=False)
    vin: Mapped[str | None] = mapped_column(String(32), nullable=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    origin_label: Mapped[str] = mapped_column(String(256), nullable=False)
    dest_label: Mapped[str] = mapped_column(String(256), nullable=False)
    booked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    vessel_name: Mapped[str | None] = mapped_column(String(256))
    imo: Mapped[str | None] = mapped_column(String(16))
    mmsi: Mapped[str | None] = mapped_column(String(16))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    positions: Mapped[list["Position"]] = relationship(back_populates="shipment")
    voyage_signals: Mapped[list["VoyageSignal"]] = relationship(
        back_populates="shipment"
    )
    events: Mapped[list["TrackingEvent"]] = relationship(back_populates="shipment")


class Position(Base):
    __tablename__ = "positions"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    shipment_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("shipments.id", ondelete="CASCADE"), index=True
    )
    latitude: Mapped[float] = mapped_column(Float, nullable=False)
    longitude: Mapped[float] = mapped_column(Float, nullable=False)
    speed_knots: Mapped[float | None] = mapped_column(Float)
    course_degrees: Mapped[float | None] = mapped_column(Float)
    observed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    source: Mapped[str] = mapped_column(String(64), nullable=False)
    destination_text: Mapped[str | None] = mapped_column(String(256))
    raw_ingest_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("raw_ingest.id"), nullable=True
    )

    shipment: Mapped["Shipment"] = relationship(back_populates="positions")


class VoyageSignal(Base):
    __tablename__ = "voyage_signals"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    shipment_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("shipments.id", ondelete="CASCADE"), index=True
    )
    destination_text: Mapped[str] = mapped_column(String(256))
    eta: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(String(64))
    source: Mapped[str] = mapped_column(String(64))
    observed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    raw_ingest_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("raw_ingest.id"), nullable=True
    )

    shipment: Mapped["Shipment"] = relationship(back_populates="voyage_signals")


class TrackingEvent(Base):
    __tablename__ = "tracking_events"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    shipment_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("shipments.id", ondelete="CASCADE"), index=True
    )
    event_type: Mapped[str] = mapped_column(String(64))
    detail: Mapped[dict[str, Any]] = mapped_column(JSONB)
    observed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    source: Mapped[str] = mapped_column(String(64))

    shipment: Mapped["Shipment"] = relationship(back_populates="events")


class EmailSubscription(Base):
    """User opt-in email alerts when a new live AIS position is written for a shipment."""

    __tablename__ = "email_subscriptions"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    shipment_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("shipments.id", ondelete="CASCADE"), index=True
    )
    email: Mapped[str] = mapped_column(String(256), nullable=False, index=True)
    active: Mapped[bool] = mapped_column(default=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
