import { Pool } from 'pg';
import {
  CompareTimePeriodsInput,
  CompareTimePeriodsOutput,
  GetFareDistributionInput,
  GetFareDistributionOutput,
  GetTopPickupAreasInput,
  GetTopPickupAreasOutput,
  GetTripCohortInput,
  GetTripCohortOutput,
  GetTripSummaryInput,
  GetTripSummaryOutput,
  McpToolError,
} from '@ridemind/contracts';

export class McpDbError extends Error {
  constructor(public readonly toolError: McpToolError) {
    super(toolError.message);
    this.name = 'McpDbError';
  }
}

interface PgErrorLike {
  code?: string;
  message?: string;
}

export function mapPgError(err: unknown): McpDbError {
  if (err instanceof McpDbError) {
    return err;
  }

  const pgErr = err as PgErrorLike;
  const code = pgErr?.code;
  const message = pgErr?.message ?? (err instanceof Error ? err.message : String(err));

  // SQLSTATE 57014: statement_timeout / query_canceled
  if (code === '57014') {
    return new McpDbError({
      code: 'DB_ERROR',
      retryable: true,
      statusCode: 504,
      message: `Database query timed out: ${message}`,
    });
  }

  // Connection errors (08*, ECONNREFUSED, etc.)
  if (
    (code && code.startsWith('08')) ||
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT' ||
    message.includes('Connection terminated') ||
    message.includes('timeout')
  ) {
    return new McpDbError({
      code: 'DB_ERROR',
      retryable: true,
      statusCode: 503,
      message: `Database connection error: ${message}`,
    });
  }

  // Permanent SQLSTATEs: 22* data exception, 42* syntax/undefined table, XX000 internal error
  const isPermanent =
    code &&
    (code.startsWith('22') || code.startsWith('42') || code === 'XX000');

  return new McpDbError({
    code: 'DB_ERROR',
    retryable: !isPermanent,
    statusCode: 500,
    message: `Database error: ${message}`,
  });
}

const GET_TRIP_SUMMARY_SQL = `
SELECT
  COUNT(*)::int AS "tripCount",
  AVG(fare_amount)::float AS "avgFareUsd",
  AVG(trip_distance)::float AS "avgDistanceMiles",
  AVG(EXTRACT(EPOCH FROM (dropoff_datetime - pickup_datetime)) / 60.0)::float AS "avgDurationMinutes"
FROM trips
WHERE pickup_datetime >= ($1::timestamptz AT TIME ZONE 'America/New_York')
  AND pickup_datetime < ($2::timestamptz AT TIME ZONE 'America/New_York')
  AND ($3::numeric IS NULL OR fare_amount >= $3)
  AND ($4::numeric IS NULL OR fare_amount <= $4)
  AND ($5::int IS NULL OR passenger_count = $5);
`;

const GET_FARE_DISTRIBUTION_SQL = `
SELECT
  COUNT(*)::int AS "tripCount",
  MIN(fare_amount)::float AS "minFareUsd",
  MAX(fare_amount)::float AS "maxFareUsd",
  AVG(fare_amount)::float AS "avgFareUsd",
  PERCENTILE_CONT(ARRAY[0.1, 0.5, 0.9, 0.99]) WITHIN GROUP (ORDER BY fare_amount)::float[] AS "quantiles"
FROM trips
WHERE pickup_datetime >= ($1::timestamptz AT TIME ZONE 'America/New_York')
  AND pickup_datetime < ($2::timestamptz AT TIME ZONE 'America/New_York')
  AND ($3::int IS NULL OR passenger_count = $3);
`;

const GET_TOP_PICKUP_AREAS_BY_COUNT_SQL = `
SELECT
  ST_Y(ST_SnapToGrid(pickup_location::geometry, $3))::float AS "centerLat",
  ST_X(ST_SnapToGrid(pickup_location::geometry, $3))::float AS "centerLon",
  COUNT(*)::int AS "tripCount",
  AVG(fare_amount)::float AS "avgFareUsd"
FROM trips
WHERE pickup_datetime >= ($1::timestamptz AT TIME ZONE 'America/New_York')
  AND pickup_datetime < ($2::timestamptz AT TIME ZONE 'America/New_York')
GROUP BY ST_SnapToGrid(pickup_location::geometry, $3)
ORDER BY "tripCount" DESC, "centerLat" ASC, "centerLon" ASC
LIMIT $4;
`;

const GET_TOP_PICKUP_AREAS_BY_FARE_SQL = `
SELECT
  ST_Y(ST_SnapToGrid(pickup_location::geometry, $3))::float AS "centerLat",
  ST_X(ST_SnapToGrid(pickup_location::geometry, $3))::float AS "centerLon",
  COUNT(*)::int AS "tripCount",
  AVG(fare_amount)::float AS "avgFareUsd"
FROM trips
WHERE pickup_datetime >= ($1::timestamptz AT TIME ZONE 'America/New_York')
  AND pickup_datetime < ($2::timestamptz AT TIME ZONE 'America/New_York')
GROUP BY ST_SnapToGrid(pickup_location::geometry, $3)
ORDER BY "avgFareUsd" DESC, "tripCount" DESC
LIMIT $4;
`;

const GET_TRIP_COHORT_SQL = `
SELECT
  id,
  pickup_datetime AS "pickupDatetime",
  dropoff_datetime AS "dropoffDatetime",
  passenger_count::int AS "passengerCount",
  trip_distance::float AS "tripDistanceMiles",
  fare_amount::float AS "fareAmountUsd",
  COUNT(*) OVER()::int AS "totalCount"
FROM trips
WHERE pickup_datetime >= ($1::timestamptz AT TIME ZONE 'America/New_York')
  AND pickup_datetime < ($2::timestamptz AT TIME ZONE 'America/New_York')
  AND ($3::numeric IS NULL OR fare_amount >= $3)
  AND ($4::numeric IS NULL OR fare_amount <= $4)
ORDER BY pickup_datetime DESC, id ASC
LIMIT $5 OFFSET $6;
`;

export class AnalyticsService {
  constructor(private readonly pool: Pool) {}

  async getTripSummary(input: GetTripSummaryInput): Promise<GetTripSummaryOutput> {
    try {
      const res = await this.pool.query<{
        tripCount: number;
        avgFareUsd: number | null;
        avgDistanceMiles: number | null;
        avgDurationMinutes: number | null;
      }>(GET_TRIP_SUMMARY_SQL, [
        input.startDate,
        input.endDate,
        input.minFare ?? null,
        input.maxFare ?? null,
        input.passengerCount ?? null,
      ]);

      const row = res.rows[0];
      const tripCount = row ? Number(row.tripCount) : 0;

      return {
        dataset: 'synthetic_25k.csv',
        units: { fare: 'USD', distance: 'miles', duration: 'minutes' },
        tripCount,
        avgFareUsd: tripCount > 0 && row?.avgFareUsd !== null && row?.avgFareUsd !== undefined ? Number(row.avgFareUsd) : null,
        avgDistanceMiles: tripCount > 0 && row?.avgDistanceMiles !== null && row?.avgDistanceMiles !== undefined ? Number(row.avgDistanceMiles) : null,
        avgDurationMinutes: tripCount > 0 && row?.avgDurationMinutes !== null && row?.avgDurationMinutes !== undefined ? Number(row.avgDurationMinutes) : null,
      };
    } catch (err) {
      throw mapPgError(err);
    }
  }

  async compareTimePeriods(input: CompareTimePeriodsInput): Promise<CompareTimePeriodsOutput> {
    try {
      // Execute periodA and periodB concurrently via Promise.all
      const [periodA, periodB] = await Promise.all([
        this.getTripSummary({
          traceId: input.traceId,
          startDate: input.periodA.startDate,
          endDate: input.periodA.endDate,
        }),
        this.getTripSummary({
          traceId: input.traceId,
          startDate: input.periodB.startDate,
          endDate: input.periodB.endDate,
        }),
      ]);

      const tripCountDelta = periodB.tripCount - periodA.tripCount;
      const bothHaveTrips = periodA.tripCount > 0 && periodB.tripCount > 0;

      const avgFareDelta =
        bothHaveTrips && periodA.avgFareUsd !== null && periodB.avgFareUsd !== null
          ? periodB.avgFareUsd - periodA.avgFareUsd
          : null;

      const avgDistanceDelta =
        bothHaveTrips && periodA.avgDistanceMiles !== null && periodB.avgDistanceMiles !== null
          ? periodB.avgDistanceMiles - periodA.avgDistanceMiles
          : null;

      const avgDurationDelta =
        bothHaveTrips && periodA.avgDurationMinutes !== null && periodB.avgDurationMinutes !== null
          ? periodB.avgDurationMinutes - periodA.avgDurationMinutes
          : null;

      return {
        dataset: 'synthetic_25k.csv',
        units: { fare: 'USD', distance: 'miles', duration: 'minutes' },
        periodA: {
          tripCount: periodA.tripCount,
          avgFareUsd: periodA.avgFareUsd,
          avgDistanceMiles: periodA.avgDistanceMiles,
          avgDurationMinutes: periodA.avgDurationMinutes,
        },
        periodB: {
          tripCount: periodB.tripCount,
          avgFareUsd: periodB.avgFareUsd,
          avgDistanceMiles: periodB.avgDistanceMiles,
          avgDurationMinutes: periodB.avgDurationMinutes,
        },
        deltas: {
          tripCountDelta,
          avgFareDelta,
          avgDistanceDelta,
          avgDurationDelta,
        },
      };
    } catch (err) {
      throw mapPgError(err);
    }
  }

  async getFareDistribution(input: GetFareDistributionInput): Promise<GetFareDistributionOutput> {
    try {
      const res = await this.pool.query<{
        tripCount: number;
        minFareUsd: number | null;
        maxFareUsd: number | null;
        avgFareUsd: number | null;
        quantiles: number[] | null;
      }>(GET_FARE_DISTRIBUTION_SQL, [
        input.startDate,
        input.endDate,
        input.passengerCount ?? null,
      ]);

      const row = res.rows[0];
      const tripCount = row ? Number(row.tripCount) : 0;
      const q = row?.quantiles;

      return {
        dataset: 'synthetic_25k.csv',
        unit: 'USD',
        tripCount,
        minFareUsd: tripCount > 0 && row?.minFareUsd !== null && row?.minFareUsd !== undefined ? Number(row.minFareUsd) : null,
        maxFareUsd: tripCount > 0 && row?.maxFareUsd !== null && row?.maxFareUsd !== undefined ? Number(row.maxFareUsd) : null,
        avgFareUsd: tripCount > 0 && row?.avgFareUsd !== null && row?.avgFareUsd !== undefined ? Number(row.avgFareUsd) : null,
        quantiles: {
          p10: tripCount > 0 && Array.isArray(q) && q[0] !== undefined && q[0] !== null ? Number(q[0]) : null,
          p50: tripCount > 0 && Array.isArray(q) && q[1] !== undefined && q[1] !== null ? Number(q[1]) : null,
          p90: tripCount > 0 && Array.isArray(q) && q[2] !== undefined && q[2] !== null ? Number(q[2]) : null,
          p99: tripCount > 0 && Array.isArray(q) && q[3] !== undefined && q[3] !== null ? Number(q[3]) : null,
        },
      };
    } catch (err) {
      throw mapPgError(err);
    }
  }

  async getTopPickupAreas(input: GetTopPickupAreasInput): Promise<GetTopPickupAreasOutput> {
    try {
      const sql =
        input.sortBy === 'avg_fare'
          ? GET_TOP_PICKUP_AREAS_BY_FARE_SQL
          : GET_TOP_PICKUP_AREAS_BY_COUNT_SQL;

      const res = await this.pool.query<{
        centerLat: number;
        centerLon: number;
        tripCount: number;
        avgFareUsd: number;
      }>(sql, [
        input.startDate,
        input.endDate,
        input.gridPrecision,
        input.limit,
      ]);

      const areas = res.rows.map((r) => ({
        centerLat: Number(r.centerLat),
        centerLon: Number(r.centerLon),
        tripCount: Number(r.tripCount),
        avgFareUsd: Number(r.avgFareUsd),
      }));

      return {
        dataset: 'synthetic_25k.csv',
        unit: 'USD',
        gridPrecisionDegrees: input.gridPrecision,
        areas,
      };
    } catch (err) {
      throw mapPgError(err);
    }
  }

  async getTripCohort(input: GetTripCohortInput): Promise<GetTripCohortOutput> {
    try {
      const res = await this.pool.query<{
        id: string;
        pickupDatetime: Date | string;
        dropoffDatetime: Date | string;
        passengerCount: number;
        tripDistanceMiles: number;
        fareAmountUsd: number;
        totalCount: number;
      }>(GET_TRIP_COHORT_SQL, [
        input.startDate,
        input.endDate,
        input.minFare ?? null,
        input.maxFare ?? null,
        input.limit,
        input.offset,
      ]);

      const totalCount = res.rows.length > 0 ? Number(res.rows[0].totalCount) : 0;
      const trips = res.rows.map((r) => ({
        id: String(r.id),
        pickupDatetime:
          r.pickupDatetime instanceof Date
            ? r.pickupDatetime.toISOString()
            : String(r.pickupDatetime),
        dropoffDatetime:
          r.dropoffDatetime instanceof Date
            ? r.dropoffDatetime.toISOString()
            : String(r.dropoffDatetime),
        passengerCount: Number(r.passengerCount),
        tripDistanceMiles: Number(r.tripDistanceMiles),
        fareAmountUsd: Number(r.fareAmountUsd),
      }));

      const hasMore = input.offset + trips.length < totalCount;

      return {
        dataset: 'synthetic_25k.csv',
        units: { fare: 'USD', distance: 'miles' },
        totalCount,
        hasMore,
        trips,
      };
    } catch (err) {
      throw mapPgError(err);
    }
  }
}
