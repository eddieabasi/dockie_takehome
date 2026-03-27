import os
from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


def is_genai_configured() -> bool:
    """True when Gemini API (API key) or Vertex AI project env is available."""

    if os.environ.get("GOOGLE_API_KEY", "").strip():
        return True
    if os.environ.get("GOOGLE_GENAI_USE_VERTEXAI", "").lower() in ("1", "true", "yes"):
        return bool(os.environ.get("GOOGLE_CLOUD_PROJECT", "").strip())
    return False


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql+asyncpg://dockie:dockie@localhost:5432/dockie_copilot"
    app_name: str = "shipment-copilot"
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000"
    # AISStream Live (websocket). Kept server-side (no browser CORS).
    aisstream_ws_url: str = "wss://stream.aisstream.io/v0/stream"
    aisstream_api_key: str = ""
    # World bbox by default; AISStream expects [[[lat1, lon1], [lat2, lon2]]] (can be multiple boxes).
    aisstream_bounding_boxes: list[list[list[float]]] = [[[-90.0, -180.0], [90.0, 180.0]]]
    # Default to PositionReport; can be expanded to include other position-like messages.
    aisstream_filter_message_types: list[str] = ["PositionReport"]
    # SSL verification should remain enabled in production; this flag is a local escape hatch.
    aisstream_ssl_verify: bool = True
    # De-dupe DB inserts (seconds).
    aisstream_min_write_interval_seconds: int = 15
    # Native-audio Live API model (Gemini API or Vertex; see ADK streaming guide).
    live_agent_model: str = "gemini-2.5-flash-native-audio-preview-12-2025"
    # Bubble read-aloud: Gemini TTS (generateContent + speech_config), not Live API.
    # https://ai.google.dev/gemini-api/docs/speech-generation
    read_aloud_tts_model: str = "gemini-2.5-flash-preview-tts"
    # Same prebuilt voice for Live (`RunConfig.speech_config`) and TTS read-aloud.
    # Leda is listed as "Youthful" in the Gemini TTS voice library.
    gemini_output_voice: str = "Leda"
    # Resend email API. Set RESEND_API_KEY to enable outbound email notifications.
    resend_api_key: str = ""
    # Sender address must be verified in your Resend account / domain.
    email_from: str = "Dockie Updates <updates@dockie.io>"


@lru_cache
def get_settings() -> Settings:
    return Settings()
