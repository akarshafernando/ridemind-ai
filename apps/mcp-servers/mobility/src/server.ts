import crypto from 'node:crypto';
import express, { Express, NextFunction, Request, Response } from 'express';
import { Pool } from 'pg';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  CalculateTripDistanceInputSchema,
  CompareAreaActivityInputSchema,
  GetPickupHotspotsInputSchema,
  GetTripsNearPointInputSchema,
  McpToolError,
} from '@ridemind/contracts';
import { MobilityMcpConfig } from './config';
import { McpDbError, MobilityService } from './mobility.service';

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
    `[mcp-mobility] [traceId: ${traceId}] tool=${toolName} durationMs=${durationMs} status=${status}`,
  );
}

export function createMobilityMcpServer(service: MobilityService): McpServer {
  const server = new McpServer({
    name: 'ridemind-mcp-mobility',
    version: '0.1.0',
  });

  // 1. get_trips_near_point
  server.registerTool(
    'get_trips_near_point',
    {
      description: 'Query all-time trips within a given radius (metres) of a geographic point.',
      inputSchema: GetTripsNearPointInputSchema,
    },
    async (rawArgs) => {
      const startMs = Date.now();
      const parsed = GetTripsNearPointInputSchema.safeParse(rawArgs);
      const traceId =
        parsed.success && parsed.data.traceId
          ? parsed.data.traceId
          : crypto.randomUUID();

      if (!parsed.success) {
        logToolCall(traceId, 'get_trips_near_point', startMs, 'error');
        return toToolError({
          code: 'VALIDATION_ERROR',
          retryable: false,
          statusCode: 400,
          message: parsed.error.message,
        });
      }

      try {
        const result = await service.getTripsNearPoint(parsed.data);
        logToolCall(traceId, 'get_trips_near_point', startMs, 'ok');
        return toToolSuccess(result);
      } catch (err) {
        logToolCall(traceId, 'get_trips_near_point', startMs, 'error');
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

  // 2. get_pickup_hotspots
  server.registerTool(
    'get_pickup_hotspots',
    {
      description: 'Find pickup clusters/hotspots snapped to a grid within a bounded time window.',
      inputSchema: GetPickupHotspotsInputSchema,
    },
    async (rawArgs) => {
      const startMs = Date.now();
      const parsed = GetPickupHotspotsInputSchema.safeParse(rawArgs);
      const traceId =
        parsed.success && parsed.data.traceId
          ? parsed.data.traceId
          : crypto.randomUUID();

      if (!parsed.success) {
        logToolCall(traceId, 'get_pickup_hotspots', startMs, 'error');
        return toToolError({
          code: 'VALIDATION_ERROR',
          retryable: false,
          statusCode: 400,
          message: parsed.error.message,
        });
      }

      try {
        const result = await service.getPickupHotspots(parsed.data);
        logToolCall(traceId, 'get_pickup_hotspots', startMs, 'ok');
        return toToolSuccess(result);
      } catch (err) {
        logToolCall(traceId, 'get_pickup_hotspots', startMs, 'error');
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

  // 3. compare_area_activity
  server.registerTool(
    'compare_area_activity',
    {
      description: 'Compare trip metrics between two geographic circle areas.',
      inputSchema: CompareAreaActivityInputSchema,
    },
    async (rawArgs) => {
      const startMs = Date.now();
      const parsed = CompareAreaActivityInputSchema.safeParse(rawArgs);
      const traceId =
        parsed.success && parsed.data.traceId
          ? parsed.data.traceId
          : crypto.randomUUID();

      if (!parsed.success) {
        logToolCall(traceId, 'compare_area_activity', startMs, 'error');
        return toToolError({
          code: 'VALIDATION_ERROR',
          retryable: false,
          statusCode: 400,
          message: parsed.error.message,
        });
      }

      try {
        const result = await service.compareAreaActivity(parsed.data);
        logToolCall(traceId, 'compare_area_activity', startMs, 'ok');
        return toToolSuccess(result);
      } catch (err) {
        logToolCall(traceId, 'compare_area_activity', startMs, 'error');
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

  // 4. calculate_trip_distance
  server.registerTool(
    'calculate_trip_distance',
    {
      description: 'Calculate straight-line geodesic Haversine distance between pickup and dropoff points.',
      inputSchema: CalculateTripDistanceInputSchema,
    },
    async (rawArgs) => {
      const startMs = Date.now();
      const parsed = CalculateTripDistanceInputSchema.safeParse(rawArgs);
      const traceId =
        parsed.success && parsed.data.traceId
          ? parsed.data.traceId
          : crypto.randomUUID();

      if (!parsed.success) {
        logToolCall(traceId, 'calculate_trip_distance', startMs, 'error');
        return toToolError({
          code: 'VALIDATION_ERROR',
          retryable: false,
          statusCode: 400,
          message: parsed.error.message,
        });
      }

      try {
        const result = service.calculateTripDistance(parsed.data);
        logToolCall(traceId, 'calculate_trip_distance', startMs, 'ok');
        return toToolSuccess(result);
      } catch (err) {
        logToolCall(traceId, 'calculate_trip_distance', startMs, 'error');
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

export function createApp(config: MobilityMcpConfig, pool: Pool): Express {
  const app = express();
  const service = new MobilityService(pool);

  // Payload limit: 64kb per spec
  app.use(express.json({ limit: '64kb' }));

  app.get('/health', async (_req: Request, res: Response) => {
    try {
      await pool.query('SELECT 1');
      res.status(200).json({
        status: 'healthy',
        service: 'mcp-mobility',
        dependency: {
          database: 'connected',
        },
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({
        status: 'unhealthy',
        service: 'mcp-mobility',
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
    const server = createMobilityMcpServer(service);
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
      console.error('[mcp-mobility] Error handling /mcp request:', err);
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
