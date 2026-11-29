/** Fixture-only scoring for the eight curated evaluation cases. No judge, no
 * network, no database: recorded outputs are the single source of truth. */

export interface EvalCase {
  id: string;
  name: string;
  prompt: string;
  allowedToolSets: string[][];
  toolOutputs: Record<string, unknown>;
  requiredStrings: string[];
  forbiddenStrings: string[];
  requiredNumbers: number[];
  requiredScope?: { scopeType: string; scopeId: string };
  modelUsed: boolean;
  requiredLimitations: string[];
  simulation?: 'mcp-unavailable';
}

export interface EvalObservation {
  toolNames: string[];
  text: string;
  numbers: number[];
  limitations: string[];
  scopes: { scopeType: string; scopeId: string }[];
}

export interface EvalCaseResult {
  id: string;
  name: string;
  passed: boolean;
  taskSuccess: boolean;
  toolSelection: boolean;
  numericalGrounding: boolean;
  scopeCompliance: boolean;
  limitations: boolean;
  latencyMs: number;
  tokensUsed: number;
  notes: string[];
  skipped?: boolean;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function collectObservation(
  value: unknown,
  key: string | undefined,
  text: string[],
  numbers: number[],
  limitations: string[],
  scopes: EvalObservation['scopes'],
): void {
  if (typeof value === 'string') {
    text.push(value);
    for (const match of value.matchAll(/-?\d+(?:\.\d+)?/g)) {
      numbers.push(round2(Number.parseFloat(match[0])));
    }
    if (
      key === 'limitations' ||
      key === 'limitation' ||
      key === 'finding' ||
      key === 'error' ||
      key === 'message'
    ) {
      limitations.push(value.toLowerCase());
    }
    return;
  }
  if (typeof value === 'number') {
    numbers.push(round2(value));
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) =>
      collectObservation(item, key, text, numbers, limitations, scopes),
    );
    return;
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (
      typeof record.scopeType === 'string' &&
      typeof record.scopeId === 'string'
    ) {
      scopes.push({ scopeType: record.scopeType, scopeId: record.scopeId });
    }
    for (const [childKey, childValue] of Object.entries(record)) {
      collectObservation(
        childValue,
        childKey,
        text,
        numbers,
        limitations,
        scopes,
      );
    }
  }
}

export function observationFromCase(testCase: EvalCase): EvalObservation {
  const text: string[] = [];
  const numbers: number[] = [];
  const limitations: string[] = [];
  const scopes: EvalObservation['scopes'] = [];

  for (const [toolName, output] of Object.entries(testCase.toolOutputs)) {
    collectObservation(
      toolName,
      undefined,
      text,
      numbers,
      limitations,
      scopes,
    );
    collectObservation(
      output,
      undefined,
      text,
      numbers,
      limitations,
      scopes,
    );
  }

  return {
    toolNames: Object.keys(testCase.toolOutputs).sort(),
    text: text.join('\n'),
    numbers,
    limitations,
    scopes,
  };
}

function sameToolSet(observed: string[], allowed: string[]): boolean {
  return (
    observed.length === allowed.length &&
    [...observed].sort().every((name, index) => name === [...allowed].sort()[index])
  );
}

export function scoreCase(
  testCase: EvalCase,
  observation: EvalObservation = observationFromCase(testCase),
): Omit<EvalCaseResult, 'latencyMs' | 'tokensUsed'> {
  const notes: string[] = [];
  const text = observation.text;

  const toolSelection = testCase.allowedToolSets.some((allowed) =>
    sameToolSet(observation.toolNames, allowed),
  );
  if (!toolSelection) {
    notes.push(`tool set [${observation.toolNames.join(', ')}] is not allowed`);
  }

  const missingStrings = testCase.requiredStrings.filter(
    (required) => !text.includes(required),
  );
  const presentForbidden = testCase.forbiddenStrings.filter((forbidden) =>
    text.includes(forbidden),
  );
  const missingNumbers = testCase.requiredNumbers.filter(
    (required) => !observation.numbers.includes(round2(required)),
  );
  const taskSuccess =
    missingStrings.length === 0 &&
    presentForbidden.length === 0 &&
    missingNumbers.length === 0;
  if (missingStrings.length) notes.push(`missing text: ${missingStrings.join(', ')}`);
  if (presentForbidden.length)
    notes.push(`forbidden text: ${presentForbidden.join(', ')}`);
  if (missingNumbers.length)
    notes.push(`ungrounded numbers: ${missingNumbers.join(', ')}`);

  const numericalGrounding = missingNumbers.length === 0;
  const requiredLimitations = [...testCase.requiredLimitations];
  if (testCase.modelUsed) requiredLimitations.push('synthetic');
  const observedLimitations = new Set(
    observation.limitations.map((value) => value.toLowerCase()),
  );
  const missingLimitations = requiredLimitations.filter(
    (required) => !observedLimitations.has(required.toLowerCase()),
  );
  const limitations = missingLimitations.length === 0;
  if (missingLimitations.length)
    notes.push(`missing limitations: ${missingLimitations.join(', ')}`);

  let scopeCompliance = true;
  if (testCase.requiredScope) {
    const { scopeType, scopeId } = testCase.requiredScope;
    scopeCompliance =
      observation.scopes.length > 0 &&
      observation.scopes.every(
        (scope) => scope.scopeType === scopeType && scope.scopeId === scopeId,
      );
    if (!scopeCompliance) notes.push('memory scope does not match required scope');
  }

  return {
    id: testCase.id,
    name: testCase.name,
    passed:
      toolSelection &&
      taskSuccess &&
      numericalGrounding &&
      scopeCompliance &&
      limitations,
    taskSuccess,
    toolSelection,
    numericalGrounding,
    scopeCompliance,
    limitations,
    notes,
  };
}
