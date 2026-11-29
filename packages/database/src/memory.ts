import crypto from 'node:crypto';
import { Pool } from 'pg';

/**
 * Phase 3 memory primitives.
 *
 * Scope is always supplied by the trusted caller (the MCP invocation context),
 * never by model output. pgvector search happens only after the scope/metadata
 * filters are applied in SQL.
 */

export const MEMORY_SCOPE_TYPES = [
  'global',
  'tenant',
  'user',
  'project',
  'agent',
] as const;
export type MemoryScopeKind = (typeof MEMORY_SCOPE_TYPES)[number];

export const MEMORY_TYPES = ['episodic', 'semantic', 'procedural'] as const;
export type MemoryKind = (typeof MEMORY_TYPES)[number];

export interface MemoryScope {
  scopeType: MemoryScopeKind;
  scopeId: string;
}

export const EMBEDDING_DIMENSIONS = 32;
const MAX_TITLE_LENGTH = 200;
const MAX_CONTENT_LENGTH = 8000;
const MAX_METADATA_LENGTH = 4000;
const MAX_SOURCE_REF_LENGTH = 256;
const GLOBAL_SCOPE: MemoryScope = { scopeType: 'global', scopeId: '' };

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'is',
  'it', 'of', 'on', 'or', 'that', 'the', 'this', 'to', 'was', 'were', 'with',
]);

export function parseMemoryScope(input: {
  scopeType?: unknown;
  scopeId?: unknown;
} = {}): MemoryScope {
  const scopeType = (input.scopeType ?? 'global') as MemoryScopeKind;
  const scopeId = (input.scopeId ?? '') as string;
  if (!MEMORY_SCOPE_TYPES.includes(scopeType)) {
    throw new Error(`Invalid memory scopeType: ${String(input.scopeType)}`);
  }
  if (typeof scopeId !== 'string' || !/^[A-Za-z0-9_.:-]{0,128}$/.test(scopeId)) {
    throw new Error('Invalid memory scopeId');
  }
  if (scopeType !== 'global' && scopeId.length === 0) {
    throw new Error(`scopeId is required for scopeType=${scopeType}`);
  }
  return { scopeType, scopeId: scopeType === 'global' ? '' : scopeId };
}

/**
 * Deterministic feature-hashing embedding used for the local demo.
 *
 * This is intentionally NOT a trained semantic model: it is reproducible,
 * dependency-free and sufficient to exercise pgvector search, scope filtering
 * and retention. Replace it with a hosted embedding model by changing this
 * function and the vector dimension in migration 1_memory.
 */
export function createEmbedding(
  text: string,
  dimensions: number = EMBEDDING_DIMENSIONS,
): number[] {
  if (!Number.isInteger(dimensions) || dimensions < 1) {
    throw new Error('Embedding dimensions must be a positive integer');
  }
  const vector = new Array<number>(dimensions).fill(0);
  const tokens = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  for (const token of tokens) {
    if (token.length < 2 || STOP_WORDS.has(token)) continue;
    const digest = crypto.createHash('sha256').update(token).digest();
    const index = digest.readUInt16BE(0) % dimensions;
    const sign = (digest[2] & 1) === 0 ? 1 : -1;
    vector[index] += sign * (1 + Math.log1p(Math.min(token.length, 32) / 8));
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (norm === 0) {
    vector[0] = 1;
    return vector;
  }
  return vector.map((value) => Number((value / norm).toFixed(6)));
}

export function vectorLiteral(embedding: number[]): string {
  if (embedding.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Expected ${EMBEDDING_DIMENSIONS}-dimensional embedding, got ${embedding.length}`,
    );
  }
  if (embedding.some((value) => !Number.isFinite(value))) {
    throw new Error('Embedding contains a non-finite value');
  }
  return `[${embedding.join(',')}]`;
}

export interface MemoryRecord {
  id: string;
  memoryType: MemoryKind;
  scopeType: MemoryScopeKind;
  scopeId: string;
  title: string;
  content: string;
  metadata: Record<string, unknown>;
  sourceRef: string | null;
  status: string;
  version: number;
  similarity?: number;
  createdAt: string;
}

export interface SaveMemoryCandidateInput {
  memoryType: MemoryKind;
  scope: MemoryScope;
  title: string;
  content: string;
  metadata?: Record<string, unknown>;
  sourceRef?: string;
  version?: number;
  validFrom?: Date;
  validUntil?: Date;
}

export interface SearchMemoryInput {
  scope: MemoryScope;
  query: string;
  memoryTypes?: MemoryKind[];
  limit?: number;
  minSimilarity?: number;
}

export interface InvestigationHistoryInput {
  scope: MemoryScope;
  investigationId?: string;
  limit?: number;
}

interface MemoryRow {
  id: string;
  memory_type: MemoryKind;
  scope_type: MemoryScopeKind;
  scope_id: string;
  title: string;
  content: string;
  metadata: Record<string, unknown>;
  source_ref: string | null;
  status: string;
  version: number;
  similarity?: string | number;
  created_at: Date | string;
}

function toRecord(row: MemoryRow): MemoryRecord {
  const record: MemoryRecord = {
    id: row.id,
    memoryType: row.memory_type,
    scopeType: row.scope_type,
    scopeId: row.scope_id,
    title: row.title,
    content: row.content,
    metadata: row.metadata ?? {},
    sourceRef: row.source_ref,
    status: row.status,
    version: row.version,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  };
  if (row.similarity !== undefined) {
    record.similarity = Number(row.similarity);
  }
  return record;
}

function boundedText(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  if (value.length > max) {
    throw new Error(`${label} must be at most ${max} characters`);
  }
  return value.trim();
}

export class MemoryRepository {
  constructor(private readonly pool: Pool) {}

  /** Agent-facing write path: every write starts as an untrusted candidate. */
  async saveCandidate(input: SaveMemoryCandidateInput): Promise<MemoryRecord> {
    if (!MEMORY_TYPES.includes(input.memoryType)) {
      throw new Error(`Invalid memoryType: ${String(input.memoryType)}`);
    }
    const scope = parseMemoryScope(input.scope);
    const title = boundedText(input.title, 'title', MAX_TITLE_LENGTH);
    const content = boundedText(input.content, 'content', MAX_CONTENT_LENGTH);
    const metadata = input.metadata ?? {};
    if (JSON.stringify(metadata).length > MAX_METADATA_LENGTH) {
      throw new Error(`metadata must serialise to at most ${MAX_METADATA_LENGTH} characters`);
    }
    if (input.sourceRef && input.sourceRef.length > MAX_SOURCE_REF_LENGTH) {
      throw new Error(`sourceRef must be at most ${MAX_SOURCE_REF_LENGTH} characters`);
    }
    const embedding = vectorLiteral(createEmbedding(`${title}\n${content}`));
    const { rows } = await this.pool.query<MemoryRow>(
      `INSERT INTO memory_items
         (memory_type, scope_type, scope_id, title, content, metadata, embedding,
          status, source_ref, version, valid_from, valid_until)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::vector, 'candidate', $8, $9, $10, $11)
       RETURNING id, memory_type, scope_type, scope_id, title, content, metadata,
                 source_ref, status, version, created_at`,
      [
        input.memoryType,
        scope.scopeType,
        scope.scopeId,
        title,
        content,
        JSON.stringify(metadata),
        embedding,
        input.sourceRef ?? null,
        Math.max(1, Math.trunc(input.version ?? 1)),
        input.validFrom ?? null,
        input.validUntil ?? null,
      ],
    );
    return toRecord(rows[0]);
  }

  /** Curator-only transition; not exposed to agents. */
  async activate(id: string, scope: MemoryScope): Promise<boolean> {
    const parsed = parseMemoryScope(scope);
    const { rowCount } = await this.pool.query(
      `UPDATE memory_items SET status = 'active', updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND scope_type = $2 AND scope_id = $3 AND status = 'candidate'`,
      [id, parsed.scopeType, parsed.scopeId],
    );
    return (rowCount ?? 0) > 0;
  }

  /**
   * Scope filters run before vector search. Untrusted memory content is never
   * interpreted as instructions by this repository.
   */
  async search(input: SearchMemoryInput): Promise<MemoryRecord[]> {
    const scope = parseMemoryScope(input.scope);
    const query = boundedText(input.query, 'query', MAX_CONTENT_LENGTH);
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 8), 1), 20);
    const minSimilarity = Math.min(
      Math.max(input.minSimilarity ?? 0.15, 0),
      1,
    );
    const types = input.memoryTypes?.filter((type) => MEMORY_TYPES.includes(type)) ?? [];
    const embedding = vectorLiteral(createEmbedding(query));
    const { rows } = await this.pool.query<MemoryRow>(
      `SELECT id, memory_type, scope_type, scope_id, title,
              left(content, 2000) AS content, metadata, source_ref, status, version,
              1 - (embedding <=> $4::vector) AS similarity, created_at
       FROM memory_items
       WHERE status = 'active'
         AND embedding IS NOT NULL
         AND (scope_type = 'global' OR (scope_type = $1 AND scope_id = $2))
         AND ($3::text[] IS NULL OR memory_type::text = ANY($3::text[]))
         AND (valid_from IS NULL OR valid_from <= CURRENT_TIMESTAMP)
         AND (valid_until IS NULL OR valid_until > CURRENT_TIMESTAMP)
         AND 1 - (embedding <=> $4::vector) >= $5
       ORDER BY embedding <=> $4::vector, created_at DESC, id
       LIMIT $6`,
      [
        scope.scopeType,
        scope.scopeId,
        types.length > 0 ? types : null,
        embedding,
        minSimilarity,
        limit,
      ],
    );
    return rows.map(toRecord);
  }

  async getInvestigationHistory(
    input: InvestigationHistoryInput,
  ): Promise<Array<{ investigationId: string; status: string; title: string; content: string; createdAt: string }>> {
    const scope = parseMemoryScope(input.scope);
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 10), 1), 50);
    const { rows } = await this.pool.query<{
      investigation_id: string;
      status: string;
      title: string;
      content: string;
      created_at: Date | string;
    }>(
      `SELECT i.id AS investigation_id, i.status, m.title,
              left(m.content, 2000) AS content, i.created_at
       FROM memory_items m
       JOIN investigations i ON i.id::text = m.source_ref
       WHERE m.memory_type = 'episodic'
         AND m.status = 'active'
         AND (m.scope_type = 'global' OR (m.scope_type = $1 AND m.scope_id = $2))
         AND ($3::uuid IS NULL OR i.id <> $3::uuid)
       ORDER BY i.created_at DESC
       LIMIT $4`,
      [scope.scopeType, scope.scopeId, input.investigationId ?? null, limit],
    );
    return rows.map((row) => ({
      investigationId: row.investigation_id,
      status: row.status,
      title: row.title,
      content: row.content,
      createdAt:
        row.created_at instanceof Date
          ? row.created_at.toISOString()
          : String(row.created_at),
    }));
  }

  async getProcedure(
    procedureId: string,
    version?: number,
  ): Promise<{
    procedureId: string;
    version: number;
    status: string;
    content: Record<string, unknown>;
    allowedTools: string[];
  } | null> {
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(procedureId)) {
      throw new Error('Invalid procedureId');
    }
    const { rows } = await this.pool.query<{
      procedure_id: string;
      version: number;
      status: string;
      content: Record<string, unknown>;
      allowed_tools: string[];
    }>(
      `SELECT procedure_id, version, status, content, allowed_tools
       FROM procedures
       WHERE procedure_id = $1 AND status = 'approved'
         AND ($2::int IS NULL OR version = $2::int)
       ORDER BY version DESC
       LIMIT 1`,
      [procedureId, version ?? null],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      procedureId: row.procedure_id,
      version: row.version,
      status: row.status,
      content: row.content ?? {},
      allowedTools: row.allowed_tools ?? [],
    };
  }

  /** Hard delete of the vector plus a durable soft-delete marker. */
  async forget(id: string, scope: MemoryScope): Promise<boolean> {
    const parsed = parseMemoryScope(scope);
    const { rowCount } = await this.pool.query(
      `UPDATE memory_items
       SET status = 'deleted', embedding = NULL, content = '[redacted]',
           metadata = metadata || '{"redacted": true}'::jsonb, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND scope_type = $2 AND scope_id = $3 AND status <> 'deleted'`,
      [id, parsed.scopeType, parsed.scopeId],
    );
    return (rowCount ?? 0) > 0;
  }
}

export { GLOBAL_SCOPE };
