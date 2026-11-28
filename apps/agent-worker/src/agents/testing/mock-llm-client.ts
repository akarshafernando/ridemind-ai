import { BaseLlm, LlmRequest, LlmResponse } from '@google/adk';

export interface MockToolCall {
  name: string;
  args: Record<string, unknown>;
}

export interface MockToolResponse {
  name: string;
  response: unknown;
}

export interface MockLlmTurn {
  toolCalls?: MockToolCall[];
  text?: string;
  /** Deterministic token accounting for budget assertions. */
  totalTokens?: number;
}

export interface MockLlmTurnContext {
  turnIndex: number;
  request: LlmRequest;
  toolResponses: MockToolResponse[];
}

export type MockLlmTurnSource =
  | MockLlmTurn
  | ((context: MockLlmTurnContext) => MockLlmTurn);

export interface MockLlmScript {
  model?: string;
  turns: MockLlmTurnSource[];
}

/**
 * Deterministic, offline `BaseLlm` implementation for unit, integration and
 * E2E tests.
 *
 * Turn selection is based on how many model-authored contents ADK has already
 * placed in the request, so a script can model the exact tool-call → tool-result
 * → final-answer loop without a live Gemini key or network access. A turn may
 * be a function when it needs to derive arguments from the preceding tool
 * result (for example pricing's estimate → anomaly chain).
 */
export class MockLlmClient extends BaseLlm {
  static readonly supportedModels: Array<string | RegExp> = [/^mock-/];

  private readonly turns: MockLlmTurnSource[];
  private callCount = 0;
  private totalTokensUsed = 0;

  constructor(script: MockLlmScript) {
    super({ model: script.model ?? 'mock-deterministic-v1' });
    if (script.turns.length === 0) {
      throw new Error('MockLlmClient requires at least one scripted turn');
    }
    this.turns = script.turns;
  }

  getTotalTokensUsed(): number {
    return this.totalTokensUsed;
  }

  getCallCount(): number {
    return this.callCount;
  }

  async *generateContentAsync(
    llmRequest: LlmRequest,
  ): AsyncGenerator<LlmResponse, void> {
    const turnIndex = llmRequest.contents.filter((content) => content.role === 'model')
      .length;
    const source = this.turns[turnIndex];
    if (!source) {
      throw new Error(
        `MockLlmClient script exhausted after ${this.turns.length} turn(s); ` +
          `ADK requested turn ${turnIndex + 1}`,
      );
    }

    const context: MockLlmTurnContext = {
      turnIndex,
      request: llmRequest,
      toolResponses: extractToolResponses(llmRequest),
    };
    const turn = typeof source === 'function' ? source(context) : source;

    this.callCount += 1;
    const tokens =
      turn.totalTokens ??
      Math.max(
        1,
        Math.ceil(JSON.stringify(llmRequest.contents ?? []).length / 4) +
          Math.ceil((turn.text?.length ?? 0) / 4),
      );
    this.totalTokensUsed += tokens;

    const parts: Array<Record<string, unknown>> = [];
    if (turn.toolCalls?.length) {
      for (const [index, call] of turn.toolCalls.entries()) {
        parts.push({
          functionCall: {
            id: `mock-call-${turnIndex}-${index}-${call.name}`,
            name: call.name,
            args: call.args,
          },
        });
      }
    }
    if (turn.text !== undefined) {
      parts.push({ text: turn.text });
    }
    if (parts.length === 0) {
      throw new Error(`MockLlmClient turn ${turnIndex} produced no content`);
    }

    yield {
      content: {
        role: 'model',
        parts: parts as never,
      },
      usageMetadata: {
        promptTokenCount: tokens,
        candidatesTokenCount: 0,
        totalTokenCount: tokens,
      },
    };
  }

  async connect(): Promise<never> {
    throw new Error('MockLlmClient does not support live connections');
  }
}

function extractToolResponses(llmRequest: LlmRequest): MockToolResponse[] {
  const responses: MockToolResponse[] = [];
  for (const content of llmRequest.contents ?? []) {
    for (const part of content.parts ?? []) {
      if (part.functionResponse?.name) {
        responses.push({
          name: part.functionResponse.name,
          response: part.functionResponse.response,
        });
      }
    }
  }
  return responses;
}
