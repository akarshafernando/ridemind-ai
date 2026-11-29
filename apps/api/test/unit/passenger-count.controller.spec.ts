import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { InvestigationsController } from '../../src/investigations/investigations.controller';
import { InvestigationsService } from '../../src/investigations/investigations.service';
import { ApiKeyGuard } from '../../src/common/guards/api-key.guard';
import { ZodValidationFilter } from '../../src/common/filters/zod-validation.filter';

describe('passenger_count validation (controller)', () => {
  let app: INestApplication;
  const createInvestigation = jest.fn();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [InvestigationsController],
      providers: [
        { provide: InvestigationsService, useValue: { createInvestigation } },
      ],
    })
      .overrideGuard(ApiKeyGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new ZodValidationFilter());
    await app.init();
  });

  afterEach(() => createInvestigation.mockReset());
  afterAll(async () => app.close());

  it('returns 400 and never calls service for passenger_count=9', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/investigations')
      .send({
        pickup_longitude: -73.9851,
        pickup_latitude: 40.7484,
        dropoff_longitude: -73.9855,
        dropoff_latitude: 40.7489,
        pickup_datetime: '2026-11-24T10:00:00.000Z',
        passenger_count: 9,
      })
      .expect(400);

    expect(createInvestigation).not.toHaveBeenCalled();
  });
});
