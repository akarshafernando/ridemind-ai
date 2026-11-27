import { Pool } from 'pg';
import {
  CalculateTripDistanceInput,
  CalculateTripDistanceOutput,
  CompareAreaActivityInput,
  CompareAreaActivityOutput,
  GetPickupHotspotsInput,
  GetPickupHotspotsOutput,
  GetTripsNearPointInput,
  GetTripsNearPointOutput,
  haversineDistanceMiles,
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
    statusCode: isPermanent ? 400 : 500,
    message: `Database error: ${message}`,
  });
}

export class MobilityService {
  constructor(private readonly pool: Pool) {}

  /**
   * 1. get_trips_near_point
   * geography(Point, 4326), ST_DWithin/ST_Distance in metres.
   * Scans all-time trips (no date filter).
   * When includeTrips=true, runs aggregate + paginated query concurrently via Promise.all.
   */
  async getTripsNearPoint(input: GetTripsNearPointInput): Promise<GetTripsNearPointOutput> {
    try {
      if (!input.includeTrips) {
        const sql = `
          SELECT
            COUNT(*)::int AS "tripCount",
            AVG(fare_amount)::float AS "averageFare"
          FROM trips
          WHERE ST_DWithin(
            pickup_location,
            ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
            $3
          );
        `;
        const res = await this.pool.query(sql, [input.longitude, input.latitude, input.radiusMeters]);
        const row = res.rows[0];
        const tripCount = Number(row?.tripCount ?? 0);
        const averageFare = tripCount === 0 || row?.averageFare == null ? null : Number(row.averageFare);

        return {
          dataset: 'synthetic_25k.csv',
          unit: 'USD',
          searchRadiusMeters: input.radiusMeters,
          tripCount,
          averageFare,
        };
      }

      // includeTrips === true: run aggregate and paginated query concurrently
      const aggregateSql = `
        SELECT
          COUNT(*)::int AS "tripCount",
          AVG(fare_amount)::float AS "averageFare"
        FROM trips
        WHERE ST_DWithin(
          pickup_location,
          ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
          $3
        );
      `;

      const paginatedSql = `
        SELECT
          id,
          pickup_datetime AS "pickupDatetime",
          passenger_count::int AS "passengerCount",
          trip_distance::float AS "tripDistanceMiles",
          fare_amount::float AS "fareAmountUsd",
          ST_Distance(pickup_location, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography)::float AS "distanceMeters"
        FROM trips
        WHERE ST_DWithin(
          pickup_location,
          ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
          $3
        )
        ORDER BY "distanceMeters" ASC, id ASC
        LIMIT $4 OFFSET $5;
      `;

      const [aggRes, tripsRes] = await Promise.all([
        this.pool.query(aggregateSql, [input.longitude, input.latitude, input.radiusMeters]),
        this.pool.query(paginatedSql, [
          input.longitude,
          input.latitude,
          input.radiusMeters,
          input.limit,
          input.offset,
        ]),
      ]);

      const aggRow = aggRes.rows[0];
      const tripCount = Number(aggRow?.tripCount ?? 0);
      const averageFare = tripCount === 0 || aggRow?.averageFare == null ? null : Number(aggRow.averageFare);

      const trips = tripsRes.rows.map((row) => ({
        id: String(row.id),
        pickupDatetime:
          row.pickupDatetime instanceof Date
            ? row.pickupDatetime.toISOString()
            : String(row.pickupDatetime),
        passengerCount: Number(row.passengerCount),
        tripDistanceMiles: Number(row.tripDistanceMiles),
        fareAmountUsd: Number(row.fareAmountUsd),
        distanceMeters: Number(row.distanceMeters),
      }));

      return {
        dataset: 'synthetic_25k.csv',
        unit: 'USD',
        searchRadiusMeters: input.radiusMeters,
        tripCount,
        averageFare,
        trips,
      };
    } catch (err) {
      throw mapPgError(err);
    }
  }

  /**
   * 2. get_pickup_hotspots
   * geometry(Point, 4326) in degrees, bypasses trips_pickup_location_idx.
   * ST_SnapToGrid with America/New_York timestamptz mapping.
   */
  async getPickupHotspots(input: GetPickupHotspotsInput): Promise<GetPickupHotspotsOutput> {
    try {
      const sql = `
        SELECT
          ST_Y(ST_SnapToGrid(pickup_location::geometry, $3))::float AS "centerLat",
          ST_X(ST_SnapToGrid(pickup_location::geometry, $3))::float AS "centerLon",
          COUNT(*)::int AS "tripCount",
          AVG(fare_amount)::float AS "avgFareUsd"
        FROM trips
        WHERE pickup_datetime >= ($1::timestamptz AT TIME ZONE 'America/New_York')
          AND pickup_datetime < ($2::timestamptz AT TIME ZONE 'America/New_York')
        GROUP BY ST_SnapToGrid(pickup_location::geometry, $3)
        HAVING COUNT(*) >= $4
        ORDER BY "tripCount" DESC, "centerLat" ASC, "centerLon" ASC
        LIMIT $5;
      `;

      const res = await this.pool.query(sql, [
        input.startDate,
        input.endDate,
        input.cellSizeDegrees,
        input.minTrips,
        input.limit,
      ]);

      const hotspots = res.rows.map((row) => ({
        centerLat: Number(row.centerLat),
        centerLon: Number(row.centerLon),
        tripCount: Number(row.tripCount),
        avgFareUsd: Number(row.avgFareUsd),
      }));

      return {
        dataset: 'synthetic_25k.csv',
        unit: 'USD',
        cellSizeDegrees: input.cellSizeDegrees,
        hotspots,
      };
    } catch (err) {
      throw mapPgError(err);
    }
  }

  /**
   * 3. compare_area_activity
   * Both areas queried concurrently via Promise.all.
   */
  async compareAreaActivity(input: CompareAreaActivityInput): Promise<CompareAreaActivityOutput> {
    try {
      const sql = `
        SELECT
          COUNT(*)::int AS "tripCount",
          AVG(fare_amount)::float AS "averageFare",
          AVG(trip_distance)::float AS "avgDistanceMiles"
        FROM trips
        WHERE ST_DWithin(
          pickup_location,
          ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
          $3
        );
      `;

      const [resA, resB] = await Promise.all([
        this.pool.query(sql, [input.areaA.longitude, input.areaA.latitude, input.areaA.radiusMeters]),
        this.pool.query(sql, [input.areaB.longitude, input.areaB.latitude, input.areaB.radiusMeters]),
      ]);

      const rowA = resA.rows[0];
      const countA = Number(rowA?.tripCount ?? 0);
      const avgFareA = countA === 0 || rowA?.averageFare == null ? null : Number(rowA.averageFare);
      const avgDistA = countA === 0 || rowA?.avgDistanceMiles == null ? null : Number(rowA.avgDistanceMiles);

      const rowB = resB.rows[0];
      const countB = Number(rowB?.tripCount ?? 0);
      const avgFareB = countB === 0 || rowB?.averageFare == null ? null : Number(rowB.averageFare);
      const avgDistB = countB === 0 || rowB?.avgDistanceMiles == null ? null : Number(rowB.avgDistanceMiles);

      const statsA = {
        tripCount: countA,
        averageFare: avgFareA,
        avgDistanceMiles: avgDistA,
        radiusMeters: input.areaA.radiusMeters,
      };

      const statsB = {
        tripCount: countB,
        averageFare: avgFareB,
        avgDistanceMiles: avgDistB,
        radiusMeters: input.areaB.radiusMeters,
      };

      const tripCountDelta = countA - countB;
      const averageFareDelta =
        avgFareA !== null && avgFareB !== null ? avgFareA - avgFareB : null;
      const avgDistanceMilesDelta =
        avgDistA !== null && avgDistB !== null ? avgDistA - avgDistB : null;

      return {
        dataset: 'synthetic_25k.csv',
        units: { fare: 'USD', distance: 'miles', radius: 'meters' },
        areaA: statsA,
        areaB: statsB,
        deltas: {
          tripCountDelta,
          averageFareDelta,
          avgDistanceMilesDelta,
        },
      };
    } catch (err) {
      throw mapPgError(err);
    }
  }

  /**
   * 4. calculate_trip_distance
   * Pure geodesic Haversine calculation, no DB call.
   */
  calculateTripDistance(input: CalculateTripDistanceInput): CalculateTripDistanceOutput {
    const distanceMiles = haversineDistanceMiles(
      input.pickup_latitude,
      input.pickup_longitude,
      input.dropoff_latitude,
      input.dropoff_longitude,
    );
    // 1 mile = 1609.344 meters
    const distanceMeters = distanceMiles * 1609.344;

    return {
      distanceMiles,
      distanceMeters,
      distanceType: 'straight_line_haversine',
      note: 'Straight-line geodesic distance; not road-network distance.',
    };
  }
}
