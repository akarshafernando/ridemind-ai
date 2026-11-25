export interface InvestigationJobPayload {
  investigationId: string;
  pickup_longitude: number;
  pickup_latitude: number;
  dropoff_longitude: number;
  dropoff_latitude: number;
  pickup_datetime: string;
  passenger_count: number;
}

export interface DecisionSupportTrace {
  traceId: string;
  status: 'COMPLETED';
  is_stub: boolean;
  hypothesis: {
    claim: string;
    is_stub: boolean;
  };
  spatialContext: {
    historicalTripsWithin500m: number;
    historicalAverageFareWithin500m: number | null;
    searchRadiusMeters: number;
    is_stub: boolean;
  };
  modelInference: {
    modelVersion: string;
    baseFare: number;
    confidenceScore: number;
    is_stub: boolean;
  };
  timestamps: {
    enqueuedAt: string;
    completedAt: string;
    durationMs: number;
  };
}
