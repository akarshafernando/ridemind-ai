import {
  TERMINAL_FAILURE_EVENT,
  stampTerminalFailure,
} from '../../src/common/terminal-status';

function makePrisma(count: number, eventCreateError?: Error) {
  const updateMany = jest.fn().mockResolvedValue({ count });
  const create = jest
    .fn()
    .mockResolvedValue({})
    .mockImplementation(() => {
      if (eventCreateError) return Promise.reject(eventCreateError);
      return Promise.resolve({});
    });
  return {
    prisma: {
      investigation: { updateMany },
      investigationEvent: { create },
    } as never,
    updateMany,
    create,
  };
}

describe('stampTerminalFailure', () => {
  it('writes FAILED, the exact reason and completed_at with conditional status', async () => {
    const { prisma, updateMany, create } = makePrisma(1);
    const completedAt = new Date('2026-11-29T10:00:00.000Z');

    const stamped = await stampTerminalFailure(prisma, 'inv-1', {
      reason: 'STALLED_JOB_TIMEOUT',
      source: 'sweeper',
      completedAt,
    });

    expect(stamped).toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: 'inv-1',
        status: { in: ['PENDING', 'PROCESSING'] },
      },
      data: {
        status: 'FAILED',
        error_message: 'STALLED_JOB_TIMEOUT',
        completed_at: completedAt,
      },
    });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        investigationId: 'inv-1',
        eventType: TERMINAL_FAILURE_EVENT,
        state: 'FAILED',
        details: expect.objectContaining({
          reason: 'STALLED_JOB_TIMEOUT',
          source: 'sweeper',
        }),
      }),
    });
  });

  it('honors a narrowed expected-status list', async () => {
    const { prisma, updateMany } = makePrisma(1);

    await stampTerminalFailure(prisma, 'inv-2', {
      reason: 'PROCESSING_JOB_MISSING',
      source: 'sweeper',
      expectedStatuses: ['PROCESSING'],
    });

    expect(updateMany.mock.calls[0][0].where.status).toEqual({ in: ['PROCESSING'] });
  });

  it('does not write an event when the row already left the expected state', async () => {
    const { prisma, create } = makePrisma(0);

    const stamped = await stampTerminalFailure(prisma, 'inv-3', {
      reason: 'TERMINAL_JOB_FAILURE_NOT_STAMPED',
      source: 'queue-events',
    });

    expect(stamped).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });

  it('keeps the terminal reason authoritative when the audit write fails', async () => {
    const { prisma } = makePrisma(1, new Error('event table unavailable'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      await expect(
        stampTerminalFailure(prisma, 'inv-4', {
          reason: 'SWEEPER_RETRY_LIMIT',
          source: 'sweeper',
        }),
      ).resolves.toBe(true);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('mirrors an explicit stable code into details.reason', async () => {
    const { prisma, create } = makePrisma(1);

    await stampTerminalFailure(prisma, 'inv-5', {
      reason: 'Job failed after all retries',
      code: 'TERMINAL_JOB_FAILURE_NOT_STAMPED',
      source: 'queue-events',
      details: { jobFailedReason: 'Job failed after all retries' },
    });

    expect(create.mock.calls[0][0].data.details).toMatchObject({
      reason: 'TERMINAL_JOB_FAILURE_NOT_STAMPED',
      source: 'queue-events',
      jobFailedReason: 'Job failed after all retries',
    });
  });
});
