/**
 * Haversine formula: calculates straight-line geodesic distance in miles
 * between two (lat, lon) coordinate pairs.
 *
 * Train/Serve Skew Note (Phase 0): The historical TLC dataset records
 * odometer/taximeter road distance in `trip_distance`. Straight-line
 * Haversine distance is an approximation, typically shorter than road distance
 * by a Manhattan street-grid tortuosity factor of ~1.2–1.4x. Phase 4 must
 * standardise on one definition across training and serving to avoid skew.
 */

export const EARTH_RADIUS_MILES = 3958.8;

/**
 * Returns the great-circle distance in miles between two geographic points.
 * @param lat1 Pickup latitude (degrees)
 * @param lon1 Pickup longitude (degrees)
 * @param lat2 Dropoff latitude (degrees)
 * @param lon2 Dropoff longitude (degrees)
 */
export function haversineDistanceMiles(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;

  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return EARTH_RADIUS_MILES * c;
}
