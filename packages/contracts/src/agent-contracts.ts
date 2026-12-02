import { z } from 'zod';
import { DecisionSupportTrace } from './queue-contracts';

/**
 * Phase 2 agent contracts.
 *
 * These schemas are the single source of truth for specialist findings,
 * evidence links and the expanded decision-support trace. They are additive:
 * the Phase 0/1 `DecisionSupportTrace` contract and every persisted
 * `result_summary` row remain readable.
 */

export const EvidenceSourceServerSchema = z.enum(['fare', 'analytics', 'mobility']);

export const SpecialistRoleSchema = z.enum([
  'mobility',
  'market_analytics',
  'pricing',
]);

export const SpecialistVerdictSchema = z.enum([
  'NORMAL',
  'ANOMALOUS',
  'INCONCLUSIVE',
]);

export const MAX_EVIDENCE_ITEMS_PER_FINDING = 20;
export const MAX_SPECIALIST_FINDINGS = 3;
export const MAX_AGENT_STEPS = 8;
/** Default per-run token budget (the mock/demo baseline). */
export const MAX_AGENT_TOKENS = 16_000;
/** Hard ceiling for `AGENT_MAX_TOKENS`; live-model runs need more than the default. */
export const MAX_AGENT_TOKEN_BUDGET = 64_000;
export const DEFAULT_AGENT_TIMEOUT_MS = 15_000;
/** Upper bound for `AGENT_TIMEOUT_MS`; live-model runs are slower than mock. */
export const MAX_AGENT_TIMEOUT_MS = 120_000;

/**
 * A single traceable tool run. `querySummary` records the bounded inputs the
 * agent supplied; `extractedMetrics` records only the values the agent used in
 * its finding. Both are JSON-serialisable and persisted with the investigation.
 */
export const EvidenceItemSchema = z.object({
  sourceTool: z.string().min(1).max(128),
  sourceServer: EvidenceSourceServerSchema,
  timestamp: z.string().datetime({ offset: true }),
  querySummary: z.record(z.unknown()),
  extractedMetrics: z.record(z.unknown()),
});

export const SpecialistFindingSchema = z.object({
  specialist: SpecialistRoleSchema,
  verdict: SpecialistVerdictSchema,
  confidence: z.number().min(0).max(1),
  summary: z.string().min(1).max(2_000),
  evidence: z.array(EvidenceItemSchema).max(MAX_EVIDENCE_ITEMS_PER_FINDING),
});

/**
 * Phase 2 hypothesis. `is_stub` is false when the orchestrator synthesised the
 * claim from specialist evidence. `reasoning` carries the cross-specialist
 * rationale that Phase 1 could not produce.
 */
export const AgentHypothesisSchema = z.object({
  claim: z.string().min(1).max(2_000),
  reasoning: z.string().min(1).max(4_000),
  is_stub: z.boolean(),
});

export const LlmProviderSchema = z.enum(['mock', 'gemini']);

export const OrchestrationMetadataSchema = z.object({
  provider: LlmProviderSchema,
  agentModel: z.string().min(1).max(128),
  totalSteps: z.number().int().min(0).max(MAX_AGENT_STEPS),
  totalTokensUsed: z.number().int().min(0).max(MAX_AGENT_TOKEN_BUDGET).optional(),
  specialistFindings: z
    .array(SpecialistFindingSchema)
    .max(MAX_SPECIALIST_FINDINGS),
});

/**
 * Runtime-validated view of the Phase 0/1 trace. Kept separate from the
 * exported interface so existing consumers are not forced onto Zod.
 */
export const DecisionSupportTraceSchema = z.object({
  traceId: z.string().min(1).max(128),
  status: z.literal('COMPLETED'),
  is_stub: z.boolean(),
  hypothesis: z.object({
    claim: z.string().min(1),
    is_stub: z.boolean(),
  }),
  spatialContext: z.object({
    historicalTripsWithin500m: z.number().int().min(0),
    historicalAverageFareWithin500m: z.number().nullable(),
    searchRadiusMeters: z.number(),
    is_stub: z.boolean(),
  }),
  modelInference: z.object({
    modelVersion: z.string(),
    baseFare: z.number(),
    confidenceScore: z.number(),
    is_stub: z.boolean(),
  }),
  timestamps: z.object({
    enqueuedAt: z.string().datetime({ offset: true }),
    completedAt: z.string().datetime({ offset: true }),
    durationMs: z.number().min(0),
  }),
});

export const DecisionSupportTraceV2Schema = DecisionSupportTraceSchema.extend({
  orchestration: OrchestrationMetadataSchema.optional(),
  hypothesis: AgentHypothesisSchema,
});

export type LlmProvider = z.infer<typeof LlmProviderSchema>;
export type EvidenceSourceServer = z.infer<typeof EvidenceSourceServerSchema>;
export type SpecialistRole = z.infer<typeof SpecialistRoleSchema>;
export type SpecialistVerdict = z.infer<typeof SpecialistVerdictSchema>;
export type EvidenceItem = z.infer<typeof EvidenceItemSchema>;
export type SpecialistFinding = z.infer<typeof SpecialistFindingSchema>;
export type AgentHypothesis = z.infer<typeof AgentHypothesisSchema>;
export type OrchestrationMetadata = z.infer<typeof OrchestrationMetadataSchema>;
export type DecisionSupportTraceV2 = z.infer<typeof DecisionSupportTraceV2Schema>;

/**
 * Compile-time assertion that V2 keeps every Phase 1 field. If a future change
 * removes or retypes a base field, this assignment fails the build.
 */
export const decisionSupportTraceV2ExtendsV1 = (
  trace: DecisionSupportTraceV2,
): DecisionSupportTrace => trace;
