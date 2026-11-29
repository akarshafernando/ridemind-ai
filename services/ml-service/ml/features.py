"""Shared feature definitions for fare training and inference.

The exact same five fields are computed for the CSV rows at training time and
for an HTTP request at serving time. Timestamps are interpreted in America/New_York:
the seed CSV stores naive NYC wall-clock times, while API callers send UTC ISO-8601.

Known skew: the seed CSV's ``trip_distance`` is metered route distance. At
inference the caller may not know the route, so the fare MCP server falls back to
straight-line haversine distance. Predictions from that fallback are explicitly
flagged in the model metadata as a known train/serve skew; production callers
should supply the real route distance in ``trip_distance_miles``.
"""

from datetime import datetime
from typing import Any, Mapping
from zoneinfo import ZoneInfo

NYC_TIMEZONE = ZoneInfo("America/New_York")
PEAK_START_HOUR = 16
PEAK_END_HOUR = 20

FEATURE_NAMES = (
    "trip_distance_miles",
    "passenger_count",
    "pickup_hour_local",
    "pickup_day_of_week",
    "is_peak_hour",
)


def _local_parts(value: datetime) -> tuple[int, int]:
    """Return (hour, weekday) in NYC local time (Monday=0)."""
    local = value.replace(tzinfo=NYC_TIMEZONE) if value.tzinfo is None else value.astimezone(NYC_TIMEZONE)
    return local.hour, local.weekday()


def is_peak_hour(value: datetime) -> bool:
    hour, weekday = _local_parts(value)
    return weekday < 5 and PEAK_START_HOUR <= hour < PEAK_END_HOUR


def feature_values(
    *,
    trip_distance_miles: float,
    passenger_count: int,
    pickup_datetime: datetime,
) -> list[float]:
    """Compute the model input vector in training/serving-identical order."""
    hour, weekday = _local_parts(pickup_datetime)
    return [
        float(trip_distance_miles),
        float(passenger_count),
        float(hour),
        float(weekday),
        1.0 if (weekday < 5 and PEAK_START_HOUR <= hour < PEAK_END_HOUR) else 0.0,
    ]


def extract_features(row: Mapping[str, Any]) -> list[float]:
    """Extract the feature vector from a synthetic_25k.csv row."""
    return feature_values(
        trip_distance_miles=float(row["trip_distance"]),
        passenger_count=int(row["passenger_count"]),
        pickup_datetime=datetime.strptime(row["tpep_pickup_datetime"], "%Y-%m-%d %H:%M:%S"),
    )
