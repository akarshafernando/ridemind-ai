import { BaseLlm, Gemini } from '@google/adk';
import { SpecialistRole } from '@ridemind/contracts';
import { MockLlmClient, MockLlmScript } from '../testing/mock-llm-client';

export interface SpecialistModelFactoryParams {
  role: SpecialistRole;
  script: MockLlmScript;
}

export type SpecialistModelFactory = (
  params: SpecialistModelFactoryParams,
) => BaseLlm;

/**
 * Selects the model backend for a specialist run.
 *
 * `mock` is the deterministic, offline default for tests and the demo profile.
 * `gemini` uses ADK's native Gemini integration and requires `GEMINI_API_KEY`.
 */
export function defaultSpecialistModelFactory(
  params: SpecialistModelFactoryParams,
): BaseLlm {
  const provider =
    process.env.LLM_PROVIDER ?? (process.env.NODE_ENV === 'test' ? 'mock' : 'gemini');

  if (provider === 'mock') {
    return new MockLlmClient(params.script);
  }

  if (provider !== 'gemini') {
    throw new Error(
      `Unsupported LLM_PROVIDER '${provider}'. Expected 'mock' or 'gemini'.`,
    );
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is required when LLM_PROVIDER=gemini',
    );
  }

  return new Gemini({
    model: process.env.AGENT_MODEL ?? 'gemini-3.5-flash-lite',
    apiKey,
  });
}
