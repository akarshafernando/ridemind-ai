import { createHash, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import {
  assertSafeDestructiveTestDatabase,
  createTestPgPool,
  getTestDatabaseUrl,
} from '../src/index';

/** Insert one fresh-but-stale PENDING investigation with no BullMQ job. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

async function main(): Promise<void> {
  const databaseUrl = getTestDatabaseUrl();
  const guardPool = createTestPgPool();
  try {
    await assertSafeDestructiveTestDatabase(guardPool);
  } finally {
    await guardPool.end();
  }

  const id = randomUUID();
  const requestPayload = {
    investigationId: id,
    pickup_longitude: -73.987694,
    pickup_latitude: 40.745518,
    dropoff_longitude: -73.96747,
    dropoff_latitude: 40.755774,
    pickup_datetime: '2015-01-20T15:00:00.000Z',
    passenger_count: 1,
  };
  const payloadJson = canonicalJson(requestPayload);
  const requestHash = createHash('sha256').update(payloadJson, 'utf8').digest('hex');
  const pendingAfterMs = envInt('SWEEPER_PENDING_AFTER_MS', 60_000);
  const intervalMs = envInt('SWEEPER_INTERVAL_MS', 30_000);
  const staleAt = new Date(Date.now() - pendingAfterMs - 1_000);

  const prisma = new PrismaClient({
    datasources: { db: { url: databaseUrl } },
  });
  try {
    await prisma.investigation.create({
      data: {
        id,
        idempotency_key: `demo:stale:${id}`,
        request_hash: requestHash,
        status: 'PENDING',
        request_payload: requestPayload,
        created_at: staleAt,
        updated_at: staleAt,
      },
    });
  } finally {
    await prisma.$disconnect();
  }

  process.stdout.write(
    `${JSON.stringify(
      {
        investigationId: id,
        status: 'PENDING',
        createdAt: staleAt.toISOString(),
        pendingAfterMs,
        expectedSweepWithinMs: intervalMs,
        queueJobCreated: false,
      },
      null,
      2,
    )}\n`,
  );
}

main().catch((err: unknown) => {
  process.stderr.write(`${String(err)}\n`);
  process.exitCode = 1;
});
