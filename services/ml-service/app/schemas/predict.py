"""Typed HTTP contract for the versioned fare ML service."""

from typing import Any, List, Optional, Union
from datetime import datetime
from pydantic import BaseModel, ConfigDict, Field


class StrictBaseModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class FarePredictionRequest(StrictBaseModel):
    pickup_latitude: float = Field(..., ge=-90.0, le=90.0, description="Pickup latitude")
    pickup_longitude: float = Field(..., ge=-180.0, le=180.0, description="Pickup longitude")
    dropoff_latitude: float = Field(..., ge=-90.0, le=90.0, description="Dropoff latitude")
    dropoff_longitude: float = Field(..., ge=-180.0, le=180.0, description="Dropoff longitude")
    pickup_datetime: datetime = Field(..., description="Pickup timestamp ISO 8601")
    passenger_count: int = Field(..., ge=1, description="Number of passengers")
    trip_distance_miles: float = Field(..., ge=0.0, description="Route distance in miles (haversine fallback if unknown)")


class CalculatedFeatures(StrictBaseModel):
    trip_distance_miles: float
    is_peak_hour: bool
    pickup_hour_local: int
    pickup_day_of_week: int
    passenger_count: int


class FarePredictionResponse(StrictBaseModel):
    model_version: str
    base_fare: float
    currency: str = "USD"
    confidence_score: float
    is_stub: bool = False
    model_type: str
    dataset_version: str
    calculated_features: CalculatedFeatures


class ModelInfoResponse(StrictBaseModel):
    model_name: str
    active_version: str
    model_type: str
    is_stub: bool = False
    supported_regions: List[str]
    dataset_version: str
    dataset_sha256: str
    metrics: dict[str, dict[str, float]]
    features: List[str]
    confidence_score: float
    known_skew: List[str]


class HealthResponse(StrictBaseModel):
    status: str
    model_version: Optional[str] = None
    model_ready: bool = False


class ReadyResponse(StrictBaseModel):
    status: str
    model_version: Optional[str] = None
    ready: bool


class ActiveModelResponse(StrictBaseModel):
    version: str
    model_name: str
    model_type: str
    is_stub: bool = False
    loaded_at: str
    metrics: dict[str, dict[str, float]]
    features: List[str]


class ExplainFareRequest(StrictBaseModel):
    pickup_datetime: datetime
    trip_distance_miles: float = Field(..., gt=0, le=500)
    passenger_count: int = Field(..., ge=1)
    predicted_fare: float = Field(..., ge=0, description="Reference estimate from estimate_fare")


class ExplainFactor(StrictBaseModel):
    feature: str
    value: Union[str, float, bool]
    impact: str = Field(..., pattern="^(positive|negative|neutral)$")
    contribution_usd: float
    description: str


class ExplainFareResponse(StrictBaseModel):
    model_version: str
    explanation_method: str
    is_stub: bool = False
    currency: str = "USD"
    predicted_fare: float
    factors: List[ExplainFactor]
    limitations: List[str]


class AnomalyTrip(StrictBaseModel):
    trip_id: Optional[str] = None
    fare_amount: float = Field(..., ge=0)
    trip_distance_miles: float = Field(..., gt=0, le=500)
    pickup_datetime: datetime


class AnomalyScoreRequest(StrictBaseModel):
    trips: List[AnomalyTrip] = Field(..., min_length=1, max_length=20)


class AnomalyResult(StrictBaseModel):
    trip_id: Optional[str] = None
    anomaly_score: float = Field(..., ge=0, le=1)
    is_anomalous: bool
    reason_codes: List[str]
    expected_fare: float
    ratio: float


class AnomalyScoreResponse(StrictBaseModel):
    baseline_ref: str
    model_version: str
    is_stub: bool = False
    currency: str = "USD"
    results: List[AnomalyResult]


class ErrorResponse(StrictBaseModel):
    error: str
    message: str
    detail: Optional[Any] = None
