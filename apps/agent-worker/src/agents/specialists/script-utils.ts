import { MockLlmTurnContext } from '../testing/mock-llm-client';

export function toolResponse(
  context: MockLlmTurnContext,
  toolName: string,
): Record<string, unknown> {
  for (let index = context.toolResponses.length - 1; index >= 0; index -= 1) {
    const entry = context.toolResponses[index];
    if (entry.name === toolName && typeof entry.response === 'object' && entry.response !== null) {
      return entry.response as Record<string, unknown>;
    }
  }
  return {};
}

export function asNumber(value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function asNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

export function findingText(finding: {
  specialist: string;
  verdict: string;
  confidence: number;
  summary: string;
  evidence?: unknown[];
}): string {
  return JSON.stringify({ ...finding, evidence: finding.evidence ?? [] });
}
