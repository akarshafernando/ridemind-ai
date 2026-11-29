"""Load the versioned fare artifact and expose prediction, explanation and anomaly scoring."""

from __future__ import annotations

import json
import math
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping

import joblib

from ml.features import FEATURE_NAMES, feature_values

DEFAULT_ARTIFACT_DIR = Path(__file__).resolve().parents[1] / "artifacts"

FEATURE_DESCRIPTIONS = {
    "trip_distance_miles": "Metered route distance; the primary fare driver in training.",
    "passenger_count": "Number of passengers recorded on the trip.",
    "pickup_hour_local": "Pickup hour in America/New_York local time (0-23).",
    "pickup_day_of_week": "Pickup day of week, Monday=0 through Sunday=6.",
    "is_peak_hour": "Weekday pickup between 16:00 and 20:00 New York local time.",
}

ANOMALY_REASON_CODES = {
    "FARE_PER_MILE_LOW",
    "FARE_PER_MILE_HIGH",
    "BELOW_BASE_MINIMUM",
    "EXTREME_FARE",
}


class ModelNotReadyError(RuntimeError):
    """Raised when no valid versioned artifact is available."""


class FareModel:
    """Immutable wrapper around a fitted sklearn estimator and its metadata."""

    def __init__(self, estimator: Any, metadata: Mapping[str, Any]) -> None:
        self.estimator = estimator
        self.metadata = dict(metadata)
        self.version = str(metadata["version"])
        self.model_type = str(metadata["model_type"])
        self.features = list(metadata["features"])
        if self.features != list(FEATURE_NAMES):
            raise ModelNotReadyError(
                f"Artifact features {self.features} do not match {list(FEATURE_NAMES)}"
            )

    @classmethod
    def load(cls, artifact_dir: Path | None = None) -> "FareModel":
        directory = Path(artifact_dir or os.getenv("ML_MODEL_DIR") or DEFAULT_ARTIFACT_DIR)
        active_path = directory / "active.json"
        if not active_path.is_file():
            raise ModelNotReadyError(
                f"No active fare model at {active_path}. Run python3 -m ml.train first."
            )
        metadata = json.loads(active_path.read_text(encoding="utf-8"))
        artifact_path = directory / str(metadata["artifact"])
        if not artifact_path.is_file():
            raise ModelNotReadyError(f"Artifact file missing: {artifact_path}")
        bundle = joblib.load(artifact_path)
        estimator = bundle["model"] if isinstance(bundle, dict) else bundle
        if not hasattr(estimator, "predict"):
            raise ModelNotReadyError(f"Artifact {artifact_path} has no predict() model")
        return cls(estimator, metadata)

    @property
    def is_stub(self) -> bool:
        return self.metadata.get("is_stub") is True

    @property
    def confidence_score(self) -> float:
        return float(self.metadata.get("confidence_score", 0.5))

    def features_for(
        self,
        *,
        trip_distance_miles: float,
        passenger_count: int,
        pickup_datetime: datetime,
    ) -> list[float]:
        return feature_values(
            trip_distance_miles=trip_distance_miles,
            passenger_count=passenger_count,
            pickup_datetime=pickup_datetime,
        )

    def predict(
        self,
        *,
        trip_distance_miles: float,
        passenger_count: int,
        pickup_datetime: datetime,
    ) -> float:
        vector = self.features_for(
            trip_distance_miles=trip_distance_miles,
            passenger_count=passenger_count,
            pickup_datetime=pickup_datetime,
        )
        value = float(self.estimator.predict([vector])[0])
        if not math.isfinite(value):
            raise ModelNotReadyError("Model produced a non-finite fare prediction")
        return round(max(0.0, value), 2)

    def explain(
        self,
        *,
        trip_distance_miles: float,
        passenger_count: int,
        pickup_datetime: datetime,
    ) -> dict[str, Any]:
        vector = self.features_for(
            trip_distance_miles=trip_distance_miles,
            passenger_count=passenger_count,
            pickup_datetime=pickup_datetime,
        )
        predicted = self.predict(
            trip_distance_miles=trip_distance_miles,
            passenger_count=passenger_count,
            pickup_datetime=pickup_datetime,
        )
        contributions = self._contributions(vector)
        factors = []
        for name, value, contribution in zip(self.features, vector, contributions):
            impact = "positive" if contribution > 0.01 else "negative" if contribution < -0.01 else "neutral"
            factors.append(
                {
                    "feature": name,
                    "value": _serializable_feature(name, value),
                    "impact": impact,
                    "contribution_usd": round(float(contribution), 2),
                    "description": FEATURE_DESCRIPTIONS.get(name, "Model input feature."),
                }
            )
        method = (
            "linear_coefficients"
            if hasattr(self.estimator, "coef_")
            else "feature_ablation"
        )
        return {
            "model_version": self.version,
            "explanation_method": method,
            "is_stub": False,
            "currency": "USD",
            "predicted_fare": predicted,
            "factors": factors,
            "limitations": [
                "Feature contributions explain this model's arithmetic, not causality.",
                "Training uses metered route distance; a haversine fallback at "
                "inference is a known skew and weakens these explanations.",
                "Trained on synthetic data; metrics do not transfer to real TLC trips.",
            ],
        }

    def score_anomalies(
        self, trips: list[Mapping[str, Any]]
    ) -> dict[str, Any]:
        results: list[dict[str, Any]] = []
        for trip in trips:
            expected = self.predict(
                trip_distance_miles=float(trip["trip_distance_miles"]),
                passenger_count=1,
                pickup_datetime=trip["pickup_datetime"],
            )
            actual = float(trip["fare_amount"])
            ratio = round(actual / expected, 4) if expected > 0 else 0.0
            reasons: list[str] = []
            if ratio < 0.5:
                reasons.append("FARE_PER_MILE_LOW")
            if ratio > 1.8:
                reasons.append("FARE_PER_MILE_HIGH")
            if actual < 2.5:
                reasons.append("BELOW_BASE_MINIMUM")
            if actual > 250:
                reasons.append("EXTREME_FARE")
            score = round(min(1.0, abs(math.log(max(ratio, 0.01))) / math.log(3.0)), 4)
            results.append(
                {
                    "trip_id": trip.get("trip_id"),
                    "anomaly_score": score,
                    "is_anomalous": bool(reasons),
                    "reason_codes": [reason for reason in ANOMALY_REASON_CODES if reason in reasons],
                    "expected_fare": expected,
                    "ratio": ratio,
                }
            )
        return {
            "baseline_ref": self.version,
            "model_version": self.version,
            "is_stub": False,
            "currency": "USD",
            "results": results,
        }

    def _contributions(self, vector: list[float]) -> list[float]:
        if hasattr(self.estimator, "coef_") and hasattr(self.estimator, "intercept_"):
            intercept = float(self.estimator.intercept_)
            coefficients = [float(value) for value in self.estimator.coef_]
            contributions = [coefficient * value for coefficient, value in zip(coefficients, vector)]
            contributions[0] += intercept
            return contributions
        # Tree ensembles have no coefficients: ablate one feature at a time.
        baseline = float(self.estimator.predict([vector])[0])
        contributions = []
        for index in range(len(vector)):
            ablated = list(vector)
            ablated[index] = 0.0
            contributions.append(baseline - float(self.estimator.predict([ablated])[0]))
        return contributions


def _serializable_feature(name: str, value: float) -> float | bool:
    # The binary peak flag reads much better as a boolean in tool output.
    if name == "is_peak_hour":
        return bool(value)
    return round(float(value), 4)
