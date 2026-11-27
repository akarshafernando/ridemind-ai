import { z } from 'zod';
import {
  DateRangeSchema,
  LatitudeSchema,
  LongitudeSchema,
  PaginationSchema,
  TraceIdSchema,
} from './common';

export const GetTripsNearPointInputSchema = PaginationSchema.and(
  z.object({
    traceId: TraceIdSchema,
    longitude: LongitudeSchema,
    latitude: LatitudeSchema,
    radiusMeters: z.number().min(50).max(5000).default(500),
    includeTrips: z.boolean().default(false),
  }),
);

export const GetTripsNearPointOutputSchema = z.object({
  dataset: z.literal('synthetic_25k.csv'),
  unit: z.literal('USD'),
  searchRadiusMeters: z.number(),
  tripCount: z.number().int().min(0),
  averageFare: z.number().nullable(),
  trips: z
    .array(
      z.object({
        id: z.string(),
        pickupDatetime: z.string(),
        passengerCount: z.number().int(),
        tripDistanceMiles: z.number(),
        fareAmountUsd: z.number(),
        distanceMeters: z.number(),
      }),
    )
    .optional(),
});

export const GetPickupHotspotsInputSchema = DateRangeSchema.and(
  z.object({
    traceId: TraceIdSchema,
    cellSizeDegrees: z.number().min(0.002).max(0.05).default(0.005),
    minTrips: z.number().int().min(1).default(5),
    limit: z.number().int().min(1).max(100).default(20),
  }),
);

export const GetPickupHotspotsOutputSchema = z.object({
  dataset: z.literal('synthetic_25k.csv'),
  unit: z.literal('USD'),
  cellSizeDegrees: z.number(),
  hotspots: z.array(
    z.object({
      centerLat: z.number(),
      centerLon: z.number(),
      tripCount: z.number().int().min(0),
      avgFareUsd: z.number(),
    }),
  ),
});

export const AreaCircleSchema = z.object({
  longitude: LongitudeSchema,
  latitude: LatitudeSchema,
  radiusMeters: z.number().min(50).max(5000).default(500),
});

export const CompareAreaActivityInputSchema = z.object({
  traceId: TraceIdSchema,
  areaA: AreaCircleSchema,
  areaB: AreaCircleSchema,
});

export const AreaActivityStatsSchema = z.object({
  tripCount: z.number().int().min(0),
  averageFare: z.number().nullable(),
  avgDistanceMiles: z.number().nullable(),
  radiusMeters: z.number(),
});

export const CompareAreaActivityOutputSchema = z.object({
  dataset: z.literal('synthetic_25k.csv'),
  units: z.object({
    fare: z.literal('USD'),
    distance: z.literal('miles'),
    radius: z.literal('meters'),
  }),
  areaA: AreaActivityStatsSchema,
  areaB: AreaActivityStatsSchema,
  deltas: z.object({
    tripCountDelta: z.number().int(),
    averageFareDelta: z.number().nullable(),
    avgDistanceMilesDelta: z.number().nullable(),
  }),
});

export const CalculateTripDistanceInputSchema = z.object({
  traceId: TraceIdSchema,
  pickup_latitude: LatitudeSchema,
  pickup_longitude: LongitudeSchema,
  dropoff_latitude: LatitudeSchema,
  dropoff_longitude: LongitudeSchema,
});

export const CalculateTripDistanceOutputSchema = z.object({
  distanceMiles: z.number(),
  distanceMeters: z.number(),
  distanceType: z.literal('straight_line_haversine'),
  note: z.literal('Straight-line geodesic distance; not road-network distance.'),
});

export type GetTripsNearPointInput = z.infer<typeof GetTripsNearPointInputSchema>;
export type GetTripsNearPointOutput = z.infer<typeof GetTripsNearPointOutputSchema>;
export type GetPickupHotspotsInput = z.infer<typeof GetPickupHotspotsInputSchema>;
export type GetPickupHotspotsOutput = z.infer<typeof GetPickupHotspotsOutputSchema>;
export type AreaCircle = z.infer<typeof AreaCircleSchema>;
export type AreaActivityStats = z.infer<typeof AreaActivityStatsSchema>;
export type CompareAreaActivityInput = z.infer<typeof CompareAreaActivityInputSchema>;
export type CompareAreaActivityOutput = z.infer<typeof CompareAreaActivityOutputSchema>;
export type CalculateTripDistanceInput = z.infer<typeof CalculateTripDistanceInputSchema>;
export type CalculateTripDistanceOutput = z.infer<typeof CalculateTripDistanceOutputSchema>;
