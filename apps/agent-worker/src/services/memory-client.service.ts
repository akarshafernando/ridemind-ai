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

  private async getClient(): Promise<Client> {
    if (this.client) return this.client;
    const transport = new StreamableHTTPClientTransport(new URL(this.url), {
      requestInit: { headers: this.headers },
    });
    const client = new Client({ name: 'agent-worker-memory-client', version: '0.1.0' });
    try {
      await client.connect(transport);
      this.client = client;
      this.transport = transport;
      return client;
    } catch (err) {
      await transport.close().catch(() => undefined);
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
    const client = await this.getClient();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Memory MCP ${name} timed out after ${this.timeoutMs}ms`)),
        this.timeoutMs,
      );
    });
    try {
      const raw = (await Promise.race([
        client.callTool({ name, arguments: input as Record<string, unknown> }),
        timeout,
      ])) as CallToolResult;
      if (raw.isError) {
        const text = raw.content?.[0]?.type === 'text' ? raw.content[0].text : 'Unknown memory tool error';
        throw new Error(`Memory MCP ${name} failed: ${text}`);
      }
      const text = raw.content?.[0]?.type === 'text' ? raw.content[0].text : '';
      return outputSchema.parse(JSON.parse(text));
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
