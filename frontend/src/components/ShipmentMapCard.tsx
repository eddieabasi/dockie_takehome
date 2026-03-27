import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef } from "react";
import { IconImmersiveMap } from "../icons";
import { ShipmentProgressBar } from "./ShipmentProgressBar";

/** Shown on the immersive toggle before entering background mode */
export const IMMERSIVE_MAP_TOOLTIP =
  "Immersive map: show this route full-width behind the chat. Click again—or press Escape—to dock the map back in the thread.";

export const IMMERSIVE_EXIT_TOOLTIP =
  "Dock the map back into the chat (same as clicking the toggle on the card, or press Escape).";

export type MapPayload = {
  component?: string;
  center?: { lat: number; lon: number };
  route_geojson?: { type: string; coordinates: number[][] };
  marker?: { lat: number; lon: number };
  /** AIS at sea → vessel; otherwise show the automobile marker. */
  marker_icon?: "vessel" | "vehicle";
  title?: string;
  status?: string;
  observed_at?: string;
  freshness_note?: string | null;
  progress_percent?: number | null;
};

export type ImmersiveMapControl = {
  active: boolean;
  onToggle: () => void;
};

type Props = {
  data: MapPayload;
  tall?: boolean;
  /** Map canvas omitted — used when this route is shown as the chat background. */
  hideMapSurface?: boolean;
  /** Only the map area (no status card); stretches with the parent container. */
  mapOnly?: boolean;
  immersiveControl?: ImmersiveMapControl;
};

function formatStatus(raw: string): string {
  return raw.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "UTC",
      timeZoneName: "short",
    });
  } catch {
    return iso;
  }
}

/** Map pin: Font Awesome truck (matches in-thread badge + progress bar). */
function createCarMapMarkerElement(): HTMLDivElement {
  const el = document.createElement("div");
  el.className = "map-position-marker map-position-marker--car";
  el.innerHTML = `<i class="fa-solid fa-truck map-marker-truck" aria-hidden="true"></i>`;
  return el;
}

export function ShipmentMapCard({
  data,
  tall,
  hideMapSurface = false,
  mapOnly = false,
  immersiveControl,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);

  useEffect(() => {
    if (
      hideMapSurface ||
      !containerRef.current ||
      data.center?.lat == null ||
      data.center?.lon == null
    )
      return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json",
      center: [data.center.lon, data.center.lat],
      zoom: tall ? 3.6 : 3.0,
      renderWorldCopies: false,
    });
    map.addControl(new maplibregl.NavigationControl(), "bottom-right");
    mapRef.current = map;

    map.on("load", () => {
      const coords = data.route_geojson?.coordinates;
      if (coords && coords.length >= 2) {
        map.addSource("route", {
          type: "geojson",
          data: {
            type: "Feature",
            properties: {},
            geometry: { type: "LineString", coordinates: coords },
          },
        });
        map.addLayer({
          id: "route-glow",
          type: "line",
          source: "route",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": "#93c5fd", "line-width": 10, "line-opacity": 0.4 },
        });
        map.addLayer({
          id: "route-line",
          type: "line",
          source: "route",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#2563eb",
            "line-width": 5,
            "line-opacity": 0.95,
          },
        });
        map.addLayer({
          id: "route-core",
          type: "line",
          source: "route",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": "#dbeafe", "line-width": 2, "line-opacity": 1 },
        });

        const bounds = coords.reduce(
          (b, c) => b.extend(c as [number, number]),
          new maplibregl.LngLatBounds(coords[0] as [number, number], coords[0] as [number, number]),
        );
        map.fitBounds(bounds, { padding: 52, maxZoom: 7, duration: 0 });
      }

      if (data.marker?.lat != null && data.marker?.lon != null) {
        new maplibregl.Marker({ element: createCarMapMarkerElement(), anchor: "center" })
          .setLngLat([data.marker.lon, data.marker.lat])
          .addTo(map);
      }
    });

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, [data, tall, hideMapSurface]);

  useEffect(() => {
    if (hideMapSurface || !containerRef.current) return;
    const el = containerRef.current;
    const ro = new ResizeObserver(() => {
      mapRef.current?.resize();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [hideMapSurface]);

  if (data.center?.lat == null || data.center?.lon == null) {
    return (
      <div className="map-meta">
        No position data available for this shipment yet.
      </div>
    );
  }

  const mapHeightStyle =
    mapOnly ? "100%" : tall ? 480 : 260;

  const shellClass = [
    "map-shell",
    immersiveControl ? "map-shell--immersive-ui" : "",
    mapOnly ? "map-shell--fill" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const metaSection = (
    <div className="map-meta">
      <dl className="map-detail-grid">
        {data.status && (
          <>
            <dt>Status</dt>
            <dd><span className={`pill ${data.status}`}>{formatStatus(data.status)}</span></dd>
          </>
        )}
        {data.observed_at && (
          <>
            <dt>Last observed</dt>
            <dd>{formatTimestamp(data.observed_at)}</dd>
          </>
        )}
        {data.progress_percent != null && (
          <>
            <dt>Est. progress</dt>
            <dd>
              <ShipmentProgressBar percent={data.progress_percent} showPercent />
            </dd>
          </>
        )}
      </dl>
      {data.freshness_note && (
        <p className="map-freshness">{data.freshness_note}</p>
      )}
    </div>
  );

  if (hideMapSurface) {
    return (
      <div className="map-card map-card--surface-hidden">
        {immersiveControl && (
          <div className="map-immersive-callout">
            <button
              type="button"
              className="map-immersive-toggle map-immersive-toggle--bar is-active"
              onClick={immersiveControl.onToggle}
              title={IMMERSIVE_EXIT_TOOLTIP}
              aria-pressed
              aria-label="Exit immersive map and dock it in the thread"
            >
              <IconImmersiveMap size={17} />
              <span>Exit immersive map</span>
            </button>
            <p className="map-immersive-callout-hint">
              This route is full-width behind the chat. Use the toggle on the map or press Escape to exit.
            </p>
          </div>
        )}
        {metaSection}
      </div>
    );
  }

  const toggleTitle = immersiveControl?.active ? IMMERSIVE_EXIT_TOOLTIP : IMMERSIVE_MAP_TOOLTIP;

  return (
    <div className={`map-card${mapOnly ? " map-card--map-only" : ""}`}>
      <div className={shellClass}>
        <div className="map" ref={containerRef} style={{ height: mapHeightStyle, minHeight: mapOnly ? 200 : undefined }} />
        {immersiveControl && (
          <button
            type="button"
            className={`map-immersive-toggle ${immersiveControl.active ? "is-active" : ""}`}
            onClick={immersiveControl.onToggle}
            title={toggleTitle}
            aria-pressed={immersiveControl.active}
            aria-label={
              immersiveControl.active
                ? "Exit immersive map"
                : "Show map full-width behind the chat"
            }
          >
            <IconImmersiveMap size={17} />
          </button>
        )}
        {data.title && (
          <div className="map-context-badge map-context-badge--car">
            <i className="fa-solid fa-truck map-badge-truck" aria-hidden="true" />
            <span>{data.title}</span>
          </div>
        )}
        {data.marker?.lat != null && (
          <div className="map-coords">
            <span>{data.marker.lat.toFixed(2)}° N</span>
            <span>{Math.abs(data.marker.lon ?? 0).toFixed(2)}° {(data.marker.lon ?? 0) >= 0 ? "E" : "W"}</span>
          </div>
        )}
      </div>

      {!mapOnly && metaSection}
    </div>
  );
}
