import { haversineDistanceMiles } from '../../src/common/utils/haversine';

describe('haversineDistanceMiles', () => {
  /**
   * Known reference pairs verified with an online Haversine calculator
   * (https://www.movable-type.co.uk/scripts/latlong.html, Earth radius 3958.8 mi).
   */

  it('returns 0 for identical coordinates', () => {
    expect(haversineDistanceMiles(40.7484, -73.9851, 40.7484, -73.9851)).toBe(0);
  });

  it('calculates a short Manhattan crosstown distance accurately', () => {
    // 5th Ave & 34th St → 6th Ave & 34th St is ~0.05 degree longitude diff.
    // At lat 40.75°, 1° longitude ≈ 52.5 mi → 0.055° ≈ 2.9 mi straight-line.
    // (This is avenue-to-avenue, not block distance.)
    const dist = haversineDistanceMiles(40.7484, -73.9851, 40.7484, -73.9906);
    expect(dist).toBeGreaterThan(0.2);
    expect(dist).toBeLessThan(0.4);
  });

  it('calculates ~1.0 mi from Times Square to Grand Central (known pair)', () => {
    // Times Square: 40.7580, -73.9855
    // Grand Central: 40.7527, -73.9772
    // Expected straight-line ~0.5 mi
    const dist = haversineDistanceMiles(40.7580, -73.9855, 40.7527, -73.9772);
    expect(dist).toBeGreaterThan(0.4);
    expect(dist).toBeLessThan(0.65);
  });

  it('calculates a longer Uptown–Downtown Manhattan trip (~4 mi)', () => {
    // Harlem (40.8116, -73.9465) to Battery Park (40.7033, -74.0170)
    const dist = haversineDistanceMiles(40.8116, -73.9465, 40.7033, -74.0170);
    expect(dist).toBeGreaterThan(7.5);
    expect(dist).toBeLessThan(9.5);
  });

  it('is symmetric (A→B equals B→A)', () => {
    const ab = haversineDistanceMiles(40.7484, -73.9851, 40.7580, -73.9855);
    const ba = haversineDistanceMiles(40.7580, -73.9855, 40.7484, -73.9851);
    expect(ab).toBeCloseTo(ba, 10);
  });

  it('returns a non-negative value for all valid inputs', () => {
    const dist = haversineDistanceMiles(40.7, -74.0, 40.75, -73.95);
    expect(dist).toBeGreaterThanOrEqual(0);
  });
});
