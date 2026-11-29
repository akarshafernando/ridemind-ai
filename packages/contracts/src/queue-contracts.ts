import { z } from 'zod';

/** Shared BullMQ payload contract for the investigations queue. */
export const investigationJobPayloadSchema = z.object({
  investigationId: z.string().uuid(),
  pickup_longitude: z.number().min(-180).max(180),
  pickup_latitude: z.number().min(-90).max(90),
  dropoff_longitude: z.number().min(-180).max(180),
  dropoff_latitude: z.number().min(-90).max(90),
  pickup_datetime: z
    .string()
    .datetime({ offset: true })
    .transform((value) => new Date(value).toISOString()),
  passenger_count: z.number().int().min(1).max(8),
});

export type InvestigationJobPayload = z.infer<typeof investigationJobPayloadSchema>;

export interface InvestigationQueueOptions {
  attempts: number;
  backoff: {
    type: 'exponential';
    delay: number;
  };
}

/**
 * One source of truth for queue retry options, used by both the API enqueue
 * path and the worker-owned recovery sweeper.
 */
export function getInvestigationQueueOptions(): InvestigationQueueOptions {
  const parsed = Number.parseInt(process.env.BULLMQ_BACKOFF_DELAY_MS ?? '1000', 10);
  const delay = Number.isFinite(parsed) && parsed >= 0 ? parsed : 1000;
  return {
    attempts: 3,
    backoff: { type: 'exponential', delay },
  };
}

export interface DecisionSupportTrace {
  traceId: string;
  status: 'COMPLETED';
  is_stub: boolean;
  hypothesis: {
    claim: string;
    is_stub: boolean;
  };
  spatialContext: {
    historicalTripsWithin500m: number;
    historicalAverageFareWithin500m: number | null;
    searchRadiusMeters: number;
    is_stub: boolean;
  };
  modelInference: {
    modelVersion: string;
    baseFare: number;
    confidenceScore: number;
    is_stub: boolean;
  };
  timestamps: {
    enqueuedAt: string;
    completedAt: string;
    durationMs: number;
  };
}
