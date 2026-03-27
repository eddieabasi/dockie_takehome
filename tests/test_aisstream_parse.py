from datetime import datetime, timezone

from shipment_copilot.integrations.aisstream.parse import parse_aisstream_position_message


def test_parse_position_report_happy_path():
    msg = {
        "MessageType": "PositionReport",
        "Metadata": {"time_utc": "2026-03-26T12:34:56Z"},
        "Message": {
            "PositionReport": {
                "UserID": 123456789,
                "Latitude": 10.5,
                "Longitude": -20.25,
                "Sog": 12.3,
                "Cog": 45.6,
            }
        },
    }
    parsed = parse_aisstream_position_message(shipment_id="ship-1", message=msg)
    assert parsed is not None
    assert parsed.mmsi == "123456789"
    assert parsed.lat == 10.5
    assert parsed.lon == -20.25
    assert parsed.speed_knots == 12.3
    assert parsed.course_degrees == 45.6
    assert parsed.observed_at == datetime(2026, 3, 26, 12, 34, 56, tzinfo=timezone.utc)

def test_parse_metadata_go_time_format():
    msg = {
        "MessageType": "PositionReport",
        "MetaData": {"time_utc": "2026-03-26 13:20:59.340739062 +0000 UTC"},
        "Message": {
            "PositionReport": {"UserID": 123456789, "Latitude": 1.0, "Longitude": 2.0}
        },
    }
    parsed = parse_aisstream_position_message(shipment_id="ship-1", message=msg)
    assert parsed is not None
    assert parsed.observed_at == datetime(2026, 3, 26, 13, 20, 59, 340739, tzinfo=timezone.utc)


def test_parse_missing_lat_lon_returns_none():
    msg = {
        "MessageType": "PositionReport",
        "Metadata": {"time_utc": "2026-03-26T12:34:56Z"},
        "Message": {"PositionReport": {"UserID": 123}},
    }
    assert parse_aisstream_position_message(shipment_id="ship-1", message=msg) is None

