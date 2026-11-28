import { InMemoryRunner, LlmAgent } from '@google/adk';
import { MockLlmClient } from '../../src/agents/testing/mock-llm-client';
import { AdkMcpToolAdapter } from '../../src/agents/adk-mcp-tool-adapter';
import { McpClientService } from '../../src/services/mcp-client.service';

function fakeRequest(modelTurns: number) {
  return {
    contents: Array.from({ length: modelTurns }, () => ({
      role: 'model',
      parts: [{ text: 'previous' }],
    })),
    liveConnectConfig: {},
    toolsDict: {},
  } as never;
}

describe('MockLlmClient', () => {
  it('emits scripted function calls first and a final answer second', async () => {
    const client = new MockLlmClient({
      turns: [
        {
          toolCalls: [
            {
              name: 'get_trips_near_point',
              args: { latitude: 40.758, longitude: -73.9855 },
            },
          ],
          totalTokens: 100,
        },
        { text: '{"verdict":"NORMAL"}', totalTokens: 50 },
      ],
    });

    const first = await client.generateContentAsync(fakeRequest(0)).next();
    expect(first.done).toBe(false);
    const firstParts = first.value?.content?.parts ?? [];
    expect(firstParts[0]).toEqual(
      expect.objectContaining({
        functionCall: expect.objectContaining({
          name: 'get_trips_near_point',
          args: { latitude: 40.758, longitude: -73.9855 },
        }),
      }),
    );

    const second = await client.generateContentAsync(fakeRequest(1)).next();
    expect(second.value?.content?.parts?.[0]).toEqual({
      text: '{"verdict":"NORMAL"}',
    });
    expect(client.getTotalTokensUsed()).toBe(150);
    expect(client.getCallCount()).toBe(2);
  });

  it('is deterministic for identical scripts and requests', async () => {
    const script = {
      turns: [
        { toolCalls: [{ name: 'estimate_fare', args: { a: 1 } }], totalTokens: 7 },
        { text: 'done', totalTokens: 3 },
      ],
    };
    const a = new MockLlmClient(script);
    const b = new MockLlmClient(script);

    const a1 = await a.generateContentAsync(fakeRequest(0)).next();
    const b1 = await b.generateContentAsync(fakeRequest(0)).next();
    expect(a1.value).toEqual(b1.value);
  });

  it('fails loudly when ADK requests more turns than the script provides', async () => {
    const client = new MockLlmClient({ turns: [{ text: 'only turn' }] });
    await expect(client.generateContentAsync(fakeRequest(1)).next()).rejects.toThrow(
      /script exhausted/,
    );
  });
});

describe('MockLlmClient with ADK Runner', () => {
  it('runs an LlmAgent tool-call loop fully offline', async () => {
    const callTool = jest.fn().mockResolvedValue({
      dataset: 'synthetic_25k.csv',
      unit: 'USD',
      searchRadiusMeters: 500,
      tripCount: 12,
      averageFare: 19.25,
    });
    const adapter = new AdkMcpToolAdapter({
      callTool,
    } as unknown as Pick<McpClientService, 'callTool'>);

    const model = new MockLlmClient({
      turns: [
        {
          toolCalls: [
            {
              name: 'get_trips_near_point',
              args: {
                traceId: 'adk-runner-trace',
                latitude: 40.758,
                longitude: -73.9855,
              },
            },
          ],
          totalTokens: 40,
        },
        { text: 'Mobility context gathered.', totalTokens: 20 },
      ],
    });

    const agent = new LlmAgent({
      name: 'TestMobilityAgent',
      model,
      instruction: 'Call the assigned tool, then answer.',
      tools: [adapter.createTool('get_trips_near_point')],
    });
    const runner = new InMemoryRunner({ agent, appName: 'mock-runner-test' });

    const events = [];
    for await (const event of runner.runEphemeral({
      userId: 'test-user',
      newMessage: { role: 'user', parts: [{ text: 'Investigate this trip.' }] },
    })) {
      events.push(event);
    }

    expect(callTool).toHaveBeenCalledTimes(1);
    expect(callTool).toHaveBeenCalledWith(
      'mobility',
      'get_trips_near_point',
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ traceId: 'adk-runner-trace' }),
    );
    expect(
      events.some((event) =>
        event.content?.parts?.some((part) => part.text === 'Mobility context gathered.'),
      ),
    ).toBe(true);
  });
});
