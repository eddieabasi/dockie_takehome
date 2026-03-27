import { useCallback, useEffect, useRef, useState } from "react";

const API_BASE = import.meta.env.VITE_API_BASE ?? "/api";
const REFRESH_INTERVAL_MS = 30_000;

// ── Types ──────────────────────────────────────────────────────────────────

type SourceRecord = {
  name: string;
  source_class: string;
  automation_safety: string;
  business_safe_default: string;
  role: string;
  health_expectation: string;
  fallback_behavior: string;
  source_status: string;
  last_success_at: string | null;
  degraded_reason: string | null;
};

type AisStatus = {
  shipment_id: string;
  running: boolean;
  mmsi: string | null;
  started_at: string | null;
  last_message_at: string | null;
  last_position_write_at: string | null;
  last_error: string | null;
};

type Shipment = {
  id: string;
  ref_code: string;
  vessel_name: string | null;
};

type ApiHealth = { status: string; database?: string } | null;

// ── Helpers ────────────────────────────────────────────────────────────────

function formatAge(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    const diffMs = Date.now() - new Date(iso).getTime();
    const s = Math.floor(diffMs / 1000);
    if (s < 60) return `${s}s ago`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ago`;
    return `${Math.floor(h / 24)}d ago`;
  } catch {
    return iso;
  }
}

function formatTs(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("en-GB", {
      day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit",
      second: "2-digit", timeZone: "UTC", timeZoneName: "short",
    });
  } catch {
    return iso;
  }
}

// ── Sub-components ─────────────────────────────────────────────────────────

function StatusBadge({ status }: { status: string }) {
  const cls =
    status === "healthy" ? "hd-badge hd-badge--healthy"
    : status === "degraded" ? "hd-badge hd-badge--degraded"
    : "hd-badge hd-badge--unknown";
  return <span className={cls}>{status}</span>;
}

function SectionHeading({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="hd-section-head">
      <h2 className="hd-section-title">{title}</h2>
      {subtitle && <p className="hd-section-sub">{subtitle}</p>}
    </div>
  );
}

function SourceCard({ src }: { src: SourceRecord }) {
  return (
    <div className={`hd-card ${src.source_status !== "healthy" ? "hd-card--degraded" : ""}`}>
      <div className="hd-card-head">
        <span className="hd-card-name">{src.name}</span>
        <StatusBadge status={src.source_status} />
      </div>
      <p className="hd-card-role">{src.role}</p>
      <dl className="hd-kv">
        <dt>Class</dt>       <dd>{src.source_class}</dd>
        <dt>Safety</dt>      <dd>{src.automation_safety}</dd>
        <dt>Safe default</dt><dd>{src.business_safe_default}</dd>
        <dt>Last success</dt><dd title={src.last_success_at ?? undefined}>{formatAge(src.last_success_at)}</dd>
      </dl>
      {src.degraded_reason && (
        <div className="hd-card-warn">⚠ {src.degraded_reason}</div>
      )}
      <details className="hd-card-detail">
        <summary>Policy</summary>
        <p><strong>Expectation:</strong> {src.health_expectation}</p>
        <p><strong>Fallback:</strong> {src.fallback_behavior}</p>
      </details>
    </div>
  );
}

function AisCard({ st, shipmentName }: { st: AisStatus; shipmentName: string }) {
  const status = st.running ? "healthy" : st.last_error ? "degraded" : "unknown";
  return (
    <div className={`hd-card ${!st.running ? "hd-card--degraded" : ""}`}>
      <div className="hd-card-head">
        <span className="hd-card-name">{shipmentName}</span>
        <StatusBadge status={status} />
      </div>
      <p className="hd-card-role">MMSI {st.mmsi ?? "—"}</p>
      <dl className="hd-kv">
        <dt>Started</dt>         <dd title={st.started_at ?? undefined}>{formatAge(st.started_at)}</dd>
        <dt>Last message</dt>    <dd title={st.last_message_at ?? undefined}>{formatAge(st.last_message_at)}</dd>
        <dt>Last DB write</dt>   <dd title={st.last_position_write_at ?? undefined}>{formatAge(st.last_position_write_at)}</dd>
        <dt>Written at</dt>      <dd>{formatTs(st.last_position_write_at)}</dd>
      </dl>
      {st.last_error && (
        <div className="hd-card-warn">⚠ {st.last_error}</div>
      )}
    </div>
  );
}

// ── Main component ─────────────────────────────────────────────────────────

export function HealthDashboard() {
  const [sources, setSources] = useState<SourceRecord[]>([]);
  const [aisAll, setAisAll] = useState<AisStatus[]>([]);
  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [apiHealth, setApiHealth] = useState<ApiHealth>(null);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const shipmentMap = Object.fromEntries(
    shipments.map((s) => [s.id, s.ref_code + (s.vessel_name ? ` · ${s.vessel_name}` : "")]),
  );

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const [srcRes, aisRes, shipRes, healthRes] = await Promise.allSettled([
        fetch(`${API_BASE}/source-health`).then((r) => r.json() as Promise<SourceRecord[]>),
        fetch(`${API_BASE}/aisstream/status/all`).then((r) => r.json() as Promise<AisStatus[]>),
        fetch(`${API_BASE}/shipments`).then((r) => r.json() as Promise<Shipment[]>),
        fetch(`${API_BASE}/ready`).then((r) => r.json() as Promise<ApiHealth>),
      ]);
      if (srcRes.status === "fulfilled") setSources(srcRes.value);
      if (aisRes.status === "fulfilled") setAisAll(aisRes.value);
      if (shipRes.status === "fulfilled") setShipments(shipRes.value);
      if (healthRes.status === "fulfilled") setApiHealth(healthRes.value);
      setLastRefresh(new Date());
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
    timerRef.current = setInterval(() => void load(), REFRESH_INTERVAL_MS);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [load]);

  const degradedCount =
    sources.filter((s) => s.source_status !== "healthy").length +
    aisAll.filter((a) => !a.running).length;

  return (
    <div className="hd-root">
      <div className="hd-header">
        <div>
          <h1 className="hd-title">System Health</h1>
          <p className="hd-subtitle">
            Live view of data sources, AIS streams, and API services.
            {lastRefresh && (
              <> Last refresh: <strong>{lastRefresh.toLocaleTimeString()}</strong></>
            )}
          </p>
        </div>
        <div className="hd-header-actions">
          {degradedCount > 0 && (
            <span className="hd-alert-badge">{degradedCount} issue{degradedCount > 1 ? "s" : ""}</span>
          )}
          <button
            type="button"
            className="hd-refresh-btn"
            onClick={() => void load()}
            disabled={refreshing}
          >
            {refreshing ? "Refreshing…" : "↺ Refresh"}
          </button>
        </div>
      </div>

      {/* ── API / DB ─────────────────────────────────────────────────────── */}
      <section className="hd-section">
        <SectionHeading title="API & Database" subtitle="FastAPI + Postgres connectivity." />
        <div className="hd-cards">
          <div className={`hd-card ${apiHealth?.status !== "ok" && apiHealth?.status !== "ready" ? "hd-card--degraded" : ""}`}>
            <div className="hd-card-head">
              <span className="hd-card-name">API server</span>
              <StatusBadge status={apiHealth ? "healthy" : "unknown"} />
            </div>
            <p className="hd-card-role">FastAPI / Uvicorn process</p>
            <dl className="hd-kv">
              <dt>Status</dt><dd>{apiHealth?.status ?? "—"}</dd>
            </dl>
          </div>
          <div className={`hd-card ${apiHealth?.database !== "connected" ? "hd-card--degraded" : ""}`}>
            <div className="hd-card-head">
              <span className="hd-card-name">Postgres</span>
              <StatusBadge status={apiHealth?.database === "connected" ? "healthy" : "unknown"} />
            </div>
            <p className="hd-card-role">Primary data store (SQLAlchemy + asyncpg)</p>
            <dl className="hd-kv">
              <dt>Connection</dt><dd>{apiHealth?.database ?? "—"}</dd>
            </dl>
          </div>
        </div>
      </section>

      {/* ── Data sources ─────────────────────────────────────────────────── */}
      <section className="hd-section">
        <SectionHeading
          title="Data Sources"
          subtitle="Policy and runtime health for each upstream data provider."
        />
        {sources.length === 0 ? (
          <p className="hd-empty">No source records found.</p>
        ) : (
          <div className="hd-cards">
            {sources.map((src) => <SourceCard key={src.name} src={src} />)}
          </div>
        )}
      </section>

      {/* ── AIS live streams ─────────────────────────────────────────────── */}
      <section className="hd-section">
        <SectionHeading
          title="AIS Live Streams"
          subtitle="Per-shipment WebSocket subscriber status. Streams auto-start on boot and reconnect on failure."
        />
        {aisAll.length === 0 ? (
          <p className="hd-empty">No AIS streams tracked yet.</p>
        ) : (
          <div className="hd-cards">
            {aisAll.map((st) => (
              <AisCard
                key={st.shipment_id}
                st={st}
                shipmentName={shipmentMap[st.shipment_id] ?? st.shipment_id.slice(0, 8)}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
