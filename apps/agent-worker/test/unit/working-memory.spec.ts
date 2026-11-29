import { RedisLike, WorkingMemory, workingMemoryKey } from '../../src/memory/working-memory';

class FakeRedis implements RedisLike {
  readonly store = new Map<string, string>();
  readonly expiries = new Map<string, number>();

  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }

  async set(key: string, value: string, mode: 'EX', ttlSeconds: number): Promise<unknown> {
    if (mode !== 'EX') throw new Error('expected EX');
    this.store.set(key, value);
    this.expiries.set(key, ttlSeconds);
    return 'OK';
  }

  async del(key: string): Promise<number> {
    return this.store.delete(key) ? 1 : 0;
  }
}

describe('WorkingMemory', () => {
  let redis: FakeRedis;
  let memory: WorkingMemory;
  let now: Date;

  beforeEach(() => {
    redis = new FakeRedis();
    now = new Date('2026-11-29T10:00:00.000Z');
    memory = new WorkingMemory(redis, 60, () => now);
  });

  it('stores bounded state under a TTL key', async () => {
    const key = workingMemoryKey('inv-1', 'run-1');
    await memory.init('inv-1', 'run-1', { window: '7d' });
    expect(redis.expiries.get(key)).toBe(60);

    await memory.recordStep('inv-1', 'run-1', 'planning', 0);
    await memory.recordToolNote('inv-1', 'run-1', 'get_trips_near_point', 'x'.repeat(900));

    const state = await memory.get('inv-1', 'run-1');
    expect(state?.status).toBe('RUNNING');
    expect(state?.plan).toEqual({ window: '7d' });
    expect(state?.steps).toHaveLength(1);
    expect(state?.toolNotes[0].summary).toHaveLength(500);
  });

  it('caps history at 64 entries and finishes with a status', async () => {
    await memory.init('inv-1', 'run-1');
    for (let index = 0; index < 70; index += 1) {
      await memory.recordStep('inv-1', 'run-1', `step-${index}`, index);
    }
    await memory.finish('inv-1', 'run-1', 'COMPLETED', 'done');
    const state = await memory.get('inv-1', 'run-1');
    expect(state?.steps).toHaveLength(64);
    expect(state?.steps[0].name).toBe('step-6');
    expect(state?.status).toBe('COMPLETED');
    expect(state?.summary).toBe('done');

    await memory.clear('inv-1', 'run-1');
    expect(await memory.get('inv-1', 'run-1')).toBeNull();
  });

  it('does not create state for a missing key', async () => {
    await memory.recordStep('missing', 'run', 'planning', 1);
    expect(await memory.get('missing', 'run')).toBeNull();
  });
});
