import { LlmProvider, SpecialistFinding, SpecialistRole } from '@ridemind/contracts';
import {
  HypothesisSynthesisInput,
  HypothesisSynthesisResult,
  OrchestrationError,
  SpecialistFailure,
} from './types';

const ROLE_ORDER: readonly SpecialistRole[] = [
  'mobility',
  'market_analytics',
  'pricing',
];

const ROLE_LABEL: Record<SpecialistRole, string> = {
  mobility: 'Mobility',
  market_analytics: 'Market/Analytics',
  pricing: 'Pricing',
};

const MAX_CLAIM_LENGTH = 2_000;
const MAX_REASONING_LENGTH = 4_000;

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, maxLength - 1)}…`;
}

function orderFindings(findings: SpecialistFinding[]): SpecialistFinding[] {
  return ROLE_ORDER.map((role) =>
    findings.find((finding) => finding.specialist === role),
  ).filter((finding): finding is SpecialistFinding => finding !== undefined);
}

function describeFinding(finding: SpecialistFinding): string {
  const tools = finding.evidence.map((item) => item.sourceTool);
  const evidence =
    tools.length > 0
      ? ` Evidence came from ${[...new Set(tools)].join(', ')}.`
      : ' No tool evidence was attached.';
  return `${ROLE_LABEL[finding.specialist]} returned ${finding.verdict} with confidence ${finding.confidence.toFixed(
    2,
  )}: ${finding.summary}.${evidence}`;
}

function describeFailure(failure: SpecialistFailure): string {
  return `${ROLE_LABEL[failure.role]} was unavailable: ${failure.message}.`;
}

/**
 * Synthesises a hypothesis from specialist findings.
 *
 * The claim is derived from the specialist verdicts and summaries, and the
 * reasoning cites the tools that produced the evidence. It deliberately does
 * not invent facts: every sentence is either a specialist summary or a
 * statement about which evidence is missing. With the deterministic mock LLM,
 * the result is explicitly marked as a stub so it is never presented as a
 * real-model output.
 */
export function synthesizeHypothesis(
  input: HypothesisSynthesisInput,
): HypothesisSynthesisResult {
  const findings = orderFindings(input.findings);
  if (findings.length === 0 && input.failures.length === 0) {
    throw new OrchestrationError(
      'Cannot synthesise a hypothesis without specialist findings or failures',
    );
  }

  const anomalous = findings.filter((finding) => finding.verdict === 'ANOMALOUS');
  const inconclusive = findings.filter(
    (finding) => finding.verdict === 'INCONCLUSIVE',
  );

  const reasoningParts = [
    ...findings.map(describeFinding),
    ...input.failures.map(describeFailure),
  ];
  if (findings.length === 0) {
    reasoningParts.push(
      'No specialist returned usable evidence, so no cross-domain claim can be supported.',
    );
  }

  let claim: string;
  if (anomalous.length > 0) {
    claim = `Anomaly indicated: ${anomalous
      .map((finding) => finding.summary)
      .join(' ')}`;
    if (input.failures.length > 0) {
      claim += ` The conclusion is based on partial evidence because ${input.failures
        .map((failure) => ROLE_LABEL[failure.role])
        .join(' and ')} did not return a finding.`;
    }
  } else if (inconclusive.length > 0 || input.failures.length > 0) {
    const reasons = [
      ...inconclusive.map((finding) => finding.summary),
      ...input.failures.map(
        (failure) =>
          `${ROLE_LABEL[failure.role]} evidence was unavailable (${failure.message})`,
      ),
    ];
    claim = `Investigation inconclusive: ${reasons.join(' ')}`;
  } else {
    claim = `The trip is consistent with spatial, market and pricing baselines: ${findings
      .map((finding) => finding.summary)
      .join(' ')}`;
  }

  return {
    hypothesis: {
      claim: truncate(claim, MAX_CLAIM_LENGTH),
      reasoning: truncate(reasoningParts.join(' '), MAX_REASONING_LENGTH),
      is_stub: input.provider === 'mock',
    },
  };
}
