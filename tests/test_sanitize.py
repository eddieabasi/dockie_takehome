from shipment_copilot.application.sanitize import (
    api_text,
    is_safe_http_url,
    strip_control_chars,
)


def test_strip_control_chars_null_byte():
    s = "LAGOS\u0000PTML"
    assert strip_control_chars(s) == "LAGOSPTML"


def test_api_text_strips_and_truncates():
    assert api_text("ok\u0000x") == "okx"
    assert api_text("a" * 3000, max_len=10) == "a" * 10


def test_is_safe_http_url():
    assert is_safe_http_url("https://example.com/x") is True
    assert is_safe_http_url("javascript:alert(1)") is False
    assert is_safe_http_url("") is False
