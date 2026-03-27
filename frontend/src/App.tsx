import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HealthDashboard } from "./components/HealthDashboard";
import { ShipmentProgressBar } from "./components/ShipmentProgressBar";
import { TrackingChat } from "./components/TrackingChat";
import {
  IconChevronLeft,
  IconChevronRight,
  IconHealth,
  IconSearch,
  IconShipments,
} from "./icons";

type View = "shipments" | "health";

type Shipment = {
  id: string;
  ref_code: string;
  vehicle_descriptor: string;
  vin?: string | null;
  status: string;
  origin_label: string;
  dest_label: string;
  vessel_name: string | null;
  progress_percent: number;
};

type Detail = Shipment & {
  latest_position: Record<string, unknown> | null;
  latest_voyage: Record<string, unknown> | null;
  source_health: Record<string, unknown>;
};

const API_BASE = import.meta.env.VITE_API_BASE ?? "/api";

function formatShipmentStatusLabel(status: string): string {
  return status.replace(/_/g, " ");
}

function formatEta(raw: string | undefined): string {
  if (!raw) return "—";
  try {
    return new Date(raw).toLocaleString("en-US", {
      month: "short", day: "numeric", year: "numeric",
      hour: "2-digit", minute: "2-digit",
      timeZone: "UTC", timeZoneName: "short",
    });
  } catch {
    return raw;
  }
}

export default function App() {
  const [list, setList] = useState<Shipment[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailUpdatedAt, setDetailUpdatedAt] = useState<Date | null>(null);
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [navOpen, setNavOpen] = useState(true);
  const [view, setView] = useState<View>("shipments");
  const lastAisWriteRef = useRef<string | null | undefined>(undefined);

  const fetchDetail = useCallback(async (id: string) => {
    const r = await fetch(`${API_BASE}/shipments/${id}`);
    if (r.ok) {
      setDetail((await r.json()) as Detail);
      setDetailUpdatedAt(new Date());
    }
  }, []);

  useEffect(() => {
    void (async () => {
      const r = await fetch(`${API_BASE}/shipments`);
      const data = (await r.json()) as Shipment[];
      setList(data);
      setSelected((cur) => cur ?? (data[0]?.id ?? null));
    })();
  }, []);

  // Fetch detail on shipment selection
  useEffect(() => {
    if (!selected) { setDetail(null); setDetailUpdatedAt(null); return; }
    lastAisWriteRef.current = undefined;
    void fetchDetail(selected);
  }, [selected, fetchDetail]);

  // Poll AIS status every 30 s; refetch detail whenever last_position_write_at advances
  useEffect(() => {
    if (!selected) return;
    const poll = async () => {
      try {
        const r = await fetch(`${API_BASE}/aisstream/status?shipment_id=${selected}`);
        if (!r.ok) return;
        const data = (await r.json()) as { last_position_write_at: string | null };
        const writeAt = data.last_position_write_at ?? null;
        if (lastAisWriteRef.current === undefined) {
          lastAisWriteRef.current = writeAt;
        } else if (writeAt && writeAt !== lastAisWriteRef.current) {
          lastAisWriteRef.current = writeAt;
          void fetchDetail(selected);
        }
      } catch { /* ignore transient errors */ }
    };
    void poll();
    const id = window.setInterval(() => void poll(), 30_000);
    return () => window.clearInterval(id);
  }, [selected, fetchDetail]);

  const filtered = useMemo(() => {
    const qq = q.trim().toLowerCase();
    return list.filter((s) => {
      if (statusFilter !== "all" && s.status !== statusFilter) return false;
      if (!qq) return true;
      return `${s.ref_code} ${s.vehicle_descriptor} ${s.vin ?? ""}`.toLowerCase().includes(qq);
    });
  }, [list, q, statusFilter]);

  const selectedShip = list.find((s) => s.id === selected);

  return (
    <div className={`dockie-layout ${navOpen ? "nav-open" : "nav-closed"}`}>

      {/* ── Side navigation ─────────────────────────────────── */}
      <aside className="nav-rail">
        <div className="nav-top">
          <div className="logo" aria-label="Dockie">
            {navOpen ? "dockie" : "d"}
          </div>
          <button
            type="button"
            className="nav-collapse-btn"
            onClick={() => setNavOpen((o) => !o)}
            aria-label={navOpen ? "Collapse navigation" : "Expand navigation"}
            title={navOpen ? "Collapse" : "Expand"}
          >
            {navOpen ? <IconChevronLeft size={16} /> : <IconChevronRight size={16} />}
          </button>
        </div>

        <nav className="nav-items">
          <button
            type="button"
            className={`nav-item ${view === "shipments" ? "active" : ""}`}
            title="Shipments"
            onClick={() => setView("shipments")}
          >
            <IconShipments size={20} />
            {navOpen && <span>Shipments</span>}
          </button>
          <button
            type="button"
            className={`nav-item ${view === "health" ? "active" : ""}`}
            title="System Health"
            onClick={() => setView("health")}
          >
            <IconHealth size={20} />
            {navOpen && <span>Health</span>}
          </button>
        </nav>
      </aside>

      {/* ── Health dashboard (full-width when active) ────────── */}
      {view === "health" && (
        <div className="health-page">
          <HealthDashboard />
        </div>
      )}

      {/* ── Shipment list column ─────────────────────────────── */}
      <section className={`shipments-col${view !== "shipments" ? " hidden" : ""}`}>
        <div className="shipments-head">
          <h1>Shipments</h1>
          <div className="search-row">
            <div className="search-wrapper">
              <IconSearch size={14} className="search-icon" />
              <input
                placeholder="VIN, make, model, year…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
            <select
              className="filter-select"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="all">All statuses</option>
              <option value="booked">Booked</option>
              <option value="assigned">Assigned</option>
              <option value="in_transit">In transit</option>
            </select>
          </div>
        </div>

        <div className="card-list">
          {filtered.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`ship-card ${selected === s.id ? "selected" : ""}`}
              onClick={() => setSelected(s.id)}
            >
              <div className="ship-card-top">
                <span className="ref">#{s.ref_code}</span>
                <span
                  className={`ship-status-dot ship-status-dot--${s.status}`}
                  title={formatShipmentStatusLabel(s.status)}
                  aria-label={`Status: ${formatShipmentStatusLabel(s.status)}`}
                />
              </div>
              <div className="vehicle-title">{s.vehicle_descriptor}</div>
              <div className="route-line">{s.origin_label} → {s.dest_label}</div>
              <ShipmentProgressBar
                percent={s.progress_percent}
                originLabel={s.origin_label}
                destLabel={s.dest_label}
              />
            </button>
          ))}
          {filtered.length === 0 && (
            <p className="no-results">No shipments match your search.</p>
          )}
        </div>
      </section>

      {/* ── Chat + detail panel ──────────────────────────────── */}
      <section className={`detail-chat${view !== "shipments" ? " hidden" : ""}`}>
        {!selected || !selectedShip ? (
          <div className="empty-select" style={{ gridColumn: "span 2" }}>
            Select a shipment to open DOCKIE COPILOT.
          </div>
        ) : (
          <>
            <TrackingChat
              shipmentId={selected}
              vehicleTitle={selectedShip.vehicle_descriptor}
              status={selectedShip.status}
            />
            <aside className="side-panel">
              <div className="side-panel-header">
                <h3>Shipment details</h3>
                {detailUpdatedAt && (
                  <span className="side-live-badge" title={`Last refreshed ${detailUpdatedAt.toLocaleTimeString()}`}>
                    <span className="side-live-dot" />
                    live
                  </span>
                )}
              </div>

              {detail && (
                <>
                  {/* ── Vessel ── */}
                  <div className="side-vessel">
                    <span className="side-vessel-name">{detail.vessel_name ?? "—"}</span>
                    <span className="side-vessel-route">{detail.origin_label} → {detail.dest_label}</span>
                  </div>

                  {/* ── Live position ── */}
                  <div className="side-section">
                    <p className="side-section-label">Live position</p>
                    <div className="side-fields">
                      <div className="side-field">
                        <span className="side-field-label">Coordinates</span>
                        <span className="side-field-value mono">
                          {detail.latest_position
                            ? `${(detail.latest_position as { latitude: number }).latitude.toFixed(4)}° N, ${(detail.latest_position as { longitude: number }).longitude.toFixed(4)}° E`
                            : "No position data"}
                        </span>
                      </div>
                      <div className="side-field">
                        <span className="side-field-label">Observed</span>
                        <span className="side-field-value">
                          {(detail.latest_position as { observed_at?: string } | null)?.observed_at
                            ? formatEta((detail.latest_position as { observed_at: string }).observed_at)
                            : "—"}
                        </span>
                      </div>
                      <div className="side-field">
                        <span className="side-field-label">Speed / Course</span>
                        <span className="side-field-value mono">
                          {detail.latest_position
                            ? `${(detail.latest_position as { speed_knots?: number }).speed_knots ?? "—"} kn · ${(detail.latest_position as { course_degrees?: number }).course_degrees ?? "—"}°`
                            : "—"}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* ── Voyage ── */}
                  <div className="side-section">
                    <p className="side-section-label">Voyage</p>
                    <div className="side-fields">
                      <div className="side-field">
                        <span className="side-field-label">Est. arrival</span>
                        <span className="side-field-value">
                          {formatEta((detail.latest_voyage as { eta?: string } | null)?.eta)}
                        </span>
                      </div>
                    </div>
                  </div>

                  <p className="side-note">
                    AIS positions are best-effort. ETA is from carrier schedule signals and may
                    change due to port conditions. Ask DOCKIE COPILOT about reliability.
                  </p>
                </>
              )}
            </aside>
          </>
        )}
      </section>
    </div>
  );
}
