"""Email notifications via Resend. Falls back to console logging when no API key is set."""
from __future__ import annotations

import logging
from datetime import datetime, timezone

logger = logging.getLogger(__name__)


def _format_age(iso: str | None) -> str:
    if not iso:
        return "unknown"
    try:
        diff = (datetime.now(timezone.utc) - datetime.fromisoformat(iso)).total_seconds()
        m = int(diff // 60)
        if m < 60:
            return f"{m} min ago"
        h = int(m // 60)
        if h < 24:
            return f"{h}h ago"
        return f"{int(h // 24)}d ago"
    except Exception:
        return iso


def _format_datetime(iso: str | None) -> str:
    """Return a human-readable UTC datetime string, e.g. 'Mar 27, 2026 at 12:30 AM UTC'."""
    if not iso:
        return "—"
    try:
        dt = datetime.fromisoformat(iso).astimezone(timezone.utc)
        return dt.strftime("%b %-d, %Y at %-I:%M %p UTC")
    except Exception:
        return iso


def _html_body(
    *,
    ref_code: str,
    vehicle: str,
    vessel_name: str | None,
    lat: float,
    lon: float,
    speed_knots: float | None,
    course_degrees: float | None,
    observed_at: str,
) -> str:
    age = _format_age(observed_at)
    observed_str = _format_datetime(observed_at)
    speed_str = f"{speed_knots:.1f} kn" if speed_knots is not None else "—"
    course_str = f"{course_degrees:.0f}°" if course_degrees is not None else "—"
    vessel_str = vessel_name or "—"

    return f"""<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Live AIS update — {ref_code}</title>
<style>
  body {{ font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
         background: #f8fafc; margin: 0; padding: 24px; color: #1e293b; }}
  .card {{ background: #fff; border-radius: 12px; border: 1px solid #e2e8f0;
           max-width: 520px; margin: 0 auto; overflow: hidden; }}
  .header {{ background: #1d4ed8; color: #fff; padding: 20px 24px; }}
  .header h1 {{ margin: 0; font-size: 18px; font-weight: 700; }}
  .header p {{ margin: 4px 0 0; font-size: 13px; opacity: .8; }}
  .body {{ padding: 20px 24px; }}
  .kv {{ display: grid; grid-template-columns: auto 1fr; gap: 6px 16px;
         font-size: 13.5px; margin: 0 0 16px; }}
  dt {{ color: #64748b; font-weight: 500; }}
  dd {{ margin: 0; font-weight: 600; }}
  .badge {{ display: inline-block; background: #dcfce7; color: #15803d;
            border-radius: 999px; padding: 2px 10px; font-size: 12px;
            font-weight: 700; margin-bottom: 14px; }}
  .footer {{ padding: 14px 24px; border-top: 1px solid #e2e8f0;
             font-size: 11.5px; color: #94a3b8; }}
  a {{ color: #1d4ed8; }}
</style>
</head>
<body>
<div class="card">
  <div class="header">
    <h1>New live position — {ref_code}</h1>
    <p>{vehicle}</p>
  </div>
  <div class="body">
    <span class="badge">Live AIS · {age}</span>
    <dl class="kv">
      <dt>Vessel</dt>         <dd>{vessel_str}</dd>
      <dt>Latitude</dt>       <dd>{lat:.5f}°</dd>
      <dt>Longitude</dt>      <dd>{lon:.5f}°</dd>
      <dt>Speed</dt>          <dd>{speed_str}</dd>
      <dt>Course</dt>         <dd>{course_str}</dd>
      <dt>Observed at</dt>    <dd>{observed_str}</dd>
    </dl>
    <p style="font-size:12.5px;color:#64748b;margin:0">
      Position data is best-effort AIS from aisstream.io. It may lag or be absent
      in areas with poor satellite coverage. Check Dockie Copilot for the full picture.
    </p>
  </div>
  <div class="footer">
    You're receiving this because you subscribed to position updates for {ref_code} via
    Dockie Copilot. Reply to this email or ask the copilot to unsubscribe at any time.
  </div>
</div>
</body>
</html>"""


async def send_position_update(
    *,
    to_email: str,
    ref_code: str,
    vehicle: str,
    vessel_name: str | None,
    lat: float,
    lon: float,
    speed_knots: float | None,
    course_degrees: float | None,
    observed_at: str,
    from_address: str,
    api_key: str,
) -> bool:
    """Send a position-update email via Resend. Returns True on success.

    If api_key is blank the email is printed to the log at INFO level instead
    (useful for local/demo runs without a real key).
    """
    subject = f"[Dockie] New live position for {ref_code}"
    html = _html_body(
        ref_code=ref_code,
        vehicle=vehicle,
        vessel_name=vessel_name,
        lat=lat,
        lon=lon,
        speed_knots=speed_knots,
        course_degrees=course_degrees,
        observed_at=observed_at,
    )

    if not api_key.strip():
        logger.info(
            "email event=console_fallback to=%s subject=%r (RESEND_API_KEY not set)",
            to_email,
            subject,
        )
        return True

    try:
        import resend  # type: ignore[import]

        resend.api_key = api_key
        resend.Emails.send({  # type: ignore[attr-defined]
            "from": from_address,
            "to": [to_email],
            "subject": subject,
            "html": html,
        })
        logger.info("email event=sent to=%s subject=%r", to_email, subject)
        return True
    except Exception as exc:
        logger.warning("email event=send_failed to=%s error=%r", to_email, exc)
        return False
