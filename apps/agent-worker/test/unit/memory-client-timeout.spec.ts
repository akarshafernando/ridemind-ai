import { MemoryClientService } from '../../src/services/memory-client.service';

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
  metrics: { observe: jest.fn(), increment: jest.fn() },
}));

describe('MemoryClientService timeout/cleanup', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('fails within timeout when handshake never completes, closes transport and reconnects on later call', async () => {
    mockConnect.mockImplementationOnce(() => new Promise(() => {})); // never resolves
    mockConnect.mockResolvedValueOnce(undefined);
    mockCallTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: JSON.stringify({ scope: { scopeType: 'global', scopeId: '' }, count: 0, memories: [] }) }],
    });

    const client = new MemoryClientService({
      url: 'http://127.0.0.1:3004/mcp',
      timeoutMs: 50,
      scopeType: 'global',
      scopeId: '',
    });

    const start = Date.now();
    await expect(
      client.searchMemory({ query: 'test', limit: 1 }),
    ).rejects.toThrow(/timed out/i);
    expect(Date.now() - start).toBeLessThan(500);
    expect(mockTransportClose).toHaveBeenCalled();

    const res = await client.searchMemory({ query: 'test', limit: 1 });
    expect(res.count).toBe(0);
    expect(mockConnect).toHaveBeenCalledTimes(2);
  });
});
