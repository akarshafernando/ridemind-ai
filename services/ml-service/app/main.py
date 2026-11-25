import asyncio
import os
from fastapi import FastAPI, HTTPException, status
from app.schemas.predict import (
    FarePredictionRequest,
    FarePredictionResponse,
    CalculatedFeatures,
    ModelInfoResponse,
    HealthResponse,
)

app = FastAPI(
    title="RideMind ML Service",
    description="Deterministic ML prediction stub and baseline model service for RideMind AI",
    version="0.1.0",
)


@app.get("/health", response_model=HealthResponse)
async def health():
    return HealthResponse(status="healthy")


@app.get("/models/info", response_model=ModelInfoResponse)
async def model_info():
    return ModelInfoResponse(
        model_name="fare_prediction_stub",
        active_version="v0.1.0-stub",
        model_type="heuristic_baseline",
        is_stub=True,
        supported_regions=["Manhattan, NY"],
    )


@app.post("/predict/fare", response_model=FarePredictionResponse)
async def predict_fare(payload: FarePredictionRequest):
    # Failure toggle evaluation
    enable_toggles = os.getenv("ENABLE_TEST_TOGGLES", "").lower() == "true"
    simulate_failure = os.getenv("SIMULATE_FAILURE", "")

    if enable_toggles and simulate_failure:
        if simulate_failure == "timeout":
            await asyncio.sleep(5)
        elif simulate_failure == "500":
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Simulated ML Service internal error",
            )

    # Heuristic feature calculation
    # NYC peak hours: 16:00 - 20:00 (4pm - 8pm) weekdays
    is_peak = (
        payload.pickup_datetime.weekday() < 5
        and 16 <= payload.pickup_datetime.hour < 20
    )

    return FarePredictionResponse(
        model_version="v0.1.0-stub",
        base_fare=18.50,
        currency="USD",
        confidence_score=0.85,
        is_stub=True,
        calculated_features=CalculatedFeatures(
            trip_distance_miles=payload.trip_distance_miles,
            is_peak_hour=is_peak,
        ),
    )
