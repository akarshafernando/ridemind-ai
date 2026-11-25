from typing import List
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
    trip_distance_miles: float = Field(..., ge=0.0, description="Straight-line distance in miles")


class CalculatedFeatures(StrictBaseModel):
    trip_distance_miles: float
    is_peak_hour: bool


class FarePredictionResponse(StrictBaseModel):
    model_version: str = "v0.1.0-stub"
    base_fare: float = 18.50
    currency: str = "USD"
    confidence_score: float = 0.85
    is_stub: bool = True
    calculated_features: CalculatedFeatures


class ModelInfoResponse(StrictBaseModel):
    model_name: str = "fare_prediction_stub"
    active_version: str = "v0.1.0-stub"
    model_type: str = "heuristic_baseline"
    is_stub: bool = True
    supported_regions: List[str] = ["Manhattan, NY"]


class HealthResponse(StrictBaseModel):
    status: str = "healthy"
