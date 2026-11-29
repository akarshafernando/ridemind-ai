import { ConflictException, UnprocessableEntityException, NotFoundException } from '@nestjs/common';
import { InvestigationsService } from '../../src/investigations/investigations.service';
import { hashPayload } from '../../src/common/utils/hash';
import { metrics } from '@ridemind/observability';

describe('InvestigationsService (Unit)', () => {
  let service: InvestigationsService;
  let mockPrisma: any;
  let mockQueue: any;

  beforeEach(() => {
    metrics.reset();
    service = new InvestigationsService();
    mockPrisma = {
      investigation: {
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      investigationEvent: {
        create: jest.fn().mockResolvedValue({}),
      },
    };
    mockQueue = {
      add: jest.fn().mockResolvedValue({ id: 'job-1' }),
      close: jest.fn().mockResolvedValue(undefined),
    };
    // Close the initial real queue to avoid open handle
    service.close();
    service.setDependencies(mockPrisma, mockQueue);
  });

  afterEach(async () => {
    await service.close();
  });

  const sampleDto = {
    pickup_longitude: -73.9851,
    pickup_latitude: 40.7484,
    dropoff_longitude: -73.9855,
    dropoff_latitude: 40.7489,
    pickup_datetime: '2026-11-24T10:00:00.000Z',
    passenger_count: 1,
  };

  it('creates investigation and enqueues job successfully without idempotency key', async () => {
    const createdInvestigation = {
      id: 'uuid-1234',
      idempotency_key: null,
      request_hash: null,
      status: 'PENDING',
      request_payload: sampleDto,
      created_at: new Date('2026-11-24T10:00:00.000Z'),
    };
    mockPrisma.investigation.create.mockResolvedValue(createdInvestigation);

    const result = await service.createInvestigation(sampleDto);

    expect(result.statusCode).toBe(202);
    expect(result.data).toEqual({
      investigationId: 'uuid-1234',
      status: 'PENDING',
      statusUrl: '/api/v1/investigations/uuid-1234',
      createdAt: '2026-11-24T10:00:00.000Z',
    });
    expect(mockQueue.add).toHaveBeenCalledWith(
      'investigate',
      expect.objectContaining({ investigationId: 'uuid-1234' }),
      { jobId: 'uuid-1234' },
    );
    expect(metrics.render()).toContain('rm_queue_jobs_total{state="pending"} 1');
  });

  it('returns existing record with 200 OK when completed record is replayed with same key', async () => {
    const hash = hashPayload(sampleDto);
    const existing = {
      id: 'uuid-completed',
      idempotency_key: 'idem-key-1',
      request_hash: hash,
      status: 'COMPLETED',
      started_at: new Date('2026-11-24T10:00:01.000Z'),
      completed_at: new Date('2026-11-24T10:00:03.000Z'),
      result_summary: { traceId: 'uuid-completed', is_stub: true },
      error_message: null,
    };
    mockPrisma.investigation.findUnique.mockResolvedValue(existing);

    const result = await service.createInvestigation(sampleDto, 'idem-key-1');

    expect(result.statusCode).toBe(200);
    expect(result.data).toEqual({
      investigationId: 'uuid-completed',
      status: 'COMPLETED',
      startedAt: '2026-11-24T10:00:01.000Z',
      completedAt: '2026-11-24T10:00:03.000Z',
      result: { traceId: 'uuid-completed', is_stub: true },
      error: null,
    });
    expect(mockQueue.add).not.toHaveBeenCalled();
  });

  it('throws ConflictException (409) when idempotency key is replayed with different payload', async () => {
    const existing = {
      id: 'uuid-1234',
      idempotency_key: 'idem-key-1',
      request_hash: 'different_hash_value',
      status: 'PENDING',
    };
    mockPrisma.investigation.findUnique.mockResolvedValue(existing);

    await expect(
      service.createInvestigation(sampleDto, 'idem-key-1'),
    ).rejects.toThrow(ConflictException);
  });

  it('throws UnprocessableEntityException (422) when replaying failed investigation', async () => {
    const hash = hashPayload(sampleDto);
    const existing = {
      id: 'uuid-failed',
      idempotency_key: 'idem-key-1',
      request_hash: hash,
      status: 'FAILED',
    };
    mockPrisma.investigation.findUnique.mockResolvedValue(existing);

    await expect(
      service.createInvestigation(sampleDto, 'idem-key-1'),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('keeps the row PENDING and returns a pollable ID when Redis enqueue throws', async () => {
    const created = {
      id: 'uuid-err',
      status: 'PENDING',
      created_at: new Date(),
    };
    mockPrisma.investigation.create.mockResolvedValue(created);
    mockQueue.add.mockRejectedValue(new Error('Redis connection down'));

    const result = await service.createInvestigation(sampleDto);

    expect(result.statusCode).toBe(202);
    expect(result.data).toEqual({
      investigationId: 'uuid-err',
      status: 'PENDING',
      statusUrl: '/api/v1/investigations/uuid-err',
      createdAt: created.created_at.toISOString(),
    });
    expect(mockPrisma.investigation.update).not.toHaveBeenCalled();
    expect(mockPrisma.investigationEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        investigationId: 'uuid-err',
        eventType: 'API_ENQUEUE_FAILED',
        state: 'PENDING',
        details: { reason: 'Redis connection down' },
      }),
    });
  });

  it('reports a database create failure with DATABASE_CREATE_FAILED', async () => {
    mockPrisma.investigation.create.mockRejectedValue(new Error('DB down'));

    await expect(service.createInvestigation(sampleDto)).rejects.toThrow(
      'DATABASE_CREATE_FAILED',
    );
  });

  it('getInvestigationById returns not found when id does not exist', async () => {
    mockPrisma.investigation.findUnique.mockResolvedValue(null);
    await expect(service.getInvestigationById('uuid-non-existent')).rejects.toThrow(
      NotFoundException,
    );
  });
});
