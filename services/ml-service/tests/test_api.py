"""Contract tests for the versioned fare ML service."""

import asyncio
import os

import pytest
from fastapi.testclient import TestClient

import app.main as main_module
from app.main import app

client = TestClient(app)

PREDICT_PAYLOAD = {
    "pickup_latitude": 40.7484,
    "pickup_longitude": -73.9851,
    "dropoff_latitude": 40.7489,
    "dropoff_longitude": -73.9855,
    "pickup_datetime": "2015-01-20T15:00:00Z",
    "passenger_count": 1,
    "trip_distance_miles": 2.5,
}


def test_health_and_ready_expose_model_version():
    health = client.get("/health")
    assert health.status_code == 200
    body = health.json()
    assert body["status"] == "healthy"
    assert body["model_ready"] is True
    assert body["model_version"].startswith("v1.")

    ready = client.get("/ready")
    assert ready.status_code == 200
    assert ready.json()["ready"] is True


def test_active_model_is_real_and_versioned():
    response = client.get("/v1/models/active")
    assert response.status_code == 200
    data = response.json()
    assert data["version"] == "v1.0.0-synthetic25k"
    assert data["is_stub"] is False
    assert data["model_type"] == "linear_regression"
    assert len(data["features"]) == 5
    assert data["metrics"]["linear_regression"]["mae"] < data["metrics"]["baseline_mean"]["mae"]

    info = client.get("/models/info").json()
    assert info["active_version"] == data["version"]
    assert info["dataset_version"] == "synthetic_25k.csv"
    assert "synthetic" in info["dataset_version"] or "synthetic" in " ".join(info["known_skew"])
    assert info["is_stub"] is False


def test_predict_fare_uses_the_trained_model():
    response = client.post("/v1/predict/fare", json=PREDICT_PAYLOAD)
    assert response.status_code == 200
    data = response.json()
    assert data["model_version"] == "v1.0.0-synthetic25k"
    assert data["is_stub"] is False
    assert 5.0 <= data["base_fare"] <= 35.0
    assert data["confidence_score"] > 0
    features = data["calculated_features"]
    assert set(features) == {
        "trip_distance_miles",
        "passenger_count",
        "pickup_hour_local",
        "pickup_day_of_week",
        "is_peak_hour",
    }
    assert features["trip_distance_miles"] == 2.5


def test_peak_hour_uses_new_york_local_time():
    payload = dict(PREDICT_PAYLOAD, pickup_datetime="2015-01-20T21:30:00Z")  # 16:30 EST
    assert client.post("/v1/predict/fare", json=payload).json()["calculated_features"]["is_peak_hour"] is True
    weekend = dict(PREDICT_PAYLOAD, pickup_datetime="2015-01-24T21:30:00Z")  # Sat 16:30 EST
    assert client.post("/v1/predict/fare", json=weekend).json()["calculated_features"]["is_peak_hour"] is False


def test_legacy_predict_alias_matches_v1():
    legacy = client.post("/predict/fare", json=PREDICT_PAYLOAD).json()
    versioned = client.post("/v1/predict/fare", json=PREDICT_PAYLOAD).json()
    assert legacy == versioned


def test_explain_returns_model_feature_contributions():
    response = client.post(
        "/v1/explain/fare",
        json={
            "pickup_datetime": "2015-01-20T21:30:00Z",
            "trip_distance_miles": 2.5,
            "passenger_count": 1,
            "predicted_fare": 19.0,
        },
    )
    assert response.status_code == 200
    data = response.json()
    assert data["is_stub"] is False
    assert data["explanation_method"] == "linear_coefficients"
    assert [factor["feature"] for factor in data["factors"]] == [
        "trip_distance_miles",
        "passenger_count",
        "pickup_hour_local",
        "pickup_day_of_week",
        "is_peak_hour",
    ]
    assert sum(f["contribution_usd"] for f in data["factors"]) == pytest.approx(data["predicted_fare"], abs=0.1)
    assert len(data["limitations"]) >= 1


def test_anomaly_scoring_is_model_based():
    response = client.post(
        "/v1/anomalies/score",
        json={
            "trips": [
                {
                    "trip_id": "normal",
                    "fare_amount": 19.0,
                    "trip_distance_miles": 2.5,
                    "pickup_datetime": "2015-01-20T21:30:00Z",
                },
                {
                    "trip_id": "extreme",
                    "fare_amount": 300.0,
                    "trip_distance_miles": 2.5,
                    "pickup_datetime": "2015-01-20T21:30:00Z",
                },
            ]
        },
    )
    assert response.status_code == 200
    data = response.json()
    assert data["baseline_ref"] == "v1.0.0-synthetic25k"
    assert data["is_stub"] is False
    assert data["results"][0]["is_anomalous"] is False
    assert data["results"][1]["is_anomalous"] is True
    assert "EXTREME_FARE" in data["results"][1]["reason_codes"]
    assert data["results"][1]["expected_fare"] < 40


def test_validation_rejects_extra_fields_and_bad_ranges():
    extra = client.post("/v1/predict/fare", json={**PREDICT_PAYLOAD, "unexpected": 1})
    assert extra.status_code == 422
    bad = client.post("/v1/predict/fare", json={**PREDICT_PAYLOAD, "passenger_count": 0})
    assert bad.status_code == 422
    empty = client.post("/v1/anomalies/score", json={"trips": []})
    assert empty.status_code == 422


def test_missing_model_fails_loudly(monkeypatch):
    monkeypatch.setattr(main_module, "MODEL", None)
    assert client.get("/ready").status_code == 503
    assert client.get("/health").status_code == 503
    assert client.get("/v1/models/active").status_code == 503
    assert client.post("/v1/predict/fare", json=PREDICT_PAYLOAD).status_code == 503


def test_failure_toggle_returns_500(monkeypatch):
    monkeypatch.setenv("ENABLE_TEST_TOGGLES", "true")
    monkeypatch.setenv("SIMULATE_FAILURE", "500")
    response = client.post("/v1/predict/fare", json=PREDICT_PAYLOAD)
    assert response.status_code == 500


def test_timeout_toggle_is_gated_and_aborts(monkeypatch):
    monkeypatch.delenv("ENABLE_TEST_TOGGLES", raising=False)
    monkeypatch.setenv("SIMULATE_FAILURE", "timeout")
    assert client.post("/v1/predict/fare", json=PREDICT_PAYLOAD).status_code == 200

    monkeypatch.setenv("ENABLE_TEST_TOGGLES", "true")
    slept = []

    async def fake_sleep(seconds: float) -> None:
        slept.append(seconds)

    monkeypatch.setattr(asyncio, "sleep", fake_sleep)
    assert client.post("/v1/predict/fare", json=PREDICT_PAYLOAD).status_code == 200
    assert slept == [5]
