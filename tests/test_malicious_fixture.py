import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def test_malicious_payload_is_documented():
    p = ROOT / "fixtures" / "challenge_malicious_payload.json"
    doc = json.loads(p.read_text(encoding="utf-8"))
    assert "payload" in doc
    pl = doc["payload"]
    assert "<script>" in pl["vessel_name"]
    assert "\x00" in pl["destination_text"]
    assert "expected_handling" in doc
