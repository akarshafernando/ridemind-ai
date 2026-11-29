import { createInvestigationSchema } from '../../src/investigations/dto/create-investigation.dto';
import { investigationJobPayloadSchema } from '@ridemind/contracts';

describe('pickup_datetime validation and normalization', () => {
  const base = {
    pickup_longitude: -73.9851,
    pickup_latitude: 40.7484,
    dropoff_longitude: -73.9855,
    dropoff_latitude: 40.7489,
    passenger_count: 1,
  };

  it('accepts "-05:00" offset and normalizes to UTC', () => {
    const result = createInvestigationSchema.safeParse({
      ...base,
      pickup_datetime: '2026-11-24T05:00:00.000-05:00',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.pickup_datetime).toBe('2026-11-24T10:00:00.000Z');
    }
  });

  it('rejects a bad pickup_datetime string', () => {
    const result = createInvestigationSchema.safeParse({
      ...base,
      pickup_datetime: 'not-a-datetime',
    });
    expect(result.success).toBe(false);
  });

  it('queue schema accepts offset datetime and normalizes to UTC', () => {
    const result = investigationJobPayloadSchema.safeParse({
      investigationId: '550e8400-e29b-41d4-a716-446655440000',
      ...base,
      pickup_datetime: '2026-11-24T05:00:00.000-05:00',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.pickup_datetime).toBe('2026-11-24T10:00:00.000Z');
    }
  });
});
