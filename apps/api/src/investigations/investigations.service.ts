import {
  Injectable,
  ConflictException,
  UnprocessableEntityException,
  NotFoundException,
  InternalServerErrorException,
  Logger,
  OnModuleDestroy,
  Inject,
  Optional,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { getPrismaClient, Investigation, PrismaClient } from '@ridemind/database';
import {
  InvestigationJobPayload,
  getInvestigationQueueOptions,
} from '@ridemind/contracts';
import { CreateInvestigationDto } from './dto/create-investigation.dto';
import { PRISMA_CLIENT } from '../common/database/prisma-client.provider';
import { hashPayload } from '../common/utils/hash';
import { metrics } from '@ridemind/observability';

export interface InvestigationCreatedResponse {
  investigationId: string;
  status: string;
  statusUrl: string;
  createdAt: string;
}

export type InvestigationResponse =
  | InvestigationCreatedResponse
  | {
      investigationId: string;
      status: string;
      startedAt: string | null;
      completedAt: string | null;
      result: unknown | null;
      error: string | null;
    };

@Injectable()
export class InvestigationsService implements OnModuleDestroy {
  private readonly logger = new Logger(InvestigationsService.name);
  private prisma: PrismaClient;
  private queue: Queue<InvestigationJobPayload>;

  constructor(
    @Optional() @Inject(PRISMA_CLIENT) prisma?: PrismaClient,
  ) {
    this.prisma = prisma ?? getPrismaClient();
    const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
    const parsedRedisUrl = new URL(redisUrl);

    this.queue = new Queue<InvestigationJobPayload>('investigations', {
      connection: {
        host: parsedRedisUrl.hostname || 'localhost',
        port: parsedRedisUrl.port ? parseInt(parsedRedisUrl.port, 10) : 6379,
        password: parsedRedisUrl.password || undefined,
      },
      defaultJobOptions: getInvestigationQueueOptions(),
    });
  }

  async onModuleDestroy() {
    await this.close();
  }

  async close() {
    try {
      await this.queue.close();
    } catch {
      // ignore
    }
    if (typeof this.prisma.$disconnect === 'function') {
      try {
        await this.prisma.$disconnect();
      } catch {
        // ignore
      }
    }
  }

  // Allow injecting dependencies for testing
  setDependencies(prisma: PrismaClient, queue: Queue<InvestigationJobPayload>) {
    this.prisma = prisma;
    this.queue = queue;
  }

  async createInvestigation(
    dto: CreateInvestigationDto,
    idempotencyKey?: string,
  ): Promise<{ statusCode: number; data: InvestigationResponse }> {
    const incomingHash = idempotencyKey ? hashPayload(dto) : null;

    if (idempotencyKey) {
      // Check if existing record exists with this idempotency key
      const existing = await this.prisma.investigation.findUnique({
        where: { idempotency_key: idempotencyKey },
      });

      if (existing) {
        return this.handleExistingIdempotentRecord(existing, incomingHash);
      }
    }

    // Attempt creation
    let investigation: Investigation;
    try {
      investigation = await this.prisma.investigation.create({
        data: {
          idempotency_key: idempotencyKey || null,
          request_hash: incomingHash,
          status: 'PENDING',
          request_payload: dto as unknown as object,
        },
      });
    } catch (err: unknown) {
      // Check for unique constraint violation on idempotency_key (concurrent race)
      if (
        err &&
        typeof err === 'object' &&
        'code' in err &&
        (err as { code: string }).code === 'P2002' &&
        idempotencyKey
      ) {
        const reRead = await this.prisma.investigation.findUnique({
          where: { idempotency_key: idempotencyKey },
        });
        if (reRead) {
          return this.handleExistingIdempotentRecord(reRead, incomingHash);
        }
      }
      this.logger.error(`DATABASE_CREATE_FAILED: ${String(err)}`);
      throw new InternalServerErrorException('DATABASE_CREATE_FAILED');
    }

    this.logger.log(`Created investigation ${investigation.id} [traceId: ${investigation.id}]`);

    // Enqueue job to Redis/BullMQ
    const jobPayload: InvestigationJobPayload = {
      investigationId: investigation.id,
      pickup_longitude: dto.pickup_longitude,
      pickup_latitude: dto.pickup_latitude,
      dropoff_longitude: dto.dropoff_longitude,
      dropoff_latitude: dto.dropoff_latitude,
      pickup_datetime: dto.pickup_datetime,
      passenger_count: dto.passenger_count,
    };

    try {
      await this.queue.add('investigate', jobPayload, {
        jobId: investigation.id,
      });
      metrics.increment('rm_queue_jobs_total', { state: 'pending' });
    } catch (queueErr) {
      // Leave the row PENDING and return a pollable ID. The worker sweeper
      // re-enqueues it after SWEEPER_PENDING_AFTER_MS.
      const reason =
        queueErr instanceof Error ? queueErr.message : String(queueErr);
      this.logger.error(
        `API_ENQUEUE_FAILED for investigation ${investigation.id}: ${reason}`,
      );
      try {
        await this.prisma.investigationEvent.create({
          data: {
            investigationId: investigation.id,
            eventType: 'API_ENQUEUE_FAILED',
            state: 'PENDING',
            attempt: 1,
            details: { reason } as object,
          },
        });
      } catch (eventErr) {
        this.logger.warn(
          `Failed to persist API_ENQUEUE_FAILED event for ${investigation.id}: ${String(eventErr)}`,
        );
      }
    }

    return {
      statusCode: 202,
      data: {
        investigationId: investigation.id,
        status: investigation.status,
        statusUrl: `/api/v1/investigations/${investigation.id}`,
        createdAt: investigation.created_at.toISOString(),
      },
    };
  }

  private handleExistingIdempotentRecord(
    existing: Investigation,
    incomingHash: string | null,
  ): { statusCode: number; data: InvestigationResponse } {
    if (existing.request_hash !== incomingHash) {
      throw new ConflictException(
        'Idempotency-Key reuse with different request payload',
      );
    }

    if (existing.status === 'COMPLETED') {
      return {
        statusCode: 200,
        data: {
          investigationId: existing.id,
          status: existing.status,
          startedAt: existing.started_at ? existing.started_at.toISOString() : null,
          completedAt: existing.completed_at
            ? existing.completed_at.toISOString()
            : null,
          result: existing.result_summary,
          error: null,
        },
      };
    }

    if (existing.status === 'FAILED') {
      throw new UnprocessableEntityException(
        'Cannot replay failed investigation with same idempotency key; use a new key to retry',
      );
    }

    // PENDING or PROCESSING
    return {
      statusCode: 202,
      data: {
        investigationId: existing.id,
        status: existing.status,
        statusUrl: `/api/v1/investigations/${existing.id}`,
        createdAt: existing.created_at.toISOString(),
      },
    };
  }

  async getInvestigationById(id: string): Promise<InvestigationResponse> {
    const investigation = await this.prisma.investigation.findUnique({
      where: { id },
    });

    if (!investigation) {
      throw new NotFoundException(`Investigation with ID ${id} not found`);
    }

    return {
      investigationId: investigation.id,
      status: investigation.status,
      startedAt: investigation.started_at
        ? investigation.started_at.toISOString()
        : null,
      completedAt: investigation.completed_at
        ? investigation.completed_at.toISOString()
        : null,
      result: investigation.result_summary,
      error: investigation.error_message,
    };
  }
}
