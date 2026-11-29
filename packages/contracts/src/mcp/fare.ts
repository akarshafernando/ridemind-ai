import { z } from 'zod';
import {
  IsoUtcDatetimeSchema,
  LatitudeSchema,
  LongitudeSchema,
  TraceIdSchema,
} from './common';

export const EstimateFareInputSchema = z.object({
  traceId: TraceIdSchema,
  pickup_latitude: LatitudeSchema,
  pickup_longitude: LongitudeSchema,
  dropoff_latitude: LatitudeSchema,
  dropoff_longitude: LongitudeSchema,
  pickup_datetime: IsoUtcDatetimeSchema,
  passenger_count: z.number().int().min(1).max(8),
  trip_distance_miles: z.number().gt(0).max(500).optional(),
});

export const EstimateFareOutputSchema = z.object({
  model_version: z.string(),
  base_fare: z.number(),
  currency: z.literal('USD'),
  confidence_score: z.number(),
  is_stub: z.boolean(),
  model_type: z.string().optional(),
  dataset_version: z.string().optional(),
  calculated_features: z.object({
    trip_distance_miles: z.number(),
    is_peak_hour: z.boolean(),
    pickup_hour_local: z.number().int().optional(),
    pickup_day_of_week: z.number().int().optional(),
    passenger_count: z.number().int().optional(),
  }),
});

export const GetModelInfoInputSchema = z.object({
  traceId: TraceIdSchema,
});

export const GetModelInfoOutputSchema = z.object({
  model_name: z.string(),
  active_version: z.string(),
  model_type: z.string(),
  is_stub: z.boolean(),
  supported_regions: z.array(z.string()),
});

export const ExplainFareEstimateInputSchema = z.object({
  traceId: TraceIdSchema,
  pickup_datetime: IsoUtcDatetimeSchema,
  trip_distance_miles: z.number().gt(0).max(500),
  passenger_count: z.number().int().min(1).max(8),
  predicted_fare: z.number().min(0),
});

export const ExplainFareEstimateOutputSchema = z.object({
  model_version: z.string(),
  explanation_method: z.enum([
    'linear_coefficients',
    'feature_ablation',
    'stub_heuristic_factors',
  ]),
  is_stub: z.boolean(),
  currency: z.literal('USD'),
  predicted_fare: z.number(),
  factors: z.array(
    z.object({
      feature: z.string(),
      value: z.union([z.string(), z.number(), z.boolean()]),
      impact: z.enum(['positive', 'negative', 'neutral']),
      contribution_usd: z.number().optional(),
      description: z.string(),
    }),
  ),
  limitations: z.array(z.string()),
});

export const ScoreFareAnomalyInputSchema = z.object({
  traceId: TraceIdSchema,
  trips: z
    .array(
      z.object({
        trip_id: z.string().min(1).max(128).optional(),
        fare_amount: z.number().min(0),
        trip_distance_miles: z.number().gt(0).max(500),
        pickup_datetime: IsoUtcDatetimeSchema,
      }),
    )
    .min(1)
    .max(20),
});

export const AnomalyReasonCodeSchema = z.enum([
  'FARE_PER_MILE_LOW',
  'FARE_PER_MILE_HIGH',
  'BELOW_BASE_MINIMUM',
  'EXTREME_FARE',
]);

export const ScoreFareAnomalyOutputSchema = z.object({
  baseline_ref: z.string(),
  model_version: z.string().optional(),
  is_stub: z.boolean(),
  currency: z.literal('USD'),
  results: z.array(
    z.object({
      trip_id: z.string().nullable(),
      anomaly_score: z.number().min(0).max(1),
      is_anomalous: z.boolean(),
      reason_codes: z.array(AnomalyReasonCodeSchema),
      expected_fare: z.number().optional(),
      ratio: z.number().optional(),
    }),
  ),
});

export type EstimateFareInput = z.infer<typeof EstimateFareInputSchema>;
export type EstimateFareOutput = z.infer<typeof EstimateFareOutputSchema>;
export type GetModelInfoInput = z.infer<typeof GetModelInfoInputSchema>;
export type GetModelInfoOutput = z.infer<typeof GetModelInfoOutputSchema>;
export type ExplainFareEstimateInput = z.infer<typeof ExplainFareEstimateInputSchema>;
export type ExplainFareEstimateOutput = z.infer<typeof ExplainFareEstimateOutputSchema>;
export type ScoreFareAnomalyInput = z.infer<typeof ScoreFareAnomalyInputSchema>;
export type AnomalyReasonCode = z.infer<typeof AnomalyReasonCodeSchema>;
export type ScoreFareAnomalyOutput = z.infer<typeof ScoreFareAnomalyOutputSchema>;
