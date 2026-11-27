import {
  DateRangeSchema,
  EstimateFareInputSchema,
  FareFilterSchema,
  GetPickupHotspotsInputSchema,
  GetTopPickupAreasInputSchema,
  GetTripCohortInputSchema,
  GetTripSummaryInputSchema,
  GetTripsNearPointInputSchema,
  LatitudeSchema,
  LongitudeSchema,
  MAX_DATE_RANGE_DAYS,
  McpToolErrorSchema,
  PaginationSchema,
  ScoreFareAnomalyInputSchema,
  haversineDistanceMiles,
} from '../src';

describe('MCP Shared Contracts & Bounds', () => {
  describe('LatitudeSchema & LongitudeSchema', () => {
    it('accepts valid NYC coordinates and rejects out-of-range coordinates', () => {
      expect(LatitudeSchema.safeParse(40.758).success).toBe(true);
      expect(LongitudeSchema.safeParse(-73.9855).success).toBe(true);
      expect(LatitudeSchema.safeParse(-90).success).toBe(true);
      expect(LatitudeSchema.safeParse(90).success).toBe(true);
      expect(LatitudeSchema.safeParse(90.001).success).toBe(false);
      expect(LatitudeSchema.safeParse(-90.001).success).toBe(false);
      expect(LongitudeSchema.safeParse(180.001).success).toBe(false);
      expect(LongitudeSchema.safeParse(-180.001).success).toBe(false);
    });
  });

  describe('DateRangeSchema', () => {
    it('accepts a valid range <= 31 days with UTC offset', () => {
      const res = DateRangeSchema.safeParse({
        startDate: '2015-01-01T00:00:00Z',
        endDate: '2015-01-31T23:59:59Z',
      });
      expect(res.success).toBe(true);
    });

    it('rejects startDate >= endDate', () => {
      expect(
        DateRangeSchema.safeParse({
          startDate: '2015-01-10T00:00:00Z',
          endDate: '2015-01-10T00:00:00Z',
        }).success,
      ).toBe(false);

      expect(
        DateRangeSchema.safeParse({
          startDate: '2015-01-11T00:00:00Z',
          endDate: '2015-01-10T00:00:00Z',
        }).success,
      ).toBe(false);
    });

    it(`rejects ranges exceeding ${MAX_DATE_RANGE_DAYS} days`, () => {
      const res = DateRangeSchema.safeParse({
        startDate: '2015-01-01T00:00:00Z',
        endDate: '2015-02-01T00:00:01Z',
      });
      expect(res.success).toBe(false);
    });

    it('rejects timestamps without timezone offset', () => {
      const res = DateRangeSchema.safeParse({
        startDate: '2015-01-01T00:00:00',
        endDate: '2015-01-02T00:00:00Z',
      });
      expect(res.success).toBe(false);
    });
  });

  describe('FareFilterSchema', () => {
    it('accepts valid minFare <= maxFare and optional bounds', () => {
      expect(FareFilterSchema.safeParse({}).success).toBe(true);
      expect(FareFilterSchema.safeParse({ minFare: 5, maxFare: 5 }).success).toBe(true);
      expect(FareFilterSchema.safeParse({ minFare: 5, maxFare: 25 }).success).toBe(true);
    });

    it('rejects minFare > maxFare or negative fares', () => {
      expect(FareFilterSchema.safeParse({ minFare: 30, maxFare: 10 }).success).toBe(false);
      expect(FareFilterSchema.safeParse({ minFare: -1 }).success).toBe(false);
    });
  });

  describe('PaginationSchema', () => {
    it('applies defaults and enforces limit 1..100, offset >= 0', () => {
      expect(PaginationSchema.parse({})).toEqual({ limit: 20, offset: 0 });
      expect(PaginationSchema.safeParse({ limit: 0 }).success).toBe(false);
      expect(PaginationSchema.safeParse({ limit: 101 }).success).toBe(false);
      expect(PaginationSchema.safeParse({ offset: -1 }).success).toBe(false);
    });
  });

  describe('Tool-specific bounds', () => {
    it('enforces ScoreFareAnomalyInputSchema trips.min(1).max(20)', () => {
      const validTrip = {
        fare_amount: 12.5,
        trip_distance_miles: 2.3,
        pickup_datetime: '2015-01-15T14:00:00Z',
      };
      expect(ScoreFareAnomalyInputSchema.safeParse({ trips: [] }).success).toBe(false);
      expect(
        ScoreFareAnomalyInputSchema.safeParse({
          trips: Array.from({ length: 20 }, () => validTrip),
        }).success,
      ).toBe(true);
      expect(
        ScoreFareAnomalyInputSchema.safeParse({
          trips: Array.from({ length: 21 }, () => validTrip),
        }).success,
      ).toBe(false);
    });

    it('enforces GetTopPickupAreasInputSchema gridPrecision & sortBy allowlists', () => {
      const base = {
        startDate: '2015-01-01T00:00:00Z',
        endDate: '2015-01-02T00:00:00Z',
      };
      expect(GetTopPickupAreasInputSchema.parse(base)).toMatchObject({
        gridPrecision: 0.01,
        limit: 10,
        sortBy: 'trip_count',
      });
      expect(
        GetTopPickupAreasInputSchema.safeParse({ ...base, gridPrecision: 0.03 }).success,
      ).toBe(false);
      expect(
        GetTopPickupAreasInputSchema.safeParse({ ...base, sortBy: 'fare_amount' }).success,
      ).toBe(false);
    });

    it('enforces GetPickupHotspotsInputSchema and GetTripsNearPointInputSchema bounds', () => {
      expect(
        GetPickupHotspotsInputSchema.safeParse({
          startDate: '2015-01-01T00:00:00Z',
          endDate: '2015-01-02T00:00:00Z',
          cellSizeDegrees: 0.001,
        }).success,
      ).toBe(false);
      expect(
        GetTripsNearPointInputSchema.safeParse({
          longitude: -73.9855,
          latitude: 40.758,
          radiusMeters: 49,
        }).success,
      ).toBe(false);
      expect(
        GetTripsNearPointInputSchema.safeParse({
          longitude: -73.9855,
          latitude: 40.758,
          radiusMeters: 5001,
        }).success,
      ).toBe(false);
    });

    it('validates EstimateFareInputSchema and GetTripSummaryInputSchema / GetTripCohortInputSchema', () => {
      expect(
        EstimateFareInputSchema.safeParse({
          pickup_latitude: 40.758,
          pickup_longitude: -73.9855,
          dropoff_latitude: 40.7614,
          dropoff_longitude: -73.9776,
          pickup_datetime: '2015-01-15T14:00:00Z',
          passenger_count: 2,
        }).success,
      ).toBe(true);
      expect(
        GetTripSummaryInputSchema.safeParse({
          startDate: '2015-01-01T00:00:00Z',
          endDate: '2015-01-02T00:00:00Z',
          minFare: 20,
          maxFare: 10,
        }).success,
      ).toBe(false);
      expect(
        GetTripCohortInputSchema.safeParse({
          startDate: '2015-01-01T00:00:00Z',
          endDate: '2015-01-02T00:00:00Z',
          limit: 50,
          offset: 0,
        }).success,
      ).toBe(true);
    });

    it('validates McpToolErrorSchema', () => {
      expect(
        McpToolErrorSchema.safeParse({
          code: 'UPSTREAM_TIMEOUT',
          retryable: true,
          statusCode: 504,
          message: 'ML service request timed out after 3000ms',
        }).success,
      ).toBe(true);
    });
  });

  describe('haversineDistanceMiles', () => {
    it('returns 0 for identical coordinates', () => {
      expect(haversineDistanceMiles(40.758, -73.9855, 40.758, -73.9855)).toBe(0);
    });

    it('computes expected straight-line distance in miles', () => {
      // Times Square (40.7580, -73.9855) to Penn Station (40.7506, -73.9935) ~ 0.66 miles
      const miles = haversineDistanceMiles(40.758, -73.9855, 40.7506, -73.9935);
      expect(miles).toBeGreaterThan(0.5);
      expect(miles).toBeLessThan(0.8);
    });
  });
});
