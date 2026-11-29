import { writeFileSync } from 'node:fs';

/** Publish a freshness marker for the Compose worker healthcheck. */
export function writeHeartbeat(path: string, now: Date = new Date()): void {
  writeFileSync(path, `${now.toISOString()}\n`, 'utf8');
}
