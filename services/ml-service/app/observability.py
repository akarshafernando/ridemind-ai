"""Stdlib-only metric registry for the ML service.

Producers are local to this process; there is no collector and no cross-process
aggregation. Metric names and buckets mirror `packages/observability` in Node.
"""

from __future__ import annotations

import os
import threading
import time
from typing import Any

BUCKETS_MS = (5, 25, 100, 500, 2000)
_LOCK = threading.Lock()
_INFERENCE: dict[str, dict[str, Any]] = {}
_LOAD_FAILURES = 0


def is_metrics_enabled() -> bool:
    """`METRICS_ENABLED=false` disables producers; all other values enable."""
    return os.getenv("METRICS_ENABLED", "true").strip().lower() != "false"


def reset_metrics() -> None:
    """Test-only isolation hook; never called from request handling."""
    global _LOAD_FAILURES
    with _LOCK:
        _INFERENCE.clear()
        _LOAD_FAILURES = 0


def inc_model_load_failure() -> None:
    global _LOAD_FAILURES
    if not is_metrics_enabled():
        return
    with _LOCK:
        _LOAD_FAILURES += 1


def observe_inference(model_version: str, duration_ms: float) -> None:
    if not is_metrics_enabled():
        return
    with _LOCK:
        series = _INFERENCE.setdefault(
            model_version,
            {"counts": [0] * (len(BUCKETS_MS) + 1), "sum": 0.0, "count": 0},
        )
        for index, upper_bound in enumerate(BUCKETS_MS):
            if duration_ms <= upper_bound:
                series["counts"][index] += 1
        series["counts"][-1] += 1
        series["sum"] += duration_ms
        series["count"] += 1


def _escape(value: str) -> str:
    return (
        str(value)
        .replace("\\", "\\\\")
        .replace("\n", "\\n")
        .replace('"', '\\"')
    )


def render_metrics() -> str:
    """Prometheus-style text exposition for the two ML-owned metrics."""
    with _LOCK:
        lines = [
            "# HELP rm_ml_inference_duration_ms Fare inference duration in milliseconds.",
            "# TYPE rm_ml_inference_duration_ms histogram",
        ]
        for version in sorted(_INFERENCE):
            series = _INFERENCE[version]
            label = f'model_version="{_escape(version)}"'
            le_values = (*BUCKETS_MS, "+Inf")
            for le, count in zip(le_values, series["counts"]):
                lines.append(
                    f"rm_ml_inference_duration_ms_bucket{{{label},le=\"{le}\"}} {count}"
                )
            lines.append(
                f"rm_ml_inference_duration_ms_sum{{{label}}} {series['sum']}"
            )
            lines.append(
                f"rm_ml_inference_duration_ms_count{{{label}}} {series['count']}"
            )
        lines.extend(
            [
                "# HELP rm_model_load_failures_total Fare model load failures.",
                "# TYPE rm_model_load_failures_total counter",
                f"rm_model_load_failures_total {_LOAD_FAILURES}",
            ]
        )
    return "\n".join(lines) + "\n"
