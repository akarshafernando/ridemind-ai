import { loadConfig } from '../../src/config';

describe('Memory MCP config', () => {
  const base = {
    DATABASE_URL: 'postgresql://ridemind:ridemind@localhost:5432/ridemind',
  };

  it('defaults to port 3004 and rejects invalid ports', () => {
    expect(loadConfig(base).port).toBe(3004);
    expect(() => loadConfig({ ...base, MEMORY_MCP_PORT: 'abc' })).toThrow(/MEMORY_MCP_PORT/);
  });

  it('requires DATABASE_URL and a token in production', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ ...base, NODE_ENV: 'production' })).toThrow(/MCP_AUTH_TOKEN/);
    expect(loadConfig({ ...base, NODE_ENV: 'production', MCP_AUTH_TOKEN: 'secret' }).mcpAuthToken).toBe('secret');
  });
});
