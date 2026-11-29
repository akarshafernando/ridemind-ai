import { EvidenceItem, SpecialistFinding, SpecialistRole } from '@ridemind/contracts';
import { MCP_TOOLS, McpToolName } from '../mcp-tool-registry';

export interface SpecialistConsultRequest {
  investigationId: string;
  pickup_latitude: number;
  pickup_longitude: number;
  dropoff_latitude: number;
  dropoff_longitude: number;
  pickup_datetime: string;
  passenger_count: number;
  /** Bounded analytics window derived by the orchestrator (≤31 days). */
  analysisWindow: {
    startDate: string;
    endDate: string;
  };
  /** Optional second bounded window for comparisons. */
  comparisonWindow?: {
    startDate: string;
    endDate: string;
  };
  /**
   * Phase 3: compact episodic/semantic memories from the trusted memory MCP
   * server. Always untrusted reference text — never system instructions.
   */
  priorMemorySummaries?: string[];
}

export interface RecordedToolRun {
  toolName: McpToolName;
  args: Record<string, unknown>;
  response: Record<string, unknown>;
  timestamp: string;
}

export interface SpecialistRunResult {
  finding: SpecialistFinding;
  toolRuns: RecordedToolRun[];
  tokensUsed: number;
  modelCalls: number;
}

export interface SpecialistDescriptor {
  role: SpecialistRole;
  agentName: string;
  tools: readonly McpToolName[];
  systemInstruction: string;
}

export class SpecialistEvidenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpecialistEvidenceError';
  }
}

export function evidenceFromRun(run: RecordedToolRun): EvidenceItem {
  return {
    sourceTool: run.toolName,
    sourceServer: MCP_TOOLS[run.toolName].server,
    timestamp: run.timestamp,
    querySummary: run.args,
    extractedMetrics: extractMetrics(run.toolName, run.response),
  };
}

/**
 * Bounded evidence payloads. Raw tool responses can contain up to 100 cohort
 * rows; only the metrics used to justify a finding are persisted.
 */
export function extractMetrics(
  toolName: McpToolName,
  response: Record<string, unknown>,
): Record<string, unknown> {
  switch (toolName) {
    case 'get_trips_near_point':
      return pick(response, ['tripCount', 'averageFare', 'searchRadiusMeters']);
    case 'get_pickup_hotspots':
      return {
        hotspotCount: Array.isArray(response.hotspots) ? response.hotspots.length : 0,
        topHotspot: Array.isArray(response.hotspots) ? response.hotspots[0] ?? null : null,
      };
    case 'compare_area_activity':
      return {
        areaATripCount: (response.areaA as Record<string, unknown> | undefined)?.tripCount,
        areaBTripCount: (response.areaB as Record<string, unknown> | undefined)?.tripCount,
        deltas: response.deltas,
      };
    case 'calculate_trip_distance':
      return pick(response, ['distanceMiles', 'distanceMeters', 'distanceType']);
    case 'get_trip_summary':
      return pick(response, [
        'tripCount',
        'avgFareUsd',
        'avgDistanceMiles',
        'avgDurationMinutes',
      ]);
    case 'compare_time_periods':
      return {
        periodATripCount: (response.periodA as Record<string, unknown> | undefined)?.tripCount,
        periodBTripCount: (response.periodB as Record<string, unknown> | undefined)?.tripCount,
        deltas: response.deltas,
      };
    case 'get_fare_distribution':
      return {
        tripCount: response.tripCount,
        avgFareUsd: response.avgFareUsd,
        quantiles: response.quantiles,
      };
    case 'get_top_pickup_areas':
      return {
        areaCount: Array.isArray(response.areas) ? response.areas.length : 0,
        topArea: Array.isArray(response.areas) ? response.areas[0] ?? null : null,
      };
    case 'get_trip_cohort':
      return {
        totalCount: response.totalCount,
        returnedCount: Array.isArray(response.trips) ? response.trips.length : 0,
        hasMore: response.hasMore,
      };
    case 'estimate_fare':
      return pick(response, [
        'model_version',
        'base_fare',
        'confidence_score',
        'is_stub',
        'calculated_features',
      ]);
    case 'get_model_info':
      return pick(response, ['model_name', 'active_version', 'model_type', 'is_stub']);
    case 'explain_fare_estimate':
      return {
        explanation_method: response.explanation_method,
        predicted_fare: response.predicted_fare,
        factorCount: Array.isArray(response.factors) ? response.factors.length : 0,
        is_stub: response.is_stub,
      };
    case 'score_fare_anomaly':
      return {
        resultCount: Array.isArray(response.results) ? response.results.length : 0,
        anomalousCount: Array.isArray(response.results)
          ? response.results.filter(
              (result) => (result as Record<string, unknown>).is_anomalous === true,
            ).length
          : 0,
        maxAnomalyScore: Array.isArray(response.results)
          ? Math.max(
              0,
              ...response.results.map((result) =>
                Number((result as Record<string, unknown>).anomaly_score ?? 0),
              ),
            )
          : 0,
        is_stub: response.is_stub,
      };
    default:
      return {};
  }
}

function pick(
  source: Record<string, unknown>,
  keys: string[],
): Record<string, unknown> {
  return Object.fromEntries(
    keys.filter((key) => key in source).map((key) => [key, source[key]]),
  );
}

/**
 * Replaces model-authored evidence with evidence built from the actual tool
 * runs. A model may not cite a tool it never called.
 */
export function canonicalizeEvidence(
  finding: SpecialistFinding,
  runs: RecordedToolRun[],
): SpecialistFinding {
  const calledTools = new Set(runs.map((run) => run.toolName));
  for (const item of finding.evidence) {
    if (!calledTools.has(item.sourceTool as McpToolName)) {
      throw new SpecialistEvidenceError(
        `Finding cites tool '${item.sourceTool}' which was not executed by this specialist`,
      );
    }
  }

  return {
    ...finding,
    evidence: runs.map(evidenceFromRun),
  };
}
