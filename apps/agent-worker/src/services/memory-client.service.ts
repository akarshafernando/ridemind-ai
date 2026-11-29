import { performance } from 'node:perf_hooks';
import { metrics } from '@ridemind/observability';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  ForgetMemoryInputSchema,
  GetInvestigationHistoryInputSchema,
  GetProcedureInputSchema,
  InvestigationHistoryItemSchema,
  MemoryRecordSchema,
  MemoryScopeTypeSchema,
  ProcedureSchema,
  SaveMemoryCandidateInputSchema,
  SearchMemoryInputSchema,
} from '@ridemind/contracts';

/**
 * Typed, scope-bound client for the Phase 3 memory MCP server.
 *
 * Memory access is best-effort: a memory outage must never fail an
 * investigation. Callers wrap these methods in their own catch/log blocks.
 */
export interface MemoryClientConfig {
  url?: string;
  mcpAuthToken?: string;
  timeoutMs?: number;
  scopeType?: z.infer<typeof MemoryScopeTypeSchema>;
  scopeId?: string;
}

const SaveResultSchema = z.object({
  status: z.literal('candidate'),
  memory: MemoryRecordSchema,
  note: z.string(),
});
const SearchResultSchema = z.object({
  scope: z.object({ scopeType: z.string(), scopeId: z.string() }),
  count: z.number().int().nonnegative(),
  memories: z.array(MemoryRecordSchema),
});
const HistoryResultSchema = z.object({
  scope: z.object({ scopeType: z.string(), scopeId: z.string() }),
  history: z.array(InvestigationHistoryItemSchema),
});
const ProcedureResultSchema = z.object({
  procedure: ProcedureSchema.nullable(),
  note: z.string(),
});
const ForgetResultSchema = z.object({
  memoryId: z.string().uuid(),
  deleted: z.boolean(),
});

export type MemoryClient = Pick<
  MemoryClientService,
  'searchMemory' | 'saveCandidate' | 'getHistory' | 'getProcedure' | 'forget'
>;

export class MemoryClientService {
  private readonly url: string;
  private readonly headers: Record<string, string>;
  private readonly timeoutMs: number;
  private client: Client | null = null;
  private transport: StreamableHTTPClientTransport | null = null;

  constructor(config: MemoryClientConfig = {}) {
    this.url = config.url ?? process.env.MEMORY_MCP_URL ?? 'http://127.0.0.1:3004/mcp';
    const token = config.mcpAuthToken ?? process.env.MCP_AUTH_TOKEN ?? '';
    const scopeType = config.scopeType ?? (process.env.MEMORY_SCOPE_TYPE as 'global') ?? 'global';
    const scopeId = config.scopeId ?? process.env.MEMORY_SCOPE_ID ?? '';
    const parsedScope = MemoryScopeTypeSchema.safeParse(scopeType);
    if (!parsedScope.success) {
      throw new Error(`Invalid MEMORY_SCOPE_TYPE: ${scopeType}`);
    }
    this.headers = {
      'x-ridemind-scope-type': parsedScope.data,
      'x-ridemind-scope-id': scopeId,
    };
    if (token.trim().length > 0) {
      this.headers['x-mcp-token'] = token;
    }
    const rawTimeout = config.timeoutMs ?? Number.parseInt(process.env.MCP_TIMEOUT_MS ?? '5000', 10);
    this.timeoutMs = Number.isInteger(rawTimeout) && rawTimeout > 0 ? rawTimeout : 5000;
  }

  private async resetClient(transport?: StreamableHTTPClientTransport | null): Promise<void> {
    const target = transport ?? this.transport;
    this.client = null;
    this.transport = null;
    await target?.close().catch(() => undefined);
  }

  private async getClient(): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
    if (this.client && this.transport) {
      return { client: this.client, transport: this.transport };
    }
    const transport = new StreamableHTTPClientTransport(new URL(this.url), {
      requestInit: { headers: this.headers },
    });
    const client = new Client({ name: 'agent-worker-memory-client', version: '0.1.0' });
    // Expose transport before connect so a timeout can close a hung handshake.
    this.transport = transport;
    this.client = null;
    try {
      await client.connect(transport);
      this.client = client;
      return { client, transport };
    } catch (err) {
      await this.resetClient(transport);
      throw err;
    }
  }

  private async call<T>(
    name: string,
    inputSchema: z.ZodTypeAny,
    outputSchema: z.ZodType<T>,
    args: unknown,
  ): Promise<T> {
    const startedAt = performance.now();
    const input = inputSchema.parse(args);
    let timer: NodeJS.Timeout | undefined;
    let activeTransport: StreamableHTTPClientTransport | null = null;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        void this.resetClient(activeTransport);
        reject(new Error(`Memory MCP ${name} timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);
    });
    try {
      const operation = (async () => {
        const { client, transport } = await this.getClient();
        activeTransport = transport;
        return (await client.callTool({
          name,
          arguments: input as Record<string, unknown>,
        })) as CallToolResult;
      })();

      const raw = await Promise.race([operation, timeout]);
      if (raw.isError) {
        const text = raw.content?.[0]?.type === 'text' ? raw.content[0].text : 'Unknown memory tool error';
        throw new Error(`Memory MCP ${name} failed: ${text}`);
      }
      const text = raw.content?.[0]?.type === 'text' ? raw.content[0].text : '';
      return outputSchema.parse(JSON.parse(text));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('timed out')) {
        throw err;
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      if (name === 'search_memory') {
        metrics.observe(
          'rm_memory_search_duration_ms',
          performance.now() - startedAt,
        );
      }
    }
  }

  searchMemory(args: z.input<typeof SearchMemoryInputSchema>) {
    return this.call('search_memory', SearchMemoryInputSchema, SearchResultSchema, args);
  }

  saveCandidate(args: z.input<typeof SaveMemoryCandidateInputSchema>) {
    return this.call('save_memory_candidate', SaveMemoryCandidateInputSchema, SaveResultSchema, args);
  }

  getHistory(args: z.input<typeof GetInvestigationHistoryInputSchema>) {
    return this.call('get_investigation_history', GetInvestigationHistoryInputSchema, HistoryResultSchema, args);
  }

  getProcedure(args: z.input<typeof GetProcedureInputSchema>) {
    return this.call('get_procedure', GetProcedureInputSchema, ProcedureResultSchema, args);
  }

  forget(args: z.input<typeof ForgetMemoryInputSchema>) {
    return this.call('forget_memory', ForgetMemoryInputSchema, ForgetResultSchema, args);
  }

  async close(): Promise<void> {
    await this.transport?.close().catch(() => undefined);
    this.client = null;
    this.transport = null;
  }
}
