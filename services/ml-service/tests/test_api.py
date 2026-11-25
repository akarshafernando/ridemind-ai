import pytest
import time
from httpx import AsyncClient, ASGITransport
from app.main import app


@pytest.fixture
def anyio_backend():
    return "asyncio"


VALID_PREDICT_PAYLOAD = {
    "pickup_latitude": 40.7484,
    "pickup_longitude": -73.9851,
    "dropoff_latitude": 40.7489,
    "dropoff_longitude": -73.9855,
    "pickup_datetime": "2026-11-24T10:00:00Z",
    "passenger_count": 1,
    "trip_distance_miles": 0.52,
}


@pytest.mark.anyio
async def test_health():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/health")
        assert response.status_code == 200
        data = response.json()
        assert data == {"status": "healthy"}


@pytest.mark.anyio
async def test_models_info():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/models/info")
        assert response.status_code == 200
        data = response.json()
        assert data == {
            "model_name": "fare_prediction_stub",
            "active_version": "v0.1.0-stub",
            "model_type": "heuristic_baseline",
            "is_stub": True,
            "supported_regions": ["Manhattan, NY"],
        }


@pytest.mark.anyio
async def test_predict_fare_normal():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/predict/fare", json=VALID_PREDICT_PAYLOAD)
        assert response.status_code == 200
        data = response.json()
        assert data == {
            "model_version": "v0.1.0-stub",
            "base_fare": 18.50,
            "currency": "USD",
            "confidence_score": 0.85,
            "is_stub": True,
            "calculated_features": {
                "trip_distance_miles": 0.52,
                "is_peak_hour": False,
            },
        }


@pytest.mark.anyio
async def test_predict_fare_validation_error_invalid_coordinates():
    invalid_payload = {
        **VALID_PREDICT_PAYLOAD,
        "pickup_latitude": 95.0,  # invalid latitude > 90
    }
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/predict/fare", json=invalid_payload)
        assert response.status_code == 422


@pytest.mark.anyio
async def test_predict_fare_validation_error_extra_fields():
    extra_field_payload = {
        **VALID_PREDICT_PAYLOAD,
        "unrecognized_field": "disallowed",
    }
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/predict/fare", json=extra_field_payload)
        assert response.status_code == 422


@pytest.mark.anyio
async def test_failure_toggle_ignored_when_disabled(monkeypatch):
    monkeypatch.setenv("ENABLE_TEST_TOGGLES", "false")
    monkeypatch.setenv("SIMULATE_FAILURE", "500")

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/predict/fare", json=VALID_PREDICT_PAYLOAD)
        assert response.status_code == 200


@pytest.mark.anyio
async def test_failure_toggle_ignored_when_toggle_env_unset(monkeypatch):
    monkeypatch.delenv("ENABLE_TEST_TOGGLES", raising=False)
    monkeypatch.setenv("SIMULATE_FAILURE", "500")

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/predict/fare", json=VALID_PREDICT_PAYLOAD)
        assert response.status_code == 200


@pytest.mark.anyio
async def test_failure_toggle_500_when_enabled(monkeypatch):
    monkeypatch.setenv("ENABLE_TEST_TOGGLES", "true")
    monkeypatch.setenv("SIMULATE_FAILURE", "500")

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/predict/fare", json=VALID_PREDICT_PAYLOAD)
        assert response.status_code == 500
        assert response.json() == {"detail": "Simulated ML Service internal error"}


@pytest.mark.anyio
async def test_failure_toggle_timeout_when_enabled(monkeypatch):
    monkeypatch.setenv("ENABLE_TEST_TOGGLES", "true")
    monkeypatch.setenv("SIMULATE_FAILURE", "timeout")

    start_time = time.monotonic()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/predict/fare", json=VALID_PREDICT_PAYLOAD)
        assert response.status_code == 200
    elapsed = time.monotonic() - start_time
    assert elapsed >= 5.0
