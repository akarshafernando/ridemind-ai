import { EventEmitter } from 'events';
import { QueueEventsListener } from '../../src/listeners/queue-events.listener';
import {
  WorkerUnrecoverableError,
} from '../../src/common/errors/unrecoverable.error';
import { UnrecoverableError } from 'bullmq';

// ─────────────────────────────────────────────────────────────────────────────
// Mock QueueEvents so no live Redis connection is needed.
//
// jest.mock() is hoisted before variable declarations, so the FakeQueueEvents
// class cannot be referenced by name inside the factory. Instead we define it
// inline inside the factory and also expose it on a module-level variable that
// is re-assigned inside the factory via a closure trick.
// ─────────────────────────────────────────────────────────────────────────────

// Filled in by the jest.mock factory below — used in makeListener().
let LastFakeQueueEventsInstance: EventEmitter | null = null;

jest.mock('bullmq', () => {
  const actual = jest.requireActual<typeof import('bullmq')>('bullmq');

  class FakeQueueEvents extends EventEmitter {
    constructor(_queueName: string, _opts?: unknown) {
      super();
      // Track the most-recently created instance so tests can emit events.
      LastFakeQueueEventsInstance = this;
    }
    async close(): Promise<void> { /* no-op */ }
  }

  return { ...actual, QueueEvents: FakeQueueEvents };
});

// ─────────────────────────────────────────────────────────────────────────────
// Mock Prisma so no live DB connection is needed.
// ─────────────────────────────────────────────────────────────────────────────
function makeMockPrisma() {
  return {
    investigation: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    investigationEvent: {
      create: jest.fn().mockResolvedValue({}),
    },
  };
}

const stubConnection = { host: 'localhost', port: 6379 };

// ─────────────────────────────────────────────────────────────────────────────
// Helper: create a listener and return both the listener and its internal
// FakeQueueEvents emitter so we can fire synthetic events in tests.
// ─────────────────────────────────────────────────────────────────────────────
function makeListener(mockPrisma: ReturnType<typeof makeMockPrisma>) {
  const listener = new QueueEventsListener(
    stubConnection,
    mockPrisma as unknown as import('@ridemind/database').PrismaClient,
  );
  // Grab the internal QueueEvents instance (which is now a FakeQueueEvents).
  const internalQe = (listener as unknown as { queueEvents: EventEmitter })
    .queueEvents;
  return { listener, internalQe };
}

// ─────────────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────────────
describe('QueueEventsListener', () => {
  let mockPrisma: ReturnType<typeof makeMockPrisma>;

  beforeEach(() => {
    mockPrisma = makeMockPrisma();
    jest.clearAllMocks();
  });

  // ── 1. Happy-path terminal failure ─────────────────────────────────────────

  it('stamps DB record FAILED with error_message and completed_at on terminal "failed" event', async () => {
    const { listener, internalQe } = makeListener(mockPrisma);

    // Simulate BullMQ emitting the terminal 'failed' event
    internalQe.emit('failed', {
      jobId: 'inv-uuid-terminal',
      failedReason: 'ML service connection timeout after 3 attempts',
    });

    // Allow the async handler to settle
    await new Promise((r) => setImmediate(r));

    expect(mockPrisma.investigation.updateMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.investigation.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'inv-uuid-terminal',
        status: { in: ['PENDING', 'PROCESSING'] },
      },
      data: {
        status: 'FAILED',
        error_message: 'ML service connection timeout after 3 attempts',
        completed_at: expect.any(Date),
      },
    });

    await listener.close();
  });

  it('records the exact failedReason string provided by BullMQ in error_message', async () => {
    const { listener, internalQe } = makeListener(mockPrisma);
    const reason = 'PostGIS statement timeout after 3000ms';

    internalQe.emit('failed', { jobId: 'inv-abc', failedReason: reason });
    await new Promise((r) => setImmediate(r));

    const updateCall = mockPrisma.investigation.updateMany.mock.calls[0][0];
    expect(updateCall.data.error_message).toBe(reason);

    await listener.close();
  });

  it('uses the jobId as the investigation id in the DB where clause', async () => {
    const { listener, internalQe } = makeListener(mockPrisma);

    internalQe.emit('failed', {
      jobId: 'specific-inv-id-999',
      failedReason: 'some error',
    });
    await new Promise((r) => setImmediate(r));

    expect(mockPrisma.investigation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'specific-inv-id-999' }),
      }),
    );

    await listener.close();
  });

  // ── 2. Intermediate attempt vs terminal distinction ─────────────────────────
  //
  // The Worker instance emits 'failed' on EVERY attempt. QueueEventsListener
  // only subscribes to QueueEvents, not the Worker — so it is structurally
  // incapable of responding to intermediate Worker failures.
  // We verify this by confirming that only 'failed' events on the QueueEvents
  // stream trigger a DB update; unrelated events do not.

  it('does NOT update DB when an unrelated event is emitted on QueueEvents', async () => {
    const { listener, internalQe } = makeListener(mockPrisma);

    // Emit a 'completed' event — listener must ignore it
    internalQe.emit('completed', { jobId: 'inv-xyz', returnValue: '{}' });
    // Emit a 'progress' event — listener must ignore it
    internalQe.emit('progress', { jobId: 'inv-xyz', data: 50 });
    // Emit a 'waiting' event — listener must ignore it
    internalQe.emit('waiting', { jobId: 'inv-xyz' });

    await new Promise((r) => setImmediate(r));

    expect(mockPrisma.investigation.updateMany).not.toHaveBeenCalled();

    await listener.close();
  });

  it('updates DB exactly once per terminal failure event (not once per retry attempt)', async () => {
    const { listener, internalQe } = makeListener(mockPrisma);

    // Emit exactly one terminal 'failed' event (the final one after retries)
    internalQe.emit('failed', {
      jobId: 'inv-retry-exhausted',
      failedReason: 'Connection refused',
    });

    await new Promise((r) => setImmediate(r));

    // DB updated exactly once — not 3 times (once per attempt)
    expect(mockPrisma.investigation.updateMany).toHaveBeenCalledTimes(1);

    await listener.close();
  });

  // ── 3. Fault tolerance ──────────────────────────────────────────────────────

  it('does not throw if the DB update itself fails — listener loop continues', async () => {
    mockPrisma.investigation.updateMany.mockRejectedValueOnce(
      new Error('DB connection lost'),
    );

    const { listener, internalQe } = makeListener(mockPrisma);

    // Should not throw even though DB update will fail
    expect(() => {
      internalQe.emit('failed', {
        jobId: 'inv-db-err',
        failedReason: 'some failure',
      });
    }).not.toThrow();

    await new Promise((r) => setImmediate(r));

    // DB update was attempted once despite throwing
    expect(mockPrisma.investigation.updateMany).toHaveBeenCalledTimes(1);

    // A second event must still be handled (listener loop not broken)
    internalQe.emit('failed', {
      jobId: 'inv-second',
      failedReason: 'second failure',
    });
    await new Promise((r) => setImmediate(r));

    expect(mockPrisma.investigation.updateMany).toHaveBeenCalledTimes(2);

    await listener.close();
  });

  // ── 4. Multiple jobs ─────────────────────────────────────────────────────────

  it('handles terminal failures for multiple distinct jobs independently', async () => {
    const { listener, internalQe } = makeListener(mockPrisma);

    internalQe.emit('failed', { jobId: 'job-A', failedReason: 'reason A' });
    internalQe.emit('failed', { jobId: 'job-B', failedReason: 'reason B' });

    await new Promise((r) => setImmediate(r));

    expect(mockPrisma.investigation.updateMany).toHaveBeenCalledTimes(2);

    const calls = mockPrisma.investigation.updateMany.mock.calls;
    expect(calls[0][0]).toMatchObject({
      where: { id: 'job-A' },
      data: { status: 'FAILED', error_message: 'reason A' },
    });
    expect(calls[1][0]).toMatchObject({
      where: { id: 'job-B' },
      data: { status: 'FAILED', error_message: 'reason B' },
    });

    await listener.close();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// WorkerUnrecoverableError tests
// ─────────────────────────────────────────────────────────────────────────────
describe('WorkerUnrecoverableError', () => {
  it('is an instance of BullMQ UnrecoverableError (so BullMQ halts retries)', () => {
    const err = new WorkerUnrecoverableError('bad payload');
    expect(err).toBeInstanceOf(UnrecoverableError);
  });

  it('is an instance of Error', () => {
    const err = new WorkerUnrecoverableError('bad payload');
    expect(err).toBeInstanceOf(Error);
  });

  it('carries the reason in both .message and .reason', () => {
    const reason = 'ML service returned HTTP 422 — invalid coordinate range';
    const err = new WorkerUnrecoverableError(reason);
    expect(err.message).toBe(reason);
    expect(err.reason).toBe(reason);
  });

  it('has name "WorkerUnrecoverableError" for distinguishable stack traces', () => {
    const err = new WorkerUnrecoverableError('some reason');
    expect(err.name).toBe('WorkerUnrecoverableError');
  });

  it('reason is accessible after re-throwing and catching as Error', () => {
    let caught: unknown;
    try {
      throw new WorkerUnrecoverableError('coordinate parse failure');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(WorkerUnrecoverableError);
    expect((caught as WorkerUnrecoverableError).reason).toBe(
      'coordinate parse failure',
    );
  });

  it('instanceof check survives re-throw as generic Error type', () => {
    function throwIt(): never {
      throw new WorkerUnrecoverableError('wrapped');
    }
    expect(throwIt).toThrow(UnrecoverableError);
    expect(throwIt).toThrow(WorkerUnrecoverableError);
  });
});
