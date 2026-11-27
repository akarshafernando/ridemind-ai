import {
  CompareTimePeriodsInputSchema,
  GetFareDistributionInputSchema,
  GetTopPickupAreasInputSchema,
  GetTripCohortInputSchema,
  GetTripSummaryInputSchema,
} from '@ridemind/contracts';

describe('Analytics MCP Input Validation (Unit)', () => {
  const validTraceId = '123e4567-e89b-12d3-a456-426614174000';

  describe('get_trip_summary validation', () => {
    it('accepts valid input within 31 days', () => {
      const parsed = GetTripSummaryInputSchema.safeParse({
        traceId: validTraceId,
        startDate: '2015-01-01T00:00:00Z',
        endDate: '2015-01-31T00:00:00Z',
        minFare: 5.0,
        maxFare: 50.0,
        passengerCount: 2,
      });
      expect(parsed.success).toBe(true);
    });

    it('rejects date range exceeding 31 days', () => {
      const parsed = GetTripSummaryInputSchema.safeParse({
        traceId: validTraceId,
        startDate: '2015-01-01T00:00:00Z',
        endDate: '2015-02-05T00:00:00Z', // 35 days
      });
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.message).toMatch(/31 days/);
      }
    });

    it('rejects startDate >= endDate', () => {
      const parsed = GetTripSummaryInputSchema.safeParse({
        traceId: validTraceId,
        startDate: '2015-01-10T00:00:00Z',
        endDate: '2015-01-05T00:00:00Z',
      });
      expect(parsed.success).toBe(false);
    });

    it('rejects minFare > maxFare', () => {
      const parsed = GetTripSummaryInputSchema.safeParse({
        traceId: validTraceId,
        startDate: '2015-01-01T00:00:00Z',
        endDate: '2015-01-05T00:00:00Z',
        minFare: 100,
        maxFare: 10,
      });
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.message).toMatch(/minFare must be <= maxFare/);
      }
    });

    it('rejects invalid passengerCount', () => {
      const parsed = GetTripSummaryInputSchema.safeParse({
        traceId: validTraceId,
        startDate: '2015-01-01T00:00:00Z',
        endDate: '2015-01-05T00:00:00Z',
        passengerCount: 9, // max 8
      });
      expect(parsed.success).toBe(false);
    });
  });

  describe('compare_time_periods validation', () => {
    it('accepts two valid periods', () => {
      const parsed = CompareTimePeriodsInputSchema.safeParse({
        traceId: validTraceId,
        periodA: {
          startDate: '2015-01-01T00:00:00Z',
          endDate: '2015-01-07T00:00:00Z',
        },
        periodB: {
          startDate: '2015-02-01T00:00:00Z',
          endDate: '2015-02-07T00:00:00Z',
        },
      });
      expect(parsed.success).toBe(true);
    });

    it('rejects if either period exceeds 31 days', () => {
      const parsed = CompareTimePeriodsInputSchema.safeParse({
        traceId: validTraceId,
        periodA: {
          startDate: '2015-01-01T00:00:00Z',
          endDate: '2015-02-15T00:00:00Z',
        },
        periodB: {
          startDate: '2015-03-01T00:00:00Z',
          endDate: '2015-03-07T00:00:00Z',
        },
      });
      expect(parsed.success).toBe(false);
    });
  });

  describe('get_fare_distribution validation', () => {
    it('accepts valid date range and optional passengerCount', () => {
      const parsed = GetFareDistributionInputSchema.safeParse({
        traceId: validTraceId,
        startDate: '2015-01-01T00:00:00Z',
        endDate: '2015-01-10T00:00:00Z',
        passengerCount: 1,
      });
      expect(parsed.success).toBe(true);
    });
  });

  describe('get_top_pickup_areas validation', () => {
    it('accepts allowlisted sortBys and precision values', () => {
      const parsedByCount = GetTopPickupAreasInputSchema.safeParse({
        traceId: validTraceId,
        startDate: '2015-01-01T00:00:00Z',
        endDate: '2015-01-10T00:00:00Z',
        gridPrecision: 0.01,
        limit: 10,
        sortBy: 'trip_count',
      });
      expect(parsedByCount.success).toBe(true);

      const parsedByFare = GetTopPickupAreasInputSchema.safeParse({
        traceId: validTraceId,
        startDate: '2015-01-01T00:00:00Z',
        endDate: '2015-01-10T00:00:00Z',
        gridPrecision: 0.005,
        limit: 25,
        sortBy: 'avg_fare',
      });
      expect(parsedByFare.success).toBe(true);
    });

    it('rejects unallowlisted sortBy', () => {
      const parsed = GetTopPickupAreasInputSchema.safeParse({
        traceId: validTraceId,
        startDate: '2015-01-01T00:00:00Z',
        endDate: '2015-01-10T00:00:00Z',
        sortBy: 'arbitrary_column',
      });
      expect(parsed.success).toBe(false);
    });

    it('rejects invalid gridPrecision', () => {
      const parsed = GetTopPickupAreasInputSchema.safeParse({
        traceId: validTraceId,
        startDate: '2015-01-01T00:00:00Z',
        endDate: '2015-01-10T00:00:00Z',
        gridPrecision: 0.05,
      });
      expect(parsed.success).toBe(false);
    });

    it('rejects limit > 100', () => {
      const parsed = GetTopPickupAreasInputSchema.safeParse({
        traceId: validTraceId,
        startDate: '2015-01-01T00:00:00Z',
        endDate: '2015-01-10T00:00:00Z',
        limit: 150,
      });
      expect(parsed.success).toBe(false);
    });
  });

  describe('get_trip_cohort validation', () => {
    it('accepts valid pagination and filters', () => {
      const parsed = GetTripCohortInputSchema.safeParse({
        traceId: validTraceId,
        startDate: '2015-01-01T00:00:00Z',
        endDate: '2015-01-10T00:00:00Z',
        limit: 50,
        offset: 0,
        minFare: 10,
        maxFare: 20,
      });
      expect(parsed.success).toBe(true);
    });

    it('rejects limit > 100 or offset < 0', () => {
      const parsedLimit = GetTripCohortInputSchema.safeParse({
        traceId: validTraceId,
        startDate: '2015-01-01T00:00:00Z',
        endDate: '2015-01-10T00:00:00Z',
        limit: 101,
      });
      expect(parsedLimit.success).toBe(false);

      const parsedOffset = GetTripCohortInputSchema.safeParse({
        traceId: validTraceId,
        startDate: '2015-01-01T00:00:00Z',
        endDate: '2015-01-10T00:00:00Z',
        offset: -1,
      });
      expect(parsedOffset.success).toBe(false);
    });
  });
});
