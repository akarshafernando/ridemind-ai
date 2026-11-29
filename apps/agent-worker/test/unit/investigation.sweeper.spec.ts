import {
  InvestigationSweeper,
  SweeperConfig,
  validateSweeperTiming,
} from '../../src/sweeper/investigation.sweeper';
import { getInvestigationQueueOptions } from '@ridemind/contracts';
import { metrics } from '@ridemind/observability';

const now = new Date('2026-11-29T10:00:00.000Z');
const ID = '00000000-0000-4000-8000-000000000001';

const config: SweeperConfig = {
  enabled: true,
  intervalMs: 50,
  pendingAfterMs: 0,
  processingAfterMs: 200,
  scanLimit: 10,
  maxRecoveries: 3,
  tickTimeoutMs: 1000,
  queueOpTimeoutMs: 100,
  queueOpRetryDelayMs: 10,
};

const payload = {
  investigationId: ID,
  pickup_longitude: -73.9851,
  pickup_latitude: 40.7484,
  dropoff_longitude: -73.9855,
  dropoff_latitude: 40.7489,
  pickup_datetime: '2026-11-24T10:00:00.000Z',
  passenger_count: 1,
};

const trace = {
  traceId: ID,
  status: 'COMPLETED' as const,
  is_stub: false,
  hypothesis: {
    claim: 'Fare is consistent with nearby trips',
    reasoning: 'Pricing and mobility findings agree',
    is_stub: false,
  },
  spatialContext: {
    historicalTripsWithin500m: 5,
    historicalAverageFareWithin500m: 20.5,
    searchRadiusMeters: 500,
    is_stub: false,
  },
  modelInference: {
    modelVersion: 'v1.0.0-synthetic25k',
    baseFare: 20.5,
    confidenceScore: 0.8,
    is_stub: false,
  },
  timestamps: {
    enqueuedAt: '2026-11-29T09:59:55.000Z',
    completedAt: '2026-11-29T09:59:59.000Z',
    durationMs: 4000,
  },
};

function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    status: 'PENDING',
    request_payload: payload,
    started_at: null,
    created_at: new Date(now.getTime() - 60_000),
    sweeper_recovery_count: 0,
    ...overrides,
  };
}

function makeJob(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    getState: jest.fn().mockResolvedValue('waiting'),
    opts: { attempts: 3 },
    attemptsMade: 0,
    finishedOn: undefined,
    processedOn: undefined,
    failedReason: undefined,
    returnvalue: trace,
    moveToFailed: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function makePrisma(pending: unknown[] = [], processing: unknown[] = []) {
  const findMany = jest
    .fn()
    .mockResolvedValueOnce(pending)
    .mockResolvedValueOnce(processing);
  const updateMany = jest.fn().mockResolvedValue({ count: 1 });
  const create = jest.fn().mockResolvedValue({});
  return {
    prisma: {
      investigation: { findMany, updateMany },
      investigationEvent: { create },
    } as never,
    findMany,
    updateMany,
    create,
    failedCalls: () =>
      updateMany.mock.calls
        .filter(([arg]) => arg.data.status === 'FAILED')
        .map(([arg]) => arg),
    eventTypes: () => create.mock.calls.map(([arg]) => arg.data.eventType),
  };
}

function makeQueue(getJobImpl: jest.Mock) {
  const getJob = getJobImpl;
  const add = jest.fn().mockResolvedValue(makeJob());
  return {
    queue: { getJob, add } as never,
    getJob,
    add,
  };
}

function build(
  prisma: ReturnType<typeof makePrisma>,
  queue: ReturnType<typeof makeQueue>,
) {
  return new InvestigationSweeper(queue.queue, prisma.prisma, config);
}

describe('InvestigationSweeper', () => {
  it('re-enqueues a PENDING row with no job and a valid payload', async () => {
    const prisma = makePrisma([makeRow()]);
    const queue = makeQueue(jest.fn().mockResolvedValue(null));

    const summary = await build(prisma, queue).sweep(now);

    expect(summary).toEqual({
      scannedPending: 1,
      scannedProcessing: 0,
      recovered: 1,
      healed: 0,
      failed: 0,
      skipped: 0,
    });
    expect(prisma.updateMany).toHaveBeenCalledWith({
      where: {
        id: ID,
        status: 'PENDING',
        sweeper_recovery_count: { lt: 3 },
      },
      data: { sweeper_recovery_count: { increment: 1 } },
    });
    expect(queue.add).toHaveBeenCalledWith('investigate', payload, {
      jobId: ID,
      ...getInvestigationQueueOptions(),
    });
    expect(prisma.eventTypes()).toContain('SWEEPER_RECOVERY');
  });

  it('stamps a PENDING row FAILED when the recovery limit is exhausted', async () => {
    const prisma = makePrisma([
      makeRow({ sweeper_recovery_count: 3 }),
    ]);
    const getJob = jest.fn();
    const queue = makeQueue(getJob);

    const summary = await build(prisma, queue).sweep(now);

    expect(summary.failed).toBe(1);
    expect(getJob).toHaveBeenCalledTimes(1);
    expect(prisma.failedCalls()[0].data.error_message).toBe('SWEEPER_RETRY_LIMIT');
    expect(prisma.eventTypes()).toContain('SWEEPER_TERMINAL_FAILURE');
  });

  it('stamps an invalid PENDING payload FAILED without a queue call', async () => {
    const prisma = makePrisma([makeRow({ request_payload: { bad: true } })]);
    const getJob = jest.fn();
    const queue = makeQueue(getJob);

    const summary = await build(prisma, queue).sweep(now);

    expect(summary.failed).toBe(1);
    expect(getJob).not.toHaveBeenCalled();
    expect(prisma.failedCalls()[0].data.error_message).toBe(
      'STALE_PENDING_INVALID_REQUEST',
    );
  });

  it('leaves a waiting PENDING job to the queue', async () => {
    const prisma = makePrisma([makeRow()]);
    const queue = makeQueue(jest.fn().mockResolvedValue(makeJob()));

    const summary = await build(prisma, queue).sweep(now);

    expect(summary.skipped).toBe(1);
    expect(prisma.updateMany).not.toHaveBeenCalled();
    expect(prisma.create).not.toHaveBeenCalled();
  });

  it('heals a PENDING row from a completed job result', async () => {
    const prisma = makePrisma([makeRow()]);
    const queue = makeQueue(
      jest.fn().mockResolvedValue(
        makeJob({
          getState: jest.fn().mockResolvedValue('completed'),
          processedOn: now.getTime() - 5000,
          finishedOn: now.getTime() - 1000,
        }),
      ),
    );

    const summary = await build(prisma, queue).sweep(now);

    expect(summary.healed).toBe(1);
    expect(prisma.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: ID, status: 'PENDING' },
        data: expect.objectContaining({
          status: 'COMPLETED',
          result_summary: trace,
        }),
      }),
    );
    expect(prisma.eventTypes()).toContain('SWEEPER_RECOVERY');
  });

  it('stamps a terminal job failure that the listener missed', async () => {
    const prisma = makePrisma([makeRow()]);
    const queue = makeQueue(
      jest.fn().mockResolvedValue(
        makeJob({
          getState: jest.fn().mockResolvedValue('failed'),
          attemptsMade: 3,
          finishedOn: now.getTime() - 1000,
          failedReason: 'ML service timeout',
        }),
      ),
    );

    const summary = await build(prisma, queue).sweep(now);

    expect(summary.failed).toBe(1);
    expect(prisma.failedCalls()[0].data.error_message).toBe(
      'TERMINAL_JOB_FAILURE_NOT_STAMPED',
    );
    expect(prisma.create.mock.calls[0][0].data.details.jobFailedReason).toBe(
      'ML service timeout',
    );
  });

  it('stamps an unrecoverable job failure at attempt 1', async () => {
    const prisma = makePrisma([makeRow()]);
    const queue = makeQueue(
      jest.fn().mockResolvedValue(
        makeJob({
          getState: jest.fn().mockResolvedValue('failed'),
          attemptsMade: 1,
          finishedOn: now.getTime() - 1000,
          failedReason: 'VALIDATION_ERROR: bad input',
        }),
      ),
    );

    const summary = await build(prisma, queue).sweep(now);

    expect(summary.failed).toBe(1);
    expect(prisma.failedCalls()[0].data.error_message).toBe(
      'TERMINAL_JOB_FAILURE_NOT_STAMPED',
    );
    expect(prisma.create.mock.calls[0][0].data.details.jobFailedReason).toBe(
      'VALIDATION_ERROR: bad input',
    );
  });

  it('skips a failed job whose retries are still pending', async () => {
    const prisma = makePrisma([makeRow()]);
    const queue = makeQueue(
      jest.fn().mockResolvedValue(
        makeJob({
          // BullMQ moves retryable failures to delayed/waiting; only the final
          // failure remains in `failed` and gets a finishedOn timestamp.
          getState: jest.fn().mockResolvedValue('delayed'),
          attemptsMade: 1,
          finishedOn: undefined,
          failedReason: 'transient',
        }),
      ),
    );

    const summary = await build(prisma, queue).sweep(now);

    expect(summary.skipped).toBe(1);
    expect(prisma.updateMany).not.toHaveBeenCalled();
  });

  it('stamps a PROCESSING row whose job is missing', async () => {
    const prisma = makePrisma(
      [],
      [makeRow({ status: 'PROCESSING', started_at: new Date(now.getTime() - 1000) })],
    );
    const queue = makeQueue(jest.fn().mockResolvedValue(null));

    const summary = await build(prisma, queue).sweep(now);

    expect(summary.failed).toBe(1);
    expect(prisma.failedCalls()[0].data.error_message).toBe(
      'PROCESSING_JOB_MISSING',
    );
  });

  it('moves a stalled active job to failed and still stamps the DB row', async () => {
    const originalMetrics = process.env.METRICS_ENABLED;
    process.env.METRICS_ENABLED = 'true';
    metrics.reset();
    const job = makeJob({
      getState: jest.fn().mockResolvedValue('active'),
      processedOn: now.getTime() - 1000,
    });
    const prisma = makePrisma(
      [],
      [makeRow({ status: 'PROCESSING', started_at: new Date(now.getTime() - 1000) })],
    );
    const queue = makeQueue(jest.fn().mockResolvedValue(job));

    try {
      const summary = await build(prisma, queue).sweep(now);

      expect(summary.failed).toBe(1);
      expect(job.moveToFailed).toHaveBeenCalledWith(
        expect.any(Error),
        'sweeper',
      );
      expect(prisma.failedCalls()[0].data.error_message).toBe(
        'STALLED_JOB_TIMEOUT',
      );
      expect(prisma.eventTypes()).toContain('SWEEPER_STALL_DETECTED');
      expect(metrics.render()).toContain('rm_queue_jobs_total{state="stalled"} 1');
    } finally {
      if (originalMetrics === undefined) delete process.env.METRICS_ENABLED;
      else process.env.METRICS_ENABLED = originalMetrics;
    }
  });

  it('skips an active PROCESSING job that is not stalled', async () => {
    const prisma = makePrisma(
      [],
      [makeRow({ status: 'PROCESSING', started_at: new Date(now.getTime() - 100) })],
    );
    const queue = makeQueue(
      jest.fn().mockResolvedValue(
        makeJob({
          getState: jest.fn().mockResolvedValue('active'),
          processedOn: now.getTime() - 100,
        }),
      ),
    );

    const summary = await build(prisma, queue).sweep(now);

    expect(summary.skipped).toBe(1);
    expect(prisma.updateMany).not.toHaveBeenCalled();
  });

  it('records a queue lookup failure without changing the row', async () => {
    const prisma = makePrisma([makeRow()]);
    const queue = makeQueue(
      jest.fn().mockRejectedValue(new Error('ECONNRESET')),
    );
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const summary = await build(prisma, queue).sweep(now);

      expect(queue.getJob).toHaveBeenCalledTimes(2);
      expect(summary.skipped).toBe(1);
      expect(prisma.updateMany).not.toHaveBeenCalled();
      expect(prisma.eventTypes()).toContain('SWEEPER_QUEUE_LOOKUP_FAILED');
    } finally {
      error.mockRestore();
    }
  });

  it('records a late completion after a terminal row without overwriting it', async () => {
    const prisma = makePrisma([makeRow()]);
    prisma.updateMany.mockResolvedValue({ count: 0 });
    const queue = makeQueue(
      jest.fn().mockResolvedValue(
        makeJob({
          getState: jest.fn().mockResolvedValue('completed'),
          processedOn: now.getTime() - 5000,
          finishedOn: now.getTime() - 1000,
        }),
      ),
    );

    const summary = await build(prisma, queue).sweep(now);

    expect(summary.skipped).toBe(1);
    expect(prisma.eventTypes()).toContain(
      'LATE_COMPLETION_AFTER_TERMINAL_FAILURE',
    );
  });

  it('deduplicates repeated sweep events within one tick', async () => {
    const prisma = makePrisma([makeRow(), makeRow()]);
    const queue = makeQueue(jest.fn().mockRejectedValue(new Error('timeout')));
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      await build(prisma, queue).sweep(now);
      const lookupEvents = prisma
        .eventTypes()
        .filter((type) => type === 'SWEEPER_QUEUE_LOOKUP_FAILED');
      expect(lookupEvents).toHaveLength(1);
    } finally {
      error.mockRestore();
    }
  });

  it('refuses an impossibly short PROCESSING threshold', () => {
    const original = process.env.SWEEPER_PROCESSING_AFTER_MS;
    try {
      process.env.SWEEPER_PROCESSING_AFTER_MS = '10';
      expect(() => validateSweeperTiming()).toThrow(
        /must be at least 3 ×/,
      );
    } finally {
      if (original === undefined) delete process.env.SWEEPER_PROCESSING_AFTER_MS;
      else process.env.SWEEPER_PROCESSING_AFTER_MS = original;
    }
  });
});
