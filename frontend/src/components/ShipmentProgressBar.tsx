import { iso2FromLocationLabel } from "../locationFlags";

type Props = {
  percent: number;
  /** When true, show "NN%" after the bar (map meta row). */
  showPercent?: boolean;
  /** Origin / destination labels — when both provided, flags render at the bar ends. */
  originLabel?: string;
  destLabel?: string;
};

function FlagSlot({ code }: { code: string | undefined }) {
  return (
    <span className="shipment-progress-flag" aria-hidden>
      {code ? (
        <img
          src={`https://flagcdn.com/w20/${code}.png`}
          srcSet={`https://flagcdn.com/w40/${code}.png 2x`}
          width={17}
          height={12}
          alt=""
          className="shipment-progress-flag-img"
        />
      ) : (
        <span className="shipment-progress-flag-placeholder" />
      )}
    </span>
  );
}

export function ShipmentProgressBar({
  percent,
  showPercent = false,
  originLabel,
  destLabel,
}: Props) {
  const p = Math.min(100, Math.max(0, percent));
  const solidRadius = p >= 99 ? "5px" : "5px 0 0 5px";
  const showFlags = Boolean(originLabel?.trim() && destLabel?.trim());
  const from = showFlags ? iso2FromLocationLabel(originLabel!) : undefined;
  const to = showFlags ? iso2FromLocationLabel(destLabel!) : undefined;

  const track = (
    <div
      className="shipment-progress-track"
      role="img"
      aria-label={`Estimated shipment progress ${percent} percent`}
    >
      <div className="shipment-progress-lines" aria-hidden>
        <div
          className="shipment-progress-solid"
          style={{ width: `${p}%`, borderRadius: solidRadius }}
        />
        <div className="shipment-progress-dotted" style={{ width: `${100 - p}%` }} />
      </div>
      <div className="shipment-progress-car" style={{ left: `${p}%` }} aria-hidden>
        <i className="fa-solid fa-truck shipment-progress-truck" />
      </div>
    </div>
  );

  return (
    <div
      className={`shipment-progress-row${showFlags ? " shipment-progress-row--with-flags" : ""}`}
    >
      {showFlags && <FlagSlot code={from} />}
      <div className="shipment-progress-track-shell">{track}</div>
      {showFlags && <FlagSlot code={to} />}
      {showPercent && <span className="shipment-progress-pct">{percent}%</span>}
    </div>
  );
}
