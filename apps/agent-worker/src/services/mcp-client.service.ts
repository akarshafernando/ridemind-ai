import { performance } from 'node:perf_hooks';
import { createLogger, metrics } from '@ridemind/observability';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { UnrecoverableError } from 'bullmq';
import { z } from 'zod';
import {
  CalculateTripDistanceInput,
  CalculateTripDistanceInputSchema,
  CalculateTripDistanceOutput,
  CalculateTripDistanceOutputSchema,
  CompareAreaActivityInput,
  CompareAreaActivityInputSchema,
  CompareAreaActivityOutput,
  CompareAreaActivityOutputSchema,
  CompareTimePeriodsInput,
  CompareTimePeriodsInputSchema,
  CompareTimePeriodsOutput,
  CompareTimePeriodsOutputSchema,
  EstimateFareInput,
  EstimateFareInputSchema,
  EstimateFareOutput,
  EstimateFareOutputSchema,
  ExplainFareEstimateInput,
  ExplainFareEstimateInputSchema,
  ExplainFareEstimateOutput,
  ExplainFareEstimateOutputSchema,
  GetFareDistributionInput,
  GetFareDistributionInputSchema,
  GetFareDistributionOutput,
  GetFareDistributionOutputSchema,
  GetModelInfoInput,
  GetModelInfoInputSchema,
  GetModelInfoOutput,
  GetModelInfoOutputSchema,
  GetPickupHotspotsInput,
  GetPickupHotspotsInputSchema,
  GetPickupHotspotsOutput,
  GetPickupHotspotsOutputSchema,
  GetTopPickupAreasInput,
  GetTopPickupAreasInputSchema,
  GetTopPickupAreasOutput,
  GetTopPickupAreasOutputSchema,
  GetTripCohortInput,
  GetTripCohortInputSchema,
  GetTripCohortOutput,
  GetTripCohortOutputSchema,
  GetTripSummaryInput,
  GetTripSummaryInputSchema,
  GetTripSummaryOutput,
  GetTripSummaryOutputSchema,
  GetTripsNearPointInput,
  GetTripsNearPointInputSchema,
  GetTripsNearPointOutput,
  GetTripsNearPointOutputSchema,
  McpToolError,
  McpToolErrorSchema,
  ScoreFareAnomalyInput,
  ScoreFareAnomalyInputSchema,
  ScoreFareAnomalyOutput,
  ScoreFareAnomalyOutputSchema,
} from '@ridemind/contracts';

export type McpServerName = 'fare' | 'analytics' | 'mobility';

export type GetTripsNearPointInputParams = z.input<typeof GetTripsNearPointInputSchema>;
export type EstimateFareInputParams = z.input<typeof EstimateFareInputSchema>;

export interface McpClientConfig {
  fareMcpUrl?: string;
  analyticsMcpUrl?: string;
  mobilityMcpUrl?: string;
  mcpAuthToken?: string;
  timeoutMs?: number;
}

interface ServerState {
  url: string;
  client: Client | null;
  transport: StreamableHTTPClientTransport | null;
}

/**
 * Typed client for the three Phase 1 MCP domain servers.
 *
 * Every call validates its input against the `@ridemind/contracts` schema
 * before touching the transport and validates the response before returning.
 * Non-retryable tool errors, auth failures and schema mismatches become
 * `UnrecoverableError`; transport failures and timeouts are rethrown so BullMQ
 * can apply its bounded retry policy.
 */
export class McpClientService {
  private readonly timeoutMs: number;
  private readonly mcpAuthToken: string;
  private readonly servers: Record<McpServerName, ServerState>;
  private readonly logger = createLogger('mcp-client');

  constructor(config: McpClientConfig = {}) {
    this.mcpAuthToken = config.mcpAuthToken ?? process.env.MCP_AUTH_TOKEN ?? '';
    const rawTimeout = config.timeoutMs ?? parseInt(process.env.MCP_TIMEOUT_MS ?? '5000', 10);
    this.timeoutMs = Number.isInteger(rawTimeout) && rawTimeout > 0 ? rawTimeout : 5000;

    this.servers = {
      fare: {
        url: config.fareMcpUrl ?? process.env.FARE_MCP_URL ?? 'http://127.0.0.1:3001/mcp',
        client: null,
        transport: null,
      },
      analytics: {
        url:
          config.analyticsMcpUrl ??
          process.env.ANALYTICS_MCP_URL ??
          'http://127.0.0.1:3002/mcp',
        client: null,
        transport: null,
      },
      mobility: {
        url:
          config.mobilityMcpUrl ??
          process.env.MOBILITY_MCP_URL ??
          'http://127.0.0.1:3003/mcp',
        client: null,
        transport: null,
      },
    };
  }

  private async getClient(server: McpServerName): Promise<Client> {
    const state = this.servers[server];
    if (state.client) {
      return state.client;
    }

    const headers: Record<string, string> = {};
    if (this.mcpAuthToken.trim().length > 0) {
      headers['x-mcp-token'] = this.mcpAuthToken;
    }

    const transport = new StreamableHTTPClientTransport(new URL(state.url), {
      requestInit: { headers },
    });
    const client = new Client({ name: `agent-worker-${server}-client`, version: '0.1.0' });
    // Expose transport before connect so timeout cleanup can close a hung handshake.
    state.transport = transport;
    state.client = null;
    try {
      await client.connect(transport);
      state.client = client;
      return client;
    } catch (err) {
      this.resetClient(server);
      throw err;
    }
  }

  private resetClient(server: McpServerName): void {
    const state = this.servers[server];
    const transport = state.transport;
    state.client = null;
    state.transport = null;
    if (transport) {
      try {
        void transport.close();
      } catch {
        // ignore
      }
    }
  }

  private parseToolResponse<T>(
    rawResult: unknown,
    schema: { parse: (val: unknown) => T },
  ): T {
    const result = rawResult as CallToolResult;
    if (result.isError) {
      const errorText = result.content?.[0]?.type === 'text' ? result.content[0].text : '';
      let parsedToolError: McpToolError | null = null;
      try {
        const json = JSON.parse(errorText);
        const parsed = McpToolErrorSchema.safeParse(json);
        if (parsed.success) {
          parsedToolError = parsed.data;
        }
      } catch {
        // Not valid JSON
      }

      if (parsedToolError) {
        if (!parsedToolError.retryable) {
          throw new UnrecoverableError(
            `MCP Non-retryable error [${parsedToolError.code}]: ${parsedToolError.message}`,
          );
        }
        // retryable === true: throw standard Error to trigger BullMQ retry
        throw new Error(`MCP Retryable error [${parsedToolError.code}]: ${parsedToolError.message}`);
      }

      // Safe fallback: if isError: true content is not valid McpToolError JSON, wrap in UnrecoverableError
      throw new UnrecoverableError(`MCP tool error: ${errorText || 'Unknown MCP tool error'}`);
    }

    const text = result.content?.[0]?.type === 'text' ? result.content[0].text : '';
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(text);
    } catch (err) {
      throw new UnrecoverableError(
        `RESPONSE_VALIDATION_ERROR: Malformed JSON from MCP tool: ${String(err)}`,
      );
    }

    try {
      return schema.parse(parsedJson);
    } catch (err) {
      throw new UnrecoverableError(
        `RESPONSE_VALIDATION_ERROR: Output schema mismatch: ${String(err)}`,
      );
    }
  }

  private mapCallError(err: unknown, resetClient: () => void): never {
    if (err instanceof UnrecoverableError) {
      throw err;
    }

    const message = err instanceof Error ? err.message : String(err);

    // JSON-RPC -32602 (Invalid params)
    if (message.includes('-32602') || message.includes('Invalid params')) {
      throw new UnrecoverableError(`VALIDATION_ERROR: ${message}`);
    }

    // HTTP 401 Unauthorized
    if (message.includes('401') || message.includes('Unauthorized')) {
      throw new UnrecoverableError(`UNAUTHORIZED: ${message}`);
    }

    // Transport failure, connection refused, or timeout -> reset client for lazy reconnect on next attempt
    resetClient();
    throw err;
  }

  /**
   * Generic validated tool invocation used by the ADK tool adapter.
   *
   * `server` and `toolName` are compile-time literals at every call site in
   * `mcp-tool-registry.ts`; agents never supply them dynamically.
   */
  async callTool(
    server: McpServerName,
    toolName: string,
    inputSchema: z.ZodTypeAny,
    outputSchema: z.ZodTypeAny,
    input: unknown,
  ): Promise<unknown> {
    const parsedInput = inputSchema.safeParse(input);
    if (!parsedInput.success) {
      this.logger.warn('tool input rejected', {
        tool_name: toolName,
        status: 'skipped',
        error_code: 'validation_error',
      });
      throw new UnrecoverableError(`VALIDATION_ERROR: ${parsedInput.error.message}`);
    }

    const startedAt = performance.now();
    try {
      let timeoutTimer: NodeJS.Timeout | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutTimer = setTimeout(() => {
          this.resetClient(server);
          reject(new Error(`MCP request to ${server} timed out after ${this.timeoutMs}ms`));
        }, this.timeoutMs);
      });

      const operation = (async () => {
        const client = await this.getClient(server);
        return client.callTool({
          name: toolName,
          arguments: parsedInput.data as Record<string, unknown>,
        });
      })();

      const rawResult = await Promise.race([
        operation.finally(() => clearTimeout(timeoutTimer)),
        timeoutPromise,
      ]);

      const parsed = this.parseToolResponse(rawResult, outputSchema);
      this.logger.info(`tool call to ${server} completed`, {
        tool_name: toolName,
        duration_ms: roundMs(performance.now() - startedAt),
        status: 'completed',
      });
      return parsed;
    } catch (err) {
      const code = stableMcpErrorCode(err);
      metrics.increment('rm_mcp_errors_total', { server, code });
      this.logger.error(`tool call to ${server} failed`, {
        tool_name: toolName,
        duration_ms: roundMs(performance.now() - startedAt),
        status: 'failed',
        error_code: code,
      });
      this.mapCallError(err, () => this.resetClient(server));
    } finally {
      metrics.observe(
        'rm_mcp_tool_duration_ms',
        performance.now() - startedAt,
        { server, tool: toolName },
      );
    }
  }

  async getTripsNearPoint(
    input: GetTripsNearPointInputParams,
  ): Promise<GetTripsNearPointOutput> {
    return this.callTool(
      'mobility',
      'get_trips_near_point',
      GetTripsNearPointInputSchema,
      GetTripsNearPointOutputSchema,
      input,
    ) as Promise<GetTripsNearPointOutput>;
  }

  async getPickupHotspots(input: GetPickupHotspotsInput): Promise<GetPickupHotspotsOutput> {
    return this.callTool(
      'mobility',
      'get_pickup_hotspots',
      GetPickupHotspotsInputSchema,
      GetPickupHotspotsOutputSchema,
      input,
    ) as Promise<GetPickupHotspotsOutput>;
  }

  async compareAreaActivity(
    input: CompareAreaActivityInput,
  ): Promise<CompareAreaActivityOutput> {
    return this.callTool(
      'mobility',
      'compare_area_activity',
      CompareAreaActivityInputSchema,
      CompareAreaActivityOutputSchema,
      input,
    ) as Promise<CompareAreaActivityOutput>;
  }

  async calculateTripDistance(
    input: CalculateTripDistanceInput,
  ): Promise<CalculateTripDistanceOutput> {
    return this.callTool(
      'mobility',
      'calculate_trip_distance',
      CalculateTripDistanceInputSchema,
      CalculateTripDistanceOutputSchema,
      input,
    ) as Promise<CalculateTripDistanceOutput>;
  }

  async estimateFare(input: EstimateFareInputParams): Promise<EstimateFareOutput> {
    return this.callTool(
      'fare',
      'estimate_fare',
      EstimateFareInputSchema,
      EstimateFareOutputSchema,
      input,
    ) as Promise<EstimateFareOutput>;
  }

  async getModelInfo(input: GetModelInfoInput): Promise<GetModelInfoOutput> {
    return this.callTool(
      'fare',
      'get_model_info',
      GetModelInfoInputSchema,
      GetModelInfoOutputSchema,
      input,
    ) as Promise<GetModelInfoOutput>;
  }

  async explainFareEstimate(
    input: ExplainFareEstimateInput,
  ): Promise<ExplainFareEstimateOutput> {
    return this.callTool(
      'fare',
      'explain_fare_estimate',
      ExplainFareEstimateInputSchema,
      ExplainFareEstimateOutputSchema,
      input,
    ) as Promise<ExplainFareEstimateOutput>;
  }

  async scoreFareAnomaly(input: ScoreFareAnomalyInput): Promise<ScoreFareAnomalyOutput> {
    return this.callTool(
      'fare',
      'score_fare_anomaly',
      ScoreFareAnomalyInputSchema,
      ScoreFareAnomalyOutputSchema,
      input,
    ) as Promise<ScoreFareAnomalyOutput>;
  }

  async getTripSummary(input: GetTripSummaryInput): Promise<GetTripSummaryOutput> {
    return this.callTool(
      'analytics',
      'get_trip_summary',
      GetTripSummaryInputSchema,
      GetTripSummaryOutputSchema,
      input,
    ) as Promise<GetTripSummaryOutput>;
  }

  async compareTimePeriods(
    input: CompareTimePeriodsInput,
  ): Promise<CompareTimePeriodsOutput> {
    return this.callTool(
      'analytics',
      'compare_time_periods',
      CompareTimePeriodsInputSchema,
      CompareTimePeriodsOutputSchema,
      input,
    ) as Promise<CompareTimePeriodsOutput>;
  }

  async getFareDistribution(
    input: GetFareDistributionInput,
  ): Promise<GetFareDistributionOutput> {
    return this.callTool(
      'analytics',
      'get_fare_distribution',
      GetFareDistributionInputSchema,
      GetFareDistributionOutputSchema,
      input,
    ) as Promise<GetFareDistributionOutput>;
  }

  async getTopPickupAreas(input: GetTopPickupAreasInput): Promise<GetTopPickupAreasOutput> {
    return this.callTool(
      'analytics',
      'get_top_pickup_areas',
      GetTopPickupAreasInputSchema,
      GetTopPickupAreasOutputSchema,
      input,
    ) as Promise<GetTopPickupAreasOutput>;
  }

  async getTripCohort(input: GetTripCohortInput): Promise<GetTripCohortOutput> {
    return this.callTool(
      'analytics',
      'get_trip_cohort',
      GetTripCohortInputSchema,
      GetTripCohortOutputSchema,
      input,
    ) as Promise<GetTripCohortOutput>;
  }

  async close(): Promise<void> {
    this.resetClient('fare');
    this.resetClient('analytics');
    this.resetClient('mobility');
  }
}

function roundMs(ms: number): number {
  return Math.round(ms * 100) / 100;
}

/** Stable snake_case error code from the existing classified error messages. */
function stableMcpErrorCode(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const bracketed = message.match(/\[([A-Z0-9_]+)\]/);
  if (bracketed) return bracketed[1].toLowerCase();
  for (const prefix of [
    'VALIDATION_ERROR',
    'UNAUTHORIZED',
    'RESPONSE_VALIDATION_ERROR',
  ]) {
    if (message.startsWith(prefix)) return prefix.toLowerCase();
  }
  if (message.includes('timed out')) return 'mcp_timeout';
  if (message.includes('401')) return 'unauthorized';
  return 'internal_error';
}
