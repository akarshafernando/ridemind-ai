"""Versioned FastAPI serving for the trained synthetic-data fare model."""

import asyncio
import os
from typing import Any, Optional

from fastapi import FastAPI, HTTPException, status
from fastapi.responses import JSONResponse

from app.model import FareModel, ModelNotReadyError
from app.schemas.predict import (
    ActiveModelResponse,
    AnomalyScoreRequest,
    AnomalyScoreResponse,
    ExplainFareRequest,
    ExplainFareResponse,
    FarePredictionRequest,
    FarePredictionResponse,
    HealthResponse,
    ModelInfoResponse,
    ReadyResponse,
)

app = FastAPI(
    title="RideMind ML Service",
    description="Versioned fare regression model trained on the committed synthetic dataset",
    version="1.0.0",
)


def load_model() -> Optional[FareModel]:
    try:
        return FareModel.load()
    except (ModelNotReadyError, ValueError, OSError) as exc:
        print(f"[ml-service] Model not ready: {exc}")
        return None


MODEL: Optional[FareModel] = load_model()


def require_model() -> FareModel:
    if MODEL is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="No active fare model is loaded. Train with python3 -m ml.train.",
        )
    return MODEL


async def apply_test_toggles() -> None:
    """Failure injection used by the E2E suite; gated behind an explicit env flag."""
    if os.getenv("ENABLE_TEST_TOGGLES", "").lower() != "true":
        return
    simulate = os.getenv("SIMULATE_FAILURE", "")
    if simulate == "timeout":
        await asyncio.sleep(5)
    elif simulate == "500":
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Simulated ML Service internal error",
        )


def _features(model: FareModel, payload: FarePredictionRequest) -> dict[str, Any]:
    vector = model.features_for(
        trip_distance_miles=payload.trip_distance_miles,
        passenger_count=payload.passenger_count,
        pickup_datetime=payload.pickup_datetime,
    )
    return {
        "trip_distance_miles": round(vector[0], 4),
        "passenger_count": int(vector[1]),
        "pickup_hour_local": int(vector[2]),
        "pickup_day_of_week": int(vector[3]),
        "is_peak_hour": bool(vector[4]),
    }


async def predict_fare(payload: FarePredictionRequest) -> FarePredictionResponse:
    await apply_test_toggles()
    model = require_model()
    return FarePredictionResponse(
        model_version=model.version,
        base_fare=model.predict(
            trip_distance_miles=payload.trip_distance_miles,
            passenger_count=payload.passenger_count,
            pickup_datetime=payload.pickup_datetime,
        ),
        confidence_score=model.confidence_score,
        model_type=model.model_type,
        dataset_version=str(model.metadata.get("dataset", "unknown")),
        calculated_features=_features(model, payload),
    )


@app.get("/health", response_model=HealthResponse)
async def health():
    if MODEL is None:
        raise HTTPException(status_code=503, detail="No active fare model is loaded")
    return HealthResponse(status="healthy", model_version=MODEL.version, model_ready=True)


@app.get("/ready", response_model=ReadyResponse)
async def ready():
    if MODEL is None:
        return JSONResponse(
            status_code=503,
            content={"status": "not_ready", "model_version": None, "ready": False},
        )
    return ReadyResponse(status="ready", model_version=MODEL.version, ready=True)


@app.get("/v1/models/active", response_model=ActiveModelResponse)
async def active_model():
    model = require_model()
    return ActiveModelResponse(
        version=model.version,
        model_name=str(model.metadata.get("model_name", "fare_prediction")),
        model_type=model.model_type,
        is_stub=model.is_stub,
        loaded_at=str(model.metadata.get("trained_at", "unknown")),
        metrics=model.metadata.get("metrics", {}),
        features=model.features,
    )


@app.get("/v1/models/info", response_model=ModelInfoResponse)
async def model_info():
    model = require_model()
    return ModelInfoResponse(
        model_name=str(model.metadata.get("model_name", "fare_prediction")),
        active_version=model.version,
        model_type=model.model_type,
        is_stub=model.is_stub,
        supported_regions=list(model.metadata.get("supported_regions", [])),
        dataset_version=str(model.metadata.get("dataset", "unknown")),
        dataset_sha256=str(model.metadata.get("dataset_sha256", "")),
        metrics=model.metadata.get("metrics", {}),
        features=model.features,
        confidence_score=model.confidence_score,
        known_skew=list(model.metadata.get("known_skew", [])),
    )


@app.get("/models/info", response_model=ModelInfoResponse, include_in_schema=False)
async def model_info_legacy():
    """Backward-compatible alias for callers not yet on the v1 route."""
    return await model_info()


@app.post("/v1/predict/fare", response_model=FarePredictionResponse)
async def predict_fare_v1(payload: FarePredictionRequest):
    return await predict_fare(payload)


@app.post("/predict/fare", response_model=FarePredictionResponse, include_in_schema=False)
async def predict_fare_legacy(payload: FarePredictionRequest):
    """Backward-compatible alias for callers not yet on the v1 route."""
    return await predict_fare(payload)


@app.post("/v1/explain/fare", response_model=ExplainFareResponse)
async def explain_fare(payload: ExplainFareRequest):
    model = require_model()
    result = model.explain(
        trip_distance_miles=payload.trip_distance_miles,
        passenger_count=payload.passenger_count,
        pickup_datetime=payload.pickup_datetime,
    )
    return ExplainFareResponse(**result)


@app.post("/v1/anomalies/score", response_model=AnomalyScoreResponse)
async def score_anomalies(payload: AnomalyScoreRequest):
    model = require_model()
    trips = [trip.model_dump() for trip in payload.trips]
    return AnomalyScoreResponse(**model.score_anomalies(trips))
