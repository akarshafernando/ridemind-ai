/**
 * Phase 3 working memory: short-lived, size-bounded task state in Redis.
 *
 * PostgreSQL remains authoritative (investigations + investigation_events);
 * Redis holds the current plan, completed steps and compact tool notes so a
 * restarted worker can see what the run was doing. All keys carry a TTL.
 */

export interface RedisLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', ttlSeconds: number): Promise<unknown>;
  del(key: string): Promise<number>;
}

export interface WorkingState {
  investigationId: string;
  runId: string;
  status: 'RUNNING' | 'COMPLETED' | 'FAILED';
  startedAt: string;
  updatedAt: string;
  plan: Record<string, unknown> | null;
  steps: Array<{ name: string; tokensUsed: number; at: string }>;
  toolNotes: Array<{ tool: string; summary: string; at: string }>;
  summary?: string;
}

const MAX_STEPS = 64;
const MAX_TOOL_NOTES = 64;
const MAX_NOTE_LENGTH = 500;

export function workingMemoryKey(investigationId: string, runId: string): string {
  return `ridemind:working:${investigationId}:${runId}`;
}

export class WorkingMemory {
  private readonly ttlSeconds: number;

  constructor(
    private readonly redis: RedisLike,
    ttlSeconds?: number,
    private readonly now: () => Date = () => new Date(),
  ) {
    const raw = ttlSeconds ?? Number.parseInt(process.env.WORKING_MEMORY_TTL_SECONDS ?? '3600', 10);
    this.ttlSeconds = Number.isInteger(raw) && raw > 0 ? raw : 3600;
  }

  async init(investigationId: string, runId: string, plan?: Record<string, unknown>): Promise<void> {
    const timestamp = this.now().toISOString();
    await this.write({
      investigationId,
      runId,
      status: 'RUNNING',
      startedAt: timestamp,
      updatedAt: timestamp,
      plan: plan ?? null,
      steps: [],
      toolNotes: [],
    });
  }

  async recordStep(
    investigationId: string,
    runId: string,
    stepName: string,
    tokensUsed: number,
  ): Promise<void> {
    const state = await this.get(investigationId, runId);
    if (!state) return;
    state.steps.push({
      name: stepName,
      tokensUsed,
      at: this.now().toISOString(),
    });
    state.steps = state.steps.slice(-MAX_STEPS);
    state.updatedAt = this.now().toISOString();
    await this.write(state);
  }

  async recordToolNote(
    investigationId: string,
    runId: string,
    tool: string,
    summary: string,
  ): Promise<void> {
    const state = await this.get(investigationId, runId);
    if (!state) return;
    state.toolNotes.push({
      tool,
      summary: summary.slice(0, MAX_NOTE_LENGTH),
      at: this.now().toISOString(),
    });
    state.toolNotes = state.toolNotes.slice(-MAX_TOOL_NOTES);
    state.updatedAt = this.now().toISOString();
    await this.write(state);
  }

  async finish(
    investigationId: string,
    runId: string,
    status: 'COMPLETED' | 'FAILED',
    summary?: string,
  ): Promise<void> {
    const state = await this.get(investigationId, runId);
    if (!state) return;
    state.status = status;
    state.summary = summary?.slice(0, MAX_NOTE_LENGTH);
    state.updatedAt = this.now().toISOString();
    await this.write(state);
  }

  async get(investigationId: string, runId: string): Promise<WorkingState | null> {
    const raw = await this.redis.get(workingMemoryKey(investigationId, runId));
    if (raw === null) return null;
    return JSON.parse(raw) as WorkingState;
  }

  async clear(investigationId: string, runId: string): Promise<void> {
    await this.redis.del(workingMemoryKey(investigationId, runId));
  }

  private async write(state: WorkingState): Promise<void> {
    await this.redis.set(
      workingMemoryKey(state.investigationId, state.runId),
      JSON.stringify(state),
      'EX',
      this.ttlSeconds,
    );
  }
}
