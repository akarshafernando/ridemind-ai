import { z } from 'zod';
import {
  CalculateTripDistanceInputSchema,
  CalculateTripDistanceOutputSchema,
  CompareAreaActivityInputSchema,
  CompareAreaActivityOutputSchema,
  CompareTimePeriodsInputSchema,
  CompareTimePeriodsOutputSchema,
  EstimateFareInputSchema,
  EstimateFareOutputSchema,
  ExplainFareEstimateInputSchema,
  ExplainFareEstimateOutputSchema,
  GetFareDistributionInputSchema,
  GetFareDistributionOutputSchema,
  GetModelInfoInputSchema,
  GetModelInfoOutputSchema,
  GetPickupHotspotsInputSchema,
  GetPickupHotspotsOutputSchema,
  GetTopPickupAreasInputSchema,
  GetTopPickupAreasOutputSchema,
  GetTripCohortInputSchema,
  GetTripCohortOutputSchema,
  GetTripSummaryInputSchema,
  GetTripSummaryOutputSchema,
  GetTripsNearPointInputSchema,
  GetTripsNearPointOutputSchema,
  ScoreFareAnomalyInputSchema,
  ScoreFareAnomalyOutputSchema,
  SpecialistRole,
} from '@ridemind/contracts';
import { McpServerName } from '../services/mcp-client.service';

export interface McpToolDefinition {
  /** MCP tool name, exactly as registered by the Phase 1 server. */
  name: string;
  /** Owning MCP server. Used for evidence provenance. */
  server: McpServerName;
  description: string;
  inputSchema: z.ZodTypeAny;
  outputSchema: z.ZodTypeAny;
}

/**
 * The complete Phase 1 MCP tool catalogue.
 *
 * This is the only place in the worker where a tool name is bound to a server
 * and to its `@ridemind/contracts` schemas. Specialists reference these names
 * through `SPECIALIST_TOOL_ASSIGNMENTS`; neither the model nor an agent can
 * invent a new tool, server or SQL statement.
 */
export const MCP_TOOLS = {
  // ── Mobility MCP (:3003) ────────────────────────────────────────────────
  get_trips_near_point: {
    name: 'get_trips_near_point',
    server: 'mobility',
    description:
      'Query all-time trips within a given radius (metres) of a geographic point.',
    inputSchema: GetTripsNearPointInputSchema,
    outputSchema: GetTripsNearPointOutputSchema,
  },
  get_pickup_hotspots: {
    name: 'get_pickup_hotspots',
    server: 'mobility',
    description:
      'Find pickup clusters/hotspots snapped to a grid within a bounded time window.',
    inputSchema: GetPickupHotspotsInputSchema,
    outputSchema: GetPickupHotspotsOutputSchema,
  },
  compare_area_activity: {
    name: 'compare_area_activity',
    server: 'mobility',
    description: 'Compare trip metrics between two geographic circle areas.',
    inputSchema: CompareAreaActivityInputSchema,
    outputSchema: CompareAreaActivityOutputSchema,
  },
  calculate_trip_distance: {
    name: 'calculate_trip_distance',
    server: 'mobility',
    description:
      'Calculate straight-line geodesic Haversine distance between pickup and dropoff points.',
    inputSchema: CalculateTripDistanceInputSchema,
    outputSchema: CalculateTripDistanceOutputSchema,
  },

  // ── Analytics MCP (:3002) ───────────────────────────────────────────────
  get_trip_summary: {
    name: 'get_trip_summary',
    server: 'analytics',
    description:
      'Compute aggregate metrics (trip count, average fare, distance, duration) over a bounded time window.',
    inputSchema: GetTripSummaryInputSchema,
    outputSchema: GetTripSummaryOutputSchema,
  },
  compare_time_periods: {
    name: 'compare_time_periods',
    server: 'analytics',
    description:
      'Compare trip metrics between two bounded time windows (periodA vs periodB) and return deltas.',
    inputSchema: CompareTimePeriodsInputSchema,
    outputSchema: CompareTimePeriodsOutputSchema,
  },
  get_fare_distribution: {
    name: 'get_fare_distribution',
    server: 'analytics',
    description:
      'Calculate fare summary and percentile distribution (p10, p50, p90, p99) over a bounded time window.',
    inputSchema: GetFareDistributionInputSchema,
    outputSchema: GetFareDistributionOutputSchema,
  },
  get_top_pickup_areas: {
    name: 'get_top_pickup_areas',
    server: 'analytics',
    description:
      'Aggregate trips by spatial grid cells using ST_SnapToGrid and rank top pickup areas.',
    inputSchema: GetTopPickupAreasInputSchema,
    outputSchema: GetTopPickupAreasOutputSchema,
  },
  get_trip_cohort: {
    name: 'get_trip_cohort',
    server: 'analytics',
    description:
      'Retrieve a paginated, deterministic list of trips matching time and fare criteria.',
    inputSchema: GetTripCohortInputSchema,
    outputSchema: GetTripCohortOutputSchema,
  },

  // ── Fare MCP (:3001) ────────────────────────────────────────────────────
  estimate_fare: {
    name: 'estimate_fare',
    server: 'fare',
    description: 'Estimate a NYC taxi fare using the ML service.',
    inputSchema: EstimateFareInputSchema,
    outputSchema: EstimateFareOutputSchema,
  },
  get_model_info: {
    name: 'get_model_info',
    server: 'fare',
    description: 'Return active fare model version and metadata.',
    inputSchema: GetModelInfoInputSchema,
    outputSchema: GetModelInfoOutputSchema,
  },
  explain_fare_estimate: {
    name: 'explain_fare_estimate',
    server: 'fare',
    description: 'Explain a fare estimate using deterministic stub heuristics.',
    inputSchema: ExplainFareEstimateInputSchema,
    outputSchema: ExplainFareEstimateOutputSchema,
  },
  score_fare_anomaly: {
    name: 'score_fare_anomaly',
    server: 'fare',
    description:
      'Score a bounded batch of trips (1..20) for fare anomalies using stub heuristics.',
    inputSchema: ScoreFareAnomalyInputSchema,
    outputSchema: ScoreFareAnomalyOutputSchema,
  },
} as const satisfies Record<string, McpToolDefinition>;

export type McpToolName = keyof typeof MCP_TOOLS;

/**
 * Least-privilege tool assignments from the Phase 2 design (§3.2). A specialist
 * may only declare and execute tools in its own list.
 */
export const SPECIALIST_TOOL_ASSIGNMENTS = {
  mobility: [
    'get_trips_near_point',
    'get_pickup_hotspots',
    'compare_area_activity',
    'calculate_trip_distance',
  ],
  market_analytics: [
    'get_trip_summary',
    'compare_time_periods',
    'get_fare_distribution',
    'get_top_pickup_areas',
    'get_trip_cohort',
  ],
  pricing: [
    'estimate_fare',
    'score_fare_anomaly',
    'explain_fare_estimate',
    'get_model_info',
  ],
} as const satisfies Record<SpecialistRole, readonly McpToolName[]>;

export function isMcpToolName(name: string): name is McpToolName {
  return Object.prototype.hasOwnProperty.call(MCP_TOOLS, name);
}

export function getMcpTool(name: string): McpToolDefinition {
  if (!isMcpToolName(name)) {
    throw new Error(`Unknown MCP tool: ${name}`);
  }
  return MCP_TOOLS[name];
}

export function toolsForSpecialist(role: SpecialistRole): readonly McpToolName[] {
  return SPECIALIST_TOOL_ASSIGNMENTS[role];
}

/**
 * Throws when a specialist tries to use a tool outside its assignment. The
 * orchestrator calls this before creating ADK tool objects so a prompt or model
 * cannot widen its own permissions.
 */
export function assertToolAllowed(role: SpecialistRole, toolName: string): McpToolName {
  const allowed = SPECIALIST_TOOL_ASSIGNMENTS[role] as readonly string[];
  if (!allowed.includes(toolName)) {
    throw new Error(
      `Tool '${toolName}' is not assigned to specialist '${role}'`,
    );
  }
  return toolName as McpToolName;
}
