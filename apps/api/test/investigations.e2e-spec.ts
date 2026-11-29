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
import {
  assertSafeDestructiveTestDatabase,
  createTestPgPool,
  getTestDatabaseUrl,
  PrismaClient,
} from '@ridemind/database';
import { InvestigationJobPayload } from '@ridemind/contracts';
import { AppModule } from '../src/app.module';
import { PRISMA_CLIENT } from '../src/common/database/prisma-client.provider';
import { ZodValidationFilter } from '../src/common/filters/zod-validation.filter';
import { McpClientService } from '../../agent-worker/src/services/mcp-client.service';
import { InvestigationProcessor } from '../../agent-worker/src/processors/investigation.processor';
import { QueueEventsListener } from '../../agent-worker/src/listeners/queue-events.listener';
import { createApp as createFareApp } from '../../mcp-servers/fare/src/server';
import { createApp as createAnalyticsApp } from '../../mcp-servers/analytics/src/server';
import { createApp as createMobilityApp } from '../../mcp-servers/mobility/src/server';

// Load repo .env first, then enforce deterministic test-suite timing & real ML service URL
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
// Phase 2: the deterministic offline ADK model keeps the suite key-free and reproducible.
process.env.LLM_PROVIDER = 'mock';
process.env.BULLMQ_BACKOFF_DELAY_MS = '100';
process.env.ML_TIMEOUT_MS = '500';
process.env.MCP_TIMEOUT_MS = '1000';
const ML_TEST_PORT = 18001;
process.env.ML_SERVICE_URL = `http://127.0.0.1:${ML_TEST_PORT}`;
const TEST_DATABASE_URL = getTestDatabaseUrl();

const API_KEY = 'rm_dev_test_key_12345';
const ML_SERVICE_DIR = path.resolve(__dirname, '../../../services/ml-service');

// Failure-injection tests wait on up to 3 BullMQ attempts (~1s each: ML
// timeout 500ms + MCP timeout 1000ms) plus 100ms backoff. `testTimeout` in
// jest-e2e.json is 30s to leave headroom; the explicit poll ceilings below are
// the real assertion bounds.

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
  throw new Error(`ML service on port ${port} did not become healthy within ${timeoutMs}ms`);
}

async function startMlService(envOverrides: Record<string, string>): Promise<ChildProcess> {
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

async function stopMlService(child: ChildProcess | null): Promise<void> {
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

describe('Investigations E2E (API + Worker + MCP Servers + PostGIS + Redis + trained ML)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let apiPrisma: PrismaClient;
  let mcpClient: McpClientService;
  let failureListener: QueueEventsListener;
  let worker: Worker<InvestigationJobPayload>;
  let mlProcess: ChildProcess | null = null;
  let fareMcpServer: http.Server;
  let analyticsMcpServer: http.Server;
  let mobilityMcpServer: http.Server;
  let analyticsPool: Pool;
  let mobilityPool: Pool;

  const createdInvestigationIds: string[] = [];
  const attemptCounts = new Map<string, number>();

  const validPayload = {
    pickup_longitude: -73.987694,
    pickup_latitude: 40.745518,
    dropoff_longitude: -73.96747,
    dropoff_latitude: 40.755774,
    // Inside the seeded synthetic dataset (2015-01-15..2015-01-30) so the
    // analytics specialist has a real cohort instead of an empty window.
    pickup_datetime: '2015-01-20T15:00:00.000Z',
    passenger_count: 1,
  };

  beforeAll(async () => {
    const guardPool = createTestPgPool();
    try {
      await assertSafeDestructiveTestDatabase(guardPool);
      const { rows } = await guardPool.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM trips',
      );
      const tripCount = Number(rows[0]?.count ?? 0);
      if (!Number.isFinite(tripCount) || tripCount === 0) {
        throw new Error(
          'E2E requires seeded trips in the isolated test database; the trips table is empty. Run `pnpm db:test:prepare` and seed the test DB.',
        );
      }
    } finally {
      await guardPool.end();
    }

    // 1. Start the real trained ML service on the isolated test port
    mlProcess = await startMlService({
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
    mobilityPool = createTestPgPool();
    const mobilityApp = createMobilityApp(
      {
        port: 0,
        databaseUrl: TEST_DATABASE_URL,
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

    // 3b. Start analytics MCP server in-process (connects to PostgreSQL)
    analyticsPool = createTestPgPool();
    const analyticsApp = createAnalyticsApp(
      {
        port: 0,
        databaseUrl: TEST_DATABASE_URL,
        statementTimeoutMs: 3000,
        poolMax: 5,
        mcpAuthToken: '',
        nodeEnv: 'development',
      },
      analyticsPool,
    );
    analyticsMcpServer = analyticsApp.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => analyticsMcpServer.once('listening', resolve));
    const analyticsPort = (analyticsMcpServer.address() as AddressInfo).port;

    // 4. Create McpClientService pointing at in-process MCP servers
    mcpClient = new McpClientService({
      fareMcpUrl: `http://127.0.0.1:${farePort}/mcp`,
      analyticsMcpUrl: `http://127.0.0.1:${analyticsPort}/mcp`,
      mobilityMcpUrl: `http://127.0.0.1:${mobilityPort}/mcp`,
      mcpAuthToken: '',
      timeoutMs: 1000,
    });

    // 5. Set up NestJS API with Prisma clients explicitly bound to ridemind_test.
    apiPrisma = new PrismaClient({
      datasources: { db: { url: TEST_DATABASE_URL } },
    });
    prisma = new PrismaClient({
      datasources: { db: { url: TEST_DATABASE_URL } },
    });

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PRISMA_CLIENT)
      .useValue(apiPrisma)
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalFilters(new ZodValidationFilter());
    await app.init();
    const redisConnection = parseRedisConnection(
      process.env.REDIS_URL || 'redis://localhost:6379',
    );

    // 6. Create processor and worker
    const processor = new InvestigationProcessor(mcpClient, undefined, prisma);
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
    await stopMlService(mlProcess);
    if (worker) await worker.close();
    if (failureListener) await failureListener.close();
    if (mcpClient) await mcpClient.close();
    if (fareMcpServer) await new Promise<void>((resolve) => fareMcpServer.close(() => resolve()));
    if (analyticsMcpServer) await new Promise<void>((resolve) => analyticsMcpServer.close(() => resolve()));
    if (mobilityMcpServer) await new Promise<void>((resolve) => mobilityMcpServer.close(() => resolve()));
    if (analyticsPool) await analyticsPool.end();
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
    if (apiPrisma) await apiPrisma.$disconnect();
  });

  describe('Happy Path & Idempotency', () => {
    const happyKey = `e2e-happy-${Date.now()}`;
    let happyInvestigationId: string;

    it('submits an investigation, runs the ADK orchestrator + three specialists via MCP, and reaches COMPLETED', async () => {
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
          // The E2E suite runs LLM_PROVIDER=mock; the trace must say so.
          is_stub: true,
          hypothesis: expect.objectContaining({
            claim: expect.any(String),
            reasoning: expect.any(String),
            is_stub: true,
          }),
          spatialContext: expect.objectContaining({
            historicalTripsWithin500m: expect.any(Number),
            searchRadiusMeters: 500,
            is_stub: true,
          }),
          modelInference: expect.objectContaining({
            // Phase 4: the committed synthetic-data regression model, not a stub.
            modelVersion: 'v1.0.0-synthetic25k',
            baseFare: expect.any(Number),
            confidenceScore: expect.any(Number),
            is_stub: false,
          }),
          timestamps: expect.objectContaining({
            enqueuedAt: expect.any(String),
            completedAt: expect.any(String),
            durationMs: expect.any(Number),
          }),
        }),
      );

      // The seeded trip's own pickup point must be visible to PostGIS.
      expect(trace.spatialContext.historicalTripsWithin500m).toBeGreaterThan(0);
      expect(typeof trace.spatialContext.historicalAverageFareWithin500m).toBe('number');

      // Phase 2 orchestration metadata: three specialists, each with canonical
      // evidence produced by the MCP tools it actually executed.
      expect(trace.orchestration).toEqual(
        expect.objectContaining({
          provider: 'mock',
          agentModel: 'mock-deterministic-v1',
          // planning + memory recall + 3 specialists + synthesis
          totalSteps: 6,
          totalTokensUsed: expect.any(Number),
          specialistFindings: expect.any(Array),
        }),
      );
      expect(trace.orchestration.totalTokensUsed).toBeGreaterThan(0);
      expect(trace.orchestration.specialistFindings).toHaveLength(3);

      const findings = trace.orchestration.specialistFindings as Array<{
        specialist: string;
        verdict: string;
        confidence: number;
        summary: string;
        evidence: Array<{
          sourceTool: string;
          sourceServer: string;
          timestamp: string;
          querySummary: Record<string, unknown>;
          extractedMetrics: Record<string, unknown>;
        }>;
      }>;
      const bySpecialist = new Map(findings.map((finding) => [finding.specialist, finding]));
      expect([...bySpecialist.keys()].sort()).toEqual([
        'market_analytics',
        'mobility',
        'pricing',
      ]);

      const toolsFor = (role: string) =>
        (bySpecialist.get(role)?.evidence ?? []).map((item) => item.sourceTool);
      expect(toolsFor('mobility')).toEqual(
        expect.arrayContaining(['calculate_trip_distance', 'get_trips_near_point']),
      );
      expect(toolsFor('market_analytics')).toEqual(
        expect.arrayContaining(['get_trip_summary', 'get_fare_distribution']),
      );
      expect(toolsFor('pricing')).toEqual(
        expect.arrayContaining(['estimate_fare', 'get_model_info', 'score_fare_anomaly']),
      );

      for (const finding of findings) {
        expect(['NORMAL', 'ANOMALOUS', 'INCONCLUSIVE']).toContain(finding.verdict);
        expect(finding.confidence).toBeGreaterThanOrEqual(0);
        expect(finding.confidence).toBeLessThanOrEqual(1);
        expect(finding.summary.length).toBeGreaterThan(0);
        expect(finding.evidence.length).toBeGreaterThan(0);
        for (const item of finding.evidence) {
          expect(['fare', 'analytics', 'mobility']).toContain(item.sourceServer);
          expect(item.querySummary).toEqual(expect.any(Object));
          expect(item.extractedMetrics).toEqual(expect.any(Object));
          expect(Number.isNaN(Date.parse(item.timestamp))).toBe(false);
        }
      }

      // At least one specialist reached a real conclusion, proving seeded data
      // reached the tools rather than an empty cohort.
      expect(findings.some((finding) => finding.verdict !== 'INCONCLUSIVE')).toBe(true);

      // Phase 3: durable state transitions and step timings were persisted.
      const auditPool = createTestPgPool();
      try {
        const { rows } = await auditPool.query<{ event_types: string[] }>(
          `SELECT ARRAY_AGG(DISTINCT event_type) AS event_types
           FROM investigation_events WHERE investigation_id = $1::uuid`,
          [happyInvestigationId],
        );
        expect(rows[0]?.event_types ?? []).toEqual(
          expect.arrayContaining([
            'ATTEMPT_STARTED',
            'STATE_TRANSITION',
            'STEP_COMPLETED',
          ]),
        );
      } finally {
        await auditPool.end();
      }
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
      await stopMlService(mlProcess);
      mlProcess = await startMlService({
        ENABLE_TEST_TOGGLES: 'true',
        SIMULATE_FAILURE: 'timeout',
      });

      // Reset MCP client so fare reconnects to the restarted ML service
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

      const getRes = await pollInvestigationStatus(
        app,
        investigationId,
        ['FAILED', 'COMPLETED'],
        20000,
      );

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
      await stopMlService(mlProcess);
      mlProcess = await startMlService({
        ENABLE_TEST_TOGGLES: 'true',
        SIMULATE_FAILURE: '500',
      });

      // Reset MCP client so fare reconnects to the restarted ML service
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

      const getRes = await pollInvestigationStatus(
        app,
        investigationId,
        ['FAILED', 'COMPLETED'],
        20000,
      );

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
