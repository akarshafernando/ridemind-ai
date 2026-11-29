"""Train and version the fare regression model on the committed synthetic seed.

Run from the repository root::

    python3 -m ml.train --dataset ../../data/seeds/synthetic_25k.csv --output-dir artifacts

The command is deterministic for a fixed dataset and version: the only
non-deterministic metadata field is ``trained_at``. The winning model is chosen
by lowest MAE on a time-ordered holdout (baseline, linear, challenger all use
the identical feature vector from :mod:`ml.features`).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import joblib
import pandas as pd
from sklearn.dummy import DummyRegressor
from sklearn.ensemble import RandomForestRegressor
from sklearn.linear_model import LinearRegression
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score

from .features import FEATURE_NAMES, extract_features

DEFAULT_VERSION = "v1.0.0-synthetic25k"
REQUIRED_COLUMNS = (
    "tpep_pickup_datetime",
    "trip_distance",
    "passenger_count",
    "fare_amount",
)


def default_dataset_path() -> Path:
    """Find the committed seed both in the repo and in the flattened Docker image."""
    here = Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / "data" / "seeds" / "synthetic_25k.csv"
        if candidate.is_file():
            return candidate
    return here.parents[1] / "data" / "seeds" / "synthetic_25k.csv"


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _metrics(y_true: list[float], y_pred: list[float]) -> dict[str, float]:
    return {
        "mae": round(float(mean_absolute_error(y_true, y_pred)), 4),
        "rmse": round(float(math.sqrt(mean_squared_error(y_true, y_pred))), 4),
        "r2": round(float(r2_score(y_true, y_pred)), 4),
    }


def _candidates() -> dict[str, Any]:
    return {
        "baseline_mean": DummyRegressor(strategy="mean"),
        "linear_regression": LinearRegression(),
        "challenger_random_forest": RandomForestRegressor(
            n_estimators=50,
            max_depth=10,
            random_state=42,
            n_jobs=1,
        ),
    }


def train(
    dataset_path: Path,
    output_dir: Path,
    *,
    version: str = DEFAULT_VERSION,
    test_fraction: float = 0.2,
    max_rows: int | None = None,
) -> dict[str, Any]:
    """Fit all candidates, select the best by MAE, and persist a versioned artifact."""
    if not 0.0 < test_fraction < 0.5:
        raise ValueError("test_fraction must be strictly between 0 and 0.5")
    if max_rows is not None and max_rows < 10:
        raise ValueError("max_rows must be at least 10")
    dataset_path = Path(dataset_path)
    if not dataset_path.is_file():
        raise FileNotFoundError(f"Dataset not found: {dataset_path}")

    frame = pd.read_csv(dataset_path)
    missing = [column for column in REQUIRED_COLUMNS if column not in frame.columns]
    if missing:
        raise ValueError(f"Dataset is missing required columns: {', '.join(missing)}")
    frame = frame[list(REQUIRED_COLUMNS)].dropna()
    if max_rows is not None:
        frame = frame.head(max_rows)
    if len(frame) < 10:
        raise ValueError("Dataset must contain at least 10 usable rows")

    # A time-ordered holdout avoids leaking future fares into training. The seed
    # spans 2015-01-15..2015-01-30; ties keep the original file order stable.
    frame = frame.sort_values("tpep_pickup_datetime", kind="mergesort").reset_index(drop=True)
    split_index = int(len(frame) * (1.0 - test_fraction))
    split_index = min(max(split_index, 1), len(frame) - 1)

    train_frame = frame.iloc[:split_index]
    test_frame = frame.iloc[split_index:]
    X_train = [extract_features(row) for row in train_frame.to_dict("records")]
    X_test = [extract_features(row) for row in test_frame.to_dict("records")]
    y_train = [float(value) for value in train_frame["fare_amount"]]
    y_test = [float(value) for value in test_frame["fare_amount"]]

    candidates = _candidates()
    metrics: dict[str, dict[str, float]] = {}
    for name, estimator in candidates.items():
        estimator.fit(X_train, y_train)
        metrics[name] = _metrics(y_test, estimator.predict(X_test))

    winner_name = min(candidates, key=lambda name: (metrics[name]["mae"], metrics[name]["rmse"]))
    winner = candidates[winner_name]
    mean_fare = sum(y_test) / len(y_test)
    confidence = round(min(0.95, max(0.05, 1.0 - metrics[winner_name]["mae"] / mean_fare)), 4)

    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    artifact_name = f"fare_model_{version}.joblib"
    artifact_path = output_dir / artifact_name
    joblib.dump(
        {
            "model": winner,
            "features": list(FEATURE_NAMES),
            "metadata_version": version,
        },
        artifact_path,
    )

    metadata: dict[str, Any] = {
        "model_name": "fare_prediction",
        "version": version,
        "model_type": winner_name,
        "is_stub": False,
        "currency": "USD",
        "supported_regions": ["Manhattan, NY"],
        "dataset": str(dataset_path.name),
        "dataset_provenance": "synthetic_25k.csv (not real NYC TLC data)",
        "dataset_sha256": sha256_file(dataset_path),
        "row_count": len(frame),
        "train_rows": len(train_frame),
        "test_rows": len(test_frame),
        "split": {
            "type": "time_ordered",
            "test_fraction": test_fraction,
            "cutoff": str(test_frame["tpep_pickup_datetime"].iloc[0]),
        },
        "features": list(FEATURE_NAMES),
        "metrics": metrics,
        "selection_metric": "mae (lower is better; rmse as tie-breaker)",
        "confidence_score": confidence,
        "known_skew": [
            "Training uses the CSV's metered trip_distance; inference falls back to "
            "straight-line haversine distance when the caller does not supply "
            "trip_distance_miles. Supply the real route distance in production.",
            "Timestamps are normalized to America/New_York local hour for both "
            "training and inference; the CSV stores naive local times.",
            "Metrics are measured on the synthetic holdout and do not generalize "
            "to real NYC TLC trips.",
        ],
        "trained_at": datetime.now(timezone.utc).isoformat(),
        "artifact": artifact_name,
    }
    (output_dir / "active.json").write_text(
        json.dumps(metadata, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    return metadata


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--dataset",
        type=Path,
        default=default_dataset_path(),
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=Path(__file__).resolve().parents[1] / "artifacts",
    )
    parser.add_argument("--version", default=DEFAULT_VERSION)
    parser.add_argument("--test-fraction", type=float, default=0.2)
    parser.add_argument("--max-rows", type=int, default=None)
    args = parser.parse_args()

    metadata = train(
        args.dataset,
        args.output_dir,
        version=args.version,
        test_fraction=args.test_fraction,
        max_rows=args.max_rows,
    )
    print(json.dumps(metadata, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
