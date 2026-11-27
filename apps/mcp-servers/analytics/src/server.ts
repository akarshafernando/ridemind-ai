import crypto from 'node:crypto';
import express, { Express, NextFunction, Request, Response } from 'express';
import { Pool } from 'pg';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  CompareTimePeriodsInputSchema,
  GetFareDistributionInputSchema,
  GetTopPickupAreasInputSchema,
  GetTripCohortInputSchema,
  GetTripSummaryInputSchema,
  McpToolError,
} from '@ridemind/contracts';
import { AnalyticsMcpConfig } from './config';
import { AnalyticsService, McpDbError } from './analytics.service';

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function timingSafeTokenMatch(expected: string, actual: string): boolean {
  const expectedDigest = sha256(expected);
  const actualDigest = sha256(actual);
  return crypto.timingSafeEqual(expectedDigest, actualDigest);
}

function toToolSuccess(data: unknown): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data) }],
  };
}

function toToolError(error: McpToolError): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(error) }],
    isError: true,
  };
}

function logToolCall(
  traceId: string,
  toolName: string,
  startMs: number,
  status: 'ok' | 'error',
): void {
  const durationMs = Date.now() - startMs;
  console.log(
    `[mcp-analytics] [traceId: ${traceId}] tool=${toolName} durationMs=${durationMs} status=${status}`,
  );
}

export function createAnalyticsMcpServer(service: AnalyticsService): McpServer {
  const server = new McpServer({
    name: 'ridemind-mcp-analytics',
    version: '0.1.0',
  });

  server.registerTool(
    'get_trip_summary',
    {
      description: 'Compute aggregate metrics (trip count, average fare, distance, duration) over a bounded time window.',
      inputSchema: GetTripSummaryInputSchema,
    },
    async (rawArgs) => {
      const startMs = Date.now();
      const parsed = GetTripSummaryInputSchema.safeParse(rawArgs);
      const traceId =
        parsed.success && parsed.data.traceId
          ? parsed.data.traceId
          : crypto.randomUUID();

      if (!parsed.success) {
        logToolCall(traceId, 'get_trip_summary', startMs, 'error');
        return toToolError({
          code: 'VALIDATION_ERROR',
          retryable: false,
          statusCode: 400,
          message: parsed.error.message,
        });
      }

      try {
        const result = await service.getTripSummary(parsed.data);
        logToolCall(traceId, 'get_trip_summary', startMs, 'ok');
        return toToolSuccess(result);
      } catch (err) {
        logToolCall(traceId, 'get_trip_summary', startMs, 'error');
        if (err instanceof McpDbError) {
          return toToolError(err.toolError);
        }
        return toToolError({
          code: 'INTERNAL_ERROR',
          retryable: false,
          statusCode: 500,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  server.registerTool(
    'compare_time_periods',
    {
      description: 'Compare trip metrics between two bounded time windows (periodA vs periodB) and return deltas.',
      inputSchema: CompareTimePeriodsInputSchema,
    },
    async (rawArgs) => {
      const startMs = Date.now();
      const parsed = CompareTimePeriodsInputSchema.safeParse(rawArgs);
      const traceId =
        parsed.success && parsed.data.traceId
          ? parsed.data.traceId
          : crypto.randomUUID();

      if (!parsed.success) {
        logToolCall(traceId, 'compare_time_periods', startMs, 'error');
        return toToolError({
          code: 'VALIDATION_ERROR',
          retryable: false,
          statusCode: 400,
          message: parsed.error.message,
        });
      }

      try {
        const result = await service.compareTimePeriods(parsed.data);
        logToolCall(traceId, 'compare_time_periods', startMs, 'ok');
        return toToolSuccess(result);
      } catch (err) {
        logToolCall(traceId, 'compare_time_periods', startMs, 'error');
        if (err instanceof McpDbError) {
          return toToolError(err.toolError);
        }
        return toToolError({
          code: 'INTERNAL_ERROR',
          retryable: false,
          statusCode: 500,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  server.registerTool(
    'get_fare_distribution',
    {
      description: 'Calculate fare summary and percentile distribution (p10, p50, p90, p99) over a bounded time window.',
      inputSchema: GetFareDistributionInputSchema,
    },
    async (rawArgs) => {
      const startMs = Date.now();
      const parsed = GetFareDistributionInputSchema.safeParse(rawArgs);
      const traceId =
        parsed.success && parsed.data.traceId
          ? parsed.data.traceId
          : crypto.randomUUID();

      if (!parsed.success) {
        logToolCall(traceId, 'get_fare_distribution', startMs, 'error');
        return toToolError({
          code: 'VALIDATION_ERROR',
          retryable: false,
          statusCode: 400,
          message: parsed.error.message,
        });
      }

      try {
        const result = await service.getFareDistribution(parsed.data);
        logToolCall(traceId, 'get_fare_distribution', startMs, 'ok');
        return toToolSuccess(result);
      } catch (err) {
        logToolCall(traceId, 'get_fare_distribution', startMs, 'error');
        if (err instanceof McpDbError) {
          return toToolError(err.toolError);
        }
        return toToolError({
          code: 'INTERNAL_ERROR',
          retryable: false,
          statusCode: 500,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  server.registerTool(
    'get_top_pickup_areas',
    {
      description: 'Aggregate trips by spatial grid cells using ST_SnapToGrid and rank top pickup areas.',
      inputSchema: GetTopPickupAreasInputSchema,
    },
    async (rawArgs) => {
      const startMs = Date.now();
      const parsed = GetTopPickupAreasInputSchema.safeParse(rawArgs);
      const traceId =
        parsed.success && parsed.data.traceId
          ? parsed.data.traceId
          : crypto.randomUUID();

      if (!parsed.success) {
        logToolCall(traceId, 'get_top_pickup_areas', startMs, 'error');
        return toToolError({
          code: 'VALIDATION_ERROR',
          retryable: false,
          statusCode: 400,
          message: parsed.error.message,
        });
      }

      try {
        const result = await service.getTopPickupAreas(parsed.data);
        logToolCall(traceId, 'get_top_pickup_areas', startMs, 'ok');
        return toToolSuccess(result);
      } catch (err) {
        logToolCall(traceId, 'get_top_pickup_areas', startMs, 'error');
        if (err instanceof McpDbError) {
          return toToolError(err.toolError);
        }
        return toToolError({
          code: 'INTERNAL_ERROR',
          retryable: false,
          statusCode: 500,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  server.registerTool(
    'get_trip_cohort',
    {
      description: 'Retrieve a paginated, deterministic list of trips matching time and fare criteria.',
      inputSchema: GetTripCohortInputSchema,
    },
    async (rawArgs) => {
      const startMs = Date.now();
      const parsed = GetTripCohortInputSchema.safeParse(rawArgs);
      const traceId =
        parsed.success && parsed.data.traceId
          ? parsed.data.traceId
          : crypto.randomUUID();

      if (!parsed.success) {
        logToolCall(traceId, 'get_trip_cohort', startMs, 'error');
        return toToolError({
          code: 'VALIDATION_ERROR',
          retryable: false,
          statusCode: 400,
          message: parsed.error.message,
        });
      }

      try {
        const result = await service.getTripCohort(parsed.data);
        logToolCall(traceId, 'get_trip_cohort', startMs, 'ok');
        return toToolSuccess(result);
      } catch (err) {
        logToolCall(traceId, 'get_trip_cohort', startMs, 'error');
        if (err instanceof McpDbError) {
          return toToolError(err.toolError);
        }
        return toToolError({
          code: 'INTERNAL_ERROR',
          retryable: false,
          statusCode: 500,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  return server;
}

export function createApp(config: AnalyticsMcpConfig, pool: Pool): Express {
  const app = express();
  const service = new AnalyticsService(pool);

  app.use(express.json({ limit: '64kb' }));

  // Handle payload size limit errors cleanly
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (
      typeof err === 'object' &&
      err !== null &&
      (('type' in err && (err as { type?: string }).type === 'entity.too.large') ||
        ('status' in err && (err as { status?: number }).status === 413))
    ) {
      res.status(413).json({
        error: 'Payload Too Large',
        message: 'Request body exceeds 64kb limit',
      });
      return;
    }
    next(err);
  });

  app.get('/health', async (_req: Request, res: Response) => {
    try {
      await pool.query('SELECT 1');
      res.status(200).json({
        status: 'healthy',
        service: 'mcp-analytics',
        dependency: {
          database: 'connected',
        },
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({
        status: 'unhealthy',
        service: 'mcp-analytics',
        dependency: {
          database: 'disconnected',
        },
        timestamp: new Date().toISOString(),
      });
    }
  });

  const requireMcpAuth = (req: Request, res: Response, next: NextFunction) => {
    const configured = config.mcpAuthToken;
    if (configured.trim().length === 0) {
      // Development-only bypass (enforced by loadConfig production guard)
      next();
      return;
    }

    const distinct = req.headersDistinct['x-mcp-token'];
    if (!distinct || distinct.length !== 1) {
      res.status(401).json({
        error: 'Unauthorized',
        message: 'Invalid or missing x-mcp-token',
      });
      return;
    }

    const incoming = distinct[0];
    if (incoming.trim().length === 0 || !timingSafeTokenMatch(configured, incoming)) {
      res.status(401).json({
        error: 'Unauthorized',
        message: 'Invalid or missing x-mcp-token',
      });
      return;
    }

    next();
  };

  app.post('/mcp', requireMcpAuth, async (req: Request, res: Response) => {
    const server = createAnalyticsMcpServer(service);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on('close', () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error('[mcp-analytics] Error handling /mcp request:', err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal server error' },
          id: null,
        });
      }
    }
  });

  const methodNotAllowed = (_req: Request, res: Response) => {
    res.status(405).json({
      error: 'Method Not Allowed',
      message: 'Stateless MCP server supports POST /mcp only',
    });
  };

  app.get('/mcp', requireMcpAuth, methodNotAllowed);
  app.delete('/mcp', requireMcpAuth, methodNotAllowed);

  return app;
}
