import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import {
  assertSafeDestructiveTestDatabase,
  createTestPgPool,
  MemoryRepository,
  MemoryScope,
} from '../src/index';

function loadRepoEnv(): void {
  const envPath = path.resolve(__dirname, '../../../.env');
  if (!fs.existsSync(envPath)) return;
  for (const rawLine of fs.readFileSync(envPath, 'utf-8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    const value = line.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) process.env[key] = value;
  }
}
loadRepoEnv();

const scope: MemoryScope = { scopeType: 'tenant', scopeId: 'memory-test' };
const otherScope: MemoryScope = { scopeType: 'tenant', scopeId: 'other-tenant' };
const sourceRef = `memory-repo-test-${process.pid}`;

describe('MemoryRepository integration', () => {
  let pool: Pool;
  let repo: MemoryRepository;
  let investigationId: string;
  let memoryId: string;

  beforeAll(async () => {
    pool = createTestPgPool();
    await assertSafeDestructiveTestDatabase(pool);
    repo = new MemoryRepository(pool);
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO investigations (id, request_payload, status)
       VALUES (gen_random_uuid(), '{}'::jsonb, 'COMPLETED') RETURNING id`,
    );
    investigationId = rows[0].id;
  });

  afterAll(async () => {
    if (pool) {
      await pool.query('DELETE FROM memory_items WHERE source_ref LIKE $1', [`${sourceRef}%`]);
      if (investigationId) {
        await pool.query('DELETE FROM investigations WHERE id = $1', [investigationId]);
      }
      await pool.end();
    }
  });

  it('creates a candidate that is invisible to search until curated', async () => {
    const created = await repo.saveCandidate({
      memoryType: 'episodic',
      scope,
      title: 'Fare anomaly near Times Square',
      content: 'Taxi fare anomaly investigation found an unusually high fare near Times Square.',
      metadata: { dataset: 'synthetic_25k.csv' },
      sourceRef: `${sourceRef}-candidate`,
    });
    memoryId = created.id;
    expect(created.status).toBe('candidate');
    expect(created.metadata.dataset).toBe('synthetic_25k.csv');
    expect(await repo.search({ scope, query: created.title })).toEqual([]);
    expect(await repo.activate(created.id, otherScope)).toBe(false);
    expect(await repo.activate(created.id, scope)).toBe(true);
  });

  it('finds active memories by meaning inside the authorised scope only', async () => {
    const found = await repo.search({
      scope,
      query: 'high taxi fare Times Square anomaly',
      memoryTypes: ['episodic'],
    });
    expect(found.length).toBeGreaterThan(0);
    expect(found[0].id).toBe(memoryId);
    expect(found[0].similarity).toBeGreaterThan(0.15);
    expect(
      await repo.search({ scope: otherScope, query: 'high taxi fare Times Square anomaly' }),
    ).toEqual([]);
  });

  it('returns investigation history from active episodic memories', async () => {
    await pool.query(
      `UPDATE memory_items SET source_ref = $1 WHERE id = $2`,
      [investigationId, memoryId],
    );
    const history = await repo.getInvestigationHistory({ scope });
    expect(history.some((item) => item.investigationId === investigationId)).toBe(true);
    expect(await repo.getInvestigationHistory({ scope: otherScope })).toEqual([]);
  });

  it('tombstones a memory and removes its embedding', async () => {
    expect(await repo.forget(memoryId, otherScope)).toBe(false);
    expect(await repo.forget(memoryId, scope)).toBe(true);
    expect(await repo.search({ scope, query: 'taxi fare anomaly Times Square' })).toEqual([]);
    const { rows } = await pool.query<{ status: string; embedding: string | null }>(
      'SELECT status, embedding::text FROM memory_items WHERE id = $1',
      [memoryId],
    );
    expect(rows[0].status).toBe('deleted');
    expect(rows[0].embedding).toBeNull();
  });

  it('reads only approved procedures and honours version selection', async () => {
    await pool.query(
      `INSERT INTO procedures (procedure_id, version, status, content, allowed_tools)
       VALUES ($1, 1, 'draft', '{}'::jsonb, '{}'),
              ($1, 2, 'approved', '{"steps":["check evidence"]}'::jsonb, '{get_trip_summary}')
       ON CONFLICT DO NOTHING`,
      [`fare-test-${process.pid}`],
    );
    const procedure = await repo.getProcedure(`fare-test-${process.pid}`);
    expect(procedure?.version).toBe(2);
    expect(procedure?.allowedTools).toEqual(['get_trip_summary']);
    expect(await repo.getProcedure(`fare-test-${process.pid}`, 1)).toBeNull();
    await pool.query('DELETE FROM procedures WHERE procedure_id = $1', [`fare-test-${process.pid}`]);
  });
});
