import { Job } from 'bullmq';
import { getPrismaClient, PrismaClient } from '@ridemind/database';
import {
  DecisionSupportTrace,
  haversineDistanceMiles,
  InvestigationJobPayload,
} from '@ridemind/contracts';
import { McpClientService } from '../services/mcp-client.service';

/**
 * Processes a single investigation job dequeued from BullMQ.
 *
 * Steps:
 *  1. Mark investigation PROCESSING.
 *  2. Query mobility MCP (get_trips_near_point 500m).
 *  3. Compute Haversine straight-line distance.
 *  4. Call fare MCP (estimate_fare).
 *  5. Build DecisionSupportTrace (byte-for-byte compatible with Phase 0).
 *  6. Persist COMPLETED with result_summary.
 *
 * Error classification:
 *  - McpClientService maps non-retryable tool errors, 401, -32602, and schema mismatches to UnrecoverableError.
 *  - Retryable tool errors, network failures, and timeouts are rethrown for BullMQ backoff.
 */
export class InvestigationProcessor {
  private readonly prisma: PrismaClient;

  constructor(private readonly mcpClient: McpClientService) {
    this.prisma = getPrismaClient();
  }

  async process(job: Job<InvestigationJobPayload>): Promise<DecisionSupportTrace> {
    const {
      investigationId,
      pickup_latitude,
      pickup_longitude,
      dropoff_latitude,
      dropoff_longitude,
      pickup_datetime,
      passenger_count,
    } = job.data;

    const traceId = investigationId;
    console.log(
      `[InvestigationProcessor] Processing job ${job.id} [traceId: ${traceId}] attempt ${job.attemptsMade + 1}`,
    );

    // ── 1. Mark PROCESSING ──────────────────────────────────────────────────
    await this.prisma.investigation.update({
      where: { id: investigationId },
      data: { status: 'PROCESSING', started_at: new Date() },
    });

    // ── 2. Mobility MCP spatial context ──────────────────────────────────────
    let mobilityResponse: Awaited<ReturnType<McpClientService['getTripsNearPoint']>>;
    try {
      mobilityResponse = await this.mcpClient.getTripsNearPoint({
        traceId,
        longitude: pickup_longitude,
        latitude: pickup_latitude,
        radiusMeters: 500,
        includeTrips: false,
      });
    } catch (err: unknown) {
      console.error(
        `[InvestigationProcessor] [traceId: ${traceId}] Mobility MCP query failed: ${String(err)}`,
      );
      throw err;
    }

    // ── 3. Haversine distance ───────────────────────────────────────────────
    const tripDistanceMiles = haversineDistanceMiles(
      pickup_latitude,
      pickup_longitude,
      dropoff_latitude,
      dropoff_longitude,
    );

    // ── 4. Fare MCP prediction ──────────────────────────────────────────────
    let fareResponse: Awaited<ReturnType<McpClientService['estimateFare']>>;
    try {
      fareResponse = await this.mcpClient.estimateFare({
        traceId,
        pickup_latitude,
        pickup_longitude,
        dropoff_latitude,
        dropoff_longitude,
        pickup_datetime,
        passenger_count,
        trip_distance_miles: tripDistanceMiles,
      });
    } catch (err: unknown) {
      console.error(
        `[InvestigationProcessor] [traceId: ${traceId}] Fare MCP estimate failed: ${String(err)}`,
      );
      throw err;
    }

    // ── 5. Build DecisionSupportTrace (Phase 0 byte-for-byte compatible) ────
    const enqueuedAt = job.timestamp
      ? new Date(job.timestamp).toISOString()
      : new Date().toISOString();
    const completedAt = new Date().toISOString();
    const durationMs = Date.now() - (job.timestamp ?? Date.now());

    const hypothesis = buildHypothesis(
      fareResponse.base_fare,
      mobilityResponse.averageFare,
    );

    const trace: DecisionSupportTrace = {
      traceId,
      status: 'COMPLETED',
      is_stub: true,
      hypothesis: {
        claim: hypothesis,
        is_stub: true,
      },
      spatialContext: {
        historicalTripsWithin500m: mobilityResponse.tripCount,
        historicalAverageFareWithin500m: mobilityResponse.averageFare,
        searchRadiusMeters: mobilityResponse.searchRadiusMeters,
        is_stub: false,
      },
      modelInference: {
        modelVersion: fareResponse.model_version,
        baseFare: fareResponse.base_fare,
        confidenceScore: fareResponse.confidence_score,
        is_stub: fareResponse.is_stub,
      },
      timestamps: {
        enqueuedAt,
        completedAt,
        durationMs,
      },
    };

    // ── 6. Persist COMPLETED ────────────────────────────────────────────────
    await this.prisma.investigation.update({
      where: { id: investigationId },
      data: {
        status: 'COMPLETED',
        result_summary: trace as unknown as object,
        completed_at: new Date(),
      },
    });

    console.log(`[InvestigationProcessor] [traceId: ${traceId}] Investigation COMPLETED`);
    return trace;
  }
}

/**
 * Derives a hypothesis claim comparing the ML fare to the historical 500m average.
 * Exported for unit-testing hypothesis logic in isolation.
 */
export function buildHypothesis(
  baseFare: number,
  historicalAvg: number | null,
): string {
  if (historicalAvg === null) {
    return 'No historical trips found within 500m; fare estimate based on model heuristic only.';
  }
  const diff = Math.abs(baseFare - historicalAvg) / historicalAvg;
  if (diff < 0.2) {
    return 'Estimated fare is consistent with historical 500m cluster average.';
  }
  return 'Estimated fare deviates significantly from historical 500m cluster average.';
}
