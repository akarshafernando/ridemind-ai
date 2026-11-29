import { loadEvalCases, runEval } from '../../src/eval/run-eval';
import { getMcpTool } from '../../src/agents/mcp-tool-registry';

describe('fixture evaluation', () => {
  it('runs the eight key-free cases with all checks passing', async () => {
    const report = await runEval({ provider: 'mock' });

    expect(report.provider).toBe('mock');
    expect(report.cases).toHaveLength(8);
    expect(report.allPassed).toBe(true);
    expect(report.cases.every((result) => !result.skipped)).toBe(true);
  });

  it('only records tools that remain in the registry', () => {
    for (const testCase of loadEvalCases()) {
      for (const toolName of Object.keys(testCase.toolOutputs)) {
        // Memory tools live in their own MCP server, not the worker registry.
        if (toolName !== 'search_memory') {
          expect(() => getMcpTool(toolName)).not.toThrow();
        }
      }
    }
  });

  it('skips rather than passes when provider forcing fails', async () => {
    const report = await runEval({ provider: 'gemini' });

    expect(report.allPassed).toBe(false);
    expect(report.cases.every((result) => result.skipped === true)).toBe(true);
  });
});
