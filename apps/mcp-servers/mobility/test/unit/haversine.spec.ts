import { haversineDistanceMiles } from '@ridemind/contracts';

describe('calculate_trip_distance unit tests (haversine)', () => {
  it('calculates zero distance for identical coordinates', () => {
    const dist = haversineDistanceMiles(40.7128, -74.006, 40.7128, -74.006);
    expect(dist).toBe(0);
  });

  it('calculates expected geodesic distance across Manhattan (Times Square to Wall Street)', () => {
    // Times Square: ~40.7580, -73.9855
    // Wall Street: ~40.7075, -74.0090
    const dist = haversineDistanceMiles(40.758, -73.9855, 40.7075, -74.009);
    // Approx 3.6 - 3.8 miles
    expect(dist).toBeGreaterThan(3.4);
    expect(dist).toBeLessThan(4.0);
  });

  it('calculates expected distance across NYC to JFK', () => {
    // Midtown: 40.7549, -73.9840
    // JFK: 40.6413, -73.7781
    const dist = haversineDistanceMiles(40.7549, -73.984, 40.6413, -73.7781);
    // Approx 13 - 14 miles straight line
    expect(dist).toBeGreaterThan(12);
    expect(dist).toBeLessThan(15);
  });
});
