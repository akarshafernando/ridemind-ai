import { createInvestigationSchema } from '../../src/investigations/dto/create-investigation.dto';
import { investigationJobPayloadSchema } from '@ridemind/contracts';

describe('passenger_count bounds (1..8)', () => {
  const base = {
    pickup_longitude: -73.9851,
    pickup_latitude: 40.7484,
    dropoff_longitude: -73.9855,
    dropoff_latitude: 40.7489,
    pickup_datetime: '2026-11-24T10:00:00.000Z',
  };

  it('API DTO rejects passenger_count=9', () => {
    const result = createInvestigationSchema.safeParse({ ...base, passenger_count: 9 });
    expect(result.success).toBe(false);
  });

  it('queue schema rejects passenger_count=9', () => {
    const result = investigationJobPayloadSchema.safeParse({
      investigationId: '550e8400-e29b-41d4-a716-446655440000',
      ...base,
      passenger_count: 9,
    });
    expect(result.success).toBe(false);
  });
});
