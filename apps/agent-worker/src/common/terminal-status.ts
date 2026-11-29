import { PrismaClient } from '@ridemind/database';

export const TERMINAL_FAILURE_EVENT = 'SWEEPER_TERMINAL_FAILURE';

const DEFAULT_EXPECTED_STATUSES = ['PENDING', 'PROCESSING'] as const;

export interface StampTerminalFailureOptions {
  /** Exact text persisted to investigations.error_message. */
  reason: string;
  /** Stable reason mirrored to details.reason; defaults to `reason`. */
  code?: string;
  source: 'queue-events' | 'sweeper';
  details?: Record<string, unknown>;
  expectedStatuses?: readonly ('PENDING' | 'PROCESSING' | 'FAILED' | 'COMPLETED')[];
  completedAt?: Date;
}

/**
 * Single owner of terminal FAILED writes. Both QueueEventsListener and the
 * sweeper call this helper so a late completion cannot overwrite a terminal
 * row and both paths emit the same durable audit event.
 *
 * Returns false when the row already left the expected state; in that case no
 * status or event is written.
 */
export async function stampTerminalFailure(
  prisma: PrismaClient,
  investigationId: string,
  options: StampTerminalFailureOptions,
): Promise<boolean> {
  const expectedStatuses = options.expectedStatuses ?? DEFAULT_EXPECTED_STATUSES;
  const result = await prisma.investigation.updateMany({
    where: {
      id: investigationId,
      status: { in: [...expectedStatuses] },
    },
    data: {
      status: 'FAILED',
      error_message: options.reason,
      completed_at: options.completedAt ?? new Date(),
    },
  });

  if (result.count === 0) {
    return false;
  }

  try {
    await prisma.investigationEvent.create({
      data: {
        investigationId,
        eventType: TERMINAL_FAILURE_EVENT,
        state: 'FAILED',
        attempt: 1,
        details: {
          reason: options.code ?? options.reason,
          source: options.source,
          ...(options.details ?? {}),
        } as object,
      },
    });
  } catch (err) {
    // The terminal reason is authoritative; a failed audit write must not
    // roll it back or interrupt the listener/sweeper.
    console.warn(
      `[TerminalStatus] Failed to persist terminal event for ${investigationId}: ${String(err)}`,
    );
  }

  return true;
}
