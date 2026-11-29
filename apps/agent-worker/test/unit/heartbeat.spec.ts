import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeHeartbeat } from '../../src/common/heartbeat';

describe('writeHeartbeat', () => {
  it('writes the supplied timestamp as ISO 8601', () => {
    const dir = mkdtempSync('/tmp/opencode/heartbeat-');
    const path = join(dir, 'worker.heartbeat');
    const now = new Date('2026-11-29T10:00:00.000Z');

    try {
      writeHeartbeat(path, now);
      expect(readFileSync(path, 'utf8').trim()).toBe(now.toISOString());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
