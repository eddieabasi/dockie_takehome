import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def test_resource_pack_has_dual_sources_and_malformed():
    data = json.loads((ROOT / "fixtures" / "challenge_resource_pack.json").read_text())
    assert len(data.get("sources", [])) >= 2
    assert len(data.get("shipments", [])) >= 1
    assert len(data.get("positions", [])) >= 1
    assert len(data.get("voyage_signals", [])) >= 1
    assert len(data.get("malformed_records", [])) >= 1
