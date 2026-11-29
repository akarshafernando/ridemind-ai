import 'reflect-metadata';
import * as dotenv from 'dotenv';
import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { InvestigationProcessor } from './processors/investigation.processor';
import { McpClientService } from './services/mcp-client.service';
import { MemoryClientService } from './services/memory-client.service';
import { WorkingMemory } from './memory/working-memory';
import { QueueEventsListener } from './listeners/queue-events.listener';
import {
  InvestigationSweeper,
  loadSweeperConfig,
  validateSweeperTiming,
} from './sweeper/investigation.sweeper';
import { getPrismaClient } from '@ridemind/database';
import { InvestigationJobPayload } from '@ridemind/contracts';
import { writeHeartbeat } from './common/heartbeat';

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

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const heartbeatPath =
  process.env.WORKER_HEARTBEAT_FILE ?? '/tmp/agent-worker-heartbeat';

function beat(): void {
  try {
    writeHeartbeat(heartbeatPath);
  } catch (err) {
    console.warn('[AgentWorker] Could not write heartbeat:', err);
  }
}

async function bootstrap() {
  beat();
  const heartbeatTimer = setInterval(beat, 5000);
  heartbeatTimer.unref();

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

  // Fail fast on an impossible stall threshold before owning queue state.
  validateSweeperTiming();
  const sweeperConfig = loadSweeperConfig();
  const queue = new Queue<InvestigationJobPayload>('investigations', { connection });
  const sweeper = new InvestigationSweeper(queue, prisma, sweeperConfig);

  // ── Terminal failure listener (Step 4c) ─────────────────────────────────────
  // QueueEventsListener subscribes to the Redis Streams 'failed' event, which
  // fires ONLY after a job reaches its terminal failed state (all retries
  // exhausted OR UnrecoverableError thrown). It then stamps the DB row FAILED.
  const failureListener = new QueueEventsListener(connection, prisma);

  // Startup reconciliation repairs a PENDING/PROCESSING row abandoned by a
  // previous shutdown before this worker accepts new jobs.
  if (sweeperConfig.enabled) {
    await sweeper.sweep();
  }

  // ── BullMQ Worker ────────────────────────────────────────────────────────────
  // Stalled-job settings are a complementary guard: they move a job whose lock
  // expired, while the worker-owned sweeper repairs the business row.
  const worker = new Worker<InvestigationJobPayload>(
    'investigations',
    async (job) => processor.process(job),
    {
      connection,
      stalledInterval: envInt('BULLMQ_STALLED_INTERVAL_MS', 30_000),
      maxStalledCount: envInt('BULLMQ_MAX_STALLED_COUNT', 1),
    },
  );

  // Worker 'failed' fires on EVERY individual attempt failure (including those
  // that will be retried). Used here only for per-attempt diagnostic logging —
  // DB state updates are NOT done here (the QueueEventsListener and sweeper
  // own terminal writes).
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

  let sweeperTimer: NodeJS.Timeout | undefined;
  if (sweeperConfig.enabled) {
    sweeperTimer = setInterval(() => {
      void sweeper.sweep();
    }, sweeperConfig.intervalMs);
    sweeperTimer.unref();
  }

  console.log('[AgentWorker] Started — listening on investigations queue');

  const shutdownTimeoutMs = 5000;
  let isShuttingDown = false;
  let prismaClosed = false;

  async function closePrisma() {
    if (prismaClosed) return;
    prismaClosed = true;
    await prisma.$disconnect();
  }

  async function shutdown() {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log('[AgentWorker] Shutting down gracefully (drain window 5000ms)...');

    const timeout = new Promise((resolve) => setTimeout(resolve, shutdownTimeoutMs));

    try {
      await Promise.race([
        (async () => {
          // 1. Stop the sweeper and heartbeat before new work is accepted.
          if (sweeperTimer) clearInterval(sweeperTimer);
          clearInterval(heartbeatTimer);
          // 2. Stop the worker and drain an active job.
          await worker.close();
          // 3. Close the terminal-event listener, then the queue client.
          await failureListener.close();
          await queue.close();
          // 4. Close MCP clients and Redis-backed memory.
          await mcpClient.close();
          await memoryClient.close();
          await workingRedis.quit();
          // 5. Close the Prisma pool after all consumers have stopped.
          await closePrisma();
        })(),
        timeout,
      ]);
    } catch (err) {
      console.error('[AgentWorker] Error during shutdown:', err);
    } finally {
      await closePrisma().catch((err) =>
        console.error('[AgentWorker] Error closing Prisma:', err),
      );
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
