import {
  EventType,
  HttpAgent,
  type ToolCallArgsEvent,
  type ToolCallStartEvent,
  type TextMessageContentEvent,
  type TextMessageStartEvent,
  type ToolCallResultEvent,
} from "@ag-ui/client";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { IconImmersiveMap, IconMic, IconSpeaker, IconStopSquare } from "../icons";
import {
  IMMERSIVE_EXIT_TOOLTIP,
  ShipmentMapCard,
  type MapPayload,
} from "./ShipmentMapCard";

function uid() {
  return crypto.randomUUID();
}

const API_BASE = import.meta.env.VITE_API_BASE ?? "/api";

/** Shown above assistant text in the thread (voice transcript + markdown replies). */
const ASSISTANT_CHAT_LABEL = "DOCKIE COPILOT";

/** Plain text for TTS read-aloud (message body is often markdown). */
function stripMarkdownForReadAloud(s: string): string {
  return s
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\*(.+?)\*/g, "$1")
    .replace(/`{1,3}[^`]*`{1,3}/g, " ")
    .replace(/\[([^\]]+)]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ── sessionStorage helpers ───────────────────────────────────────────────────

function storageKey(sid: string) {
  return `chat:${sid}`;
}

function loadMessages(sid: string): Message[] {
  try {
    const raw = sessionStorage.getItem(storageKey(sid));
    return raw ? (JSON.parse(raw) as Message[]) : [];
  } catch {
    return [];
  }
}

function saveMessages(sid: string, msgs: Message[]) {
  try {
    sessionStorage.setItem(storageKey(sid), JSON.stringify(msgs));
  } catch { /* silently degrade */ }
}

// Maps are stored keyed by the assistant message ID they belong to.
// This keeps them anchored in the correct position in the conversation.
function loadMapEntries(sid: string): Map<string, MapPayload> {
  try {
    const raw = sessionStorage.getItem(`${storageKey(sid)}:maps`);
    const pairs = raw ? (JSON.parse(raw) as [string, MapPayload][]) : [];
    return new Map(pairs);
  } catch {
    return new Map();
  }
}

function saveMapEntries(sid: string, entries: Map<string, MapPayload>) {
  try {
    sessionStorage.setItem(
      `${storageKey(sid)}:maps`,
      JSON.stringify([...entries.entries()]),
    );
  } catch { /* silently degrade */ }
}

// ── Types ─────────────────────────────────────────────────────────────────────

type Props = {
  shipmentId: string | null;
  vehicleTitle: string;
  status: string;
};

type VoiceState = "idle" | "connecting" | "live" | "error";

/** One leg of a voice exchange (shown in the user-bubble disclosure). */
type VoiceTurn = { role: "user" | "assistant"; text: string };

type ChatMessage = Message & { voiceTurns?: VoiceTurn[] };

type ToolTrace = {
  toolCallId: string;
  name: string;
  startedAtMs: number;
  argsText: string;
  argsTruncated: boolean;
  resultText: string;
  resultTruncated: boolean;
  finishedAtMs: number | null;
};

type TraceState = {
  toolCallOrder: string[];
  toolsById: Record<string, ToolTrace>;
  thinkingText: string;
  thinkingTruncated: boolean;
};

const TRACE_ARGS_MAX_CHARS = 4000;
const TRACE_RESULT_MAX_CHARS = 12_000;
const TRACE_THINKING_MAX_CHARS = 1200;

function formatTracePayload(raw: string): string {
  const s = raw.trim();
  if (!s) return s;
  try {
    return JSON.stringify(JSON.parse(s), null, 2);
  } catch {
    return raw;
  }
}

function normalizeToolTrace(raw: unknown): ToolTrace | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  const toolCallId = t.toolCallId;
  if (typeof toolCallId !== "string" || !toolCallId) return null;
  return {
    toolCallId,
    name: typeof t.name === "string" ? t.name : "tool",
    startedAtMs: typeof t.startedAtMs === "number" ? t.startedAtMs : 0,
    argsText: typeof t.argsText === "string" ? t.argsText : "",
    argsTruncated: Boolean(t.argsTruncated),
    resultText: typeof t.resultText === "string" ? t.resultText : "",
    resultTruncated: Boolean(t.resultTruncated),
    finishedAtMs: typeof t.finishedAtMs === "number" ? t.finishedAtMs : null,
  };
}

function normalizeTraceState(raw: unknown): TraceState | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const order = o.toolCallOrder;
  const tools = o.toolsById;
  if (!Array.isArray(order) || !tools || typeof tools !== "object") return null;
  const toolsById: Record<string, ToolTrace> = {};
  for (const [, row] of Object.entries(tools as Record<string, unknown>)) {
    const nt = normalizeToolTrace(row);
    if (nt) toolsById[nt.toolCallId] = nt;
  }
  return {
    toolCallOrder: order.filter((id): id is string => typeof id === "string"),
    toolsById,
    thinkingText: typeof o.thinkingText === "string" ? o.thinkingText : "",
    thinkingTruncated: Boolean(o.thinkingTruncated),
  };
}

function loadTraceByMessageId(sid: string): Record<string, TraceState> {
  try {
    const raw = sessionStorage.getItem(`${storageKey(sid)}:trace`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, TraceState> = {};
    for (const [messageId, state] of Object.entries(parsed as Record<string, unknown>)) {
      const n = normalizeTraceState(state);
      if (n) out[messageId] = n;
    }
    return out;
  } catch {
    return {};
  }
}

function saveTraceByMessageId(sid: string, trace: Record<string, TraceState>) {
  try {
    sessionStorage.setItem(`${storageKey(sid)}:trace`, JSON.stringify(trace));
  } catch { /* silently degrade (quota) */ }
}

/** Drop trace rows for messages no longer in the thread (keeps sessionStorage aligned). */
function pruneTraceToMessages(
  trace: Record<string, TraceState>,
  messages: Message[],
): Record<string, TraceState> {
  const assistantIds = new Set(
    messages.filter((m) => m.role === "assistant").map((m) => m.id),
  );
  const out: Record<string, TraceState> = {};
  for (const id of assistantIds) {
    if (trace[id]) out[id] = trace[id];
  }
  return out;
}

function stripMessageForAgent(m: Message): Message {
  return { id: m.id, role: m.role, content: m.content } as Message;
}

function messageHasVoiceTurns(m: Message): m is ChatMessage {
  return (
    m.role === "user" &&
    Array.isArray((m as ChatMessage).voiceTurns) &&
    (m as ChatMessage).voiceTurns!.length > 0
  );
}

function int16ToBase64(samples: Int16Array): string {
  const u8 = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let binary = "";
  const chunk = 8192;
  for (let i = 0; i < u8.length; i += chunk) {
    binary += String.fromCharCode.apply(null, u8.subarray(i, i + chunk) as unknown as number[]);
  }
  return btoa(binary);
}

/** WebSocket URL for ADK `run_live` (see `/ws/live` on the API). */
function liveVoiceWebSocketUrl(
  shipmentId: string,
  liveSessionId: string,
  userId: string,
): string {
  const base = import.meta.env.VITE_API_BASE ?? "/api";
  const q = new URLSearchParams({
    shipment_id: shipmentId,
    live_session_id: liveSessionId,
    user_id: userId,
  });
  const path = `/ws/live?${q.toString()}`;
  if (base.startsWith("http://") || base.startsWith("https://")) {
    const u = new URL(base);
    u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
    u.pathname = `${u.pathname.replace(/\/$/, "")}/ws/live`;
    u.search = `?${q.toString()}`;
    return u.toString();
  }
  const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const root = base.replace(/\/$/, "");
  return `${wsProto}//${window.location.host}${root}${path}`;
}

/**
 * Decode a base64 (or base64url) string to an ArrayBuffer.
 * Mirrors the reference `base64ToArray` from the ADK bidi-demo app.js exactly:
 * - Converts URL-safe chars (- → +, _ → /) before calling atob
 * - Pads to a multiple of 4 characters
 * The buffer is passed directly to the PCMPlayerProcessor AudioWorklet.
 */
function base64ToArrayBuffer(base64: string): ArrayBuffer {
  // Handle base64url encoding that Gemini Live may return
  let std = base64.replace(/-/g, "+").replace(/_/g, "/");
  while (std.length % 4) std += "=";
  const binary = atob(std);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/** Convert Float32 mic samples → Int16 PCM ArrayBuffer (reference convertFloat32ToPCM). */
function float32ToInt16Buffer(float32: Float32Array): ArrayBuffer {
  const pcm = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    pcm[i] = Math.max(-32768, Math.min(32767, float32[i]! * 0x7fff));
  }
  return pcm.buffer;
}

/** Format an ISO timestamp as a human-readable relative time string. */
function formatRelativeTime(iso: string): string {
  try {
    const diffMs = Date.now() - new Date(iso).getTime();
    const mins = Math.floor(diffMs / 60_000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
  } catch {
    return iso;
  }
}

/** Return true for raw PCM-like audio MIME types (Gemini Live uses audio/pcm;rate=24000). */
function isRawPcmMime(mime: string): boolean {
  const m = mime.toLowerCase();
  if (!m.startsWith("audio/")) return false;
  if (m.includes("mpeg") || m.includes("opus") || m.includes("webm") ||
      m.includes("mp4") || m.includes("aac") || m.includes("mp3")) return false;
  return m.includes("pcm") || m.includes("l16") || m.includes("raw") || m.includes("linear");
}

// ── Component ─────────────────────────────────────────────────────────────────

export function TrackingChat({ shipmentId, vehicleTitle, status }: Props) {
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Maps keyed by the ID of the assistant message they accompany.
  // Storing them separately keeps the Message[] type clean while still
  // placing each map card immediately after its assistant bubble.
  const [mapEntries, setMapEntries] = useState<Map<string, MapPayload>>(new Map());

  // Trace details keyed by assistant message ID (collapsed by default in UI).
  const [traceByMessageId, setTraceByMessageId] = useState<Record<string, TraceState>>(
    {},
  );

  const [modalMap, setModalMap] = useState<MapPayload | null>(null);
  /** Assistant message id whose map is pinned full-width behind the chat */
  const [immersiveMapMessageId, setImmersiveMapMessageId] = useState<string | null>(null);
  const [voiceMode, setVoiceMode] = useState(false);
  const [voiceState, setVoiceState] = useState<VoiceState>("idle");
  const [lastReply, setLastReply] = useState("");
  const [liveUserTranscript, setLiveUserTranscript] = useState("");

  const liveUserTranscriptRef = useRef("");
  const lastReplyRef = useRef("");

  const threadId = useMemo(() => uid(), [shipmentId]);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesScrollRef = useRef<HTMLDivElement>(null);
  const immersiveMapAnchorRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<Message[]>([]);
  /** When false, the in-thread map card is off-screen — show floating exit */
  const [immersiveMapAnchorInView, setImmersiveMapAnchorInView] = useState(true);
  /** Assistant message id currently using Gemini TTS read-aloud (or in flight). */
  const [readAloudMessageId, setReadAloudMessageId] = useState<string | null>(null);
  const voiceActiveRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  // Capture (mic → server): AudioContext + AudioWorklet recorder node
  const captureCtxRef = useRef<AudioContext | null>(null);
  const recorderNodeRef = useRef<AudioWorkletNode | null>(null);
  // Playback (server → speakers): AudioContext + AudioWorklet player node (ring buffer)
  const playCtxRef = useRef<AudioContext | null>(null);
  const playerNodeRef = useRef<AudioWorkletNode | null>(null);
  const liveSessionIdRef = useRef("");
  const readAloudAbortRef = useRef<AbortController | null>(null);
  const readAloudPlayCtxRef = useRef<AudioContext | null>(null);
  const readAloudPlayerRef = useRef<AudioWorkletNode | null>(null);
  const readAloudEndTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Live AIS position alert — shown when a new position is written to DB while the user is chatting.
  // Persisted to sessionStorage so it survives React Strict Mode double-invocation and
  // any component remounts (view-tab switching, transitional renders).
  const loadAisAlert = (sid: string): { at: string } | null => {
    try {
      const raw = sessionStorage.getItem(`ais-alert:${sid}`);
      return raw ? (JSON.parse(raw) as { at: string }) : null;
    } catch { return null; }
  };
  const saveAisAlert = (sid: string, v: { at: string } | null) => {
    if (v) sessionStorage.setItem(`ais-alert:${sid}`, JSON.stringify(v));
    else sessionStorage.removeItem(`ais-alert:${sid}`);
  };
  const [livePositionAlert, _setLivePositionAlert] = useState<{ at: string } | null>(
    () => (shipmentId ? loadAisAlert(shipmentId) : null),
  );
  const setLivePositionAlert = useCallback((v: { at: string } | null) => {
    _setLivePositionAlert(v);
    if (shipmentId) saveAisAlert(shipmentId, v);
  // shipmentId is stable for the lifetime of an alert interaction
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shipmentId]);
  // undefined = not yet initialized (first poll), null/string = last seen last_position_write_at
  const lastSeenAisWriteRef = useRef<string | null | undefined>(undefined);
  // Track previous shipmentId so we only wipe alert state on a genuine shipment switch,
  // not on React Strict Mode's synthetic unmount/remount of the same shipmentId.
  const prevShipmentIdRef = useRef<string | null>(null);

  const formatDurationMs = useCallback((ms: number) => {
    if (!Number.isFinite(ms) || ms < 0) return "";
    if (ms < 1000) return `${Math.round(ms)}ms`;
    return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  }, []);

  const disconnectLiveVoice = useCallback(() => {
    voiceActiveRef.current = false;
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws && ws.readyState === WebSocket.OPEN) ws.close();
    // Flush player ring buffer before tearing down
    playerNodeRef.current?.port.postMessage({ command: "endOfAudio" });
    playerNodeRef.current?.disconnect();
    playerNodeRef.current = null;
    recorderNodeRef.current?.disconnect();
    recorderNodeRef.current = null;
    mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    mediaStreamRef.current = null;
    void captureCtxRef.current?.close();
    captureCtxRef.current = null;
    void playCtxRef.current?.close();
    playCtxRef.current = null;
  }, []);

  const tearDownReadAloudPlayback = useCallback(() => {
    if (readAloudEndTimerRef.current !== null) {
      clearTimeout(readAloudEndTimerRef.current);
      readAloudEndTimerRef.current = null;
    }
    readAloudPlayerRef.current?.port.postMessage({ command: "endOfAudio" });
    readAloudPlayerRef.current?.disconnect();
    readAloudPlayerRef.current = null;
    void readAloudPlayCtxRef.current?.close();
    readAloudPlayCtxRef.current = null;
    setReadAloudMessageId(null);
  }, []);

  const stopReadAloud = useCallback(() => {
    readAloudAbortRef.current?.abort();
    readAloudAbortRef.current = null;
    tearDownReadAloudPlayback();
  }, [tearDownReadAloudPlayback]);

  // ── Effects ───────────────────────────────────────────────────────────────

  useEffect(() => {
    setVoiceMode(false);
    stopReadAloud();
    disconnectLiveVoice();
    if (shipmentId) {
      const saved = loadMessages(shipmentId);
      setMessages(saved);
      messagesRef.current = saved;
      setMapEntries(loadMapEntries(shipmentId));
      setTraceByMessageId(
        pruneTraceToMessages(loadTraceByMessageId(shipmentId), saved),
      );
    } else {
      setMessages([]);
      messagesRef.current = [];
      setMapEntries(new Map());
      setTraceByMessageId({});
    }
    setImmersiveMapMessageId(null);
    setError(null);
    setLastReply("");
    setLiveUserTranscript("");
    liveUserTranscriptRef.current = "";
    lastReplyRef.current = "";
    setVoiceState("idle");
  }, [shipmentId, disconnectLiveVoice, stopReadAloud]);

  useEffect(() => {
    messagesRef.current = messages;
    if (shipmentId) saveMessages(shipmentId, messages);
  }, [messages, shipmentId]);

  useEffect(() => {
    liveUserTranscriptRef.current = liveUserTranscript;
  }, [liveUserTranscript]);

  useEffect(() => {
    lastReplyRef.current = lastReply;
  }, [lastReply]);

  useEffect(() => {
    if (shipmentId) saveMapEntries(shipmentId, mapEntries);
  }, [mapEntries, shipmentId]);

  useEffect(() => {
    if (shipmentId) saveTraceByMessageId(shipmentId, traceByMessageId);
  }, [traceByMessageId, shipmentId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, mapEntries, busy]);

  useEffect(() => {
    if (!immersiveMapMessageId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setImmersiveMapMessageId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [immersiveMapMessageId]);

  useEffect(() => {
    if (immersiveMapMessageId && !mapEntries.has(immersiveMapMessageId)) {
      setImmersiveMapMessageId(null);
    }
  }, [mapEntries, immersiveMapMessageId]);

  useEffect(() => {
    if (!immersiveMapMessageId) {
      setImmersiveMapAnchorInView(true);
      return;
    }
    const root = messagesScrollRef.current;
    const target = immersiveMapAnchorRef.current;
    if (!root || !target) {
      setImmersiveMapAnchorInView(false);
      return;
    }
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry) setImmersiveMapAnchorInView(entry.isIntersecting);
      },
      { root, threshold: 0, rootMargin: "0px" },
    );
    io.observe(target);
    return () => io.disconnect();
  }, [immersiveMapMessageId, messages.length, mapEntries.size]);

  useEffect(() => {
    return () => {
      voiceActiveRef.current = false;
      stopReadAloud();
      disconnectLiveVoice();
    };
  }, [shipmentId, disconnectLiveVoice, stopReadAloud]);

  // ── AIS live position polling ─────────────────────────────────────────────
  // Poll every 30 s. First poll initialises the ref without alerting (the user
  // already sees whatever is current). Subsequent polls fire the banner only
  // when last_position_write_at advances.
  //
  // prevShipmentIdRef lets us distinguish a genuine shipment switch (clear old
  // alert, load new shipment's stored alert) from React Strict Mode's synthetic
  // remount of the same shipmentId (do nothing — preserve persisted state).
  useEffect(() => {
    if (!shipmentId) return;

    const prevId = prevShipmentIdRef.current;

    if (prevId !== shipmentId) {
      // Genuine switch: clear the OLD shipment's stored alert and reset the ref.
      if (prevId) saveAisAlert(prevId, null);
      lastSeenAisWriteRef.current = undefined;
      // Load any stored alert for the NEW shipment (user may have had one pending).
      _setLivePositionAlert(loadAisAlert(shipmentId));
      prevShipmentIdRef.current = shipmentId;
    }
    // If prevId === shipmentId (Strict Mode re-invoke): skip — keep existing state.

    const poll = async () => {
      try {
        const res = await fetch(
          `${API_BASE}/aisstream/status?shipment_id=${shipmentId}`,
        );
        if (!res.ok) return;
        const data = (await res.json()) as { last_position_write_at: string | null };
        const writeAt = data.last_position_write_at ?? null;
        if (lastSeenAisWriteRef.current === undefined) {
          lastSeenAisWriteRef.current = writeAt;
        } else if (writeAt && writeAt !== lastSeenAisWriteRef.current) {
          lastSeenAisWriteRef.current = writeAt;
          setLivePositionAlert({ at: writeAt });
        }
      } catch { /* ignore transient network errors */ }
    };

    void poll();
    const id = window.setInterval(() => void poll(), 30_000);
    return () => window.clearInterval(id);
  }, [shipmentId, setLivePositionAlert]);

  // ── Helpers ───────────────────────────────────────────────────────────────

  const startReadAloud = useCallback(
    async (text: string, messageId: string) => {
      if (!shipmentId || !text.trim()) return;
      stopReadAloud();
      setReadAloudMessageId(messageId);
      const plain = stripMarkdownForReadAloud(text);
      if (!plain.trim()) {
        setReadAloudMessageId(null);
        return;
      }

      const ac = new AbortController();
      readAloudAbortRef.current = ac;

      const ttsUrl =
        API_BASE.startsWith("http://") || API_BASE.startsWith("https://")
          ? `${API_BASE.replace(/\/$/, "")}/read-aloud`
          : `${window.location.origin}${API_BASE.replace(/\/$/, "")}/read-aloud`;

      const audioGraphReady = (async () => {
        const playCtx = new AudioContext({ sampleRate: 24000 });
        readAloudPlayCtxRef.current = playCtx;
        await playCtx.resume();
        await playCtx.audioWorklet.addModule("/pcm-player-processor.js");
        const node = new AudioWorkletNode(playCtx, "pcm-player-processor");
        readAloudPlayerRef.current = node;
        node.connect(playCtx.destination);
        return node;
      })();

      const pcmReady = (async () => {
        const res = await fetch(ttsUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: plain }),
          signal: ac.signal,
        });
        if (!res.ok) {
          let detail = `Read-aloud failed (${res.status})`;
          try {
            const j = (await res.json()) as { detail?: unknown };
            if (typeof j.detail === "string") detail = j.detail;
          } catch {
            /* ignore */
          }
          throw new Error(detail);
        }
        return res.arrayBuffer();
      })();

      let playerNode: AudioWorkletNode;
      let buf: ArrayBuffer;
      try {
        [playerNode, buf] = await Promise.all([audioGraphReady, pcmReady]);
      } catch (e) {
        if (e instanceof Error && e.name === "AbortError") {
          tearDownReadAloudPlayback();
          return;
        }
        if (e instanceof Error && e.message.startsWith("Read-aloud failed")) {
          setError(e.message);
        } else {
          console.error("[read-aloud] setup or fetch failed:", e);
          setError(
            e instanceof Error && e.message
              ? e.message
              : "Read-aloud request failed.",
          );
        }
        stopReadAloud();
        return;
      }
      if (ac.signal.aborted) {
        tearDownReadAloudPlayback();
        return;
      }
      if (buf.byteLength < 2 || buf.byteLength % 2 !== 0) {
        setError("Read-aloud returned invalid audio.");
        stopReadAloud();
        return;
      }

      try {
        playerNode.port.postMessage(buf);
      } catch (e) {
        console.error("[read-aloud] post to worklet failed:", e);
        setError("Read-aloud playback failed.");
        stopReadAloud();
        return;
      }

      const durationMs = Math.ceil((buf.byteLength / 2 / 24000) * 1000) + 400;
      readAloudEndTimerRef.current = window.setTimeout(() => {
        readAloudEndTimerRef.current = null;
        stopReadAloud();
      }, durationMs);
    },
    [shipmentId, stopReadAloud, tearDownReadAloudPlayback],
  );

  const processLiveEvent = useCallback((raw: string) => {
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    if (ev.type === "error") {
      setError(String((ev as { message?: string }).message ?? "Live voice error"));
      setVoiceState("error");
      return;
    }

    // ── Interrupted: flush the player ring buffer immediately ─────────────────
    if (ev.interrupted === true) {
      playerNodeRef.current?.port.postMessage({ command: "endOfAudio" });
    }

    // ── Transcriptions (camelCase + snake_case from wire) ─────────────────────
    const inTx = (ev.inputTranscription ?? ev.input_transcription) as
      | { text?: string; finished?: boolean }
      | undefined;
    if (inTx?.text) {
      liveUserTranscriptRef.current = inTx.text;
      setLiveUserTranscript(inTx.text);
    }

    const outTx = (ev.outputTranscription ?? ev.output_transcription) as
      | { text?: string; finished?: boolean }
      | undefined;
    if (outTx?.text) {
      lastReplyRef.current = outTx.text;
      setLastReply(outTx.text);
    }

    // ── Content parts (audio PCM + text + tool results) ───────────────────────
    const parts = (ev.content as { parts?: unknown })?.parts;
    let textAgg = "";
    if (parts && Array.isArray(parts)) {
      for (const p of parts) {
        if (!p || typeof p !== "object") continue;
        const po = p as Record<string, unknown>;

        const t = po.text;
        if (typeof t === "string") textAgg += t;

        const inline = (po.inlineData ?? po.inline_data) as {
          mimeType?: string;
          mime_type?: string;
          data?: string;
        } | undefined;
        const mime = inline?.mimeType ?? inline?.mime_type ?? "";
        const data = inline?.data;
        if (typeof data === "string" && data.length > 0 && isRawPcmMime(mime)) {
          const node = playerNodeRef.current;
          const ctx = playCtxRef.current;
          if (node && ctx) {
            if (ctx.state === "suspended") {
              console.warn("[live-audio] AudioContext suspended — resuming");
              void ctx.resume();
            }
            try {
              const buf = base64ToArrayBuffer(data);
              node.port.postMessage(buf);
              console.debug(`[live-audio] posted ${buf.byteLength}B to worklet`);
            } catch (e) {
              console.error("[live-audio] failed to decode/post audio chunk:", e);
            }
          } else {
            console.warn("[live-audio] audio chunk dropped — node:", !!node, "ctx:", !!ctx);
          }
        }

        const fr = po.functionResponse as { response?: unknown } | undefined;
        const r = fr?.response;
        if (r && typeof r === "object" && (r as MapPayload).component === "ShipmentMapCard") {
          const mid = uid();
          const payload = r as MapPayload;
          setMapEntries((prev) => new Map(prev).set(mid, payload));
          const cap = payload.title ? `Map: ${payload.title}` : "Here's the shipment map.";
          setMessages((prev) => [...prev, { id: mid, role: "assistant", content: cap } as Message]);
        }
      }
    }
    if (textAgg) {
      setLastReply((prev) => {
        const next = textAgg.length >= prev.length ? textAgg : prev;
        lastReplyRef.current = next;
        return next;
      });
    }

    // ── Turn complete: persist exchange into the main thread + reset live HUD ─
    const turnDone = ev.turn_complete === true || ev.turnComplete === true;
    if (turnDone && voiceActiveRef.current) {
      const u = liveUserTranscriptRef.current.trim();
      const a = lastReplyRef.current.trim();
      if (u || a) {
        const voiceTurns: VoiceTurn[] = [];
        if (u) voiceTurns.push({ role: "user", text: u });
        if (a) {
          voiceTurns.push({ role: "assistant", text: a });
        } else if (u) {
          voiceTurns.push({
            role: "assistant",
            text: "*(No text transcript for the spoken reply.)*",
          });
        }
        // One thread item only: user bubble holds full exchange in voiceTurns.
        // `content` keeps the real user utterance for the text agent when continuing the thread.
        setMessages((prev) => [
          ...prev,
          {
            id: uid(),
            role: "user",
            content: u || "Voice message",
            voiceTurns,
          } as ChatMessage,
        ]);
      }
      liveUserTranscriptRef.current = "";
      lastReplyRef.current = "";
      setLiveUserTranscript("");
      setLastReply("");
    }
  }, []);

  const runAgent = useCallback(
    async (userText: string, sid: string, priorMessages: Message[]): Promise<string> => {
      const userMsg: Message = { id: uid(), role: "user", content: userText };
      const baseMessages: Message[] = [
        ...priorMessages.map(stripMessageForAgent),
        userMsg,
      ];
      setMessages(baseMessages);

      const requestId = uid();
      const agent = new HttpAgent({
        url: `${window.location.origin}${API_BASE}/agui/copilot`,
        headers: { "x-shipment-id": sid, "x-request-id": requestId },
        threadId,
      });

      const inputPayload: RunAgentInput = {
        threadId,
        runId: uid(),
        state: {},
        messages: baseMessages,
        tools: [],
        context: [],
        forwardedProps: {},
      };

      let assistantId: string = uid();
      let assistantContent = "";
      // Holds any map payload received before the text message starts.
      let pendingMap: MapPayload | null = null;
      const toolCallToParentMessageId = new Map<string, string>();
      /** Tools often stream before TEXT_MESSAGE_START; backend parentMessageId ≠ our placeholder assistantId. */
      const traceBucketId = uid();
      let sawTextMessageStart = false;

      const emptyTrace = (): TraceState => ({
        toolCallOrder: [],
        toolsById: {},
        thinkingText: "",
        thinkingTruncated: false,
      });

      const mergeToolRow = (x: ToolTrace, y: ToolTrace): ToolTrace => ({
        toolCallId: x.toolCallId,
        name: x.name || y.name,
        startedAtMs: Math.min(x.startedAtMs, y.startedAtMs),
        argsText: x.argsText.length >= y.argsText.length ? x.argsText : y.argsText,
        argsTruncated: x.argsTruncated || y.argsTruncated,
        resultText: x.resultText.length >= y.resultText.length ? x.resultText : y.resultText,
        resultTruncated: x.resultTruncated || y.resultTruncated,
        finishedAtMs: x.finishedAtMs ?? y.finishedAtMs ?? null,
      });

      const mergeTraceStates = (a: TraceState, b: TraceState): TraceState => {
        const order = [...a.toolCallOrder];
        for (const id of b.toolCallOrder) {
          if (!order.includes(id)) order.push(id);
        }
        const toolsById: Record<string, ToolTrace> = { ...a.toolsById };
        for (const id of order) {
          const ta = a.toolsById[id];
          const tb = b.toolsById[id];
          if (ta && tb) toolsById[id] = mergeToolRow(ta, tb);
          else toolsById[id] = ta ?? tb!;
        }
        const thinkingText =
          b.thinkingText.length >= a.thinkingText.length ? b.thinkingText : a.thinkingText;
        return {
          toolCallOrder: order,
          toolsById,
          thinkingText,
          thinkingTruncated: a.thinkingTruncated || b.thinkingTruncated,
        };
      };

      const traceTargetId = () => (sawTextMessageStart ? assistantId : traceBucketId);

      const remapToolCallParents = (fromId: string, toId: string) => {
        if (fromId === toId) return;
        for (const [callId, parent] of toolCallToParentMessageId) {
          if (parent === fromId) toolCallToParentMessageId.set(callId, toId);
        }
      };

      const upsertTrace = (messageId: string, updater: (cur: TraceState) => TraceState) => {
        setTraceByMessageId((prev) => {
          const hadKey = messageId in prev;
          const existing = prev[messageId] ?? emptyTrace();
          const next = updater(existing);
          // If the key was missing, we must persist even when updater returns the same
          // reference (e.g. init with `(cur) => cur`); otherwise Trace never appears in UI.
          if (!hadKey) return { ...prev, [messageId]: next };
          if (next === existing) return prev;
          return { ...prev, [messageId]: next };
        });
      };

      await new Promise<void>((resolve, reject) => {
        agent.run(inputPayload).subscribe({
          next: (ev) => {
            if (ev.type === EventType.TEXT_MESSAGE_START) {
              const serverMessageId = (ev as TextMessageStartEvent).messageId;
              sawTextMessageStart = true;
              remapToolCallParents(traceBucketId, serverMessageId);
              setTraceByMessageId((prev) => {
                const fromBucket = prev[traceBucketId];
                const onServerId = prev[serverMessageId];
                if (!fromBucket && !onServerId) {
                  return { ...prev, [serverMessageId]: emptyTrace() };
                }
                const merged = mergeTraceStates(
                  fromBucket ?? emptyTrace(),
                  onServerId ?? emptyTrace(),
                );
                const next = { ...prev, [serverMessageId]: merged };
                if (traceBucketId !== serverMessageId) delete next[traceBucketId];
                return next;
              });
              assistantId = serverMessageId;
              assistantContent = "";
              upsertTrace(assistantId, (cur) => cur);
              setMessages([
                ...baseMessages,
                { id: assistantId, role: "assistant", content: "" } as Message,
              ]);
            } else if (ev.type === EventType.TEXT_MESSAGE_CONTENT) {
              assistantContent += (ev as TextMessageContentEvent).delta;
              setMessages([
                ...baseMessages,
                { id: assistantId, role: "assistant", content: assistantContent } as Message,
              ]);
            } else if (ev.type === EventType.TEXT_MESSAGE_END) {
              // Link any pending map to the now-completed assistant message so
              // it renders immediately after it in the conversation thread.
              if (pendingMap) {
                const captured = pendingMap;
                setMapEntries((prev) => new Map(prev).set(assistantId, captured));
                pendingMap = null;
              }
            } else if (ev.type === EventType.TOOL_CALL_START) {
              const ts = ev as ToolCallStartEvent as unknown as {
                toolCallId?: string;
                tool_call_id?: string;
                toolCallName?: string;
                tool_call_name?: string;
                parentMessageId?: string;
                parent_message_id?: string;
              };
              const toolCallId = ts.toolCallId ?? ts.tool_call_id ?? uid();
              const toolName = ts.toolCallName ?? ts.tool_call_name ?? "tool";
              const parentKey = traceTargetId();
              toolCallToParentMessageId.set(toolCallId, parentKey);
              upsertTrace(parentKey, (cur) => {
                if (cur.toolsById[toolCallId]) return cur;
                const tool: ToolTrace = {
                  toolCallId,
                  name: toolName,
                  startedAtMs: Date.now(),
                  argsText: "",
                  argsTruncated: false,
                  resultText: "",
                  resultTruncated: false,
                  finishedAtMs: null,
                };
                return {
                  ...cur,
                  toolCallOrder: [...cur.toolCallOrder, toolCallId],
                  toolsById: { ...cur.toolsById, [toolCallId]: tool },
                };
              });
            } else if (ev.type === EventType.TOOL_CALL_ARGS) {
              const ta = ev as ToolCallArgsEvent as unknown as {
                toolCallId?: string;
                tool_call_id?: string;
                delta?: string;
              };
              const toolCallId = ta.toolCallId ?? ta.tool_call_id;
              if (!toolCallId) return;
              const delta = ta.delta ?? "";
              const parentMessageId =
                toolCallToParentMessageId.get(toolCallId) ?? traceTargetId();
              upsertTrace(parentMessageId, (cur) => {
                const existing = cur.toolsById[toolCallId];
                if (!existing) return cur;
                if (existing.argsTruncated) return cur;
                const nextArgs = `${existing.argsText}${delta}`;
                const truncated = nextArgs.length > TRACE_ARGS_MAX_CHARS;
                const argsText = truncated
                  ? `${nextArgs.slice(0, TRACE_ARGS_MAX_CHARS)}…`
                  : nextArgs;
                const nextTool: ToolTrace = {
                  ...existing,
                  argsText,
                  argsTruncated: truncated,
                };
                return {
                  ...cur,
                  toolsById: { ...cur.toolsById, [toolCallId]: nextTool },
                };
              });
            } else if (ev.type === EventType.TOOL_CALL_RESULT) {
              const tr = ev as ToolCallResultEvent;
              const content = typeof tr.content === "string" ? tr.content : JSON.stringify(tr.content);
              const toolCallId = (tr as unknown as { toolCallId?: string; tool_call_id?: string })
                .toolCallId ?? (tr as unknown as { tool_call_id?: string }).tool_call_id;
              if (toolCallId) {
                const parentMessageId =
                  toolCallToParentMessageId.get(toolCallId) ?? traceTargetId();
                upsertTrace(parentMessageId, (cur) => {
                  const existing = cur.toolsById[toolCallId];
                  if (!existing) return cur;
                  const truncated = content.length > TRACE_RESULT_MAX_CHARS;
                  const slice = truncated
                    ? `${content.slice(0, TRACE_RESULT_MAX_CHARS)}…`
                    : content;
                  const resultText =
                    slice.length >= existing.resultText.length ? slice : existing.resultText;
                  return {
                    ...cur,
                    toolsById: {
                      ...cur.toolsById,
                      [toolCallId]: {
                        ...existing,
                        resultText,
                        resultTruncated: existing.resultTruncated || truncated,
                        finishedAtMs: existing.finishedAtMs ?? Date.now(),
                      },
                    },
                  };
                });
              }
              try {
                const parsed = JSON.parse(tr.content) as MapPayload;
                if (parsed?.component === "ShipmentMapCard") {
                  // Store as pending — we'll attach it to the assistant message
                  // once TEXT_MESSAGE_END fires and we have the final assistantId.
                  pendingMap = parsed;
                }
              } catch { /* non-JSON tool result */ }
            } else if (
              ev.type === EventType.REASONING_MESSAGE_CONTENT ||
              ev.type === EventType.THINKING_TEXT_MESSAGE_CONTENT
            ) {
              const delta =
                (ev as unknown as { delta?: string }).delta ??
                (ev as unknown as { content?: string }).content ??
                "";
              if (!delta) return;
              upsertTrace(traceTargetId(), (cur) => {
                if (cur.thinkingTruncated) return cur;
                const nextThinking = `${cur.thinkingText}${delta}`;
                const truncated = nextThinking.length > TRACE_THINKING_MAX_CHARS;
                return {
                  ...cur,
                  thinkingText: truncated
                    ? `${nextThinking.slice(0, TRACE_THINKING_MAX_CHARS)}…`
                    : nextThinking,
                  thinkingTruncated: truncated,
                };
              });
            } else {
              // Legacy runtime events (some clients map TOOL_CALL_* → ActionExecution*).
              const t = (ev as { type?: string }).type;
              if (t === "ActionExecutionStart") {
                const ts = ev as unknown as {
                  actionExecutionId?: string;
                  actionName?: string;
                  parentMessageId?: string;
                };
                const toolCallId = ts.actionExecutionId ?? uid();
                const toolName = ts.actionName ?? "tool";
                const parentKey = traceTargetId();
                toolCallToParentMessageId.set(toolCallId, parentKey);
                upsertTrace(parentKey, (cur) => {
                  if (cur.toolsById[toolCallId]) return cur;
                  const tool: ToolTrace = {
                    toolCallId,
                    name: toolName,
                    startedAtMs: Date.now(),
                    argsText: "",
                    argsTruncated: false,
                    resultText: "",
                    resultTruncated: false,
                    finishedAtMs: null,
                  };
                  return {
                    ...cur,
                    toolCallOrder: [...cur.toolCallOrder, toolCallId],
                    toolsById: { ...cur.toolsById, [toolCallId]: tool },
                  };
                });
              } else if (t === "ActionExecutionArgs") {
                const ta = ev as unknown as {
                  actionExecutionId?: string;
                  args?: string;
                };
                const toolCallId = ta.actionExecutionId;
                if (!toolCallId) return;
                const delta = ta.args ?? "";
                const parentMessageId =
                  toolCallToParentMessageId.get(toolCallId) ?? traceTargetId();
                upsertTrace(parentMessageId, (cur) => {
                  const existing = cur.toolsById[toolCallId];
                  if (!existing) return cur;
                  if (existing.argsTruncated) return cur;
                  const nextArgs = `${existing.argsText}${delta}`;
                  const truncated = nextArgs.length > TRACE_ARGS_MAX_CHARS;
                  const argsText = truncated
                    ? `${nextArgs.slice(0, TRACE_ARGS_MAX_CHARS)}…`
                    : nextArgs;
                  return {
                    ...cur,
                    toolsById: {
                      ...cur.toolsById,
                      [toolCallId]: { ...existing, argsText, argsTruncated: truncated },
                    },
                  };
                });
              } else if (t === "ActionExecutionResult") {
                const tr = ev as unknown as {
                  actionExecutionId?: string;
                  result?: string;
                };
                const toolCallId = tr.actionExecutionId;
                if (!toolCallId) return;
                const content =
                  typeof tr.result === "string" ? tr.result : JSON.stringify(tr.result ?? "");
                const parentMessageId =
                  toolCallToParentMessageId.get(toolCallId) ?? traceTargetId();
                upsertTrace(parentMessageId, (cur) => {
                  const existing = cur.toolsById[toolCallId];
                  if (!existing) return cur;
                  const truncated = content.length > TRACE_RESULT_MAX_CHARS;
                  const slice = truncated
                    ? `${content.slice(0, TRACE_RESULT_MAX_CHARS)}…`
                    : content;
                  const resultText =
                    slice.length >= existing.resultText.length ? slice : existing.resultText;
                  return {
                    ...cur,
                    toolsById: {
                      ...cur.toolsById,
                      [toolCallId]: {
                        ...existing,
                        resultText,
                        resultTruncated: existing.resultTruncated || truncated,
                        finishedAtMs: existing.finishedAtMs ?? Date.now(),
                      },
                    },
                  };
                });
              }
            }
          },
          error: reject,
          complete: resolve,
        });
      });

      return assistantContent;
    },
    [threadId],
  );

  // ── Text send ─────────────────────────────────────────────────────────────

  const send = useCallback(async () => {
    const text = input.trim();
    if (!text || !shipmentId) return;
    setInput("");
    setBusy(true);
    setError(null);
    try {
      const reply = await runAgent(text, shipmentId, messagesRef.current);
      setLastReply(reply);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Agent request failed";
      setError(msg);
      setMessages((prev) => [
        ...prev,
        { id: uid(), role: "assistant", content: `Error: ${msg}` } as Message,
      ]);
    } finally {
      setBusy(false);
    }
  }, [input, shipmentId, runAgent]);

  // ── Voice mode (ADK Gemini Live via WebSocket) ────────────────────────────

  const connectLiveVoice = useCallback(async () => {
    if (!shipmentId || !voiceActiveRef.current) return;
    setError(null);
    setVoiceState("connecting");
    setLiveUserTranscript("");
    setLastReply("");
    liveUserTranscriptRef.current = "";
    lastReplyRef.current = "";
    liveSessionIdRef.current = uid();

    // ── Step 1: acquire mic + create AudioContexts BEFORE opening the WebSocket ──
    // This is critical: Gemini Live starts streaming audio immediately on connect.
    // If playCtxRef.current is null when the first audio chunk arrives, it is
    // silently dropped. We must have the playback context ready first.
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError("Microphone permission is required for live voice.");
      setVoiceState("error");
      voiceActiveRef.current = false;
      return;
    }
    mediaStreamRef.current = stream;

    // Capture context – 16 kHz mono (Live API input spec)
    const captureCtx = new AudioContext({ sampleRate: 16000 });
    captureCtxRef.current = captureCtx;
    await captureCtx.resume();

    // Playback context – 24 kHz (Live API native audio output spec)
    const playCtx = new AudioContext({ sampleRate: 24000 });
    playCtxRef.current = playCtx;
    await playCtx.resume();

    // Load the ring-buffer player worklet (matches bidi-demo audio-player.js)
    try {
      await playCtx.audioWorklet.addModule("/pcm-player-processor.js");
    } catch (e) {
      console.error("[live-audio] Failed to load pcm-player-processor.js:", e);
      setError("Audio worklet failed to load. Check browser console.");
      setVoiceState("error");
      voiceActiveRef.current = false;
      stream.getTracks().forEach((t) => t.stop());
      await captureCtx.close();
      await playCtx.close();
      captureCtxRef.current = null;
      playCtxRef.current = null;
      return;
    }
    const playerNode = new AudioWorkletNode(playCtx, "pcm-player-processor");
    playerNodeRef.current = playerNode;
    playerNode.connect(playCtx.destination);
    console.log("[live-audio] Player worklet loaded, AudioContext state:", playCtx.state);

    if (!voiceActiveRef.current) {
      stream.getTracks().forEach((t) => t.stop());
      playerNode.disconnect();
      playerNodeRef.current = null;
      await captureCtx.close();
      await playCtx.close();
      captureCtxRef.current = null;
      playCtxRef.current = null;
      return;
    }

    // ── Step 2: open the WebSocket now that playback is ready ──
    const url = liveVoiceWebSocketUrl(shipmentId, liveSessionIdRef.current, threadId);
    const ws = new WebSocket(url);
    wsRef.current = ws;

    ws.onmessage = (me) => {
      if (typeof me.data === "string") processLiveEvent(me.data);
    };

    ws.onclose = () => {
      if (wsRef.current === ws) wsRef.current = null;
      if (voiceActiveRef.current) {
        setVoiceState("error");
        setError((prev) => prev ?? "Live voice disconnected unexpectedly.");
      }
    };

    try {
      await new Promise<void>((resolve, reject) => {
        const to = window.setTimeout(() => reject(new Error("timeout")), 25_000);
        ws.addEventListener("open", () => { clearTimeout(to); resolve(); }, { once: true });
        ws.addEventListener("error", () => { clearTimeout(to); reject(new Error("WebSocket error")); }, { once: true });
      });
    } catch {
      setError("Could not open voice WebSocket (check API key and Live model config).");
      setVoiceState("error");
      voiceActiveRef.current = false;
      try { ws.close(); } catch { /* ignore */ }
      wsRef.current = null;
      disconnectLiveVoice();
      return;
    }

    if (!voiceActiveRef.current) { ws.close(); return; }

    // ── Step 3: wire AudioWorklet capture pipeline (matches bidi-demo audio-recorder.js) ──
    let recorderLoaded = false;
    try {
      await captureCtx.audioWorklet.addModule("/pcm-recorder-processor.js");
      recorderLoaded = true;
    } catch (e) {
      console.error("[live-audio] Failed to load pcm-recorder-processor.js:", e);
    }
    console.log("[live-audio] Recorder worklet loaded:", recorderLoaded, "| capture rate:", captureCtx.sampleRate);

    if (recorderLoaded) {
      const source = captureCtx.createMediaStreamSource(stream);
      const recorderNode = new AudioWorkletNode(captureCtx, "pcm-recorder-processor");
      recorderNodeRef.current = recorderNode;
      recorderNode.port.onmessage = (e: MessageEvent<Float32Array>) => {
        if (!voiceActiveRef.current || ws.readyState !== WebSocket.OPEN) return;
        const int16buf = float32ToInt16Buffer(e.data);
        const int16 = new Int16Array(int16buf);
        ws.send(JSON.stringify({
          type: "pcm",
          mime_type: "audio/pcm;rate=16000",
          data: int16ToBase64(int16),
        }));
      };
      source.connect(recorderNode);
      recorderNode.connect(captureCtx.destination);
    }

    setVoiceState("live");
  }, [shipmentId, threadId, processLiveEvent, disconnectLiveVoice]);

  const enterVoiceMode = useCallback(() => {
    stopReadAloud();
    voiceActiveRef.current = true;
    setVoiceMode(true);
    setError(null);
    void connectLiveVoice();
  }, [connectLiveVoice, stopReadAloud]);

  const exitVoiceMode = useCallback(() => {
    voiceActiveRef.current = false;
    disconnectLiveVoice();
    setVoiceMode(false);
    setVoiceState("idle");
    setLiveUserTranscript("");
  }, [disconnectLiveVoice]);

  // ── Render ────────────────────────────────────────────────────────────────

  const immersivePayload =
    immersiveMapMessageId && mapEntries.has(immersiveMapMessageId)
      ? mapEntries.get(immersiveMapMessageId)!
      : null;

  return (
    <div
      className={`chat-main${immersivePayload ? " chat-main--immersive" : ""}`}
    >
      {immersivePayload && (
        <div className="chat-immersive-map-layer" aria-hidden>
          <ShipmentMapCard
            data={immersivePayload}
            tall
            mapOnly
            immersiveControl={{
              active: true,
              onToggle: () => setImmersiveMapMessageId(null),
            }}
          />
        </div>
      )}

      <div className="chat-header">
        <div className="chat-header-left">
          <h2>{vehicleTitle}</h2>
          <span className={`pill ${status}`}>{status.replace("_", " ")}</span>
        </div>
      </div>

      <div className="messages" ref={messagesScrollRef}>
        {messages.length === 0 && (
          <div className="bubble assistant">
            <div className="chat-bubble-sender">{ASSISTANT_CHAT_LABEL}</div>
            Ask about location, vessel, ETA, speed, or what changed recently.
            I only answer from stored tracking data.
          </div>
        )}

        {messages.map((m) => (
          // Fragment preserves direct-flex-child context so align-self works on bubbles
          <Fragment key={m.id}>
            <div className={`bubble ${m.role === "user" ? "user" : "assistant"}`}>
              {m.role === "assistant" && typeof m.content === "string" ? (
                <>
                  <div className="chat-bubble-sender">{ASSISTANT_CHAT_LABEL}</div>
                  <div className="md">
                    <ReactMarkdown>{m.content}</ReactMarkdown>
                  </div>
                  {traceByMessageId[m.id] && (
                    <details className="trace-bubble" aria-label="Trace — expand for tool calls and thinking">
                      <summary className="trace-bubble-summary">
                        <span className="trace-bubble-title">Trace</span>
                        <span className="trace-bubble-meta">
                          {traceByMessageId[m.id]!.toolCallOrder.length > 0 && (
                            <span className="trace-pill">
                              {traceByMessageId[m.id]!.toolCallOrder.length} tool
                              {traceByMessageId[m.id]!.toolCallOrder.length === 1 ? "" : "s"}
                            </span>
                          )}
                          {traceByMessageId[m.id]!.thinkingText.trim() && (
                            <span className="trace-pill">thinking</span>
                          )}
                        </span>
                      </summary>

                      {traceByMessageId[m.id]!.toolCallOrder.length > 0 && (
                        <div className="trace-section" role="region" aria-label="Tool calls">
                          <div className="trace-section-title">Tool calls</div>
                          <div className="trace-tool-list">
                            {traceByMessageId[m.id]!.toolCallOrder.map((toolCallId) => {
                              const t = traceByMessageId[m.id]!.toolsById[toolCallId]!;
                              const finished = t.finishedAtMs !== null;
                              const duration =
                                t.finishedAtMs !== null ? t.finishedAtMs - t.startedAtMs : Date.now() - t.startedAtMs;
                              return (
                                <details key={toolCallId} className="trace-tool">
                                  <summary className="trace-tool-summary">
                                    <span className="trace-tool-name">{t.name}</span>
                                    <span className="trace-tool-status">
                                      {finished ? "done" : "running"}
                                      {duration >= 0 ? ` • ${formatDurationMs(duration)}` : ""}
                                    </span>
                                  </summary>
                                  <div className="trace-tool-body">
                                    <div className="trace-detail-label">
                                      Arguments
                                      {t.argsTruncated && (
                                        <span className="trace-detail-hint"> (truncated)</span>
                                      )}
                                    </div>
                                    <pre className="trace-pre trace-pre--compact" aria-label="Tool arguments">
                                      {t.argsText.trim()
                                        ? formatTracePayload(t.argsText)
                                        : "— (none streamed — tool may use defaults or empty `{}`)"}
                                    </pre>
                                    <div className="trace-detail-label">
                                      Result
                                      {t.resultTruncated && (
                                        <span className="trace-detail-hint"> (truncated)</span>
                                      )}
                                    </div>
                                    <pre className="trace-pre" aria-label="Tool result">
                                      {t.resultText.trim()
                                        ? formatTracePayload(t.resultText)
                                        : finished
                                          ? "—"
                                          : "… waiting for result"}
                                    </pre>
                                  </div>
                                </details>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {traceByMessageId[m.id]!.thinkingText.trim() && (
                        <div className="trace-section" role="region" aria-label="Thinking">
                          <div className="trace-section-title">
                            Thinking <span className="trace-section-hint">(streamed, may be partial)</span>
                          </div>
                          <pre className="trace-pre">{traceByMessageId[m.id]!.thinkingText}</pre>
                        </div>
                      )}

                      {traceByMessageId[m.id]!.toolCallOrder.length === 0 &&
                        !traceByMessageId[m.id]!.thinkingText.trim() && (
                          <div className="trace-section" role="note" aria-label="Trace status">
                            <div className="trace-section-title">No tool calls captured for this reply</div>
                          </div>
                        )}
                    </details>
                  )}
                </>
              ) : messageHasVoiceTurns(m) ? (
                <details
                  className="voice-thread-bubble"
                  aria-label="Voice conversation — expand for full transcript"
                >
                  <summary className="voice-thread-bubble-summary">
                    <span className="voice-thread-bubble-icon" aria-hidden>
                      <IconMic size={14} />
                    </span>
                    <span className="voice-thread-bubble-text">
                      <span className="voice-thread-bubble-title">Voice message</span>
                      <span className="voice-thread-bubble-hint">Tap to open transcript</span>
                    </span>
                  </summary>
                  <div className="voice-turn-list" role="region" aria-label="Voice conversation turns">
                    {m.voiceTurns!.map((t, i) => (
                      <div
                        key={i}
                        className={`voice-turn-row voice-turn-row--${t.role}`}
                      >
                        <span className="voice-turn-label">
                          {t.role === "user" ? "You" : ASSISTANT_CHAT_LABEL}
                        </span>
                        {t.role === "assistant" ? (
                          <div className="voice-turn-markdown">
                            <ReactMarkdown>{t.text}</ReactMarkdown>
                          </div>
                        ) : (
                          <p className="voice-turn-text">{t.text}</p>
                        )}
                      </div>
                    ))}
                  </div>
                </details>
              ) : (
                <span>{typeof m.content === "string" ? m.content : JSON.stringify(m.content)}</span>
              )}
              {m.role === "assistant" && typeof m.content === "string" && m.content && (
                <button
                  type="button"
                  className={`speak-btn ${readAloudMessageId === m.id ? "speak-btn--live" : ""}`}
                  title={
                    readAloudMessageId === m.id
                      ? "Stop read-aloud"
                      : "Read aloud (Gemini TTS)"
                  }
                  aria-pressed={readAloudMessageId === m.id}
                  aria-label={
                    readAloudMessageId === m.id ? "Stop read-aloud" : "Read message aloud (Gemini TTS)"
                  }
                  onClick={() => {
                    if (readAloudMessageId === m.id) stopReadAloud();
                    else void startReadAloud(m.content as string, m.id);
                  }}
                >
                  {readAloudMessageId === m.id ? (
                    <IconStopSquare size={12} />
                  ) : (
                    <IconSpeaker size={13} />
                  )}
                </button>
              )}
            </div>

            {/* Map card anchored immediately after its assistant message */}
            {m.role === "assistant" && mapEntries.has(m.id) && (
              <div
                className="map-bubble"
                ref={immersiveMapMessageId === m.id ? immersiveMapAnchorRef : undefined}
              >
                <ShipmentMapCard
                  data={mapEntries.get(m.id)!}
                  hideMapSurface={immersiveMapMessageId === m.id}
                  immersiveControl={{
                    active: immersiveMapMessageId === m.id,
                    onToggle: () =>
                      setImmersiveMapMessageId((cur) => (cur === m.id ? null : m.id)),
                  }}
                />
                <div className="map-actions">
                  <button
                    type="button"
                    onClick={() => setModalMap(mapEntries.get(m.id)!)}
                  >
                    View full map →
                  </button>
                </div>
              </div>
            )}
          </Fragment>
        ))}

        {error && <div className="bubble error">{error}</div>}
        {busy && (
          <div className="bubble assistant typing" aria-label="Thinking">
            <span /><span /><span />
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {livePositionAlert && (
        <div className="ais-live-banner" role="status" aria-live="polite">
          <span className="ais-live-banner-dot" aria-hidden="true" />
          <span className="ais-live-banner-text">
            New live position received · {formatRelativeTime(livePositionAlert.at)}
          </span>
          <button
            type="button"
            className="ais-live-banner-ask"
            onClick={() => {
              setInput("What's the vessel's current location and status?");
              setLivePositionAlert(null);
            }}
          >
            Ask copilot
          </button>
          <button
            type="button"
            className="ais-live-banner-dismiss"
            onClick={() => setLivePositionAlert(null)}
            aria-label="Dismiss"
          >
            ✕
          </button>
        </div>
      )}

      <div className="composer">
        <input
          placeholder="Ask about this shipment"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !busy && void send()}
          disabled={!shipmentId}
        />
        <button
          type="button"
          className="icon-btn voice-mode-btn"
          title="Enter voice mode"
          aria-label="Enter voice mode"
          onClick={enterVoiceMode}
          disabled={!shipmentId}
        >
          <IconMic size={17} />
        </button>
        <button
          type="button"
          className="icon-btn primary"
          disabled={busy || !shipmentId || !input.trim()}
          onClick={() => void send()}
          aria-label="Send"
        >
          ↑
        </button>
      </div>

      {immersivePayload && !immersiveMapAnchorInView && (
        <button
          type="button"
          className="chat-immersive-float-exit"
          onClick={() => setImmersiveMapMessageId(null)}
          title={IMMERSIVE_EXIT_TOOLTIP}
          aria-label="Exit immersive map"
        >
          <IconImmersiveMap size={13} />
          <span>Exit immersive map</span>
        </button>
      )}

      {/* Full-map modal */}
      {modalMap && (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => setModalMap(null)}
        >
          <div
            className="modal-map"
            role="dialog"
            aria-modal
            aria-label="Full tracking map"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <strong>Full map — {modalMap.title}</strong>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setModalMap(null)}
                aria-label="Close map"
              >
                ✕
              </button>
            </div>
            <ShipmentMapCard data={modalMap} tall />
          </div>
        </div>
      )}

      {/* Voice mode overlay */}
      {voiceMode && (
        <div className="voice-overlay" role="dialog" aria-modal aria-label="Voice mode">
          <div className="voice-panel">
            <button
              type="button"
              className="voice-close"
              onClick={exitVoiceMode}
              aria-label="Exit voice mode"
            >
              ✕
            </button>
            <div className="voice-title">Live voice</div>
            <p className="voice-subtitle">{vehicleTitle}</p>
            <p className="voice-hint">
              Powered by ADK Gemini Live (bidirectional audio). Speak naturally; you can interrupt the model.
            </p>

            {liveUserTranscript && (
              <p className="voice-user-transcript" aria-live="polite">
                You: {liveUserTranscript}
              </p>
            )}

            {lastReply && (
              <div className="voice-last-reply" aria-live="polite">
                <p>{lastReply}</p>
              </div>
            )}

            <button
              type="button"
              className={`voice-orb ${
                voiceState === "live"
                  ? "listening"
                  : voiceState === "connecting"
                    ? "processing"
                    : voiceState === "error"
                      ? "error"
                      : ""
              }`}
              onClick={() => {
                if (voiceState === "error") {
                  voiceActiveRef.current = true;
                  void connectLiveVoice();
                }
              }}
              disabled={voiceState === "connecting" || voiceState === "live"}
              aria-label={
                voiceState === "live"
                  ? "Live session active"
                  : voiceState === "connecting"
                    ? "Connecting"
                    : voiceState === "error"
                      ? "Tap to retry connection"
                      : "Voice session"
              }
            >
              {voiceState === "live" && <div className="orb-pulse" aria-hidden />}
              <span className="orb-icon" aria-hidden>
                {voiceState === "connecting" ? (
                  <span className="orb-spinner" />
                ) : (
                  <IconMic size={32} />
                )}
              </span>
            </button>

            <p className="voice-status" aria-live="polite">
              {voiceState === "live"
                ? "Listening — microphone is on"
                : voiceState === "connecting"
                  ? "Connecting to Gemini Live…"
                  : voiceState === "error"
                    ? "Connection issue — tap the orb to retry"
                    : "Starting…"}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
