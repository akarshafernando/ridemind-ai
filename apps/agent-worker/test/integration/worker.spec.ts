/**
 * McpClientService integration tests.
 *
 * These tests verify the error-mapping logic inside McpClientService
 * (parseToolResponse + mapCallError) by mocking the MCP SDK's Client
 * and StreamableHTTPClientTransport so no real MCP server or JSON-RPC
 * handshake is required.
 *
 * Environment: MCP_TIMEOUT_MS=1000, BULLMQ_BACKOFF_DELAY_MS=100,
 * Jest timeout 10000ms (derived worst-case retry duration ≤ 6.3s).
 */

import { UnrecoverableError } from 'bullmq';

// ── Mock MCP SDK before importing McpClientService ──────────────────────────
const mockCallTool = jest.fn();
const mockConnect = jest.fn().mockResolvedValue(undefined);
const mockTransportClose = jest.fn();

jest.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: jest.fn().mockImplementation(() => ({
    connect: mockConnect,
    callTool: mockCallTool,
    close: jest.fn().mockResolvedValue(undefined),
  })),
}));

jest.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: jest.fn().mockImplementation(() => ({
    close: mockTransportClose,
  })),
}));

jest.mock('@ridemind/database', () => ({
  getPrismaClient: jest.fn(),
  createPgPool: jest.fn(),
}));

import { McpClientService } from '../../src/services/mcp-client.service';

jest.setTimeout(10000);

describe('McpClientService Integration Tests', () => {
  let mcpClient: McpClientService;

  beforeAll(() => {
    mcpClient = new McpClientService({
      fareMcpUrl: 'http://127.0.0.1:3001/mcp',
      mobilityMcpUrl: 'http://127.0.0.1:3003/mcp',
      mcpAuthToken: 'secret-token',
      timeoutMs: 1000,
    });
  });

  afterAll(async () => {
    await mcpClient.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockConnect.mockResolvedValue(undefined);
  });

  // ── 1. Happy-path: get_trips_near_point ──────────────────────────────────
  it('calls get_trips_near_point successfully and parses output', async () => {
    mockCallTool.mockResolvedValueOnce({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            dataset: 'synthetic_25k.csv',
            unit: 'USD',
            searchRadiusMeters: 500,
            tripCount: 42,
            averageFare: 16.5,
          }),
        },
      ],
    });

    const res = await mcpClient.getTripsNearPoint({
      traceId: 'trace-unit-1',
      latitude: 40.758,
      longitude: -73.9855,
      radiusMeters: 500,
      includeTrips: false,
    });

    expect(res.tripCount).toBe(42);
    expect(res.averageFare).toBe(16.5);
    expect(mockCallTool).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'get_trips_near_point',
      }),
    );
  });

  // ── 2. Happy-path: estimate_fare ─────────────────────────────────────────
  it('calls estimate_fare successfully and parses output', async () => {
    mockCallTool.mockResolvedValueOnce({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            dataset: 'synthetic_25k.csv',
            model_version: 'v1.0.0-synthetic25k',
            base_fare: 19.42,
            currency: 'USD',
            confidence_score: 0.71,
            is_stub: false,
            model_type: 'linear_regression',
            calculated_features: {
              trip_distance_miles: 1.5,
              is_peak_hour: false,
              pickup_hour_local: 10,
              pickup_day_of_week: 0,
              passenger_count: 1,
            },
          }),
        },
      ],
    });

    const res = await mcpClient.estimateFare({
      traceId: 'trace-unit-2',
      pickup_latitude: 40.758,
      pickup_longitude: -73.9855,
      dropoff_latitude: 40.7484,
      dropoff_longitude: -73.9857,
      pickup_datetime: '2026-11-24T10:00:00Z',
      passenger_count: 1,
      trip_distance_miles: 1.5,
    });

    expect(res.base_fare).toBe(19.42);
    expect(res.model_version).toBe('v1.0.0-synthetic25k');
  });

  // ── 3. Auth: 401 → UnrecoverableError ────────────────────────────────────
  it('throws UnrecoverableError when connection fails with 401 Unauthorized', async () => {
    // Reset internal client so getFareClient / getMobilityClient will reconnect
    await mcpClient.close();
    mockConnect.mockRejectedValueOnce(new Error('HTTP 401 Unauthorized'));

    await expect(
      mcpClient.getTripsNearPoint({
        traceId: 'trace-401',
        latitude: 40.758,
        longitude: -73.9855,
      }),
    ).rejects.toThrow(UnrecoverableError);
  });

  // ── 4. Non-retryable McpToolError → UnrecoverableError ───────────────────
  it('throws UnrecoverableError on non-retryable McpToolError (VALIDATION_ERROR)', async () => {
    mockCallTool.mockResolvedValueOnce({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            code: 'VALIDATION_ERROR',
            retryable: false,
            statusCode: 400,
            message: 'Invalid coordinate values',
          }),
        },
      ],
      isError: true,
    });

    await expect(
      mcpClient.getTripsNearPoint({
        traceId: 'trace-bad-val',
        latitude: 40.758,
        longitude: -73.9855,
      }),
    ).rejects.toThrow(UnrecoverableError);
  });

  // ── 5. Retryable McpToolError → plain Error (BullMQ retries) ─────────────
  it('rethrows retryable McpToolError (UPSTREAM_TIMEOUT, retryable: true)', async () => {
    mockCallTool.mockResolvedValueOnce({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            code: 'UPSTREAM_TIMEOUT',
            retryable: true,
            statusCode: 504,
            message: 'ML service timed out',
          }),
        },
      ],
      isError: true,
    });

    await expect(
      mcpClient.estimateFare({
        traceId: 'trace-timeout',
        pickup_latitude: 40.758,
        pickup_longitude: -73.9855,
        dropoff_latitude: 40.7484,
        dropoff_longitude: -73.9857,
        pickup_datetime: '2026-11-24T10:00:00Z',
        passenger_count: 1,
        trip_distance_miles: 1.0,
      }),
    ).rejects.toThrow(/MCP Retryable error \[UPSTREAM_TIMEOUT\]/);
  });

  // ── 6. RESPONSE_VALIDATION_ERROR on malformed JSON ───────────────────────
  it('throws UnrecoverableError on RESPONSE_VALIDATION_ERROR (malformed JSON)', async () => {
    mockCallTool.mockResolvedValueOnce({
      content: [
        {
          type: 'text',
          text: 'not-a-valid-json',
        },
      ],
    });

    await expect(
      mcpClient.getTripsNearPoint({
        traceId: 'trace-malformed',
        latitude: 40.758,
        longitude: -73.9855,
      }),
    ).rejects.toThrow(UnrecoverableError);
  });

  // ── 7. MCP timeout → retryable Error ─────────────────────────────────────
  it('rethrows timeout error for BullMQ retry when MCP call exceeds MCP_TIMEOUT_MS', async () => {
    // Create a client with very short timeout
    const fastTimeoutClient = new McpClientService({
      fareMcpUrl: 'http://127.0.0.1:3001/mcp',
      mobilityMcpUrl: 'http://127.0.0.1:3003/mcp',
      mcpAuthToken: 'secret-token',
      timeoutMs: 50,
    });

    // callTool takes longer than the timeout
    mockCallTool.mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve({
        content: [{ type: 'text', text: '{}' }],
      }), 200)),
    );

    try {
      await expect(
        fastTimeoutClient.getTripsNearPoint({
          traceId: 'trace-slow',
          latitude: 40.758,
          longitude: -73.9855,
        }),
      ).rejects.toThrow(/timed out after 50ms/);
    } finally {
      await fastTimeoutClient.close();
    }
  });

  // ── 8. Transport failure → reset client, rethrow for retry ───────────────
  it('resets client and rethrows on transport failure (ECONNREFUSED)', async () => {
    mockCallTool.mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:3003'));

    await expect(
      mcpClient.getTripsNearPoint({
        traceId: 'trace-connrefused',
        latitude: 40.758,
        longitude: -73.9855,
      }),
    ).rejects.toThrow(/ECONNREFUSED/);

    // After transport failure, next call triggers reconnect (mockConnect called again)
    mockConnect.mockResolvedValueOnce(undefined);
    mockCallTool.mockResolvedValueOnce({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            dataset: 'synthetic_25k.csv',
            unit: 'USD',
            searchRadiusMeters: 500,
            tripCount: 1,
            averageFare: 10.0,
          }),
        },
      ],
    });

    const res = await mcpClient.getTripsNearPoint({
      traceId: 'trace-reconnect',
      latitude: 40.758,
      longitude: -73.9855,
    });
    expect(res.tripCount).toBe(1);
  });

  // ── 9. JSON-RPC -32602 (Invalid params) → UnrecoverableError ─────────────
  it('throws UnrecoverableError on JSON-RPC -32602 Invalid params', async () => {
    mockCallTool.mockRejectedValueOnce(new Error('JSON-RPC error -32602: Invalid params'));

    await expect(
      mcpClient.estimateFare({
        traceId: 'trace-32602',
        pickup_latitude: 40.758,
        pickup_longitude: -73.9855,
        dropoff_latitude: 40.7484,
        dropoff_longitude: -73.9857,
        pickup_datetime: '2026-11-24T10:00:00Z',
        passenger_count: 1,
        trip_distance_miles: 1.0,
      }),
    ).rejects.toThrow(UnrecoverableError);
  });

  // ── 10. isError=true with non-JSON content → UnrecoverableError ──────────
  it('throws UnrecoverableError when isError=true content is not valid McpToolError JSON', async () => {
    mockCallTool.mockResolvedValueOnce({
      content: [
        {
          type: 'text',
          text: 'Internal server error',
        },
      ],
      isError: true,
    });

    await expect(
      mcpClient.getTripsNearPoint({
        traceId: 'trace-generic-error',
        latitude: 40.758,
        longitude: -73.9855,
      }),
    ).rejects.toThrow(UnrecoverableError);
  });

  // ── 11. Input validation → UnrecoverableError (before MCP call) ──────────
  it('throws UnrecoverableError for invalid input before making MCP call', async () => {
    await expect(
      mcpClient.getTripsNearPoint({
        traceId: 'trace-bad-input',
        latitude: 999, // invalid latitude
        longitude: -73.9855,
      }),
    ).rejects.toThrow(UnrecoverableError);

    // callTool should not have been called
    expect(mockCallTool).not.toHaveBeenCalled();
  });

  // ── 12. DB_ERROR retryable=true → rethrow for BullMQ ─────────────────────
  it('rethrows retryable DB_ERROR for BullMQ retry', async () => {
    mockCallTool.mockResolvedValueOnce({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            code: 'DB_ERROR',
            retryable: true,
            statusCode: 500,
            message: 'statement timeout',
          }),
        },
      ],
      isError: true,
    });

    await expect(
      mcpClient.getTripsNearPoint({
        traceId: 'trace-db-error',
        latitude: 40.758,
        longitude: -73.9855,
      }),
    ).rejects.toThrow(/MCP Retryable error \[DB_ERROR\]/);
  });

  // ── 13. Schema mismatch → RESPONSE_VALIDATION_ERROR ──────────────────────
  it('throws UnrecoverableError on schema mismatch (valid JSON but wrong shape)', async () => {
    mockCallTool.mockResolvedValueOnce({
      content: [
        {
          type: 'text',
          text: JSON.stringify({ unexpectedField: 'value' }),
        },
      ],
    });

    await expect(
      mcpClient.getTripsNearPoint({
        traceId: 'trace-schema-mismatch',
        latitude: 40.758,
        longitude: -73.9855,
      }),
    ).rejects.toThrow(UnrecoverableError);
  });
});
