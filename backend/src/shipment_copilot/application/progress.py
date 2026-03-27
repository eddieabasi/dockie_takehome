"""Heuristic shipment progress (aligned with map card tool output)."""


def estimate_progress_from_position_count(n: int) -> int | None:
    if n < 2:
        return None
    return min(95, max(5, int(15 + 55 * (n / 12))))


def estimate_progress_for_list_row(status: str, position_count: int) -> int:
    p = estimate_progress_from_position_count(position_count)
    if p is not None:
        return p
    by_status = {"booked": 8, "assigned": 22, "in_transit": 45}
    return by_status.get(status, 15)
