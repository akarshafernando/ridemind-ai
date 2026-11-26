import { createPgPool } from '@ridemind/database';

type Pool = ReturnType<typeof createPgPool>;

export interface SpatialContext {
  historicalTripsWithin500m: number;
  historicalAverageFareWithin500m: number | null;
  searchRadiusMeters: number;
}

/**
 * Executes the PostGIS ST_DWithin spatial query to retrieve historical
 * trip density and average fare within 500m of a pickup point.
 *
 * Uses `geography(Point, 4326)` so the 500-metre radius is in real metres.
 * Parameter order: $1 = longitude, $2 = latitude (matches ST_MakePoint convention).
 *
 * Returns NULL for the average when no trips exist within the radius
 * (an aggregate over zero rows is NULL, never 0).
 *
 * The pool is created with statement_timeout (default 3000ms, governed by
 * DB_STATEMENT_TIMEOUT_MS) so a runaway spatial query fails fast and surfaces
 * as a retryable error in the worker.
 */
export class SpatialService {
  private readonly pool: Pool;

  constructor(pool?: Pool) {
    this.pool = pool ?? createPgPool();
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async querySpatialContext(
    pickupLongitude: number,
    pickupLatitude: number,
  ): Promise<SpatialContext> {
    const sql = `
      SELECT
        COUNT(*)::int                    AS "historicalTripsWithin500m",
        AVG(fare_amount)::float          AS "historicalAverageFareWithin500m"
      FROM trips
      WHERE ST_DWithin(
        pickup_location,
        ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
        500
      )
    `;

    const result = await this.pool.query<{
      historicalTripsWithin500m: number;
      historicalAverageFareWithin500m: number | null;
    }>(sql, [pickupLongitude, pickupLatitude]);

    const row = result.rows[0];

    return {
      historicalTripsWithin500m: row.historicalTripsWithin500m ?? 0,
      historicalAverageFareWithin500m:
        row.historicalAverageFareWithin500m ?? null,
      searchRadiusMeters: 500,
    };
  }
}
