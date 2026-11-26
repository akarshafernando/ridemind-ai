import * as crypto from 'crypto';

/**
 * Returns canonical JSON string representation where object keys are sorted recursively.
 * This guarantees that hashing is resilient to key order differences.
 */
export function canonicalJson(obj: unknown): string {
  if (obj === null || typeof obj !== 'object') {
    return JSON.stringify(obj);
  }

  if (Array.isArray(obj)) {
    return '[' + obj.map(canonicalJson).join(',') + ']';
  }

  const keys = Object.keys(obj as Record<string, unknown>).sort();
  const pairs = keys.map(
    (k) => `${JSON.stringify(k)}:${canonicalJson((obj as Record<string, unknown>)[k])}`,
  );
  return '{' + pairs.join(',') + '}';
}

/**
 * Calculates SHA-256 hash of canonical JSON string of a payload.
 */
export function hashPayload(payload: unknown): string {
  const canonical = canonicalJson(payload);
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}
