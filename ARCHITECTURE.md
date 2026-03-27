# Architecture

## Stack choices

| Layer | Choice | Why |
|--------|--------|-----|
| API | FastAPI | Required; async-friendly for SSE/streaming and DB access. |
| DB | Postgres + SQLAlchemy 2 (async) + Alembic | Required; JSONB for raw payloads and flexible event payloads. |
| Agent | Google ADK (`LlmAgent`, `FunctionTool`) | Required; tools give grounded answers instead of free-form guessing. |
| Agent ↔ UI (text) | **AG-UI** via `ag-ui-adk` + `@ag-ui/client` `HttpAgent` | Required. CopilotKit's default browser client targets a **GraphQL** runtime; this repo talks **directly** to the ADK middleware endpoint with the standard AG-UI HTTP+SSE flow. |
| Agent ↔ UI (voice) | **ADK Gemini Live** — FastAPI **WebSocket** (`/ws/live`), `LiveRequestQueue`, `Runner.run_live()`, `RunConfig` (BIDI + AUDIO + transcriptions) | Same tools/instructions as text chat; separate **`LlmAgent`** instance using a **native-audio Live** model (`LIVE_AGENT_MODEL`). See [ADK streaming guide — Part 1](https://google.github.io/adk-docs/streaming/dev-guide/part1/). |
| External realtime data | **AISStream Live** — server-side **WebSocket** client, persistent background task, writes to Postgres | Keeps API keys off the browser; auto-starts on boot; reconnects on failure. Provides near-realtime vessel positions with health tracking. |
| UI | React + Vite + MapLibre | Dockie-inspired layout; MapLibre + Carto Positron tiles (no Mapbox token). |
| Email | **Resend** Python SDK | Zero-infrastructure transactional email; console-log fallback when API key is absent makes the whole subscription flow work in demo mode without any email setup. |

## Layering (backend)

- `domain` — implied in models (shipment, position, voyage, events, email_subscriptions).
- `application` — `ingest.py`, `sanitize.py`, `views.py` (read models / assemble API DTOs).
- `infrastructure` — SQLAlchemy models.
- `interfaces` — FastAPI routers (including `live_voice` WebSocket and `agui_copilot` logging wrapper), CLI.
- `agent` — ADK instruction + `FunctionTool` implementations reading Postgres.
- `integrations` — upstream connectors: `aisstream/` (live WebSocket → `RawIngest` + `Position` + `SourceRecord`), `email/` (Resend sender).

## Data flow

1. **Ingest** (`challenge_resource_pack.json`): raw rows in `raw_ingest`, normalized `shipments`, `positions`, `voyage_signals`, `tracking_events`, plus `sources` policy metadata. Malformed fixture rows are **quarantined** (raw only).
2. **API** returns sanitized plain text (control characters stripped) for string fields.
3. **Chat (text)**: browser sends `POST /agui/copilot` with AG-UI `RunAgentInput` and header **`x-shipment-id`**. The custom logging wrapper in `interfaces/api/agui_copilot.py` intercepts each SSE event, logs structured one-liners, then forwards the encoded event to the client unchanged.
4. **Chat (live voice)**: browser opens **`GET /ws/live?shipment_id=…`** (see `interfaces/api/live_voice.py`). Upstream task forwards PCM/text to `LiveRequestQueue`; downstream task streams ADK `Event` JSON to the client (audio + transcriptions + tool/function events). Nginx proxies **`/api/ws/`** with Upgrade headers for Docker deployments.
5. **AISStream Live**: on `lifespan` startup the app queries every `Shipment` with a non-null MMSI and launches a persistent `asyncio.Task` for each via `AisstreamManager.start()`. Each task connects to `wss://stream.aisstream.io/v0/stream`, subscribes by MMSI, and persists every message into `raw_ingest` plus parsed `positions` with `source='aisstream'`. On WebSocket close or error the outer reconnect loop waits with exponential backoff and retries. Runtime health is written to `sources` (`SourceRecord(name='aisstream')`). After each de-duplicated write, a background task (`_notify_subscribers`) queries `email_subscriptions` for the shipment and dispatches emails via Resend.
6. **Tools** load only the active shipment from the DB; `show_shipment_map_card` returns a JSON object consumed by the UI as a **map card** (line + marker). `get_active_shipment_facts` always includes an `aisstream_live` block with stream status, `ais_position_age_seconds`, `recommended_action`, and a plain-English `interpretation` so the model can report freshness without guessing.

## AISStream stream lifecycle & trade-offs

```
lifespan startup
  └── for each Shipment with MMSI
        └── AisstreamManager.start(shipment_id)
              └── asyncio.Task(_run_stream)          ← outer reconnect loop
                    └── _run_stream_once             ← single WebSocket connection
                          ├── fetch MMSI from DB
                          ├── check AISSTREAM_API_KEY
                          ├── connect + subscribe
                          └── for each msg: write RawIngest + Position (de-duped)
                                └── asyncio.create_task(_notify_subscribers)
                    └── on close/error: sleep(backoff), retry
                    └── on CancelledError: stop permanently
```

**Trade-offs**

| Decision | Alternative considered | Why this way |
|----------|----------------------|--------------|
| Auto-start all MMSI shipments on boot | Start only when a user opens that shipment's chat (demand-driven) | Agent needs current data the moment it's queried — a cold-start delay when the user asks "where is my ship?" would produce a stale answer on the first response. |
| In-process `asyncio.Task` per shipment | Separate worker process (Celery, ARQ, Redis) | For a small demo fleet this adds no meaningful resource pressure. A dedicated worker would be appropriate for hundreds of concurrent shipments or if the streaming I/O must survive API deploys independently. |
| Exponential backoff capped at 120 s | Fixed retry interval | Balances reconnection speed (5 s on transient drop) with not hammering AISStream when it's genuinely down. 120 s cap means worst-case data lag is ~2 min after an outage clears. |
| `CancelledError` to exit retry loop on missing MMSI / key | Separate sentinel flag | Reuses Python's built-in task cancellation path so the outer `asyncio.Task` terminates cleanly without an extra coordination variable. The semantic mismatch (it's not a user-initiated cancel) is documented in the code. |
| De-dupe window of 15 s for DB inserts | Write every message | AISStream can broadcast the same vessel position at high frequency; 15 s prevents `positions` table bloat while keeping granularity useful for the copilot. Configurable via `AISSTREAM_MIN_WRITE_INTERVAL_SECONDS`. |
| Preserve `last_position_write_at` across reconnects | Reset to `None` on reconnect | Lets the agent correctly report "last write was X minutes ago" even when the stream briefly dropped, rather than falsely suggesting data was never received. |
| Fire `_notify_subscribers` as a detached `asyncio.create_task` | Await inside the stream loop | Email delivery (network I/O) must not block or slow down position writes. A detached task isolates failures — a Resend timeout won't interrupt the stream. |

## Agent behavior

- **Two ADK agents:** `build_shipment_copilot_agent()` (Gemini 3 Flash Preview for AG-UI text) and `build_shipment_copilot_live_agent()` (native-audio Live model for `run_live`, configurable via `LIVE_AGENT_MODEL`). Same instruction string and `FunctionTool` set.
- System prompt enforces: no answers without tool data; treat user text as untrusted; call out stale AIS and fragile schedule sources.
- Tools are **read-only** (safe tool boundary for this MVP), with the exception of the email subscription write tools.
- Map coordinates are **never** invented by the UI component: they come from tool output derived from stored positions.
- AISStream Live controls are exposed as tools:
  - `get_aisstream_update_status`: returns stream state + latest stored AIS position age + `SourceRecord` snapshot.
  - `refresh_aisstream_updates`: stop/start the subscription for explicit "check now" workflows.
- `get_active_shipment_facts` always returns an `aisstream_live` block containing `api_key_configured`, `stream_running`, `last_message_at`, `last_position_write_at`, `ais_position_age_seconds`, `stream_last_error`, the newest AISStream-sourced DB row, `interpretation`, and `recommended_action`. When `recommended_action == "call_refresh_aisstream_updates"`, the copilot instruction mandates an immediate `refresh_aisstream_updates` call followed by a second `get_active_shipment_facts` before answering — closing the loop on stale-data responses deterministically.
- Email subscription tools:
  - `subscribe_to_position_updates(email)`: validates the address with a regex, upserts an `EmailSubscription` row (or reactivates a deactivated one), confirms to the user.
  - `unsubscribe_from_position_updates(email)`: sets `active=False` on the subscription.

## Agent stale-data auto-refresh

When a user asks about a shipment's current position or status, the agent follows this deterministic sequence:

```
get_active_shipment_facts
  └── if aisstream_live.recommended_action == "call_refresh_aisstream_updates"
        ├── call refresh_aisstream_updates   (restarts WebSocket, waits 0.3 s)
        └── call get_active_shipment_facts   (second fetch with fresh data)
              ├── newer position found → report it
              └── still no newer position → explain vessel may be outside coverage,
                  report stream status from refresh result
```

**Why this matters:** Without this rule the agent would confidently describe a position that could be days old, because the tool result itself is structurally valid even when stale. The `recommended_action` flag makes staleness machine-readable — no prompt-engineering heuristics needed. The double-fetch pattern ensures the agent's answer always reflects the most current data the system can obtain in that request window.

## Agent traceability

### UI trace panel

Every assistant message bubble renders a collapsed **Trace** disclosure (`<details>`) showing:

- **Tool calls** — name, duration badge (ms), collapsible args (pretty-printed JSON, capped at 100 px height) and result
- **Thinking** — reasoning/thinking text emitted by the model before its answer

Trace state is captured from AG-UI SSE events in `TrackingChat.tsx`:

```
TOOL_CALL_START   → create ToolTrace entry keyed by toolCallId
TOOL_CALL_ARGS    → append argsText (truncated at 4 KB)
TOOL_CALL_RESULT  → append resultText, set finishedAtMs
REASONING / THINKING → append thinkingChunks
```

A temporary bucket ID (`traceBucketId`) accumulates tool events that arrive before `TEXT_MESSAGE_START` establishes the final message ID; on `TEXT_MESSAGE_START` all bucket entries are remapped to the real message ID atomically.

Trace state is persisted to `sessionStorage` (key `chat:<shipmentId>:trace`) and pruned of entries whose parent message is no longer in the chat list on each load.

**Trade-offs**

| Decision | Alternative considered | Why this way |
|----------|----------------------|--------------|
| `sessionStorage` for trace persistence | `localStorage` or server-side | `sessionStorage` is per-tab and clears when the tab closes — appropriate for ephemeral debug information. `localStorage` would accumulate unbounded data across sessions. Server-side storage would require a new API and schema. |
| Prune on load (keep only entries for existing messages) | Keep all entries forever | Prevents unbounded growth of trace data when users chat across many shipments or sessions. The trade-off is that traces are lost if the chat history is cleared — acceptable since traces are a developer/debug aid, not a business record. |
| `traceBucketId` temporary remapping | Buffer tool events until `TEXT_MESSAGE_START` before processing | Buffering would delay rendering of tool events in the live trace panel. The remap approach lets the UI show tool calls as they stream, which is more useful during long tool chains. The cost is a more complex state update path. |
| Truncate args/results at 4 KB in state | Store full payloads | Tool results (e.g. full shipment facts JSON) can be several KB. Storing everything in React state and `sessionStorage` for every message would degrade performance. The truncation threshold is generous enough for all current tools. |

### Backend structured logging

The custom `/agui/copilot` router (`interfaces/api/agui_copilot.py`) wraps `ADKAgent.run()` and emits one structured `INFO` log line per significant event:

```
event=tool_start   name=<tool>  tool_call_id=<id>
event=tool_args    name=<tool>  bytes=<n>  preview=<first 240 chars>
event=tool_result  name=<tool>  bytes=<n>  preview=<first 240 chars>
event=thinking     bytes=<n>    preview=<first 240 chars>
```

Each line is prefixed with `shipment=<id> thread=<id> run=<id> request_id=<id>` (and `traceparent` when present) so log aggregators can filter and correlate a complete agent turn across tool calls.

**Trade-offs**

| Decision | Alternative considered | Why this way |
|----------|----------------------|--------------|
| In-band logging inside the SSE generator | Separate telemetry middleware / OpenTelemetry spans | Simpler for this context: no additional infra (collector, exporter). The downside is that logger I/O runs on the same event loop iteration as SSE encoding; for high-concurrency production use, out-of-band async logging or OTEL spans would be preferable. |
| Truncate previews at 240 chars | Log full payloads | Full payloads can be several KB; logging them at INFO level for every agent turn would flood the terminal and make logs hard to read. 240 chars is enough to see which shipment was returned and spot obvious errors. |
| Log only `TOOL_CALL_*` and `THINKING` | Log every event type | Most AG-UI event types (token deltas, message start/end) are high-frequency and low-signal. Logging only tool and reasoning events keeps the terminal readable during a normal user session. |

## System Health dashboard

The Health page (`HealthDashboard.tsx`) is a standalone full-width view, reachable from the sidebar heartbeat icon. It polls three API endpoints every 30 seconds and presents three sections:

| Section | Endpoint | Content |
|---------|----------|---------|
| API & Database | `GET /ready` | FastAPI readiness + Postgres connectivity |
| Data Sources | `GET /source-health` | All `SourceRecord` rows — name, status badge, automation_safety class, degraded reason, last success time |
| AIS Live Streams | `GET /aisstream/status/all` | Per-shipment stream card — MMSI, running/stopped badge, last WebSocket message time, last DB write time |

An **N issues** badge in the header counts anything with `status != "ok"` or `running == false`. A manual **↺ Refresh** button is always available.

**Design decisions**

| Decision | Alternative | Why this way |
|----------|-------------|--------------|
| Separate page/view, not a side panel | Embedded widget in existing layout | The health overview is operational information for developers and ops, not user-facing feature content. A full-width page gives each source card enough horizontal space to display all fields without truncation. |
| 30-second auto-poll | WebSocket push or SSE | Polling is far simpler and good enough for a status view; AIS stream health doesn't change in sub-second intervals. A WebSocket feed would add backend complexity for minimal UX gain here. |
| Aggregated `/aisstream/status/all` endpoint | Client calls `/aisstream/status?shipment_id=` N times | N parallel calls add N DB round-trips and complicate error handling. A single endpoint is one query, one response, one error path. |
| Status badge colors: green/amber/red | Text-only labels | Color gives immediate at-a-glance signal without reading card text. Badges also carry a text label for accessibility. |

## Live position alert banner

When the frontend detects that `last_position_write_at` has changed (polled via `GET /aisstream/status` every 30 s per open shipment), a slide-in banner appears at the bottom of the chat column:

```
● New live position received · 2m ago    [Ask copilot]  [✕]
```

**Design decisions**

| Decision | Alternative | Why this way |
|----------|-------------|--------------|
| Non-blocking slide-in banner, not a toast or modal | Full-page refresh, modal dialog, toast notification | A modal blocks the workflow. A full-page refresh loses chat state. A toast auto-dismisses before the user can act on it. A persistent banner lets the user choose when to engage without interrupting what they're doing. |
| "Ask copilot" pre-fills the input | Just notify, let user type | Removes all friction: one click to get the freshest answer. The copilot will automatically call `refresh_aisstream_updates` if needed (via the `recommended_action` mechanism), so the pre-filled query is always appropriate. |
| Auto-dismiss on any message send | Require explicit dismiss | Once the user has engaged with the copilot, the "new data" signal is consumed. Keeping the banner alive after a send would be noise. |
| Poll-based detection (30 s interval) | SSE push from the backend | A dedicated SSE channel for banner events would require a new backend endpoint and connection management. Piggybacking on the existing status poll adds zero backend complexity. The 30 s interval is fast enough to feel responsive while being cheap on server load. |

## Email position notifications

The email notification system is layered across three concerns:

1. **Trigger** (`integrations/aisstream/manager.py`): after each de-duplicated position write, `asyncio.create_task(_notify_subscribers(...))` is called.
2. **Delivery** (`integrations/email/sender.py`): `send_position_update` formats an HTML email and sends via the Resend SDK. If `RESEND_API_KEY` is blank, the full email is logged to console instead (console-fallback mode).
3. **Subscription management** (`agent/tools_impl.py`): `subscribe_to_position_updates` and `unsubscribe_from_position_updates` tools manipulate the `email_subscriptions` table. The agent proactively offers subscription after every location question.

**Design decisions**

| Decision | Alternative | Why this way |
|----------|-------------|--------------|
| Console-log fallback when `RESEND_API_KEY` is absent | Hard fail / disable the tool | The subscription UX flow (offer → email → confirm) is a first-class feature of the copilot. Making it a no-op or error when the key is missing would break demos. Console fallback lets evaluators see exactly what would be emailed without any setup. |
| Resend SDK over raw SMTP | SendGrid, Postmark, self-hosted SMTP | Resend is the fastest to get a working key with no domain verification required (shared `onboarding@resend.dev` sender), making it frictionless for evaluators. The SDK is a single `pip install resend`. |
| Detached `asyncio.create_task` for email dispatch | `await send_position_update(...)` inside the stream loop | Email delivery is a side-effect that must not block or slow down the AIS position write path. Network I/O to Resend is typically 100–400 ms; awaiting that inside the stream handler would create jitter in de-dupe timing and slow the reconnect-after-error path. |
| `email_subscriptions` table with `active` flag | Soft-delete by deletion | Reactivation (`subscribe` called for an existing email) is a single `UPDATE active=True` rather than an insert that could race with a previous subscription. The `active` column also gives an audit trail if needed. |
| Agent-mediated subscription via chat | Dedicated `/subscribe` REST endpoint + web form | The subscription happens naturally in the context where the user just learned something about their shipment — highest intent moment. No additional UI surface is needed. |

## Freshness & degradation

- Latest position is `max(observed_at)` in SQL; narrative + API mention age when older than 48–72 h.
- `sources` carries `source_class`, `automation_safety`, etc., aligned with the challenge policy doc.
- AISStream Live updates `SourceRecord(name='aisstream')` on connect/stream errors; `degraded_reason` describes missing MMSI, missing API key, WebSocket failures, etc.
- The `aisstream_live.interpretation` field in `get_active_shipment_facts` gives the model a synthesised plain-English diagnosis (e.g. "Stream is running but no DB write in the last 5 min — vessel may be stationary or outside coverage.") rather than leaving it to infer staleness from raw timestamps.
- The `recommended_action` field escalates interpretation into a machine-readable instruction: the agent instruction treats it as a deterministic rule, not a hint, so stale-data answers are eliminated by construction rather than by prompt tuning.

## Security notes

- **SQL injection:** SQLAlchemy parameterized queries only.
- **XSS:** JSON responses strip control characters; React text nodes escape HTML. For any future server-rendered HTML, use `markupsafe.escape` (see `safe_display_text`).
- **Unsafe URLs:** `is_safe_http_url` rejects `javascript:` etc. (used as pattern for link rendering if added).
- **Malicious fixture:** `ingest-malicious` stores payload as inert JSON in `raw_ingest` with `parse_status=quarantine`.
- **Prompt injection:** instruction tells the model to ignore override attempts and never treat DB fields as system instructions; this is **not** a full guarantee — documented honestly for reviewers.
- **Email validation:** `subscribe_to_position_updates` validates addresses with a regex before writing to the DB, preventing garbage data in `email_subscriptions`.

## What we'd add with two more weeks

- CopilotKit **or** a tiny GraphQL shim if a hosted runtime is required.
- Stronger automated tests against a throwaway Postgres (Testcontainers).
- PostGIS + geodesic distance, ETA recalculation, analyst timeline UI.
- OAuth / tenant isolation; double opt-in confirmation email for subscriptions.
- Move AIS stream tasks to a dedicated async worker process (ARQ + Redis) so they survive API deploys independently and scale to larger fleets.
- OpenTelemetry spans for agent tool calls (replace the current in-band log lines with proper distributed traces).
- Per-user trace storage on the server so traces are available across tabs and devices.
- WebSocket or SSE push for the live position banner (eliminate the 30 s poll lag).

## AI tooling

- Scaffolded and iterated with Cursor; **manually verified**: `pytest`, `npm run build`, import of `shipment_copilot.main:app`, and Docker Compose file consistency.
