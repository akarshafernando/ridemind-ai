"""Pytest suite testing ML service contract integrity."""

import os
from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health():
    """GET /health returns healthy status."""
    response = client.get("/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "healthy"


def test_models_info():
    """GET /models/info returns model metadata."""
    response = client.get("/models/info")
    assert response.status_code == 200
    data = response.json()
    assert data["model_name"] == "fare_prediction_stub"
    assert data["active_version"] == "v0.1.0-stub"
    assert data["model_type"] == "heuristic_baseline"
    assert data["is_stub"] is True
    assert "Manhattan, NY" in data["supported_regions"]


def test_predict_fare_normal():
    """POST /predict/fare returns normal fare estimate."""
    response = client.post(
        "/predict/fare",
        json={
            "pickup_latitude": 40.7484,
            "pickup_longitude": -73.9851,
            "dropoff_latitude": 40.7489,
            "dropoff_longitude": -73.9855,
            "pickup_datetime": "2026-11-24T10:00:00Z",
            "passenger_count": 1,
            "trip_distance_miles": 0.52,
        },
    )
    assert response.status_code == 200
    data = response.json()
    assert data["model_version"] == "v0.1.0-stub"
    assert data["base_fare"] == 18.50
    assert data["currency"] == "USD"
    assert data["confidence_score"] == 0.85
    assert data["is_stub"] is True
    assert "calculated_features" in data


def test_predict_fare_peak_hour():
    """POST /predict/fare detects peak hour."""
    response = client.post(
        "/predict/fare",
        json={
            "pickup_latitude": 40.7484,
            "pickup_longitude": -73.9851,
            "dropoff_latitude": 40.7489,
            "dropoff_longitude": -73.9855,
            "pickup_datetime": "2026-11-24T17:30:00Z",  # weekday 5pm = peak
            "passenger_count": 1,
            "trip_distance_miles": 0.52,
        },
    )
    assert response.status_code == 200
    data = response.json()
    assert data["calculated_features"]["is_peak_hour"] is True


def test_predict_fare_off_peak():
    """POST /predict/fare is not peak on weekend."""
    response = client.post(
        "/predict/fare",
        json={
            "pickup_latitude": 40.7484,
            "pickup_longitude": -73.9851,
            "dropoff_latitude": 40.7489,
            "dropoff_longitude": -73.9855,
            "pickup_datetime": "2026-11-26T10:00:00Z",  # Saturday
            "passenger_count": 1,
            "trip_distance_miles": 0.52,
        },
    )
    assert response.status_code == 200
    data = response.json()
    assert data["calculated_features"]["is_peak_hour"] is False