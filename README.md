# Dockie shipment tracking copilot (take-home)

Production-minded MVP: **FastAPI** + **Postgres** + **Google ADK** agent with grounded tools, **AG-UI** (`ag-ui-adk` + `@ag-ui/client` HttpAgent), and a **dockie-style** three-column UI (shipments list, chat with map card, detail panel). **Text chat** streams over AG-UI/SSE. **Live voice** uses the **ADK Gemini Live API Toolkit** (`run_live`, bidirectional audio) over a **WebSocket** — not the browser Web Speech API. Optional **read aloud** on individual assistant bubbles uses the browser **speech synthesis** API.

AIS vessel positions are streamed **live** from [AISStream](https://aisstream.io/) into Postgres via a persistent server-side WebSocket task that starts automatically on boot and reconnects on failure. The UI alerts you in real time when a new position arrives, and the copilot auto-refreshes stale data before answering location questions. Users can subscribe to **email notifications** (via [Resend](https://resend.com)) that fire whenever a new live position is recorded for their shipment.

A built-in **System Health dashboard** shows API, database, data-source, and per-shipment AIS stream status at a glance, with auto-refresh every 30 seconds.

## Prerequisites

- Docker Desktop (or compatible engine)
- **Gemini / GenAI credentials** for ADK:
  - **Gemini API (default):** `GOOGLE_API_KEY` from [Google AI Studio](https://aistudio.google.com/apikey)
  - **Vertex AI Live (optional):** `GOOGLE_GENAI_USE_VERTEXAI=true`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`, plus a Live-capable model (set `LIVE_AGENT_MODEL` — see [ADK streaming guide](https://google.github.io/adk-docs/streaming/dev-guide/part1/))
- **AISStream API key (for live AIS positions):** `AISSTREAM_API_KEY` from [`aisstream.io`](https://aisstream.io/)
- **Resend API key (for email notifications, optional):** `RESEND_API_KEY` from [`resend.com`](https://resend.com)

## Quick start (Docker)

1. Copy environment file and fill in your keys:

   ```bash
   cp .env.example .env
   # edit .env — set GOOGLE_API_KEY, AISSTREAM_API_KEY
   # optional: RESEND_API_KEY + EMAIL_FROM for email notifications
   ```

2. Build and run:

   ```bash
   docker compose up --build
   ```

3. Open **http://localhost:5173** (nginx serves the SPA and proxies `/api/*` to the API).

On API startup, Alembic runs migrations (including `email_subscriptions` table), the CLI loads `tests/fixtures/challenge_resource_pack.json` with `--replace` so the demo resets cleanly, and **AIS streams auto-start** for every shipment that has an MMSI configured.

## Local development (no Docker UI container)

Terminal A — Postgres (or use Docker only for `db`):

```bash
docker compose up db
```

Terminal B — API (from repo root):

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
export DATABASE_URL=postgresql+asyncpg://dockie:dockie@localhost:5432/dockie_copilot
export PYTHONPATH=src
alembic upgrade head
python -m shipment_copilot.cli ingest-fixtures --replace --path ../tests/fixtures/challenge_resource_pack.json
export GOOGLE_API_KEY=...
export AISSTREAM_API_KEY=...
export RESEND_API_KEY=...          # optional
export EMAIL_FROM=you@domain.com   # optional
uvicorn shipment_copilot.main:app --reload --port 8000
```

Terminal C — frontend:

```bash
cd frontend
npm install
npm run dev
```

Vite proxies `/api` → `http://127.0.0.1:8000`. Open http://localhost:5173

## CLI

```bash
PYTHONPATH=backend/src python -m shipment_copilot.cli ingest-fixtures --path tests/fixtures/challenge_resource_pack.json
PYTHONPATH=backend/src python -m shipment_copilot.cli ingest-fixtures --replace --path tests/fixtures/challenge_resource_pack.json
PYTHONPATH=backend/src python -m shipment_copilot.cli ingest-malicious --path tests/fixtures/challenge_malicious_payload.json
PYTHONPATH=backend/src python -m shipment_copilot.cli diagnose-sources
```

## Tests

```bash
./.venv/bin/pytest tests/
```

## API highlights

- `GET /shipments`, `GET /shipments/{id}` — UI + structured details
- `GET /source-health` — policy / health rows for all data sources
- `POST /agui/copilot` — **AG-UI** streaming endpoint (text chat in the web app)
- `POST /aisstream/start?shipment_id=...` — start AISStream Live subscription (server-side)
- `POST /aisstream/refresh?shipment_id=...` — stop + start subscription
- `POST /aisstream/stop?shipment_id=...` — stop subscription
- `GET /aisstream/status?shipment_id=...` — running + last message/write timestamp + last error
- `GET /aisstream/status/all` — status for every tracked shipment (used by the Health dashboard)
- `GET /ws/live` (WebSocket) — **ADK `run_live`** voice session (see below)
- `GET /health`, `GET /ready`

## AISStream Live

AISStream does **not** support browser cross-origin WebSocket connections, and API keys must not be exposed to the client. This project consumes AISStream **server-side** via a persistent background `asyncio.Task` per shipment and writes:

- every received WebSocket message into `raw_ingest` (`source='aisstream'`, `capture_method='aisstream_live'`)
- parsed positions into `positions` (`source='aisstream'`)
- runtime health into `sources` (`SourceRecord(name='aisstream')`)

**Lifecycle**

On API startup, `lifespan` queries every `Shipment` with a non-null MMSI and calls `AisstreamManager.start()` for each — no manual trigger required. If the WebSocket closes for any reason (server-side timeout, network error, normal EOF), the manager reconnects automatically with **exponential backoff** starting at 5 s, capping at 120 s. The task only stops permanently when explicitly cancelled (via `POST /aisstream/stop`) or when the MMSI / API key is absent.

**Configuration**

| Env var | Default | Purpose |
|---------|---------|---------|
| `AISSTREAM_API_KEY` | — | Required for live streaming |
| `AISSTREAM_WS_URL` | `wss://stream.aisstream.io/v0/stream` | WebSocket endpoint |
| `AISSTREAM_BOUNDING_BOXES` | world bbox | Filter area |
| `AISSTREAM_FILTER_MESSAGE_TYPES` | `PositionReport` | Message types to keep |
| `AISSTREAM_MIN_WRITE_INTERVAL_SECONDS` | `15` | De-dupe window for DB inserts |

**Agent tools**

`get_active_shipment_facts` always includes an `aisstream_live` block with stream status, last write time, a plain-English `interpretation` field, and a `recommended_action` flag. When `recommended_action` equals `"call_refresh_aisstream_updates"` (the latest AIS position is absent or older than 24 hours), the copilot automatically calls `refresh_aisstream_updates` and re-fetches facts before answering — no user prompt required.

Additional tools:

- `get_aisstream_update_status` — returns stream state + latest stored AIS position age + `SourceRecord` snapshot
- `refresh_aisstream_updates` — stop/restart the subscription for explicit "check now" workflows

**Smoke testing (outside Docker)**

```bash
python backend/scripts/aisstream_smoke.py --count 5
```

The smoke script reads from AISStream directly but does **not** write to Postgres — it is for connection and parse testing only. The copilot's database is updated exclusively by the in-process `AisstreamManager`.

## Live position alert banner

While the user is chatting, the frontend polls `GET /aisstream/status` every 30 seconds in the background. When `last_position_write_at` changes, a green dismissable banner slides in above the message composer:

```
● New live position received · 2m ago    [Ask copilot]  [✕]
```

Clicking **Ask copilot** pre-fills the input with "What's the vessel's current location and status?" and dismisses the banner in one action. Sending any message also auto-dismisses it. This closes the gap between data arriving at the server and the user knowing to ask about it, without any intrusive full-page refresh.

## System Health dashboard

Click the **Health** icon (heartbeat) in the sidebar to open a full-width dashboard. It polls three endpoints every 30 seconds:

| Section | Data source | What it shows |
|---------|-------------|---------------|
| API & Database | `GET /ready` | FastAPI process status + Postgres connectivity |
| Data Sources | `GET /source-health` | All `SourceRecord` rows — status badge, role, safety class, last success age, degraded reason, expandable policy |
| AIS Live Streams | `GET /aisstream/status/all` | Per-shipment stream card — MMSI, running/degraded badge, last message time, last DB write time |

Cards turn red when a source is degraded or a stream is not running. An **N issues** counter badge appears in the header whenever anything is unhealthy. A manual **↺ Refresh** button is always available.

## Email position notifications

When a new AIS position is written to Postgres, the server fires a background task (`_notify_subscribers`) that emails every active subscriber for that shipment via **Resend**.

**Subscription flow (in chat):**

1. After answering any location or status question, the copilot proactively offers: *"Would you like me to email you whenever a new live AIS position is recorded?"*
2. The user provides their email address.
3. The copilot calls `subscribe_to_position_updates(email)` → stored in the `email_subscriptions` table.
4. To stop: the user says "unsubscribe me" → copilot calls `unsubscribe_from_position_updates(email)`.

**Email content:** HTML email with vessel name, coordinates, speed, course, observation time, and a staleness note. Subject line includes the shipment ref code.

**Configuration**

| Env var | Required | Notes |
|---------|----------|-------|
| `RESEND_API_KEY` | For real sends | Get from [resend.com](https://resend.com) |
| `EMAIL_FROM` | For real sends | Must be a verified sender: `name@domain.com` or `Display Name <name@domain.com>`. Use `onboarding@resend.dev` for free-tier testing without a domain. |

When `RESEND_API_KEY` is not set, the email content is printed to the API log at `INFO` level — so the full subscription flow works in demo mode with no setup.

## Agent traceability

Every assistant response in the chat UI includes a collapsible **Trace** disclosure that shows:

- **Tool calls** — name, duration, arguments (pretty-printed JSON), and result for each tool invoked during that turn
- **Thinking** — the model's reasoning text (when the model emits reasoning/thinking events)

Trace data is captured from AG-UI streaming events (`TOOL_CALL_START`, `TOOL_CALL_ARGS`, `TOOL_CALL_RESULT`, `REASONING_MESSAGE_CONTENT`) and persisted to `sessionStorage` so it survives page refreshes. Stale entries (for messages no longer in the chat) are pruned automatically on load.

The backend custom `/agui/copilot` router (`interfaces/api/agui_copilot.py`) logs the same events to the terminal in structured one-line format with shipment, thread, run, and request ID correlation:

```
INFO shipment=a111… thread=t1 run=r1 event=tool_start name=get_active_shipment_facts tool_call_id=abc
INFO shipment=a111… thread=t1 run=r1 event=tool_result name=get_active_shipment_facts bytes=1423 preview={"shipment":{"ref_code":"DOCK-001"…
```

## Live voice (ADK Gemini Live)

The **Voice** overlay connects to **`/ws/live`** with the same grounded copilot tools as text chat. The server runs the [ADK bidirectional streaming lifecycle](https://google.github.io/adk-docs/streaming/dev-guide/part1/): `Runner` + `InMemorySessionService`, per-connection `LiveRequestQueue`, `run_live()` yielding JSON `Event`s, and `LiveRequestQueue.close()` on disconnect.

**Query parameters**

| Parameter | Required | Description |
|-----------|----------|-------------|
| `shipment_id` | yes | Active shipment UUID (same role as `x-shipment-id` on AG-UI) |
| `live_session_id` | no | ADK session id for reconnects; omitted → server generates one |
| `user_id` | no | Defaults to `demo-user`; frontend passes the chat `threadId` for isolation |

**Client → server** (JSON text frames)

- `{ "type": "pcm", "mime_type": "audio/pcm;rate=16000", "data": "<base64>" }` — microphone chunks
- `{ "type": "text", "text": "..." }` — optional turn-based text
- `{ "type": "activity_start" }` / `{ "type": "activity_end" }` — optional activity signals

**Server → client:** ADK `Event` JSON (`model_dump_json`, camelCase aliases), including transcriptions and inline PCM audio for playback.

**Configuration**

- **`LIVE_AGENT_MODEL`** — native-audio Live model (default in app settings: Gemini API preview name). For Vertex Live, set env-only model names per Google's current docs (e.g. `gemini-live-2.5-flash-native-audio` when using Vertex).
- **Docker / nginx:** the SPA proxies **`/api/ws/`** to the API with WebSocket upgrade headers so the browser uses **`ws://…/api/ws/live?…`**.

**UX notes**

- Grant **microphone** permission when opening live voice; use a recent **Chrome** or **Edge** for `AudioContext` + ScriptProcessor capture.
- **Read aloud** buttons on chat bubbles (text mode) still use **speech synthesis**, independent of Gemini Live.

## License

Take-home submission — not for redistribution.
