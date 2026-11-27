import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { Pool } from 'pg';
import { createPgPool } from './index';

interface TripRow {
  pickup_datetime: string;
  dropoff_datetime: string;
  passenger_count: number;
  trip_distance: number;
  fare_amount: number;
  pickup_longitude: number;
  pickup_latitude: number;
  dropoff_longitude: number;
  dropoff_latitude: number;
}

export interface SeedOptions {
  csvPath?: string;
  pool?: Pool;
  force?: boolean;
  batchSize?: number;
}

export async function seedTrips(options?: SeedOptions): Promise<{ inserted: number; skipped: boolean }> {
  const pool = options?.pool ?? createPgPool({ statementTimeoutMs: 0 });
  const shouldClosePool = !options?.pool;
  const force = options?.force ?? process.argv.includes('--force');
  const batchSize = options?.batchSize ?? 1000;

  const repoRoot = path.resolve(__dirname, '../../..');
  const defaultCsvPath = path.resolve(repoRoot, 'data/seeds/synthetic_25k.csv');
  const envCsvPath = process.env.SEED_CSV
    ? path.resolve(repoRoot, process.env.SEED_CSV)
    : undefined;
  const csvPath = options?.csvPath ?? envCsvPath ?? defaultCsvPath;

  try {
    // 1. Check existing row count for idempotency
    const countRes = await pool.query<{ count: string }>('SELECT COUNT(*)::int AS count FROM trips');
    const existingCount = parseInt(countRes.rows[0].count, 10);

    if (existingCount > 0 && !force) {
      console.log('Trips table already seeded; skipping (use --force to truncate and re-seed)');
      return { inserted: 0, skipped: true };
    }

    if (force && existingCount > 0) {
      console.log('Force flag detected: truncating trips table before seeding...');
      await pool.query('TRUNCATE TABLE trips');
    }

    if (!fs.existsSync(csvPath)) {
      throw new Error(
        `data/seeds/synthetic_25k.csv not found.\n` +
          `Place the seed CSV at data/seeds/synthetic_25k.csv and re-run: pnpm db:seed\n` +
          `See README.md for download instructions.`,
      );
    }

    const fileStream = fs.createReadStream(csvPath, { encoding: 'utf-8' });
    const rl = readline.createInterface({
      input: fileStream,
      crlfDelay: Infinity,
    });

    let header: string[] | null = null;
    let colIndices: Record<string, number> = {};
    let batch: TripRow[] = [];
    let totalInserted = 0;

    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      const cols = trimmed.split(',');

      if (!header) {
        header = cols.map(c => c.trim().toLowerCase());
        colIndices = {
          pickup_datetime: header.indexOf('tpep_pickup_datetime'),
          dropoff_datetime: header.indexOf('tpep_dropoff_datetime'),
          passenger_count: header.indexOf('passenger_count'),
          trip_distance: header.indexOf('trip_distance'),
          fare_amount: header.indexOf('fare_amount'),
          pickup_longitude: header.indexOf('pickup_longitude'),
          pickup_latitude: header.indexOf('pickup_latitude'),
          dropoff_longitude: header.indexOf('dropoff_longitude'),
          dropoff_latitude: header.indexOf('dropoff_latitude'),
        };

        const missing = Object.entries(colIndices).filter(([, idx]) => idx === -1).map(([col]) => col);
        if (missing.length > 0) {
          throw new Error(`CSV missing required columns: ${missing.join(', ')}`);
        }
        continue;
      }

      const row: TripRow = {
        pickup_datetime: cols[colIndices.pickup_datetime],
        dropoff_datetime: cols[colIndices.dropoff_datetime],
        passenger_count: parseInt(cols[colIndices.passenger_count], 10),
        trip_distance: parseFloat(cols[colIndices.trip_distance]),
        fare_amount: parseFloat(cols[colIndices.fare_amount]),
        pickup_longitude: parseFloat(cols[colIndices.pickup_longitude]),
        pickup_latitude: parseFloat(cols[colIndices.pickup_latitude]),
        dropoff_longitude: parseFloat(cols[colIndices.dropoff_longitude]),
        dropoff_latitude: parseFloat(cols[colIndices.dropoff_latitude]),
      };

      batch.push(row);

      if (batch.length >= batchSize) {
        await insertBatch(pool, batch);
        totalInserted += batch.length;
        batch = [];
      }
    }

    if (batch.length > 0) {
      await insertBatch(pool, batch);
      totalInserted += batch.length;
    }

    console.log(`Seeding complete: inserted ${totalInserted} trips.`);
    return { inserted: totalInserted, skipped: false };
  } finally {
    if (shouldClosePool) {
      await pool.end();
    }
  }
}

async function insertBatch(pool: Pool, batch: TripRow[]): Promise<void> {
  const values: any[] = [];
  const valueClauses: string[] = [];

  batch.forEach((row, i) => {
    const offset = i * 9;
    valueClauses.push(
      `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, ` +
      `ST_SetSRID(ST_MakePoint($${offset + 6} /* lon */, $${offset + 7} /* lat */), 4326)::geography, ` +
      `ST_SetSRID(ST_MakePoint($${offset + 8} /* lon */, $${offset + 9} /* lat */), 4326)::geography)`
    );

    values.push(
      row.pickup_datetime,
      row.dropoff_datetime,
      row.passenger_count,
      row.trip_distance,
      row.fare_amount,
      row.pickup_longitude,
      row.pickup_latitude,
      row.dropoff_longitude,
      row.dropoff_latitude
    );
  });

  const query = `
    INSERT INTO trips (
      pickup_datetime, dropoff_datetime, passenger_count, trip_distance, fare_amount, pickup_location, dropoff_location
    ) VALUES ${valueClauses.join(', ')}
  `;

  await pool.query(query, values);
}

// Direct execution CLI entrypoint
if (require.main === module) {
  seedTrips()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Fatal seed error:', err);
      process.exit(1);
    });
}
