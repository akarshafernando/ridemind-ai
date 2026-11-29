"""Tests for the stdlib-only ML metrics endpoint."""

import pytest
from fastapi.testclient import TestClient

import app.main as main_module
from app.model import ModelNotReadyError
from app.observability import (
    observe_inference,
    render_metrics,
    reset_metrics,
)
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


@pytest.fixture(autouse=True)
def isolated_metrics(monkeypatch):
    monkeypatch.setenv("METRICS_ENABLED", "true")
    reset_metrics()
    yield
    reset_metrics()


def test_metrics_endpoint_reports_inference_histogram():
    response = client.post("/v1/predict/fare", json=PREDICT_PAYLOAD)
    assert response.status_code == 200

    metrics = client.get("/metrics")
    assert metrics.status_code == 200
    assert metrics.headers["content-type"].startswith("text/plain")
    text = metrics.text
    assert "# HELP rm_ml_inference_duration_ms" in text
    assert "# TYPE rm_ml_inference_duration_ms histogram" in text
    assert 'rm_ml_inference_duration_ms_bucket{model_version="v1.0.0-synthetic25k",le="+Inf"} 1' in text
    assert 'rm_ml_inference_duration_ms_count{model_version="v1.0.0-synthetic25k"} 1' in text
    assert "rm_model_load_failures_total 0" in text


def test_bucket_counts_are_cumulative():
    observe_inference("v1.0.0-synthetic25k", 12)
    observe_inference("v1.0.0-synthetic25k", 120)

    text = render_metrics()
    assert 'rm_ml_inference_duration_ms_bucket{model_version="v1.0.0-synthetic25k",le="5"} 0' in text
    assert 'rm_ml_inference_duration_ms_bucket{model_version="v1.0.0-synthetic25k",le="25"} 1' in text
    assert 'rm_ml_inference_duration_ms_bucket{model_version="v1.0.0-synthetic25k",le="+Inf"} 2' in text
    assert 'rm_ml_inference_duration_ms_sum{model_version="v1.0.0-synthetic25k"} 132' in text


def test_model_load_failure_is_counted(monkeypatch):
    def fail_load(*_args, **_kwargs):
        raise ModelNotReadyError("missing artifact")

    monkeypatch.setattr(main_module.FareModel, "load", fail_load)

    assert main_module.load_model() is None
    assert "rm_model_load_failures_total 1" in render_metrics()


def test_metrics_endpoint_is_404_when_disabled(monkeypatch):
    monkeypatch.setenv("METRICS_ENABLED", "false")

    response = client.get("/metrics")
    assert response.status_code == 404
