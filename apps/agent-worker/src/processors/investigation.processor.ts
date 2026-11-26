import { Job, UnrecoverableError } from 'bullmq';
import { getPrismaClient, PrismaClient } from '@ridemind/database';
import { InvestigationJobPayload, DecisionSupportTrace } from '@ridemind/contracts';
import { SpatialService } from '../services/spatial.service';
import { MlClientService, MlServiceError, MlClientError } from '../services/ml-client.service';
import { haversineDistanceMiles } from '../common/utils/haversine';

/**
 * Processes a single investigation job dequeued from BullMQ.
 *
 * Steps:
 *  1. Mark investigation PROCESSING.
 *  2. Query PostGIS spatial context (ST_DWithin 500m).
 *  3. Compute Haversine straight-line distance.
 *  4. Call ML stub for fare prediction.
 *  5. Build DecisionSupportTrace.
 *  6. Persist COMPLETED with result_summary.
 *
 * Error classification:
 *  - Spatial / ML 5xx / network timeout  → retryable (rethrow raw).
 *  - ML 4xx (bad payload)                → wrapped in UnrecoverableError to halt BullMQ retries.
 */
export class InvestigationProcessor {
  private readonly prisma: PrismaClient;

  constructor(
    private readonly spatialService: SpatialService,
    private readonly mlClient: MlClientService,
  ) {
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

    // ── 2. PostGIS spatial context ──────────────────────────────────────────
    let spatialContext: Awaited<ReturnType<SpatialService['querySpatialContext']>>;
    try {
      spatialContext = await this.spatialService.querySpatialContext(
        pickup_longitude,
        pickup_latitude,
      );
    } catch (err: unknown) {
      console.error(
        `[InvestigationProcessor] [traceId: ${traceId}] Spatial query failed: ${String(err)}`,
      );
      // DB statement timeout and connection errors are retryable
      throw err;
    }

    // ── 3. Haversine distance ───────────────────────────────────────────────
    const tripDistanceMiles = haversineDistanceMiles(
      pickup_latitude,
      pickup_longitude,
      dropoff_latitude,
      dropoff_longitude,
    );

    // ── 4. ML fare prediction ───────────────────────────────────────────────
    let mlResponse: Awaited<ReturnType<MlClientService['predictFare']>>;
    try {
      mlResponse = await this.mlClient.predictFare({
        pickup_latitude,
        pickup_longitude,
        dropoff_latitude,
        dropoff_longitude,
        pickup_datetime,
        passenger_count,
        trip_distance_miles: tripDistanceMiles,
      });
    } catch (err: unknown) {
      if (err instanceof MlClientError) {
        // 4xx — non-retryable: bad request shape; halt retries immediately
        console.error(
          `[InvestigationProcessor] [traceId: ${traceId}] Non-retryable ML client error (${err.statusCode}): ${err.message}`,
        );
        throw new UnrecoverableError(err.message);
      }
      if (err instanceof MlServiceError) {
        // 5xx / timeout — retryable
        console.warn(
          `[InvestigationProcessor] [traceId: ${traceId}] Retryable ML service error: ${err.message}`,
        );
        throw err;
      }
      throw err;
    }

    // ── 5. Build DecisionSupportTrace ───────────────────────────────────────
    const enqueuedAt = job.timestamp
      ? new Date(job.timestamp).toISOString()
      : new Date().toISOString();
    const completedAt = new Date().toISOString();
    const durationMs = Date.now() - (job.timestamp ?? Date.now());

    const hypothesis = buildHypothesis(
      mlResponse.base_fare,
      spatialContext.historicalAverageFareWithin500m,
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
        historicalTripsWithin500m: spatialContext.historicalTripsWithin500m,
        historicalAverageFareWithin500m: spatialContext.historicalAverageFareWithin500m,
        searchRadiusMeters: spatialContext.searchRadiusMeters,
        is_stub: false,
      },
      modelInference: {
        modelVersion: mlResponse.model_version,
        baseFare: mlResponse.base_fare,
        confidenceScore: mlResponse.confidence_score,
        is_stub: mlResponse.is_stub,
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
