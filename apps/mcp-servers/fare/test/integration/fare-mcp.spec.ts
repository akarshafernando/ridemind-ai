import http from 'node:http';
import net from 'node:net';
import { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../../src/server';
import { FareMcpConfig } from '../../src/config';

type MlMode = 'ok' | '500' | '400' | 'timeout' | 'unhealthy';

function createMockMlServer() {
  let mode: MlMode = 'ok';

  const server = http.createServer((req, res) => {
    if (req.url === '/health' && req.method === 'GET') {
      if (mode === 'unhealthy') {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'unhealthy' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'healthy' }));
      return;
    }

    if (req.url === '/v1/models/info' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          model_name: 'fare_prediction',
          active_version: 'v1.0.0-synthetic25k',
          model_type: 'linear_regression',
          is_stub: false,
          supported_regions: ['Manhattan, NY'],
        }),
      );
      return;
    }

    if (req.url === '/v1/explain/fare' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          model_version: 'v1.0.0-synthetic25k',
          explanation_method: 'linear_coefficients',
          is_stub: false,
          currency: 'USD',
          predicted_fare: 19.42,
          factors: [
            {
              feature: 'trip_distance_miles',
              value: 2.5,
              impact: 'positive',
              contribution_usd: 8.2,
              description: 'Distance contributes to fare.',
            },
          ],
          limitations: ['Trained on synthetic data.'],
        }),
      );
      return;
    }

    if (req.url === '/v1/anomalies/score' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          baseline_ref: 'v1.0.0-synthetic25k',
          model_version: 'v1.0.0-synthetic25k',
          is_stub: false,
          currency: 'USD',
          results: [
            {
              trip_id: 't1',
              anomaly_score: 0.08,
              is_anomalous: false,
              reason_codes: [],
              expected_fare: 19.42,
              ratio: 0.99,
            },
          ],
        }),
      );
      return;
    }

    if (req.url === '/v1/predict/fare' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        if (mode === 'timeout') {
          // Delay longer than ML_TIMEOUT_MS=500
          setTimeout(() => {
            if (!res.writableEnded) {
              res.writeHead(200, { 'content-type': 'application/json' });
              res.end(JSON.stringify({}));
            }
          }, 1200).unref();
          return;
        }
        if (mode === '500') {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ detail: 'Simulated ML Service internal error' }));
          return;
        }
        if (mode === '400') {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ detail: 'Invalid feature payload' }));
          return;
        }

        const parsed = JSON.parse(body || '{}') as { trip_distance_miles?: number };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            model_version: 'v1.0.0-synthetic25k',
            base_fare: 19.42,
            currency: 'USD',
            confidence_score: 0.71,
            is_stub: false,
            model_type: 'linear_regression',
            dataset_version: 'synthetic_25k.csv',
            calculated_features: {
              trip_distance_miles: parsed.trip_distance_miles ?? 1.5,
              is_peak_hour: true,
              pickup_hour_local: 12,
              pickup_day_of_week: 3,
              passenger_count: 2,
            },
          }),
        );
      });
      return;
    }

    res.writeHead(404);
    res.end();
  });

  return {
    server,
    setMode(next: MlMode) {
      mode = next;
    },
  };
}

function sendRawHttpWithDuplicateHeader(
  port: number,
  headers: string[],
  body: string,
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      const requestLines = [
        'POST /mcp HTTP/1.1',
        `Host: 127.0.0.1:${port}`,
        'Content-Type: application/json',
        `Content-Length: ${Buffer.byteLength(body, 'utf8')}`,
        'Connection: close',
        ...headers,
        '',
        body,
      ].join('\r\n');
      socket.write(requestLines);
    });

    let raw = '';
    socket.on('data', (chunk) => {
      raw += chunk.toString('utf8');
    });
    socket.on('end', () => {
      const [head, ...rest] = raw.split('\r\n\r\n');
      const statusLine = head.split('\r\n')[0] ?? '';
      const match = /HTTP\/\d\.\d\s+(\d+)/.exec(statusLine);
      resolve({
        statusCode: match ? parseInt(match[1], 10) : 0,
        body: rest.join('\r\n\r\n'),
      });
    });
    socket.on('error', reject);
  });
}

describe('Fare MCP Integration Tests', () => {
  const AUTH_TOKEN = 'test-mcp-secret-token';
  let mockMl: ReturnType<typeof createMockMlServer>;
  let mcpServer: http.Server;
  let mcpPort: number;
  let mcpUrl: string;

  beforeAll(async () => {
    mockMl = createMockMlServer();
    await new Promise<void>((resolve) => mockMl.server.listen(0, '127.0.0.1', resolve));
    const mlPort = (mockMl.server.address() as AddressInfo).port;

    const config: FareMcpConfig = {
      port: 0,
      mlServiceUrl: `http://127.0.0.1:${mlPort}`,
      mlTimeoutMs: 500,
      mcpAuthToken: AUTH_TOKEN,
      nodeEnv: 'test',
    };

    const app = createApp(config);
    mcpServer = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => mcpServer.once('listening', resolve));
    mcpPort = (mcpServer.address() as AddressInfo).port;
    mcpUrl = `http://127.0.0.1:${mcpPort}/mcp`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => mcpServer.close(() => resolve()));
    await new Promise<void>((resolve) => mockMl.server.close(() => resolve()));
  });

  beforeEach(() => {
    mockMl.setMode('ok');
  });

  async function createClient(token = AUTH_TOKEN): Promise<Client> {
    const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: {
        headers: {
          'x-mcp-token': token,
        },
      },
    });
    const client = new Client({ name: 'fare-test-client', version: '0.1.0' });
    await client.connect(transport);
    return client;
  }

  it('returns 200 on GET /health when ML is healthy and 503 when unhealthy', async () => {
    const okRes = await fetch(`http://127.0.0.1:${mcpPort}/health`);
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toMatchObject({
      status: 'healthy',
      service: 'mcp-fare',
      dependency: { mlService: 'connected' },
    });

    mockMl.setMode('unhealthy');
    const badRes = await fetch(`http://127.0.0.1:${mcpPort}/health`);
    expect(badRes.status).toBe(503);
    expect(await badRes.json()).toMatchObject({
      status: 'unhealthy',
      service: 'mcp-fare',
      dependency: { mlService: 'disconnected' },
    });
  });

  it('returns 405 on GET /mcp and DELETE /mcp', async () => {
    const getRes = await fetch(mcpUrl, {
      method: 'GET',
      headers: { 'x-mcp-token': AUTH_TOKEN },
    });
    expect(getRes.status).toBe(405);

    const delRes = await fetch(mcpUrl, {
      method: 'DELETE',
      headers: { 'x-mcp-token': AUTH_TOKEN },
    });
    expect(delRes.status).toBe(405);
  });

  it('rejects missing, empty, whitespace-only, invalid, and duplicate x-mcp-token headers with 401', async () => {
    const payload = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

    // Missing header
    const missing = await fetch(mcpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
    });
    expect(missing.status).toBe(401);

    // Empty header
    const empty = await fetch(mcpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-mcp-token': '' },
      body: payload,
    });
    expect(empty.status).toBe(401);

    // Whitespace-only header
    const whitespace = await fetch(mcpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-mcp-token': '   ' },
      body: payload,
    });
    expect(whitespace.status).toBe(401);

    // Invalid token
    const invalid = await fetch(mcpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-mcp-token': 'wrong-token' },
      body: payload,
    });
    expect(invalid.status).toBe(401);

    // Two separate x-mcp-token header lines sent over raw HTTP
    const duplicate = await sendRawHttpWithDuplicateHeader(
      mcpPort,
      [`x-mcp-token: ${AUTH_TOKEN}`, `x-mcp-token: ${AUTH_TOKEN}`],
      payload,
    );
    expect(duplicate.statusCode).toBe(401);
  });

  it('executes all 4 Fare MCP tools over POST /mcp', async () => {
    const client = await createClient();
    try {
      const estimateRes = await client.callTool({
        name: 'estimate_fare',
        arguments: {
          traceId: 'trace-int-1',
          pickup_latitude: 40.758,
          pickup_longitude: -73.9855,
          dropoff_latitude: 40.7614,
          dropoff_longitude: -73.9776,
          pickup_datetime: '2015-01-15T17:30:00Z',
          passenger_count: 2,
        },
      });
      expect(estimateRes.isError).toBeFalsy();
      const estimateData = JSON.parse(
        (estimateRes.content as Array<{ type: string; text: string }>)[0].text,
      );
      expect(estimateData).toMatchObject({
        model_version: 'v1.0.0-synthetic25k',
        base_fare: 19.42,
        currency: 'USD',
        is_stub: false,
        model_type: 'linear_regression',
      });

      const infoRes = await client.callTool({
        name: 'get_model_info',
        arguments: { traceId: 'trace-int-2' },
      });
      expect(infoRes.isError).toBeFalsy();
      const infoData = JSON.parse(
        (infoRes.content as Array<{ type: string; text: string }>)[0].text,
      );
      expect(infoData).toMatchObject({
        model_name: 'fare_prediction',
        active_version: 'v1.0.0-synthetic25k',
        is_stub: false,
      });

      const explainRes = await client.callTool({
        name: 'explain_fare_estimate',
        arguments: {
          traceId: 'trace-int-3',
          pickup_datetime: '2015-01-15T17:30:00Z',
          trip_distance_miles: 2.5,
          passenger_count: 2,
          predicted_fare: 18.5,
        },
      });
      expect(explainRes.isError).toBeFalsy();
      const explainData = JSON.parse(
        (explainRes.content as Array<{ type: string; text: string }>)[0].text,
      );
      expect(explainData).toMatchObject({
        explanation_method: 'linear_coefficients',
        is_stub: false,
        model_version: 'v1.0.0-synthetic25k',
        currency: 'USD',
      });

      const anomalyRes = await client.callTool({
        name: 'score_fare_anomaly',
        arguments: {
          traceId: 'trace-int-4',
          trips: [
            {
              trip_id: 't1',
              fare_amount: 15,
              trip_distance_miles: 3,
              pickup_datetime: '2015-01-15T12:00:00Z',
            },
          ],
        },
      });
      expect(anomalyRes.isError).toBeFalsy();
      const anomalyData = JSON.parse(
        (anomalyRes.content as Array<{ type: string; text: string }>)[0].text,
      );
      expect(anomalyData).toMatchObject({
        baseline_ref: 'v1.0.0-synthetic25k',
        is_stub: false,
        results: [{ trip_id: 't1', is_anomalous: false, expected_fare: 19.42 }],
      });
    } finally {
      await client.close();
    }
  });

  it('maps UPSTREAM_4XX (retryable: false), 500 (retryable: true), and timeout (retryable: true)', async () => {
    const client = await createClient();
    const args = {
      pickup_latitude: 40.758,
      pickup_longitude: -73.9855,
      dropoff_latitude: 40.7614,
      dropoff_longitude: -73.9776,
      pickup_datetime: '2015-01-15T17:30:00Z',
      passenger_count: 1,
    };

    try {
      mockMl.setMode('400');
      const res400 = await client.callTool({ name: 'estimate_fare', arguments: args });
      expect(res400.isError).toBe(true);
      expect(
        JSON.parse((res400.content as Array<{ type: string; text: string }>)[0].text),
      ).toMatchObject({
        code: 'UPSTREAM_4XX',
        retryable: false,
        statusCode: 400,
      });

      mockMl.setMode('500');
      const res500 = await client.callTool({ name: 'estimate_fare', arguments: args });
      expect(res500.isError).toBe(true);
      expect(
        JSON.parse((res500.content as Array<{ type: string; text: string }>)[0].text),
      ).toMatchObject({
        code: 'UPSTREAM_5XX',
        retryable: true,
        statusCode: 500,
      });

      mockMl.setMode('timeout');
      const resTimeout = await client.callTool({ name: 'estimate_fare', arguments: args });
      expect(resTimeout.isError).toBe(true);
      expect(
        JSON.parse((resTimeout.content as Array<{ type: string; text: string }>)[0].text),
      ).toMatchObject({
        code: 'UPSTREAM_TIMEOUT',
        retryable: true,
        statusCode: 504,
      });
    } finally {
      await client.close();
    }
  });
});
