import 'reflect-metadata';
import * as dotenv from 'dotenv';
import { Worker } from 'bullmq';
import { InvestigationProcessor } from './processors/investigation.processor';
import { SpatialService } from './services/spatial.service';
import { MlClientService } from './services/ml-client.service';
import { QueueEventsListener } from './listeners/queue-events.listener';
import { getPrismaClient } from '@ridemind/database';
import { InvestigationJobPayload } from '@ridemind/contracts';

dotenv.config();

function parseRedisConnection(url: string): {
  host: string;
  port: number;
  password?: string;
} {
  const parsed = new URL(url);
  return {
    host: parsed.hostname || 'localhost',
    port: parsed.port ? parseInt(parsed.port, 10) : 6379,
    password: parsed.password || undefined,
  };
}

async function bootstrap() {
  const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
  const connection = parseRedisConnection(redisUrl);

  const spatialService = new SpatialService();
  const mlClient = new MlClientService();
  const processor = new InvestigationProcessor(spatialService, mlClient);
  const prisma = getPrismaClient();

  // ── Terminal failure listener (Step 4c) ─────────────────────────────────────
  // QueueEventsListener subscribes to the Redis Streams 'failed' event, which
  // fires ONLY after a job reaches its terminal failed state (all retries
  // exhausted OR UnrecoverableError thrown). It then stamps the DB row FAILED.
  const failureListener = new QueueEventsListener(connection, prisma);

  // ── BullMQ Worker ────────────────────────────────────────────────────────────
  const worker = new Worker<InvestigationJobPayload>(
    'investigations',
    async (job) => processor.process(job),
    { connection },
  );

  // Worker 'failed' fires on EVERY individual attempt failure (including those
  // that will be retried). Used here only for per-attempt diagnostic logging —
  // DB state updates are NOT done here (the QueueEventsListener handles that).
  worker.on('failed', (job, err) => {
    if (job) {
      console.error(
        `[Worker] Job ${job.id} attempt ${job.attemptsMade} failed: ${err.message}`,
      );
    }
  });

  worker.on('completed', (job) => {
    console.log(`[Worker] Job ${job.id} completed`);
  });

  console.log('[AgentWorker] Started — listening on investigations queue');

  async function shutdown() {
    console.log('[AgentWorker] Shutting down gracefully...');
    await worker.close();
    await failureListener.close();
    await spatialService.close();
    process.exit(0);
  }

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

bootstrap().catch((err) => {
  console.error('[AgentWorker] Bootstrap failed:', err);
  process.exit(1);
});
