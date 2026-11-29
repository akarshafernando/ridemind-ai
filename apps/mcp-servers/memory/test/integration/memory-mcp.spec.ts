import http from 'node:http';
import { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { assertSafeTestDatabase, createPgPool, MemoryRepository } from '@ridemind/database';
import { loadConfig, MemoryMcpConfig } from '../../src/config';
import { createApp } from '../../src/server';

function loadRepoEnv(): void {
  const envPath = path.resolve(__dirname, '../../../../.env');
  if (!fs.existsSync(envPath)) return;
  for (const rawLine of fs.readFileSync(envPath, 'utf-8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    const value = line.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) process.env[key] = value;
  }
}
loadRepoEnv();

const AUTH_TOKEN = 'test-memory-secret-token';
const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://ridemind:ridemind_local_password@localhost:5434/ridemind?schema=public';
const SCOPE_A = { scopeType: 'tenant', scopeId: `mcp-mem-a-${process.pid}` };
const SCOPE_B = { scopeType: 'tenant', scopeId: `mcp-mem-b-${process.pid}` };

type ToolResult = {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
};

function payload(result: ToolResult): Record<string, unknown> {
  return JSON.parse(result.content[0].text) as Record<string, unknown>;
}

function rpcResult(body: string): ToolResult {
  const dataLine = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith('data: '));
  const parsed = JSON.parse(dataLine ? dataLine.slice('data: '.length) : body) as {
    result: ToolResult;
  };
  return parsed.result;
}

/** Node's client preserves duplicate headers that undici/fetch joins. */
function postJsonRpc(
  endpoint: string,
  headers: http.OutgoingHttpHeaders,
  body: unknown,
): Promise<{ status: number; body: string }> {
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      endpoint,
      {
        method: 'POST',
        headers: {
          ...headers,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'content-length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
      },
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

describe('Memory MCP Server', () => {
  let pool: Pool;
  let repository: MemoryRepository;
  let server: http.Server;
  let url: string;
  const createdIds: string[] = [];

  async function connectWithHeaders(headers: HeadersInit): Promise<{
    client: Client;
    transport: StreamableHTTPClientTransport;
  }> {
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers },
    });
    const client = new Client({ name: 'test-memory-client', version: '0.1.0' });
    await client.connect(transport);
    return { client, transport };
  }

  async function connect(scope: { scopeType: string; scopeId: string }): Promise<{
    client: Client;
    transport: StreamableHTTPClientTransport;
  }> {
    return connectWithHeaders({
      'x-mcp-token': AUTH_TOKEN,
      'x-ridemind-scope-type': scope.scopeType,
      'x-ridemind-scope-id': scope.scopeId,
    });
  }

  beforeAll(async () => {
    pool = createPgPool({
      connectionString: DATABASE_URL,
      statementTimeoutMs: 3000,
      max: 5,
    });
    await assertSafeTestDatabase(pool);
    repository = new MemoryRepository(pool);
    const config: MemoryMcpConfig = {
      port: 0,
      databaseUrl: DATABASE_URL,
      statementTimeoutMs: 3000,
      poolMax: 5,
      mcpAuthToken: AUTH_TOKEN,
      nodeEnv: 'test',
    };
    const app = createApp(config, pool);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  });

  afterAll(async () => {
    if (createdIds.length > 0) {
      await pool.query('DELETE FROM memory_items WHERE id = ANY($1::uuid[])', [createdIds]);
    }
    await pool.query('DELETE FROM memory_items WHERE scope_id LIKE $1', ['mcp-mem-%']);
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (pool) await pool.end();
  });

  it('reports database health and rejects invalid scope headers', async () => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/health`);
    expect(res.status).toBe(200);

    const bad = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-mcp-token': AUTH_TOKEN, 'x-ridemind-scope-id': 'bad id' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(bad.status).toBe(400);

    const unauthenticated = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ridemind-scope-type': 'global' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(unauthenticated.status).toBe(401);

    const rpcBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const jsonRpcHeaders = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    for (const scopeHeaders of [
      { 'x-ridemind-scope-type': 'bad' },
      { 'x-ridemind-scope-type': 'tenant', 'x-ridemind-scope-id': 'bad id' },
      { 'x-ridemind-scope-type': 'tenant' },
    ]) {
      const malformed = await fetch(url, {
        method: 'POST',
        headers: { ...jsonRpcHeaders, 'x-mcp-token': AUTH_TOKEN, ...scopeHeaders },
        body: rpcBody,
      });
      expect(malformed.status).toBe(400);
    }

    const defaultScope = await fetch(url, {
      method: 'POST',
      headers: { ...jsonRpcHeaders, 'x-mcp-token': AUTH_TOKEN },
      body: rpcBody,
    });
    expect(defaultScope.status).toBe(200);
  });

  it('creates a candidate, keeps it unsearchable until curated, and isolates scopes', async () => {
    const { client, transport } = await connect(SCOPE_A);
    try {
      const saved = payload(
        (await client.callTool({
          name: 'save_memory_candidate',
          arguments: {
            traceId: 'mcp-memory-test',
            memoryType: 'semantic',
            title: 'Times Square taxi baseline',
            content: 'Historical synthetic taxi fares near Times Square cluster around moderate values.',
            metadata: { source: 'synthetic_25k.csv' },
            // Attempted privilege escalation: must be ignored.
            scopeType: 'global',
            scopeId: '',
          },
        })) as ToolResult,
      );
      const memory = saved.memory as { id: string; scopeType: string; scopeId: string; status: string };
      createdIds.push(memory.id);
      expect(memory.status).toBe('candidate');
      expect(memory.scopeType).toBe('tenant');
      expect(memory.scopeId).toBe(SCOPE_A.scopeId);

      const before = payload(
        (await client.callTool({
          name: 'search_memory',
          arguments: { traceId: 'mcp-memory-test', query: 'Times Square taxi baseline fares' },
        })) as ToolResult,
      );
      expect(before.count).toBe(0);

      expect(await repository.activate(memory.id, { scopeType: 'tenant', scopeId: SCOPE_A.scopeId })).toBe(true);

      const after = payload(
        (await client.callTool({
          name: 'search_memory',
          arguments: {
            traceId: 'mcp-memory-test',
            query: 'Times Square taxi baseline fares',
            // Attempted privilege escalation through tool arguments.
            scopeType: 'global',
            scopeId: '',
          },
        })) as ToolResult,
      );
      expect(after.count).toBe(1);
      expect(after.scope).toEqual({ scopeType: 'tenant', scopeId: SCOPE_A.scopeId });
    } finally {
      await transport.close();
      await client.close();
    }

    const { client: other, transport: otherTransport } = await connect(SCOPE_B);
    try {
      const result = payload(
        (await other.callTool({
          name: 'search_memory',
          arguments: { traceId: 'mcp-memory-test', query: 'Times Square taxi baseline fares' },
        })) as ToolResult,
      );
      expect(result.count).toBe(0);
      expect(result.scope).toEqual({ scopeType: 'tenant', scopeId: SCOPE_B.scopeId });
    } finally {
      await otherTransport.close();
      await other.close();
    }
  });

  it('uses the first duplicate scope header and ignores scope tool arguments', async () => {
    const res = await postJsonRpc(
      url,
      {
        'x-mcp-token': AUTH_TOKEN,
        'x-ridemind-scope-type': ['tenant', 'global'],
        'x-ridemind-scope-id': [SCOPE_A.scopeId, SCOPE_B.scopeId],
      },
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'search_memory',
          arguments: {
            traceId: 'mcp-memory-test',
            query: 'Times Square taxi baseline fares',
            scopeType: 'global',
            scopeId: '',
          },
        },
      },
    );
    expect(res.status).toBe(200);
    expect(payload(rpcResult(res.body)).scope).toEqual({
      scopeType: 'tenant',
      scopeId: SCOPE_A.scopeId,
    });
  });

  it('reads only approved procedures and can forget a scoped memory', async () => {
    const procedureId = `fare_test_${process.pid}`;
    await pool.query(
      `INSERT INTO procedures (procedure_id, version, status, content, allowed_tools)
       VALUES ($1, 1, 'approved', '{"steps":["validate","compare"]}'::jsonb, '{get_trip_summary}')
       ON CONFLICT DO NOTHING`,
      [procedureId],
    );
    const { client, transport } = await connect({ scopeType: 'global', scopeId: '' });
    try {
      const procedure = payload(
        (await client.callTool({
          name: 'get_procedure',
          arguments: { traceId: 'mcp-memory-test', procedureId },
        })) as ToolResult,
      );
      expect((procedure.procedure as { version: number }).version).toBe(1);
    } finally {
      await transport.close();
      await client.close();
    }
    await pool.query('DELETE FROM procedures WHERE procedure_id = $1', [procedureId]);

    const memoryId = createdIds[0];
    const { client: scoped, transport: scopedTransport } = await connect(SCOPE_A);
    try {
      const forgotten = payload(
        (await scoped.callTool({
          name: 'forget_memory',
          arguments: { traceId: 'mcp-memory-test', memoryId },
        })) as ToolResult,
      );
      expect(forgotten.deleted).toBe(true);
    } finally {
      await scopedTransport.close();
      await scoped.close();
    }
  });
});

describe('Memory MCP production configuration', () => {
  it('refuses an empty MCP_AUTH_TOKEN when NODE_ENV=production', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        MCP_AUTH_TOKEN: '   ',
        DATABASE_URL: 'postgresql://ridemind:ridemind_local_password@localhost:5434/ridemind?schema=public',
      }),
    ).toThrow('MCP_AUTH_TOKEN must be non-empty when NODE_ENV=production');
  });
});
