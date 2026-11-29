import crypto from 'node:crypto';
import express, { Express, NextFunction, Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  EstimateFareInputSchema,
  ExplainFareEstimateInputSchema,
  GetModelInfoInputSchema,
  McpToolError,
  ScoreFareAnomalyInputSchema,
} from '@ridemind/contracts';
import { FareMcpConfig } from './config';
import { McpDomainError, MlGateway } from './ml-gateway';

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
    `[mcp-fare] [traceId: ${traceId}] tool=${toolName} durationMs=${durationMs} status=${status}`,
  );
}

function createFareMcpServer(gateway: MlGateway): McpServer {
  const server = new McpServer({
    name: 'ridemind-mcp-fare',
    version: '0.1.0',
  });

  server.registerTool(
    'estimate_fare',
    {
      description: 'Estimate a NYC taxi fare using the ML service.',
      inputSchema: EstimateFareInputSchema,
    },
    async (rawArgs) => {
      const startMs = Date.now();
      const parsed = EstimateFareInputSchema.safeParse(rawArgs);
      const traceId =
        parsed.success && parsed.data.traceId
          ? parsed.data.traceId
          : crypto.randomUUID();

      if (!parsed.success) {
        logToolCall(traceId, 'estimate_fare', startMs, 'error');
        return toToolError({
          code: 'VALIDATION_ERROR',
          retryable: false,
          statusCode: 400,
          message: parsed.error.message,
        });
      }

      try {
        const result = await gateway.estimateFare(parsed.data);
        logToolCall(traceId, 'estimate_fare', startMs, 'ok');
        return toToolSuccess(result);
      } catch (err) {
        logToolCall(traceId, 'estimate_fare', startMs, 'error');
        if (err instanceof McpDomainError) {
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
    'get_model_info',
    {
      description: 'Return active fare model version and metadata.',
      inputSchema: GetModelInfoInputSchema,
    },
    async (rawArgs) => {
      const startMs = Date.now();
      const parsed = GetModelInfoInputSchema.safeParse(rawArgs ?? {});
      const traceId =
        parsed.success && parsed.data.traceId
          ? parsed.data.traceId
          : crypto.randomUUID();

      if (!parsed.success) {
        logToolCall(traceId, 'get_model_info', startMs, 'error');
        return toToolError({
          code: 'VALIDATION_ERROR',
          retryable: false,
          statusCode: 400,
          message: parsed.error.message,
        });
      }

      try {
        const result = await gateway.getModelInfo();
        logToolCall(traceId, 'get_model_info', startMs, 'ok');
        return toToolSuccess(result);
      } catch (err) {
        logToolCall(traceId, 'get_model_info', startMs, 'error');
        if (err instanceof McpDomainError) {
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
    'explain_fare_estimate',
    {
      description: 'Explain a fare estimate using the active model feature contributions.',
      inputSchema: ExplainFareEstimateInputSchema,
    },
    async (rawArgs) => {
      const startMs = Date.now();
      const parsed = ExplainFareEstimateInputSchema.safeParse(rawArgs);
      const traceId =
        parsed.success && parsed.data.traceId
          ? parsed.data.traceId
          : crypto.randomUUID();

      if (!parsed.success) {
        logToolCall(traceId, 'explain_fare_estimate', startMs, 'error');
        return toToolError({
          code: 'VALIDATION_ERROR',
          retryable: false,
          statusCode: 400,
          message: parsed.error.message,
        });
      }

      try {
        const result = await gateway.explainFare(parsed.data);
        logToolCall(traceId, 'explain_fare_estimate', startMs, 'ok');
        return toToolSuccess(result);
      } catch (err) {
        logToolCall(traceId, 'explain_fare_estimate', startMs, 'error');
        if (err instanceof McpDomainError) return toToolError(err.toolError);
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
    'score_fare_anomaly',
    {
      description: 'Score a bounded batch of trips (1..20) against the active fare model.',
      inputSchema: ScoreFareAnomalyInputSchema,
    },
    async (rawArgs) => {
      const startMs = Date.now();
      const parsed = ScoreFareAnomalyInputSchema.safeParse(rawArgs);
      const traceId =
        parsed.success && parsed.data.traceId
          ? parsed.data.traceId
          : crypto.randomUUID();

      if (!parsed.success) {
        logToolCall(traceId, 'score_fare_anomaly', startMs, 'error');
        return toToolError({
          code: 'VALIDATION_ERROR',
          retryable: false,
          statusCode: 400,
          message: parsed.error.message,
        });
      }

      try {
        const result = await gateway.scoreAnomalies(parsed.data);
        logToolCall(traceId, 'score_fare_anomaly', startMs, 'ok');
        return toToolSuccess(result);
      } catch (err) {
        logToolCall(traceId, 'score_fare_anomaly', startMs, 'error');
        if (err instanceof McpDomainError) return toToolError(err.toolError);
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

export function createApp(config: FareMcpConfig): Express {
  const app = express();
  const gateway = new MlGateway(config.mlServiceUrl, config.mlTimeoutMs);

  app.use(express.json({ limit: '64kb' }));

  // Handle payload size limit errors cleanly
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (
      typeof err === 'object' &&
      err !== null &&
      ('type' in err && (err as { type?: string }).type === 'entity.too.large' ||
        'status' in err && (err as { status?: number }).status === 413)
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
    const health = await gateway.checkHealth();
    const statusCode = health.healthy ? 200 : 503;
    res.status(statusCode).json({
      status: health.healthy ? 'healthy' : 'unhealthy',
      service: 'mcp-fare',
      dependency: {
        mlService: health.healthy ? 'connected' : 'disconnected',
      },
      timestamp: new Date().toISOString(),
    });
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
    const server = createFareMcpServer(gateway);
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
      console.error('[mcp-fare] Error handling /mcp request:', err);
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
