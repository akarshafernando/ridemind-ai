import { z } from 'zod';
import {
  DateRangeSchema,
  FareFilterSchema,
  PaginationSchema,
  TraceIdSchema,
} from './common';

export const GetTripSummaryInputSchema = DateRangeSchema.and(FareFilterSchema).and(
  z.object({
    traceId: TraceIdSchema,
    passengerCount: z.number().int().min(1).max(8).optional(),
  }),
);

export const TripSummaryMetricsSchema = z.object({
  tripCount: z.number().int().min(0),
  avgFareUsd: z.number().nullable(),
  avgDistanceMiles: z.number().nullable(),
  avgDurationMinutes: z.number().nullable(),
});

export const GetTripSummaryOutputSchema = TripSummaryMetricsSchema.extend({
  dataset: z.literal('synthetic_25k.csv'),
  units: z.object({
    fare: z.literal('USD'),
    distance: z.literal('miles'),
    duration: z.literal('minutes'),
  }),
});

export const CompareTimePeriodsInputSchema = z.object({
  traceId: TraceIdSchema,
  periodA: DateRangeSchema,
  periodB: DateRangeSchema,
});

export const CompareTimePeriodsOutputSchema = z.object({
  dataset: z.literal('synthetic_25k.csv'),
  units: z.object({
    fare: z.literal('USD'),
    distance: z.literal('miles'),
    duration: z.literal('minutes'),
  }),
  periodA: TripSummaryMetricsSchema,
  periodB: TripSummaryMetricsSchema,
  deltas: z.object({
    tripCountDelta: z.number().int(),
    avgFareDelta: z.number().nullable(),
    avgDistanceDelta: z.number().nullable(),
    avgDurationDelta: z.number().nullable(),
  }),
});

export const GetFareDistributionInputSchema = DateRangeSchema.and(
  z.object({
    traceId: TraceIdSchema,
    passengerCount: z.number().int().min(1).max(8).optional(),
  }),
);

export const GetFareDistributionOutputSchema = z.object({
  dataset: z.literal('synthetic_25k.csv'),
  unit: z.literal('USD'),
  tripCount: z.number().int().min(0),
  minFareUsd: z.number().nullable(),
  maxFareUsd: z.number().nullable(),
  avgFareUsd: z.number().nullable(),
  quantiles: z.object({
    p10: z.number().nullable(),
    p50: z.number().nullable(),
    p90: z.number().nullable(),
    p99: z.number().nullable(),
  }),
});

export const GetTopPickupAreasInputSchema = DateRangeSchema.and(
  z.object({
    traceId: TraceIdSchema,
    gridPrecision: z
      .union([z.literal(0.005), z.literal(0.01), z.literal(0.02)])
      .default(0.01),
    limit: z.number().int().min(1).max(100).default(10),
    sortBy: z.enum(['trip_count', 'avg_fare']).default('trip_count'),
  }),
);

export const GetTopPickupAreasOutputSchema = z.object({
  dataset: z.literal('synthetic_25k.csv'),
  unit: z.literal('USD'),
  gridPrecisionDegrees: z.union([z.literal(0.005), z.literal(0.01), z.literal(0.02)]),
  areas: z.array(
    z.object({
      centerLat: z.number(),
      centerLon: z.number(),
      tripCount: z.number().int().min(0),
      avgFareUsd: z.number(),
    }),
  ),
});

export const GetTripCohortInputSchema = DateRangeSchema.and(FareFilterSchema)
  .and(PaginationSchema)
  .and(z.object({ traceId: TraceIdSchema }));

export const GetTripCohortOutputSchema = z.object({
  dataset: z.literal('synthetic_25k.csv'),
  units: z.object({
    fare: z.literal('USD'),
    distance: z.literal('miles'),
  }),
  totalCount: z.number().int().min(0),
  hasMore: z.boolean(),
  trips: z.array(
    z.object({
      id: z.string(),
      pickupDatetime: z.string(),
      dropoffDatetime: z.string(),
      passengerCount: z.number().int(),
      tripDistanceMiles: z.number(),
      fareAmountUsd: z.number(),
    }),
  ),
});

export type GetTripSummaryInput = z.infer<typeof GetTripSummaryInputSchema>;
export type GetTripSummaryOutput = z.infer<typeof GetTripSummaryOutputSchema>;
export type CompareTimePeriodsInput = z.infer<typeof CompareTimePeriodsInputSchema>;
export type CompareTimePeriodsOutput = z.infer<typeof CompareTimePeriodsOutputSchema>;
export type GetFareDistributionInput = z.infer<typeof GetFareDistributionInputSchema>;
export type GetFareDistributionOutput = z.infer<typeof GetFareDistributionOutputSchema>;
export type GetTopPickupAreasInput = z.infer<typeof GetTopPickupAreasInputSchema>;
export type GetTopPickupAreasOutput = z.infer<typeof GetTopPickupAreasOutputSchema>;
export type GetTripCohortInput = z.infer<typeof GetTripCohortInputSchema>;
export type GetTripCohortOutput = z.infer<typeof GetTripCohortOutputSchema>;
