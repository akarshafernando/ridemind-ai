import * as fs from 'node:fs';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';
import { EvalCase, scoreCase, EvalCaseResult } from './score';

export interface EvalReport {
  generatedAt: string;
  provider: string;
  cases: EvalCaseResult[];
  allPassed: boolean;
}

export interface RunEvalOptions {
  fixturesPath?: string;
  now?: () => Date;
  provider?: string;
}

const DEFAULT_FIXTURES_PATH = path.resolve(
  __dirname,
  '../../test/fixtures/eval-cases.json',
);

export function loadEvalCases(fixturesPath = DEFAULT_FIXTURES_PATH): EvalCase[] {
  const parsed = JSON.parse(fs.readFileSync(fixturesPath, 'utf8')) as EvalCase[];
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('Eval fixture must be a non-empty array');
  }
  for (const testCase of parsed) {
    if (
      typeof testCase.id !== 'string' ||
      typeof testCase.name !== 'string' ||
      typeof testCase.prompt !== 'string' ||
      !Array.isArray(testCase.allowedToolSets) ||
      !testCase.toolOutputs ||
      !Array.isArray(testCase.requiredStrings) ||
      !Array.isArray(testCase.forbiddenStrings) ||
      !Array.isArray(testCase.requiredNumbers) ||
      typeof testCase.modelUsed !== 'boolean' ||
      !Array.isArray(testCase.requiredLimitations)
    ) {
      throw new Error('Eval fixture case is missing required fields');
    }
    for (const [toolName, output] of Object.entries(testCase.toolOutputs)) {
      if (
        !output ||
        typeof output !== 'object' ||
        (output as { isFixture?: unknown }).isFixture !== true
      ) {
        throw new Error(`Recorded output for ${toolName} must carry isFixture: true`);
      }
    }
  }
  return parsed;
}

export async function runEval(options: RunEvalOptions = {}): Promise<EvalReport> {
  const now = options.now ?? (() => new Date());
  const provider = options.provider ?? process.env.LLM_PROVIDER ?? 'mock';
  const cases = loadEvalCases(options.fixturesPath ?? DEFAULT_FIXTURES_PATH);

  // Provider forcing failure is the only skip path; missing fixture files throw.
  if (provider !== 'mock') {
    return {
      generatedAt: now().toISOString(),
      provider,
      cases: cases.map((testCase) => ({
        ...scoreCase(testCase),
        latencyMs: 0,
        tokensUsed: 0,
        skipped: true,
        notes: ['provider forcing failed: LLM_PROVIDER=mock is required'],
      })),
      allPassed: false,
    };
  }

  const results = cases.map((testCase) => {
    const startedAt = performance.now();
    const score = scoreCase(testCase);
    return {
      ...score,
      latencyMs: Math.round((performance.now() - startedAt) * 100) / 100,
      tokensUsed: 0,
    };
  });

  return {
    generatedAt: now().toISOString(),
    provider,
    cases: results,
    allPassed: results.every((result) => result.passed),
  };
}

async function main(): Promise<void> {
  const outIndex = process.argv.indexOf('--out');
  const outPath = outIndex >= 0 ? process.argv[outIndex + 1] : undefined;
  if (outIndex >= 0 && !outPath) {
    throw new Error('--out requires a path');
  }

  const report = await runEval();
  const json = `${JSON.stringify(report, null, 2)}\n`;
  process.stdout.write(json);
  if (outPath) fs.writeFileSync(outPath, json, 'utf8');
  if (!report.allPassed) process.exitCode = 1;
}

if (require.main === module) {
  void main().catch((err: unknown) => {
    process.stderr.write(`${String(err)}\n`);
    process.exitCode = 1;
  });
}
