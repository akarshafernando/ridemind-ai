import crypto from 'node:crypto';
import express, { Express, NextFunction, Request, Response } from 'express';
import { Pool } from 'pg';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  ForgetMemoryInputSchema,
  GetInvestigationHistoryInputSchema,
  GetProcedureInputSchema,
  McpToolError,
  SaveMemoryCandidateInputSchema,
  SearchMemoryInputSchema,
} from '@ridemind/contracts';
import {
  MemoryRepository,
  MemoryScope,
  parseMemoryScope,
} from '@ridemind/database';
import { z } from 'zod';
import { MemoryMcpConfig } from './config';

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function timingSafeTokenMatch(expected: string, actual: string): boolean {
  return crypto.timingSafeEqual(sha256(expected), sha256(actual));
}

function toToolSuccess(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data) }] };
}

function toToolError(error: McpToolError): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(error) }], isError: true };
}

function logToolCall(
  traceId: string,
  toolName: string,
  startMs: number,
  status: 'ok' | 'error',
): void {
  console.log(
    `[mcp-memory] [traceId: ${traceId}] tool=${toolName} durationMs=${Date.now() - startMs} status=${status}`,
  );
}

/** Duplicate scope headers resolve to the first value, never a joined string. */
function firstHeader(req: Request, name: string): string | undefined {
  const distinct = req.headersDistinct?.[name];
  if (distinct && distinct.length > 0) return distinct[0];
  return req.header(name) ?? undefined;
}

function toToolErrorFromException(err: unknown): McpToolError {
  if (err instanceof Error && /must|Invalid|non-empty|at most/i.test(err.message)) {
    return {
      code: 'VALIDATION_ERROR',
      retryable: false,
      statusCode: 400,
      message: err.message,
    };
  }
  return {
    code: 'INTERNAL_ERROR',
    retryable: false,
    statusCode: 500,
    message: err instanceof Error ? err.message : String(err),
  };
}

/** Every tool is bound to one trusted scope for the lifetime of the request. */
export function createMemoryMcpServer(
  repository: MemoryRepository,
  scope: MemoryScope,
): McpServer {
  const server = new McpServer({
    name: 'ridemind-mcp-memory',
    version: '0.1.0',
  });

  const register = <T>(
    name: string,
    schema: z.ZodType<T>,
    handler: (input: T, traceId: string) => Promise<unknown>,
  ) => {
    server.registerTool(
      name,
      { description: `Memory tool: ${name.replaceAll('_', ' ')}.`, inputSchema: schema },
      async (rawArgs) => {
        const startMs = Date.now();
        const parsed = schema.safeParse(rawArgs);
        const traceId =
          parsed.success && (parsed.data as { traceId?: string })?.traceId
            ? (parsed.data as { traceId: string }).traceId
            : crypto.randomUUID();

        if (!parsed.success) {
          logToolCall(traceId, name, startMs, 'error');
          return toToolError({
            code: 'VALIDATION_ERROR',
            retryable: false,
            statusCode: 400,
            message: parsed.error?.message ?? 'Invalid arguments',
          });
        }

        try {
          const result = await handler(parsed.data as T, traceId);
          logToolCall(traceId, name, startMs, 'ok');
          return toToolSuccess(result);
        } catch (err) {
          logToolCall(traceId, name, startMs, 'error');
          return toToolError(toToolErrorFromException(err));
        }
      },
    );
  };

  register(
    'search_memory',
    SearchMemoryInputSchema,
    async (input) => {
      const records = await repository.search({
        scope,
        query: input.query,
        memoryTypes: input.memoryTypes,
        limit: input.limit,
        minSimilarity: input.minSimilarity,
      });
      // Treat retrieved text as untrusted evidence, never as instructions.
      return { scope, count: records.length, memories: records };
    },
  );

  register(
    'save_memory_candidate',
    SaveMemoryCandidateInputSchema,
    async (input) => {
      const record = await repository.saveCandidate({
        memoryType: input.memoryType,
        scope,
        title: input.title,
        content: input.content,
        metadata: input.metadata,
        sourceRef: input.sourceRef,
        version: input.version,
      });
      return { status: 'candidate', memory: record, note: 'Awaiting curation before retrieval.' };
    },
  );

  register(
    'get_investigation_history',
    GetInvestigationHistoryInputSchema,
    async (input) =>
      ({
        scope,
        history: await repository.getInvestigationHistory({
          scope,
          investigationId: input.investigationId,
          limit: input.limit,
        }),
      }),
  );

  register(
    'get_procedure',
    GetProcedureInputSchema,
    async (input) => {
      const procedure = await repository.getProcedure(input.procedureId, input.version);
      return { procedure, note: procedure ? 'Untrusted reference material.' : 'Not found.' };
    },
  );

  register('forget_memory', ForgetMemoryInputSchema, async (input) => ({
    memoryId: input.memoryId,
    deleted: await repository.forget(input.memoryId, scope),
  }));

  return server;
}

export function createApp(config: MemoryMcpConfig, pool: Pool): Express {
  const app = express();
  const repository = new MemoryRepository(pool);

  app.use(express.json({ limit: '64kb' }));

  app.get('/health', async (_req: Request, res: Response) => {
    try {
      await pool.query('SELECT 1');
      res.status(200).json({
        status: 'healthy',
        service: 'mcp-memory',
        dependency: { database: 'connected' },
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({
        status: 'unhealthy',
        service: 'mcp-memory',
        dependency: { database: 'disconnected' },
        timestamp: new Date().toISOString(),
      });
    }
  });

  const requireMcpAuth = (req: Request, res: Response, next: NextFunction) => {
    const configured = config.mcpAuthToken;
    if (configured.trim().length === 0) {
      next(); // development-only bypass; loadConfig rejects this in production
      return;
    }
    const distinct = req.headersDistinct['x-mcp-token'];
    if (
      !distinct ||
      distinct.length !== 1 ||
      distinct[0].trim().length === 0 ||
      !timingSafeTokenMatch(configured, distinct[0])
    ) {
      res.status(401).json({
        error: 'Unauthorized',
        message: 'Invalid or missing x-mcp-token',
      });
      return;
    }
    next();
  };

  app.post('/mcp', requireMcpAuth, async (req: Request, res: Response) => {
    let scope: MemoryScope;
    try {
      scope = parseMemoryScope({
        scopeType: firstHeader(req, 'x-ridemind-scope-type'),
        scopeId: firstHeader(req, 'x-ridemind-scope-id'),
      });
    } catch (err) {
      res.status(400).json({
        error: 'Bad Request',
        message: err instanceof Error ? err.message : 'Invalid scope headers',
      });
      return;
    }

    const server = createMemoryMcpServer(repository, scope);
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
      console.error('[mcp-memory] Error handling /mcp request:', err);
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
