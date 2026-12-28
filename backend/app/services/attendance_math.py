from __future__ import annotations

from typing import Any


def compute_attendance_metrics(
    attended: int,
    absent: int,
    cancelled: int,
    *,
    unit_singular: str = "hour",
    unit_plural: str = "hours",
) -> dict[str, Any]:
    """Compute exact 75% attendance standing and safe-to-miss / need-to-attend counts.

    Cancelled classes and holidays are excluded from `held`.
    """
    attended = max(0, int(attended))
    absent = max(0, int(absent))
    cancelled = max(0, int(cancelled))
    held = attended + absent

    if held == 0:
        return {
            "attended": 0,
            "absent": 0,
            "cancelled": cancelled,
            "held": 0,
            "percentage": None,
            "status": "none",
            "safe_to_miss": 0,
            "need_to_attend": 0,
            "message": "No classes logged yet",
        }

    pct = round((attended / held) * 100.0, 1)

    if 4 * attended >= 3 * held:
        safe_to_miss = (4 * attended - 3 * held) // 3
        if safe_to_miss > 0:
            unit = unit_singular if safe_to_miss == 1 else unit_plural
            message = f"Safe to miss {safe_to_miss} {unit}"
            status = "safe"
        else:
            message = f"On the 75% mark — don't miss the next {unit_singular}"
            status = "borderline"
        return {
            "attended": attended,
            "absent": absent,
            "cancelled": cancelled,
            "held": held,
            "percentage": pct,
            "status": status,
            "safe_to_miss": safe_to_miss,
            "need_to_attend": 0,
            "message": message,
        }

    need_to_attend = 3 * held - 4 * attended
    unit = unit_singular if need_to_attend == 1 else unit_plural
    return {
        "attended": attended,
        "absent": absent,
        "cancelled": cancelled,
        "held": held,
        "percentage": pct,
        "status": "danger",
        "safe_to_miss": 0,
        "need_to_attend": need_to_attend,
        "message": f"Attend the next {need_to_attend} {unit} to reach 75%",
    }
