import * as path from 'path';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as dotenv from 'dotenv';
import { ChildProcess, spawn } from 'child_process';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Worker } from 'bullmq';
import { Pool } from 'pg';
import { assertSafeTestDatabase, createPgPool, getPrismaClient, PrismaClient } from '@ridemind/database';
import { InvestigationJobPayload } from '@ridemind/contracts';
import { AppModule } from '../src/app.module';
import { ZodValidationFilter } from '../src/common/filters/zod-validation.filter';
import { McpClientService } from '../../agent-worker/src/services/mcp-client.service';
import { InvestigationProcessor } from '../../agent-worker/src/processors/investigation.processor';
import { QueueEventsListener } from '../../agent-worker/src/listeners/queue-events.listener';
import { createApp as createFareApp } from '../../mcp-servers/fare/src/server';
import { createApp as createMobilityApp } from '../../mcp-servers/mobility/src/server';

// Load repo .env first, then enforce deterministic test-suite timing & ML stub URL
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
process.env.BULLMQ_BACKOFF_DELAY_MS = '100';
process.env.ML_TIMEOUT_MS = '500';
process.env.MCP_TIMEOUT_MS = '1000';
const ML_TEST_PORT = 18001;
process.env.ML_SERVICE_URL = `http://127.0.0.1:${ML_TEST_PORT}`;

const API_KEY = 'rm_dev_test_key_12345';
const ML_SERVICE_DIR = path.resolve(__dirname, '../../../services/ml-service');

jest.setTimeout(10000);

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

async function waitForMlHealth(port: number, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.ok) {
        return;
      }
    } catch {
      // retry until healthy
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`ML stub on port ${port} did not become healthy within ${timeoutMs}ms`);
}

async function startMlStub(envOverrides: Record<string, string>): Promise<ChildProcess> {
  const child = spawn(
    'python3',
    ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(ML_TEST_PORT)],
    {
      cwd: ML_SERVICE_DIR,
      env: {
        ...process.env,
        ...envOverrides,
      },
      stdio: 'ignore',
    },
  );

  await waitForMlHealth(ML_TEST_PORT);
  return child;
}

async function stopMlStub(child: ChildProcess | null): Promise<void> {
  if (!child || child.killed) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 2000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

async function pollInvestigationStatus(
  app: INestApplication,
  investigationId: string,
  targetStatuses: string[],
  timeoutMs = 7000,
): Promise<request.Response> {
  const deadline = Date.now() + timeoutMs;
  let lastRes: request.Response | undefined;
  while (Date.now() < deadline) {
    lastRes = await request(app.getHttpServer())
      .get(`/api/v1/investigations/${investigationId}`)
      .set('x-api-key', API_KEY);

    if (lastRes.status === 200 && targetStatuses.includes(lastRes.body.status)) {
      return lastRes;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(
    `Timed out waiting for investigation ${investigationId} to reach ${targetStatuses.join('|')}. Last status: ${lastRes?.body?.status}`,
  );
}

describe('Investigations E2E (API + Worker + MCP Servers + PostGIS + Redis + ML Stub)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let mcpClient: McpClientService;
  let failureListener: QueueEventsListener;
  let worker: Worker<InvestigationJobPayload>;
  let mlProcess: ChildProcess | null = null;
  let fareMcpServer: http.Server;
  let mobilityMcpServer: http.Server;
  let mobilityPool: Pool;

  const createdInvestigationIds: string[] = [];
  const attemptCounts = new Map<string, number>();

  const validPayload = {
    pickup_longitude: -73.9851,
    pickup_latitude: 40.7484,
    dropoff_longitude: -73.9855,
    dropoff_latitude: 40.7489,
    pickup_datetime: '2026-11-24T10:00:00.000Z',
    passenger_count: 1,
  };

  beforeAll(async () => {
    const guardPool = createPgPool();
    try {
      await assertSafeTestDatabase(guardPool);
    } finally {
      await guardPool.end();
    }

    // 1. Start ML stub
    mlProcess = await startMlStub({
      ENABLE_TEST_TOGGLES: 'false',
      SIMULATE_FAILURE: '',
    });

    // 2. Start fare MCP server in-process (connects to ML stub)
    const fareApp = createFareApp({
      port: 0,
      mlServiceUrl: `http://127.0.0.1:${ML_TEST_PORT}`,
      mlTimeoutMs: 500,
      mcpAuthToken: '',
      nodeEnv: 'development',
    });
    fareMcpServer = fareApp.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => fareMcpServer.once('listening', resolve));
    const farePort = (fareMcpServer.address() as AddressInfo).port;

    // 3. Start mobility MCP server in-process (connects to PostgreSQL)
    mobilityPool = createPgPool();
    const mobilityApp = createMobilityApp(
      {
        port: 0,
        databaseUrl: process.env.DATABASE_URL!,
        statementTimeoutMs: 3000,
        poolMax: 5,
        mcpAuthToken: '',
        nodeEnv: 'development',
      },
      mobilityPool,
    );
    mobilityMcpServer = mobilityApp.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => mobilityMcpServer.once('listening', resolve));
    const mobilityPort = (mobilityMcpServer.address() as AddressInfo).port;

    // 4. Create McpClientService pointing at in-process MCP servers
    mcpClient = new McpClientService({
      fareMcpUrl: `http://127.0.0.1:${farePort}/mcp`,
      mobilityMcpUrl: `http://127.0.0.1:${mobilityPort}/mcp`,
      mcpAuthToken: '',
      timeoutMs: 1000,
    });

    // 5. Set up NestJS API
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalFilters(new ZodValidationFilter());
    await app.init();

    prisma = getPrismaClient();
    const redisConnection = parseRedisConnection(
      process.env.REDIS_URL || 'redis://localhost:6379',
    );

    // 6. Create processor and worker
    const processor = new InvestigationProcessor(mcpClient);
    failureListener = new QueueEventsListener(redisConnection, prisma);

    worker = new Worker<InvestigationJobPayload>(
      'investigations',
      async (job) => processor.process(job),
      { connection: redisConnection },
    );

    worker.on('failed', (job) => {
      if (job?.id) {
        attemptCounts.set(job.id, job.attemptsMade);
      }
    });
  });

  afterAll(async () => {
    await stopMlStub(mlProcess);
    if (worker) await worker.close();
    if (failureListener) await failureListener.close();
    if (mcpClient) await mcpClient.close();
    if (fareMcpServer) await new Promise<void>((resolve) => fareMcpServer.close(() => resolve()));
    if (mobilityMcpServer) await new Promise<void>((resolve) => mobilityMcpServer.close(() => resolve()));
    if (mobilityPool) await mobilityPool.end();
    if (app) await app.close();

    if (prisma) {
      if (createdInvestigationIds.length > 0) {
        await prisma.investigation.deleteMany({
          where: { id: { in: createdInvestigationIds } },
        });
      }
      await prisma.$disconnect();
    }
  });

  describe('Happy Path & Idempotency', () => {
    const happyKey = `e2e-happy-${Date.now()}`;
    let happyInvestigationId: string;

    it('submits an investigation, processes via MCP tools + ML stub, and reaches COMPLETED', async () => {
      const postRes = await request(app.getHttpServer())
        .post('/api/v1/investigations')
        .set('x-api-key', API_KEY)
        .set('Idempotency-Key', happyKey)
        .send(validPayload)
        .expect(202);

      expect(postRes.body).toEqual(
        expect.objectContaining({
          investigationId: expect.any(String),
          status: 'PENDING',
          statusUrl: expect.stringMatching(/^\/api\/v1\/investigations\//),
          createdAt: expect.any(String),
        }),
      );

      happyInvestigationId = postRes.body.investigationId;
      createdInvestigationIds.push(happyInvestigationId);

      const getRes = await pollInvestigationStatus(app, happyInvestigationId, [
        'COMPLETED',
        'FAILED',
      ]);

      expect(getRes.body.status).toBe('COMPLETED');
      expect(getRes.body.error).toBeNull();
      expect(getRes.body.startedAt).toEqual(expect.any(String));
      expect(getRes.body.completedAt).toEqual(expect.any(String));

      const trace = getRes.body.result;
      expect(trace).toEqual(
        expect.objectContaining({
          traceId: happyInvestigationId,
          status: 'COMPLETED',
          is_stub: true,
          hypothesis: {
            claim: expect.any(String),
            is_stub: true,
          },
          spatialContext: {
            historicalTripsWithin500m: expect.any(Number),
            historicalAverageFareWithin500m: expect.anything(),
            searchRadiusMeters: 500,
            is_stub: false,
          },
          modelInference: {
            modelVersion: 'v0.1.0-stub',
            baseFare: 18.5,
            confidenceScore: 0.85,
            is_stub: true,
          },
          timestamps: {
            enqueuedAt: expect.any(String),
            completedAt: expect.any(String),
            durationMs: expect.any(Number),
          },
        }),
      );
    });

    it('replays identical Idempotency-Key and body -> returns 200 OK with existing COMPLETED record', async () => {
      const replayRes = await request(app.getHttpServer())
        .post('/api/v1/investigations')
        .set('x-api-key', API_KEY)
        .set('Idempotency-Key', happyKey)
        .send(validPayload)
        .expect(200);

      expect(replayRes.body.investigationId).toBe(happyInvestigationId);
      expect(replayRes.body.status).toBe('COMPLETED');
      expect(replayRes.body.result).toEqual(
        expect.objectContaining({ traceId: happyInvestigationId }),
      );
    });

    it('replays same Idempotency-Key with altered body -> returns 409 Conflict', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/investigations')
        .set('x-api-key', API_KEY)
        .set('Idempotency-Key', happyKey)
        .send({ ...validPayload, passenger_count: 3 })
        .expect(409);
    });
  });

  describe('Authentication & Validation', () => {
    it('rejects requests without x-api-key with 401 Unauthorized', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/investigations')
        .send(validPayload)
        .expect(401);

      await request(app.getHttpServer())
        .get('/api/v1/investigations/00000000-0000-0000-0000-000000000000')
        .expect(401);
    });

    it('rejects requests with invalid x-api-key with 401 Unauthorized', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/investigations')
        .set('x-api-key', 'invalid_key')
        .send(validPayload)
        .expect(401);
    });

    it('rejects invalid payload with 400 Bad Request', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/investigations')
        .set('x-api-key', API_KEY)
        .send({ ...validPayload, pickup_latitude: 120 })
        .expect(400);

      expect(res.body).toEqual(
        expect.objectContaining({
          statusCode: 400,
          message: expect.any(Array),
          error: 'Bad Request',
        }),
      );
    });

    it('returns 404 Not Found for unknown investigation UUID', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/investigations/00000000-0000-0000-0000-000000000000')
        .set('x-api-key', API_KEY)
        .expect(404);
    });
  });

  describe('Failure Injection Paths', () => {
    it('handles SIMULATE_FAILURE="timeout": retries 3 times, marks DB FAILED, and rejects replay with 422', async () => {
      await stopMlStub(mlProcess);
      mlProcess = await startMlStub({
        ENABLE_TEST_TOGGLES: 'true',
        SIMULATE_FAILURE: 'timeout',
      });

      // Reset MCP client so fare reconnects to the restarted ML stub
      await mcpClient.close();

      const timeoutKey = `e2e-timeout-${Date.now()}`;
      const postRes = await request(app.getHttpServer())
        .post('/api/v1/investigations')
        .set('x-api-key', API_KEY)
        .set('Idempotency-Key', timeoutKey)
        .send(validPayload)
        .expect(202);

      const investigationId = postRes.body.investigationId;
      createdInvestigationIds.push(investigationId);

      const getRes = await pollInvestigationStatus(app, investigationId, [
        'FAILED',
        'COMPLETED',
      ]);

      expect(getRes.body.status).toBe('FAILED');
      expect(getRes.body.error).toBeTruthy();
      expect(attemptCounts.get(investigationId)).toBe(3);

      const dbRecord = await prisma.investigation.findUnique({
        where: { id: investigationId },
      });
      expect(dbRecord?.status).toBe('FAILED');

      // Replay of FAILED record with identical key + body -> 422 Unprocessable Entity
      await request(app.getHttpServer())
        .post('/api/v1/investigations')
        .set('x-api-key', API_KEY)
        .set('Idempotency-Key', timeoutKey)
        .send(validPayload)
        .expect(422);
    });

    it('handles SIMULATE_FAILURE="500": retries 3 times and marks DB FAILED', async () => {
      await stopMlStub(mlProcess);
      mlProcess = await startMlStub({
        ENABLE_TEST_TOGGLES: 'true',
        SIMULATE_FAILURE: '500',
      });

      // Reset MCP client so fare reconnects to the restarted ML stub
      await mcpClient.close();

      const err500Key = `e2e-500-${Date.now()}`;
      const postRes = await request(app.getHttpServer())
        .post('/api/v1/investigations')
        .set('x-api-key', API_KEY)
        .set('Idempotency-Key', err500Key)
        .send(validPayload)
        .expect(202);

      const investigationId = postRes.body.investigationId;
      createdInvestigationIds.push(investigationId);

      const getRes = await pollInvestigationStatus(app, investigationId, [
        'FAILED',
        'COMPLETED',
      ]);

      expect(getRes.body.status).toBe('FAILED');
      expect(getRes.body.error).toBeTruthy();
      expect(attemptCounts.get(investigationId)).toBe(3);

      const dbRecord = await prisma.investigation.findUnique({
        where: { id: investigationId },
      });
      expect(dbRecord?.status).toBe('FAILED');
    });
  });
});
