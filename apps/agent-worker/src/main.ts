import 'reflect-metadata';
import * as dotenv from 'dotenv';
import { Worker } from 'bullmq';
import Redis from 'ioredis';
import { InvestigationProcessor } from './processors/investigation.processor';
import { McpClientService } from './services/mcp-client.service';
import { MemoryClientService } from './services/memory-client.service';
import { WorkingMemory } from './memory/working-memory';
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

  const mcpClient = new McpClientService();
  const memoryClient = new MemoryClientService();
  const workingRedis = new Redis(connection);
  const workingMemory = new WorkingMemory(workingRedis);
  const processor = new InvestigationProcessor(mcpClient, {
    memory: memoryClient,
    workingMemory,
  });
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

  const shutdownTimeoutMs = 5000;
  let isShuttingDown = false;

  async function shutdown() {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log('[AgentWorker] Shutting down gracefully (drain window 5000ms)...');

    const timeout = new Promise((resolve) => setTimeout(resolve, shutdownTimeoutMs));

    try {
      await Promise.race([
        Promise.all([
          worker.close(),
          failureListener.close(),
          mcpClient.close(),
          memoryClient.close(),
          workingRedis.quit(),
        ]),
        timeout,
      ]);
    } catch (err) {
      console.error('[AgentWorker] Error during shutdown:', err);
    } finally {
      process.exit(0);
    }
  }

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

bootstrap().catch((err) => {
  console.error('[AgentWorker] Bootstrap failed:', err);
  process.exit(1);
});
