import re
from urllib.parse import urlparse

from markupsafe import escape


CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")


def strip_control_chars(text: str) -> str:
    return CONTROL_CHARS.sub("", text)


def safe_display_text(text: str | None, *, max_len: int = 2048) -> str:
    """Strip control chars; escape HTML entities for server-driven HTML contexts."""

    if text is None:
        return ""
    cleaned = strip_control_chars(str(text))[:max_len]
    return str(escape(cleaned))


def api_text(text: str | None, *, max_len: int = 2048) -> str | None:
    """Safe plain-text field for JSON APIs (no HTML; control chars stripped)."""

    if text is None:
        return None
    return strip_control_chars(str(text))[:max_len] or None


def is_safe_http_url(url: str | None) -> bool:
    if not url:
        return False
    try:
        parsed = urlparse(url.strip())
    except Exception:
        return False
    return parsed.scheme in ("http", "https") and bool(parsed.netloc or parsed.path)
