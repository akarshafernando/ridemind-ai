import { McpClientService } from '../../src/services/mcp-client.service';

const mockCallTool = jest.fn();
const mockConnect = jest.fn();
const mockTransportClose = jest.fn().mockResolvedValue(undefined);

jest.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: jest.fn().mockImplementation(() => ({
    connect: mockConnect,
    callTool: mockCallTool,
  })),
}));

jest.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: jest.fn().mockImplementation(() => ({
    close: mockTransportClose,
  })),
}));

jest.mock('@ridemind/observability', () => ({
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
  metrics: { observe: jest.fn(), increment: jest.fn() },
}));

describe('McpClientService timeout/cleanup', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('fails within timeout when handshake never completes, closes transport and reconnects on later call', async () => {
    mockConnect.mockImplementationOnce(() => new Promise(() => {})); // never completes
    mockConnect.mockResolvedValueOnce(undefined);
    mockCallTool.mockResolvedValueOnce({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            distanceMiles: 0.001,
            distanceMeters: 1,
            distanceType: 'straight_line_haversine',
            note: 'Straight-line geodesic distance; not road-network distance.',
          }),
        },
      ],
    });

    const client = new McpClientService({
      fareMcpUrl: 'http://127.0.0.1:3001/mcp',
      analyticsMcpUrl: 'http://127.0.0.1:3002/mcp',
      mobilityMcpUrl: 'http://127.0.0.1:3003/mcp',
      timeoutMs: 50,
    });

    const contracts = await import('@ridemind/contracts');

    const start = Date.now();
    await expect(
      client.callTool(
        'mobility',
        'calculate_trip_distance',
        contracts.CalculateTripDistanceInputSchema,
        contracts.CalculateTripDistanceOutputSchema,
        {
          traceId: 't1',
          pickup_latitude: 1,
          pickup_longitude: 1,
          dropoff_latitude: 1.1,
          dropoff_longitude: 1.1,
        },
      ),
    ).rejects.toThrow(/timed out/i);
    expect(Date.now() - start).toBeLessThan(500);
    expect(mockTransportClose).toHaveBeenCalled();

    const res = (await client.callTool(
      'mobility',
      'calculate_trip_distance',
      contracts.CalculateTripDistanceInputSchema,
      contracts.CalculateTripDistanceOutputSchema,
      {
        traceId: 't1',
        pickup_latitude: 1,
        pickup_longitude: 1,
        dropoff_latitude: 1.1,
        dropoff_longitude: 1.1,
      },
    )) as { distanceMeters: number };
    expect(res.distanceMeters).toBe(1);
    expect(mockConnect).toHaveBeenCalledTimes(2);
  });
});
