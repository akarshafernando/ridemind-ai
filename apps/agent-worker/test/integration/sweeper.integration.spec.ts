import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { PrismaClient, getTestDatabaseUrl } from '@ridemind/database';
import { InvestigationJobPayload } from '@ridemind/contracts';
import {
  InvestigationSweeper,
  SweeperConfig,
} from '../../src/sweeper/investigation.sweeper';

const config: SweeperConfig = {
  enabled: true,
  intervalMs: 50,
  pendingAfterMs: 0,
  processingAfterMs: 200,
  scanLimit: 10,
  maxRecoveries: 3,
  tickTimeoutMs: 1000,
  queueOpTimeoutMs: 100,
  queueOpRetryDelayMs: 10,
};

function payloadFor(id: string): InvestigationJobPayload {
  return {
    investigationId: id,
    pickup_longitude: -73.9851,
    pickup_latitude: 40.7484,
    dropoff_longitude: -73.9855,
    dropoff_latitude: 40.7489,
    pickup_datetime: '2026-11-24T10:00:00.000Z',
    passenger_count: 1,
  };
}

function redisConnection() {
  const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
  return {
    host: url.hostname || 'localhost',
    port: url.port ? Number.parseInt(url.port, 10) : 6379,
    password: url.password || undefined,
  };
}

describe('InvestigationSweeper (real Postgres + Redis)', () => {
  let prisma: PrismaClient;
  let queue: Queue<InvestigationJobPayload, unknown, string>;
  let sweeper: InvestigationSweeper;
  const createdIds: string[] = [];

  beforeAll(() => {
    prisma = new PrismaClient({
      datasources: { db: { url: getTestDatabaseUrl() } },
    });
    queue = new Queue<InvestigationJobPayload, unknown, string>('investigations', {
      connection: redisConnection(),
    });
    sweeper = new InvestigationSweeper(queue, prisma, config);
  });

  afterEach(async () => {
    for (const id of createdIds) {
      const job = await queue.getJob(id);
      // A leftover job can still be locked by an interrupted worker. Removing
      // the DB row is sufficient; the next sweep ignores it because no row exists.
      if (job) {
        try {
          await job.remove();
        } catch {
          // Leave the stale queue key; it has no DB row to act on.
        }
      }
      await prisma.investigationEvent.deleteMany({
        where: { investigationId: id },
      });
      await prisma.investigation.deleteMany({ where: { id } });
    }
    createdIds.length = 0;
  });

  afterAll(async () => {
    await queue.close();
    await prisma.$disconnect();
  });

  it('re-enqueues a stale PENDING row with no queue job', async () => {
    const id = randomUUID();
    const payload = payloadFor(id);
    const created = await prisma.investigation.create({
      data: {
        id,
        idempotency_key: `sweeper-integration-pending-${id}`,
        status: 'PENDING',
        request_payload: payload as unknown as object,
      },
    });
    createdIds.push(created.id);

    await sweeper.sweep(new Date(Date.now() + 1000));

    const row = await prisma.investigation.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(row.sweeper_recovery_count).toBe(1);
    expect(row.status).toBe('PENDING');

    const event = await prisma.investigationEvent.findFirst({
      where: { investigationId: created.id, eventType: 'SWEEPER_RECOVERY' },
    });
    expect(event).not.toBeNull();
    expect(event?.attempt).toBe(1);
  });

  it('stamps a stale PROCESSING row with no queue job as FAILED', async () => {
    const id = randomUUID();
    const created = await prisma.investigation.create({
      data: {
        id,
        idempotency_key: `sweeper-integration-processing-${id}`,
        status: 'PROCESSING',
        request_payload: payloadFor(id) as unknown as object,
        started_at: new Date(Date.now() - 1000),
      },
    });
    createdIds.push(created.id);

    await sweeper.sweep(new Date());

    const row = await prisma.investigation.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe('FAILED');
    expect(row.error_message).toBe('PROCESSING_JOB_MISSING');

    const terminal = await prisma.investigationEvent.findFirst({
      where: {
        investigationId: id,
        eventType: 'SWEEPER_TERMINAL_FAILURE',
      },
    });
    expect(terminal).not.toBeNull();
  });
});
