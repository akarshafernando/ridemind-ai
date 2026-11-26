import { canonicalJson, hashPayload } from '../../src/common/utils/hash';

describe('Hash Utils', () => {
  it('should deterministically order keys regardless of insertion order', () => {
    const objA = {
      pickup_latitude: 40.7484,
      pickup_longitude: -73.9851,
      passenger_count: 1,
      nested: { b: 2, a: 1 },
    };

    const objB = {
      nested: { a: 1, b: 2 },
      passenger_count: 1,
      pickup_longitude: -73.9851,
      pickup_latitude: 40.7484,
    };

    const jsonA = canonicalJson(objA);
    const jsonB = canonicalJson(objB);

    expect(jsonA).toEqual(jsonB);

    const hashA = hashPayload(objA);
    const hashB = hashPayload(objB);

    expect(hashA).toEqual(hashB);
    expect(hashA).toMatch(/^[a-f0-9]{64}$/);
  });

  it('should handle primitives and arrays in canonicalJson', () => {
    expect(canonicalJson(null)).toBe('null');
    expect(canonicalJson('hello')).toBe('"hello"');
    expect(canonicalJson(123)).toBe('123');
    expect(canonicalJson([3, 2, 1])).toBe('[3,2,1]');
  });
});
