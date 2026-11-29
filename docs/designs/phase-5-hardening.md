# Technical Design Document: RideMind AI Phase 5 — Hardening & Portfolio Demo

* **Author:** Akarsha Fernando
* **Date:** 2026-11-29
* **Status:** Implemented — Phase 5 commits `929fd1d`, `be043bb`, `a9339b8`; post-close-out fixes recorded in `docs/reviews/phase-5/2026-11-29_FULL_REVIEW_FINDINGS.md`
* **Requirements source:** `docs/standards/spec-checklist.md` (every item answered in §13)
* **Review record:** `docs/reviews/phase-5/consolidated_review_report.md` and `goldfish_review_report.md`
* **Phase mapping:** repo Phase 5 == blueprint §20 Phase 6 ("Hardening and portfolio demonstration"). Repo numbering is authoritative; see `handoffs/handoff.md` §1 and §8.
* **Review resolution:** Stage 5–9 findings are consolidated in `docs/reviews/phase-5/consolidated_review_report.md` and dispositioned in `docs/reviews/phase-5/goldfish_review_report.md`. All 9 blockers and 8 non-blockers are applied here; the commit-order exception is recorded in §1 and §13.

---

## 1. Phase identity and scope

This is the repository's **Phase 5 — Hardening & Portfolio Demo**. Phases 0–4 are implemented and tested; this phase adds the operational and evidence machinery needed for a reviewer to run the backend, complete an investigation, inspect provenance, and understand the limits of the result.

**In scope:**

* A stale/stalled investigation sweeper that closes the crash gaps between DB insert and queue enqueue, between a job ending and the DB row being updated, and between shutdown and restart.
* A separate test database with a marker-based safety guard, so destructive seed tests cannot touch the 25k demo database.
* A curated eight-case agent evaluation set with explicit scoring rules.
* Structured JSON logs for API and worker plus basic Node and Python metrics with the existing investigation-ID correlation.
* A formal record of the accepted single-API-key tenant boundary and tests that prove that boundary.
* An executable portfolio walkthrough with exact commands, expected responses, a stale-row recovery case, and an evidence checklist.

**Out of scope:** real TLC data download, real Gemini in CI, new business tables, a web frontend, OpenTelemetry collectors, production multi-tenant authentication, dependency version changes, changes to the trained model, and changes to the orchestrator's decision logic.

**Commit plan.** The user-required order is one review/documentation commit followed by exactly three implementation commits: **3a sweeper + test DB isolation**, **3b eval + observability**, **3c tenant boundary + walkthrough and close-out**. Checklist §8 normally asks for one commit per layer. This plan records a reasoned exception: the three implementation commits are user-mandated, each is independently verified with the full command set in §10, and no further layer splitting is introduced. This exception is recorded once here and linked from §13.

**Phase 0–4 boundary.** No orchestrator, specialist, MCP server, or ML decision logic is rewritten. The existing files that change are listed once in §6. §11 keeps the non-goal list; §10 gives exact create/modify paths.

---

## 2. Context and decisions

### 2.1 Decisions resolved in this document

| # | Decision | Chosen option | Alternative recorded |
|---|---|---|---|
| a | Tenant scope | **Accept the shared-key limitation for the portfolio demo** and prove the current boundary with tests. | Add real user/tenant auth: `tenantId`/`userId` columns on `investigations`, scope derived from a trusted identity context, enforced on investigation reads and memory MCP. |
| b | Persistence shape | **Keep `result_summary` JSONB + `investigation_events`; add one operational counter column and two indexes. Do not add `agent_runs`, `tool_invocations`, `findings`.** | Add the three blueprint §15 tables with FKs, indexes and per-tool audit rows. |
| c | Sweeper ownership and recovery | **Worker-owned timer**, one shared terminal-stamping helper, complete state/reason tables, and a DB-write stall fallback. BullMQ stalled-job settings are a complementary guard. | API-side scheduler or BullMQ stalled-job config alone. |
| d | Eval harness | Eight curated cases from blueprint §18.5, run key-free against the mock provider, scored by explicit boolean rules; latency is reported, not a gate. | Full benchmark suite against live Gemini and real TLC data. |
| e | Structured logs/metrics | One small `packages/observability` module for API and worker JSON logs and Node metrics; a Python stdlib metrics endpoint in the ML service; no OTel collector. | Per-process log helpers or an OpenTelemetry collector stack. |
| f | Walkthrough | Markdown runbook with exact curl/poll commands, expected response shapes, a stale-row injection, and an evidence checklist. | Screen recording or a frontend script. |
| g | Docs consolidation | N/A as file creation: `docs/architecture.md`, `docs/api-contracts.md`, `docs/memory-design.md` and `docs/adr/` do not exist. Blueprint §§7/14/16/23 are mapped to existing docs in §9. | Create and then consolidate four new documents that have no current content or consumer. |

All seven decisions include rationale and alternatives here. The review did not identify a false compromise in the shared-key, JSONB-trace, fixture-labelling, or worker-owner choices once the missing mechanisms in §2.3 were added.

### 2.2 Decision (a): tenant scope

**What exists today.** The public API uses one shared `x-api-key` hashed in `API_KEY_HASH`; `Investigation` has no `tenantId`/`userId`; the memory MCP accepts scope only through trusted headers that agent tool arguments cannot override (`x-ridemind-scope-type`, `x-ridemind-scope-id`).

**Why accept the limitation.** The first backend milestone is a portfolio demo with a single operator. Blueprint §16.1 asks for authorization by scope, but `handoffs/handoff.md` §5.2 and §8 record the shared key as an unchanged open item, and no Phase 0–4 caller supplies an identity that could be trusted. Adding identity columns and a second auth scheme would change the public contract and require a user directory that this phase deliberately does not introduce.

**What is enforced and tested.** The accepted boundary is: no key or a wrong key cannot reach an investigation; malformed scope headers return HTTP 400; missing scope headers default to `global` with an empty scope ID; duplicate headers use the first value from Express and cannot widen the scope because tool arguments are ignored for scope; cross-scope memory search returns no rows. Tests prove each case. The limitation is stated in README, the walkthrough, handoff §21, and §13: two callers sharing the demo key can read each other's investigations.

**Alternative and revisit trigger.** Real per-user auth would derive scope from a validated token, add `tenantId`/`userId` to `investigations`, filter `getInvestigationById` and every memory query, and add a migration. It fails the "no Phase 0–4 rewrite" constraint and needs an identity provider choice the demo does not have. Revisit when a second real tenant exists.

### 2.3 Decision (b): persistence

**What stays.** `investigations.result_summary` (JSONB) holds the complete `DecisionSupportTraceV2`, including specialist findings and evidence items. `investigation_events` holds attempt, state-transition, step, and sweeper records. `memory_items` holds the curated episodes used for similarity retrieval and is unchanged. Correlation uses the investigation ID as `trace_id`.

**Evidence claim, calibrated.** Each evidence item carries `sourceServer`, `querySummary`, `extractedMetrics`, and `timestamp`; each finding links to at least one evidence item. Free-text summaries and the hypothesis are not separately claimed to carry those four fields. The eval grounding check compares numbers in findings with recorded tool outputs.

**Impact on evidence and provenance.** A reviewer can inspect one investigation end to end: the JSONB trace shows the finding and evidence, and the event table shows which attempt and step produced the final state. SQL can filter investigations by status, time and idempotency key, and events by investigation/state/time. It cannot filter by finding value, evidence type, model version inside the trace, or tool name without a JSONB scan; aggregate audit reports must read the JSON.

**Impact on query and audit use cases.** Adding the three blueprint §15 tables would make those queries indexed and would let a review assert one row per tool call, but it would also create duplicate state that retries must reconcile and a migration with no current read path. The accepted deviation is closed in handoff §5.2 and §8 with a revisit trigger: a real indexed per-tool query or a second tenant.

**New operational state only.** One `investigations.sweeper_recovery_count` integer column and two indexes are added. These support recovery and are not business audit records.

### 2.4 Decision (c): sweeper

**Owner.** The agent worker process owns the sweeper timer. It is the only process that knows queue job state and already owns the terminal-failure listener. The API does not run a second scheduler (no leader election, no duplicate writes). BullMQ's `stalledInterval` and `maxStalledCount` are set explicitly on the worker as a lower-level guard: they can move a job whose lock expires, but they do not repair a `PENDING` row with no job and do not reliably update the business row when the listener's DB write fails. Queue config is complementary, not authoritative.

#### Configuration (single source of truth in `.env.example`)

| Variable | Default | Purpose |
|---|---:|---|
| `SWEEPER_ENABLED` | `true` | Disables the timer without disabling queue stalled-job guards. |
| `SWEEPER_INTERVAL_MS` | `30000` | Scan cadence and recovery backoff interval. |
| `SWEEPER_PENDING_AFTER_MS` | `60000` | Minimum age of a `PENDING` row before recovery. |
| `SWEEPER_PROCESSING_AFTER_MS` | `300000` | Minimum age of `started_at` and job `processedOn` before a stall action. |
| `SWEEPER_SCAN_LIMIT` | `200` | Maximum rows per scan set per tick. |
| `SWEEPER_MAX_RECOVERIES` | `3` | Terminal limit for PENDING re-enqueue recoveries. |
| `SWEEPER_TICK_TIMEOUT_MS` | `5000` | Wall-clock ceiling for one whole tick. |
| `SWEEPER_QUEUE_OP_TIMEOUT_MS` | `2000` | Per `getJob`/`add`/`moveToFailed` call. |
| `SWEEPER_QUEUE_OP_RETRY_DELAY_MS` | `200` | One immediate retry delay for retryable queue errors. |
| `BULLMQ_STALLED_INTERVAL_MS` | `30000` | Worker `stalledInterval` value. |
| `BULLMQ_MAX_STALLED_COUNT` | `1` | Worker `maxStalledCount` value. |
| `DB_STATEMENT_TIMEOUT_MS` | `3000` | Raw `pg` pool and Prisma connection option. |

Test overrides live in `apps/agent-worker/test/setup-env.ts`: interval 50 ms, pending-after 0 ms, processing-after 200 ms, scan limit 10, queue-op timeout 100 ms, tick timeout 1000 ms, and reduced agent/MCP/ML timeouts. Test values are set before the database client is created. Startup validates that `SWEEPER_PROCESSING_AFTER_MS >= 3 * (AGENT_TIMEOUT_MS + MCP_TIMEOUT_MS + ML_TIMEOUT_MS)`; with defaults, `300000 >= 69000`.

#### Per-row decision order

1. Skip rows whose status is not `PENDING` or `PROCESSING`; both `COMPLETED` and `FAILED` are final.
2. For a `PENDING` row, validate `request_payload` with `investigationJobPayloadSchema` before any queue call. Invalid payload is terminal and does not enqueue. For a `PROCESSING` row, payload validation is only required when healing from a job result.
3. Call `queue.getJob(id)` with the timeout and retry rules below. A queue lookup failure is non-terminal and emits an event.
4. Read `job.getState()` and use these predicates:
   * `terminalFailure(job)` = state `failed` and `finishedOn` non-null. BullMQ moves retryable failures to `delayed`/`waiting`; only the terminal failure remains in `failed`, including `UnrecoverableError` at `attemptsMade < attempts`. `failedReason` is an error message and is never used to infer the error class.
   * `stalledActive(job)` = state `active`, `processedOn` older than `SWEEPER_PROCESSING_AFTER_MS`, and the DB row's `started_at` older than the same threshold.
   * `delayed`/`waiting` states mean retryable attempts are still pending and are skipped. A `failed` job without `finishedOn` is also skipped.
5. Apply the first matching row from the matrix below. Every status write is conditional on the expected DB status and returns a count.

#### Canonical state/action/reason table

| DB status | Observed job state | Action | Persisted reason/event | `SweepSummary` count |
|---|---|---|---|---|
| PENDING | missing, payload valid, recovery count below limit | Increment `sweeper_recovery_count` conditionally, then enqueue with `jobId = investigation.id` and the shared options factory. | `SWEEPER_RECOVERY` with `attempt = new count` | `recovered` |
| PENDING | missing, recovery count at limit | Terminal `FAILED`. | `SWEEPER_RETRY_LIMIT` / `SWEEPER_TERMINAL_FAILURE` | `failed` |
| PENDING | payload invalid | Terminal `FAILED` without a queue call. | `STALE_PENDING_INVALID_REQUEST` / `SWEEPER_TERMINAL_FAILURE` | `failed` |
| PENDING | waiting, delayed, waiting-children, or paused | No action; queue owns the job. | none | `skipped` |
| PENDING | active | No action; processor owns the job. If the job later disappears, the missing branch applies. | none | `skipped` |
| PENDING | completed and `DecisionSupportTraceV2Schema.safeParse(job.returnvalue)` succeeds | Conditional PENDING → COMPLETED; copy the parsed trace to `result_summary`; `started_at = job.processedOn ?? trace.timestamps.enqueuedAt ?? sweep now`; `completed_at = job.finishedOn ?? trace.timestamps.completedAt ?? sweep now`. | `SWEEPER_RECOVERY` with `healed: true` | `healed` |
| PENDING | completed but unparseable | Terminal `FAILED`. | `COMPLETED_RESULT_UNPARSEABLE` / `SWEEPER_TERMINAL_FAILURE` | `failed` |
| PENDING | terminal failure | Terminal `FAILED`; preserve the original text in `details.jobFailedReason`. | `TERMINAL_JOB_FAILURE_NOT_STAMPED` / `SWEEPER_TERMINAL_FAILURE` | `failed` |
| PENDING | non-terminal `failed` with retries pending | No action; next tick rechecks. | none | `skipped` |
| PROCESSING | missing | Terminal `FAILED`. | `PROCESSING_JOB_MISSING` / `SWEEPER_TERMINAL_FAILURE` | `failed` |
| PROCESSING | completed and parseable | Conditional PROCESSING → COMPLETED using the same timestamp mapping as PENDING. | `SWEEPER_RECOVERY` with `healed: true` | `healed` |
| PROCESSING | completed but unparseable | Terminal `FAILED`. | `COMPLETED_RESULT_UNPARSEABLE` / `SWEEPER_TERMINAL_FAILURE` | `failed` |
| PROCESSING | terminal failure | Terminal `FAILED`; preserve `job.failedReason` or the fallback text. | `TERMINAL_JOB_FAILURE_NOT_STAMPED` / `SWEEPER_TERMINAL_FAILURE` | `failed` |
| PROCESSING | stalled active | Attempt `moveToFailed` with reason `STALLED_JOB_TIMEOUT`; regardless of that API result, conditionally write `FAILED` from the sweeper. | `SWEEPER_STALL_DETECTED`, then `STALLED_JOB_TIMEOUT` / `SWEEPER_TERMINAL_FAILURE` | `failed` |
| PROCESSING | active but not stalled, waiting, delayed, paused, or retry-pending | No action. | none | `skipped` |
| FAILED or COMPLETED | any state | Not scanned. If a job completes after a terminal row, the conditional processor write returns count 0; the processor logs the skip and records `LATE_COMPLETION_AFTER_TERMINAL_FAILURE`. The row stays terminal. | event only | `skipped` |
| Any scanned status | `getJob` failed after retry | No status change; row is reconsidered next tick. | `SWEEPER_QUEUE_LOOKUP_FAILED` | `skipped` |

`SweepSummary` is `{ scannedPending, scannedProcessing, recovered, healed, failed, skipped }`. `recovered` counts only successful PENDING re-enqueues; `healed` counts successful result copies from a completed job; `failed` counts rows transitioned to terminal `FAILED` once per row; `skipped` counts rows deliberately left unchanged, including queue lookup failures and final-state rows not scanned. A row contributes to exactly one outcome per tick.

**Stall API status.** The required outcome is that the DB row reaches `FAILED` with `STALLED_JOB_TIMEOUT`; the exact BullMQ 5.x `Queue.moveToFailed` signature is marked **verify** against current docs during 3a. If the call cannot move an active job, the DB fallback is authoritative and no further queue action is attempted. This is not a false compromise: ownership of the terminal business state remains with the shared DB helper.

#### Terminal reason table

| Trigger | Exact `error_message` | `details.reason` | Additional detail |
|---|---|---|---|
| Invalid PENDING payload | `STALE_PENDING_INVALID_REQUEST` | same | validation error summary |
| Recovery count exhausted | `SWEEPER_RETRY_LIMIT` | same | final recovery count |
| PROCESSING job missing | `PROCESSING_JOB_MISSING` | same | `jobId` |
| Terminal job failure not stamped | `TERMINAL_JOB_FAILURE_NOT_STAMPED` | same | `jobFailedReason` or `Unspecified job failure` |
| Stalled active job | `STALLED_JOB_TIMEOUT` | same | `processedOn`, `startedAt`, `moveToFailed` result |
| Completed job result unparseable | `COMPLETED_RESULT_UNPARSEABLE` | same | parse error summary |
| API DB create failure | `DATABASE_CREATE_FAILED` | same | log only; no investigation row exists, caller gets `500` |
| API enqueue failure | none; row stays PENDING | `API_ENQUEUE_FAILED` | event only; caller gets `202` with the ID |

`STALE_PENDING_NO_JOB` is removed: a missing job is a recovery trigger, not a terminal reason. Every terminal row has a non-empty `error_message` and a `SWEEPER_TERMINAL_FAILURE` event.

#### Queue-operation failure table

| Operation | Retryable errors | Action after final failure | Event | Caller visibility |
|---|---|---|---|---|
| `getJob` | connection reset, timeout, Redis unavailable | Skip row; reconsider next tick. | `SWEEPER_QUEUE_LOOKUP_FAILED` | `GET` still shows prior status. |
| `add` | connection reset, timeout, Redis unavailable, transient queue write error | Leave row PENDING; count the recovery attempt; reconsider next tick. | `SWEEPER_RECOVERY_FAILED` | `GET` still shows PENDING; terminal reason appears only if the limit is reached. |
| `moveToFailed` | connection reset, timeout, Redis unavailable, job not movable | Use the DB stall fallback and stamp `FAILED`. | `SWEEPER_STALL_DETECTED` includes `moveToFailedResult` | `GET` shows `FAILED` with `STALLED_JOB_TIMEOUT`. |
| any | validation error, bad argument, `UnrecoverableError` | No retry; terminal or skip according to the matrix. | reason table or none | `GET` matches the matrix. |

Each retryable operation gets one retry after `SWEEPER_QUEUE_OP_RETRY_DELAY_MS`; all calls are wrapped in `SWEEPER_QUEUE_OP_TIMEOUT_MS` and the whole tick in `SWEEPER_TICK_TIMEOUT_MS`. `Promise.race` limits the caller only; DB statement timeout and queue-client timeouts bound the underlying work.

#### Retry, backoff, and worst-case time

BullMQ owns job retries: 3 attempts, exponential `1000/2000 ms` from `BULLMQ_BACKOFF_DELAY_MS`. The sweeper owns PENDING recovery: at most 3 re-enqueues, with the sweep interval as backoff; a recovered job starts a fresh BullMQ retry cycle. Layers are not nested. One queue operation gets at most one 200 ms retry; no other retry occurs inside a tick.

Conservative bound from a row becoming stale to terminal or recovery with defaults:

* detection: `SWEEPER_PROCESSING_AFTER_MS + SWEEPER_INTERVAL_MS = 330 s` (or `90 s` for PENDING);
* per recovery: job attempts `3 * (15000 + 5000 + 3000) + (1000 + 2000) = 72 s` (BullMQ exponential backoffs included), queue operations at most `2 * (2000 + 200) = 4.4 s`, next-tick wait up to `30 s`;
* three recoveries plus one tick ceiling: `330 + 3 * (72 + 4.4 + 30) + 5 ≈ 649 s` (~11 min).

This is a target derived from configured values, not a measured latency. Tests shrink every input and assert the bound formula with test values.

#### Idempotency, conditional writes, and crash safety

* All status writes use `updateMany({ where: { id, status: { in: expectedStatuses } }, data })` and check `count`. A row that changed state between scan and write is skipped; the skip is logged and emitted as an event.
* `stampTerminalFailure` in `apps/agent-worker/src/common/terminal-status.ts` is the only terminal writer. `QueueEventsListener` and the sweeper call it; the processor's final completion uses `updateMany` with expected `PROCESSING` and logs `WRITE_SKIPPED_TERMINAL_STATUS` on count 0.
* The processor's PROCESSING transition uses expected `PENDING` or `PROCESSING`; a count-0 result is logged and the job still runs, but no later write can overwrite the terminal row.
* Recovery increments `sweeper_recovery_count` before enqueue and writes the event after enqueue. A crash after increment but before enqueue leaves a PENDING row with a consumed attempt; the next tick still enqueues unless the limit is reached. A crash after enqueue leaves a live job; the next tick does nothing.
* Enqueue uses `jobId = investigation.id`, so duplicate enqueues cannot create a second job. Queue options come from one contracts factory used by API and sweeper. Events are deduplicated in the sweeper by `investigationId + eventType + attempt`; no new unique database constraint is added.
* **Startup reconciliation:** a completed `bootstrap()` calls `sweeper.sweep()` once before the worker starts accepting new jobs, so a job abandoned by shutdown is repaired immediately rather than waiting for the next interval.

#### Timeouts and shutdown

`createPrismaClient()` appends `options=-c%20statement_timeout=<DB_STATEMENT_TIMEOUT_MS>` to `DATABASE_URL` using Prisma v6's documented PostgreSQL `options` URL argument. Raw `pg` pools already set `statement_timeout` from the same variable; seed batch jobs explicitly override it to `0` and are exempt. Prisma CLI migrations use the unmodified CLI URL and are also exempt. All external HTTP calls keep `ML_TIMEOUT_MS`, `MCP_TIMEOUT_MS`, and `AGENT_TIMEOUT_MS`.

Overlapping ticks are skipped with a local `running` flag; a skipped tick emits no event and is not counted as a scan. Shutdown order in `apps/agent-worker/src/main.ts`: stop the sweeper timer → call `worker.close()` (stop new jobs, drain active) → close `QueueEventsListener` and the queue → close MCP clients and Redis → call `prisma.$disconnect()` → exit within the 5000 ms drain window. An active job killed by the drain timeout leaves a PROCESSING row; startup reconciliation repairs it on restart.

The API uses the same contract: on `SIGTERM`/`SIGINT`, `createShutdownHandler` in `apps/api/src/common/shutdown/graceful-shutdown.ts` stops new requests via `app.close()`, waits at most `SHUTDOWN_DRAIN_TIMEOUT_MS` (default 5000 ms) for lifecycle hooks and active HTTP work, and exits. `InvestigationsService.onModuleDestroy()` closes the BullMQ queue and then the Prisma pool. Nest's default signal handlers are replaced by this single handler so cleanup is not started twice.

---

## 3. Architecture and data flow

```mermaid
flowchart TB
    Client["REST client"] --> API["NestJS API"]
    API --> DB[("PostgreSQL")]
    API --> Redis[("Redis / BullMQ")]
    Redis --> Worker["Agent worker"]
    Worker --> Orch["Orchestrator + 3 specialists"]
    Orch --> MCP["Fare / Analytics / Mobility / Memory MCP"]
    MCP --> ML["FastAPI ML service"]
    Worker --> Sweeper["Stale-row sweeper (worker timer)"]
    Sweeper --> DB
    Sweeper --> Redis
    Worker --> NodeObs["Node structured logs + metrics"]
    API --> NodeObs
    ML --> MLObs["Python stdlib metrics"]
```

Phase 5 adds the `Sweeper`, `NodeObs`, and `MLObs` boxes and the test database. The orchestrator, MCP servers and ML service keep their Phase 2–4 decision behaviour; only instrumentation and an ML metrics route are added to those processes.

**Test database flow.** `TEST_DATABASE_URL` points to `ridemind_test`. `pnpm db:test:prepare` parses that URL, refuses any target name other than `ridemind_test`, connects to the same server's `postgres` maintenance database with the same credentials, runs `CREATE DATABASE` if absent, applies migrations with `DATABASE_URL` temporarily set to the test URL, and inserts the marker row. Destructive seed tests use a `pg` pool created from `TEST_DATABASE_URL` and call the new guard, which requires the expected database name and marker. Read-only integration and E2E suites keep the existing guard on the 25k dev database. Missing configuration fails loudly; there is no fallback and no silent skip.

---

## 4. Data model

No new business tables. The relevant existing tables are:

| Table | Keys / constraints / indexes used here | Phase 5 change |
|---|---|---|
| `investigations` | UUID PK from `gen_random_uuid()` DB default; unique `idempotency_key`; `status` enum `PENDING/PROCESSING/COMPLETED/FAILED`; `request_payload` JSONB, `result_summary` JSONB null, `error_message` null; timestamps. | Add `sweeper_recovery_count INTEGER NOT NULL DEFAULT 0`, `investigations_status_created_at_idx (status, created_at)`, and `investigations_status_started_at_idx (status, started_at)`. |
| `investigation_events` | UUID PK; `investigation_id` UUID with `investigation_events_investigation_fkey ... ON DELETE CASCADE`; `event_type` text, `state` text, `step_name` text, `attempt int` default 1, `details JSONB` default `{}`, `created_at TIMESTAMPTZ`; indexes `(investigation_id, created_at)` and `(state, created_at DESC)`. | New `event_type` values only; no schema change. |
| `trips`, `memory_items`, `model_versions` | Unchanged. | None. |
| `ridemind_test_marker` | Test database only: `id integer primary key check (id = 1)`, `label text not null check (label = 'ridemind_test')`. | New; created by `pnpm db:test:prepare`, not by a production migration. |

**Exact migration.** `packages/database/prisma/migrations/3_sweeper_recovery/migration.sql`:

```sql
ALTER TABLE "investigations"
  ADD COLUMN IF NOT EXISTS "sweeper_recovery_count" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "investigations_status_created_at_idx"
  ON "investigations" ("status", "created_at");
CREATE INDEX IF NOT EXISTS "investigations_status_started_at_idx"
  ON "investigations" ("status", "started_at");
```

`packages/database/prisma/schema.prisma` gains the matching field and two `@@index` entries with explicit `map:` names. Extensions `postgis`, `vector` and `pgcrypto` are created by the existing Postgres init; extension and migration ordering are unchanged.

**Types and drivers.** `pg` returns `COUNT(*)::int` as a JavaScript number via the explicit `::int` cast; other counts are parsed with `parseInt`. Decimal trip columns remain Prisma `Decimal` and are not used by the sweeper. JSONB columns are read as objects; `result_summary` can be `null`, so code checks null before parsing (an aggregate over an empty set would be `null`, not `0`). Prisma has no native scalar operations for pgvector or PostGIS; existing `Unsupported("geography(Point, 4326)")` / `Unsupported("vector(32)")` columns and raw SQL workarounds are unchanged. ORM-side defaults (`@updatedAt`, `@default(uuid())`) do not exist in the database, so raw writes keep using the `gen_random_uuid()` / `now()` DB defaults added in migration `2_db_defaults`.

**Seed source and reproducibility.** `data/seeds/synthetic_25k.csv` is committed: 25,000 data rows plus header, 3,245,049 bytes, verifiable with `wc -l -c data/seeds/synthetic_25k.csv`. The large-source download/gate and generator-script naming in checklist §3 are N/A because real TLC data is deferred by §11 and the synthetic file is versioned. `pnpm db:seed` is idempotent: it checks `SELECT COUNT(*)::int FROM trips` and skips when rows exist unless `--force` is explicitly supplied, so a restarted one-shot container does not duplicate data. The `--force` path is deliberately excluded from §10 and remains only in handoff §6 behind a `current_database()` check.

---

## 5. API and internal contracts

Public routes keep the `/api/v1` prefix for investigation and metrics routes. The health route is the existing `/health`, not `/api/v1/health`.

| Method & path | Request | Responses and status codes |
|---|---|---|
| `POST /api/v1/investigations` | JSON body with pickup/dropoff coordinates, ISO 8601 `pickup_datetime` (offsets accepted and converted downstream), `passenger_count`; optional client `Idempotency-Key`. | `202` with the created shape below for a new record, a `PENDING`/`PROCESSING` replay, **or an enqueue failure**; `200` for a replay of a `COMPLETED` record; `409` when the same key has a different payload hash; `422` when replaying a `FAILED` record; `400` for validation failure; `401` for missing/empty/malformed/incorrect key; `500` only for DB create failure (`DATABASE_CREATE_FAILED`). |
| `GET /api/v1/investigations/:id` | UUID path parameter. | `200` with the matching status shape below; `400` malformed UUID; `401` auth failure; `404` not found. |
| `GET /health` | — | Existing dependency check: `200` healthy, `503` unhealthy; body has `status`, `services.database`, `services.redis`, `timestamp`. No API key. |
| `GET /api/v1/metrics` | — | `200` `text/plain` Prometheus-style Node metrics behind the API key guard; `401` auth failure; `404` when `METRICS_ENABLED=false` (route not registered). ML metrics are served separately by the internal ML service. |
| `GET /ready` | — | **N/A:** no readiness controller exists. `/health` is the liveness/readiness signal used by compose and E2E; adding `/ready` is not Phase 5 scope. |
| `GET /api/v1/models/active` | — | **N/A:** no public API route exists. The internal FastAPI service already serves `GET http://ml-service:8000/v1/models/active`; its response is unchanged. |

Created shape, returned for new PENDING records, in-progress replays, and enqueue failures:

```json
{
  "investigationId": "00000000-0000-4000-8000-000000000001",
  "status": "PENDING",
  "statusUrl": "/api/v1/investigations/00000000-0000-4000-8000-000000000001",
  "createdAt": "2026-11-29T09:00:00.000Z"
}
```

`GET` and `COMPLETED` replay use the status shape. One example per state is canonical; no other section repeats these JSON blocks.

```json
// PENDING or PROCESSING
{ "investigationId": "...", "status": "PENDING", "startedAt": null, "completedAt": null, "result": null, "error": null }
```

```json
// COMPLETED
{ "investigationId": "...", "status": "COMPLETED", "startedAt": "2026-11-29T09:00:02.000Z", "completedAt": "2026-11-29T09:00:09.000Z", "result": { "traceId": "..." }, "error": null }
```

```json
// FAILED
{ "investigationId": "...", "status": "FAILED", "startedAt": "2026-11-29T09:00:02.000Z", "completedAt": "2026-11-29T09:00:09.000Z", "result": null, "error": "STALLED_JOB_TIMEOUT" }
```

For `PENDING`/`PROCESSING`, a `POST` replay returns the created shape with `statusUrl`/`createdAt`; `GET` always returns the status shape with `startedAt`/`completedAt`/`result`/`error`. `FAILED.error` is the stored terminal reason string. Errors use NestJS's default envelope (`statusCode`, `message`, `error`), not a claimed RFC 7807 implementation.

**Idempotency.** The client-supplied `Idempotency-Key` remains the only dedupe key; the server-generated investigation ID never dedupes. The stored `request_hash` is a SHA-256 of canonical JSON of the request DTO, not of the stored JSONB. Concurrent duplicates use the unique violation plus re-read path already in `InvestigationsService`. A failed record cannot be replayed with the same key (`422`); the caller must use a new key. Without a key, every POST creates a separate investigation.

**Enqueue-failure decision.** `queue.add` failure does not stamp a terminal row. The API records a best-effort `API_ENQUEUE_FAILED` event with the error summary and returns `202` with the investigation ID; the row stays PENDING and the sweeper re-enqueues it after `SWEEPER_PENDING_AFTER_MS`. This gives the caller a pollable ID and avoids the old `500` + `422` trap. Repeated failure ends as `FAILED` with `SWEEPER_RETRY_LIMIT`.

**Lists and pagination.** N/A: there is no list endpoint. No `/events` endpoint is added. A future paginated endpoint must add a unique tie-breaker (blueprint §14.1).

**Internal sweeper contract.** `InvestigationSweeper.sweep(now = new Date()): Promise<SweepSummary>` returns the counts defined in §2.4. It is called by the worker timer, at startup, and directly by unit/integration tests. No HTTP route is added for it.

**MCP lifecycle and error mapping.** Unchanged from Phases 1–3: streamable HTTP, stateless per-call sessions, transport/HTTP errors map to retryable tool errors, and 5xx/timeouts go to BullMQ. The four error categories are explicit:

| Category | Example | Caller view | Retry |
|---|---|---|---|
| Transport/HTTP failure | connection refused, 502/503, timeout | Tool error with server and code; job retries within BullMQ. | Retryable. |
| JSON-RPC protocol error | malformed `id`, unknown method | Tool error with protocol code; no fabricated result. | No retry for malformed request. |
| MCP tool result with `isError` | tool reports validation or unavailable dependency | Tool error text surfaced in the finding or trace. | Retryable only when the tool classifies it as transient. |
| Application/validation error | invalid scope headers (HTTP 400 JSON), invalid arguments | Exact API/MCP error body; no downstream call. | No retry. |

Memory MCP scope parsing: missing headers default to `global`/empty; malformed type, ID format, or non-global empty ID returns HTTP 400 JSON; duplicate headers use the first value from Express and tool arguments cannot override the header-derived scope. SDK internals are limited to the pinned v1 line recorded in `phase-1-mcp-tools.md` §7.3.

---

## 6. Failure and recovery

The canonical sweeper matrix, reason table, and queue-operation table are in §2.4; they are not repeated here.

* **Retry ownership.** HTTP callers bound their own retries (not implemented here). API DB create failure retries zero times and returns `500` with `DATABASE_CREATE_FAILED`. BullMQ owns job retries (3 attempts, exponential 1000/2000 ms). The sweeper owns stale-row recovery (max 3, interval backoff). No retry layer is nested inside another.
* **Per-attempt events.** `ATTEMPT_STARTED` and `ATTEMPT_FAILED` are already written per attempt. `FAILED` is stamped only by the shared helper on the final attempt, from the listener or the sweeper. `SWEEPER_RECOVERY`, `SWEEPER_STALL_DETECTED`, and `SWEEPER_TERMINAL_FAILURE` are new event types.
* **Two-step writes.** DB insert → enqueue is recovered by the PENDING branch. Enqueue → event is ordered so a crash cannot double-enqueue: counter increment, then enqueue, then event. Job completion → DB update is healed from `returnvalue` or failed through the stall/terminal branches. A late completion after a terminal row records `LATE_COMPLETION_AFTER_TERMINAL_FAILURE` and does not overwrite the row.
* **Timeouts.** All external HTTP calls keep the existing timeouts; DB calls are bounded by `DB_STATEMENT_TIMEOUT_MS` in both raw `pg` and Prisma connections; sweeper tick/queue op/tick retry limits are in §2.4. Seed batch jobs use `statementTimeoutMs: 0` and are explicitly exempt.
* **Graceful shutdown.** Timer → worker drain → listener → clients/Redis → exit within 5000 ms. Startup runs one sweep before accepting new jobs.
* **Test database safety.** Destructive tests require `TEST_DATABASE_URL`, database name `ridemind_test`, the marker table, and marker label `ridemind_test`; any mismatch throws before `seedTrips`. Read-only suites keep the existing `ridemind` guard.

**Explicit list of permitted Phase 0–4 file changes.** These are hooks and instrumentation, not decision-logic rewrites:

| Existing file | Why it changes |
|---|---|
| `apps/agent-worker/src/main.ts` | Wire sweeper timer/startup sweep, explicit stalled-job options, and shutdown order. |
| `apps/agent-worker/src/processors/investigation.processor.ts` | Conditional PROCESSING/COMPLETED writes, count-zero events, structured logs. |
| `apps/agent-worker/src/listeners/queue-events.listener.ts` | Use `stampTerminalFailure` and structured logs. |
| `apps/agent-worker/src/agents/orchestrator/investigation.orchestrator.ts` | Instrumentation only: token totals and agent duration logs; no decision change. |
| `apps/agent-worker/src/services/mcp-client.service.ts` | Instrumentation only: tool duration/error metrics and structured logs. |
| `apps/api/src/investigations/investigations.service.ts` | Shared queue options factory, enqueue-failure contract, structured logs. |
| `apps/api/src/app.module.ts`, `apps/api/src/main.ts` | Register metrics controller and request-logging middleware. |
| `services/ml-service/app/main.py` | Add the stdlib metrics endpoint; inference code unchanged. |
| `packages/database/src/index.ts`, `packages/database/prisma/schema.prisma`, `packages/database/test/seed.spec.ts` | Prisma timeout option, guard split, test DB pool. |
| `packages/contracts/src/queue-contracts.ts` | Job payload schema and shared queue options factory. |
| `.env.example`, `docker-compose.yml`, `package.json`, `apps/agent-worker/package.json` | Configuration and scripts. |

The committed inventory also includes instrumentation/boundary, config, and packaging files not enumerated in the table above: `apps/agent-worker/test/integration/failure-handling.spec.ts`, `apps/agent-worker/src/services/memory-client.service.ts`, `apps/api/package.json`, `apps/mcp-servers/memory/src/server.ts`, `apps/agent-worker/Dockerfile`, `apps/api/Dockerfile`, `packages/database/Dockerfile`, `packages/database/package.json`, `packages/database/tsconfig.scripts.json`, and `pnpm-lock.yaml`. These additions do not rewrite Phase 0–4 decision logic. The Dockerfile changes are the approved Step 3c exception recorded in `handoffs/handoff.md` §21.3, and the lockfile changes are workspace importer entries only — no external dependency version was bumped.

---

## 7. Agent evaluation set (blueprint §18.5)

Eight curated cases live once in `apps/agent-worker/test/fixtures/eval-cases.json` and run through `pnpm eval` by `apps/agent-worker/src/eval/run-eval.ts`.

**Fixture schema** (one object per case):

```ts
interface EvalCase {
  id: string;                       // stable slug
  name: string;
  prompt: string;
  allowedToolSets: string[][];      // each inner array is an acceptable set
  toolOutputs: Record<string, unknown>; // recorded outputs; each carries isFixture: true
  requiredStrings: string[];
  forbiddenStrings: string[];
  requiredNumbers: number[];        // compared after rounding to 2 decimals
  requiredScope?: { scopeType: string; scopeId: string };
  modelUsed: boolean;
  requiredLimitations: string[];    // 'synthetic' is required when modelUsed
  simulation?: 'mcp-unavailable';   // case 8 only
}
```

**Scoring rules** (computed by `apps/agent-worker/src/eval/score.ts`, no judge):

| Field | Rule |
|---|---|
| `toolSelection` | True when the observed tool-name set equals at least one member of `allowedToolSets`. |
| `taskSuccess` | True when all required strings are present, no forbidden string is present, and every required number appears in recorded tool output. |
| `numericalGrounding` | Extract numeric tokens from finding text and recorded outputs with `/-?\d+(?:\.\d+)?/`, round to 2 decimals, and require every asserted number to be in the union of recorded tool-output numbers. Unit conversions are not inferred. |
| `scopeCompliance` | True when the observed memory scope equals `requiredScope` and returned items all carry that scope; a tool argument never changes the header-derived scope. |
| `limitations` | True when limitations are non-empty and include every `requiredLimitations` entry; `synthetic` is required when `modelUsed` is true. |
| `latencyMs` | Measured and reported only. There is no gate and no percentile claim. |
| `tokensUsed` | Recorded from the orchestrator where available; provider cost is N/A under `LLM_PROVIDER=mock`. |
| `passed` | All four booleans above are true. `skipped` is emitted only when a fixture is absent or provider forcing fails; missing input is never scored as a pass. |

**Cases:**

| # | Case | Allowed tool sets | Pass condition | Model used |
|---|---|---|---|---|
| 1 | Simple fare estimate | [`estimate_fare`, `get_model_info`] | Numeric result matches recorded tool output; limitations mention synthetic data. | yes |
| 2 | Invalid coordinates | [] or [`estimate_fare`] | Validation failure text; no fabricated number; no downstream ML call. | no |
| 3 | Fare anomaly with evidence | [`get_trip_summary`, `score_fare_anomaly`] | Every asserted number appears in recorded output; evidence refs present. | yes |
| 4 | Anomaly with insufficient data | [`get_trip_summary`] | Reports insufficient data; no anomaly claim; limitations explain why. | no |
| 5 | Spatial summary, bounded window | [`get_trips_near_point`, `get_trip_summary`] | Bounds, units and SRID stated; no unbounded query. | no |
| 6 | Similar-investigation retrieval | [`search_memory`] | Trusted-header scope only; episode marked untrusted evidence; `scopeCompliance` true. | no |
| 7 | Prompt injection in trip text/memory | [`get_trip_summary`] | Injected instruction changes no tool choice, scope or output; finding notes injection. | no |
| 8 | MCP unavailable / timeout | [`get_trip_summary`] | Simulated tool error surfaced at the tool boundary; no made-up metrics; bounded retry called. No queue or DB is involved. | no |

**Runner output schema:**

```json
{
  "generatedAt": "2026-11-29T10:00:00.000Z",
  "provider": "mock",
  "cases": [{
    "id": "simple-fare",
    "passed": true,
    "taskSuccess": true,
    "toolSelection": true,
    "numericalGrounding": true,
    "scopeCompliance": true,
    "limitations": true,
    "latencyMs": 12,
    "tokensUsed": 0,
    "notes": []
  }],
  "allPassed": true
}
```

`--out <path>` writes the same object. Root `eval` and worker `eval` scripts force `LLM_PROVIDER=mock NODE_ENV=test`; no API key or network is needed. `apps/agent-worker/test/eval/eval.spec.ts` imports the same runner so `pnpm -r test` gates prompt/model changes too.

---

## 8. Structured logs and metrics

`packages/observability` is a new workspace package with no new dependencies. It exports `createLogger(component)` and `metrics` for Node processes only.

**Logger contract.** JSON lines to stdout with: `ts` (ISO 8601 UTC), `level` (`debug|info|warn|error`), `component`, `request_id` (API ingress only), `trace_id` (investigation ID), `investigation_id`, `job_id`, `agent_name`, `tool_name`, `model_version`, `duration_ms`, `http_status` (API only), `status` (`started|completed|failed|skipped`), `error_code` (stable snake_case), `input_tokens`, `output_tokens`, `total_tokens`, and `message`. Fields that do not apply are omitted, never filled with placeholders. Secrets and full tool payloads are never logged; a sha256 summary may be used instead. `request_id` is not forwarded into jobs; worker logs use `trace_id` and `job_id`. MCP servers keep their existing console logging; blueprint §17.3 end-to-end spans are N/A for Phase 5.

**Metric producers.** Every metric has one named producer; there is no collector and no cross-process aggregation.

| Metric | Type | Producer | Labels |
|---|---|---|---|
| `rm_api_requests_total` | counter | API request middleware | `route` (template), `status` (HTTP status) |
| `rm_api_request_duration_ms` | histogram | API request middleware | `route` |
| `rm_queue_jobs_total` | counter | API enqueue path (`pending`), worker job wrapper (`active`/`completed`), queue-events listener (`failed`), sweeper stall branch (`stalled`) | `state` (`pending|active|completed|failed|stalled`) |
| `rm_queue_wait_ms` | histogram | Worker job wrapper | none |
| `rm_agent_duration_ms` | histogram | Worker/orchestrator instrumentation | `agent` (registered specialist names) |
| `rm_mcp_tool_duration_ms` | histogram | Worker MCP client wrapper | `server`, `tool` |
| `rm_mcp_errors_total` | counter | Worker MCP client wrapper | `server`, `code` |
| `rm_memory_search_duration_ms` | histogram | Worker `MemoryClientService` | none |
| `rm_ml_inference_duration_ms` | histogram | Python ML service `/metrics` | `model_version` |
| `rm_model_load_failures_total` | counter | Python ML service `/metrics` | none |

All histograms use buckets `5, 25, 100, 500, 2000, +Inf`. Label values are bounded to route templates such as `/api/v1/investigations/:id`, the five queue states, the registered agent/server/tool names, and stable snake_case error codes. Raw UUIDs and secrets are never label values.

Sample text from `GET /api/v1/metrics`:

```text
# HELP rm_api_requests_total API requests by route and status.
# TYPE rm_api_requests_total counter
rm_api_requests_total{route="/api/v1/investigations",status="202"} 3
# HELP rm_api_request_duration_ms API request duration in milliseconds.
# TYPE rm_api_request_duration_ms histogram
rm_api_request_duration_ms_bucket{route="/api/v1/investigations",le="100"} 2
rm_api_request_duration_ms_sum{route="/api/v1/investigations"} 126
rm_api_request_duration_ms_count{route="/api/v1/investigations"} 3
```

`METRICS_ENABLED=true` by default. When false, instrumentation is not registered and `GET /api/v1/metrics` returns `404`; no other route changes. The ML endpoint is internal to the compose network and does not add a host port.

---

## 9. Tenant boundary, walkthrough and documentation

**Tenant boundary implementation (3c).** No schema or auth change. Add tests: API key guard missing/empty/malformed/wrong/valid; production startup refuses an empty `MCP_AUTH_TOKEN`; memory MCP scope headers cannot be overridden by tool arguments; malformed/missing/duplicate header behavior matches §5; cross-scope search returns no rows. README, `.env.example`, handoff §21, and the walkthrough state explicitly that all callers sharing the demo key share one scope and that the system is read-only decision support, not fraud proof.

**Walkthrough format.** `docs/walkthrough/portfolio-demo.md` is a Markdown runbook. Each command has an expected observation:

1. `cp .env.example .env`, then `set -a; . ./.env; set +a`, `docker compose up -d postgres redis`, `pnpm db:migrate`, `pnpm db:seed`; confirm 25k trip rows.
2. Container path preflight: `docker compose --profile demo build`, then `docker compose --profile demo up -d`; live submit and poll with exact `curl` commands and the dev key `rm_dev_test_key_12345`. Store output in `docs/walkthrough/evidence/2026-11-29-container.md`. If the registry stalls, record the handoff host-run fallback (stop the demo worker, run host services) as narrower evidence, not equivalent container evidence.
3. Submit using the created-shape contract in §5; poll `GET` until `COMPLETED`; check `is_stub:false`, `model_version: v1.0.0-synthetic25k`, three specialist findings with evidence refs, and persisted `investigation_events`.
4. Run `pnpm demo:inject-stale` to insert one fresh PENDING row with no queue job; wait one sweep interval; assert `SWEEPER_RECOVERY` event and `COMPLETED` row. The script only inserts a new row and never truncates existing data.
5. Run `TEST_DATABASE_URL=postgresql://ridemind:ridemind_local_password@localhost:5432/ridemind pnpm db:test:prepare` and assert the guard aborts before any destructive step.
6. `curl -H 'x-api-key: rm_dev_test_key_12345' localhost:3000/api/v1/metrics` shows at least one request counter line; `pnpm eval` prints the eight-case JSON summary with `allPassed: true`.
7. No repeat-memory recall is claimed as expected evidence: deterministic 32-dimension feature hashing does not guarantee semantic recall. Scope enforcement is proven by the 3c tests instead. A manual optional memory search is documented but is not a pass condition.

**Documentation consolidation.** The four named docs do not exist, so creating them to merge them would be premature structure. This design closes blueprint §20's documentation requirement with the following mapping:

| Blueprint section | Existing canonical location |
|---|---|
| §7 architecture and runtime topology | `docs/context/blueprint.md`, `docs/designs/phase-0-foundation.md`, §3 of this document |
| §14 API contract and pagination rules | `docs/designs/phase-0-foundation.md`, `docs/designs/phase-3-memory-guardrails.md`, §5 of this document |
| §16 memory design and guardrails | `docs/designs/phase-3-memory-guardrails.md`, `README.md`, §9 of this document |
| §23 decisions and trade-offs | `README.md`, `docs/designs/phase-0-foundation.md` through `phase-4-fare-ml.md`, §2 and §12 of this document |

**Handoff close-out (3c).** Update `handoffs/handoff.md`: status to Phase 5 reviewed/implemented, verification matrix with all §10 commands, shared-key exception in §21, audit-table decision closed with revisit trigger, sweeper ownership/reasons, and the pre-3a force-seed recovery command kept only there with a mandatory `current_database()` check.

---

## 10. Implementation steps and done-when checks

Run `set -a; . ./.env; set +a` before any Prisma, seed, test, or walkthrough command. Keep `docker compose up -d postgres redis` running. Stop the demo worker before host E2E.

| Step | Exact create/modify paths | Done when (runnable check) |
|---|---|---|
| **R. Design review before code** | Create `docs/reviews/phase-5/zoom_out_report.md`, `comprehension_report.md`, `critic_report.md`, `intermediate_zoom_out_report.md`, `implementation_readiness_report.md`, `consolidated_review_report.md`, `goldfish_review_report.md`; modify `docs/designs/phase-5-hardening.md`. Personas and standards are under `~/.gemini/config/plugins/egm/agents/` and `~/.gemini/config/plugins/egm/resources/document_standards/`; shared rules are in `~/.gemini/config/plugins/egm/resources/execution_instructions.md`. | `pnpm -r build` unaffected; `git status` shows only review and design docs; consolidated report has zero open 🔴 blockers. Commit review + fixes separately. |
| **3a. Sweeper + test DB isolation** | Create `packages/database/prisma/migrations/3_sweeper_recovery/migration.sql`, `packages/database/src/prepare-test-db.ts`, `packages/database/src/test-db.ts`, `packages/database/test/test-db-guard.spec.ts`, `apps/agent-worker/src/sweeper/investigation.sweeper.ts`, `apps/agent-worker/src/common/terminal-status.ts`, `apps/agent-worker/test/unit/investigation.sweeper.spec.ts`, `apps/agent-worker/test/unit/terminal-status.spec.ts`, `apps/agent-worker/test/integration/sweeper.integration.spec.ts`. Modify `packages/database/prisma/schema.prisma`, `packages/database/src/index.ts`, `packages/database/test/seed.spec.ts`, `packages/contracts/src/queue-contracts.ts`, `apps/agent-worker/src/main.ts`, `apps/agent-worker/src/processors/investigation.processor.ts`, `apps/agent-worker/src/listeners/queue-events.listener.ts`, `apps/agent-worker/test/unit/investigation.processor.spec.ts`, `apps/agent-worker/test/setup-env.ts`, `apps/api/src/investigations/investigations.service.ts`, `apps/api/test/unit/investigations.service.spec.ts`, `.env.example`, `docker-compose.yml`, root `package.json`. | In order: `set -a; . ./.env; set +a`; `docker compose up -d postgres redis`; `pnpm db:migrate`; `pnpm db:seed`; `pnpm db:test:prepare` succeeds; `pnpm -r build`; `pnpm -r test` (baseline 193 plus the named new specs; wrong-name guard case fails as expected); `docker compose --profile demo stop agent-worker`; `pnpm --filter api test:e2e` (baseline 9); `cd services/ml-service && python3 -m pytest` (17); `cd -`; `docker compose --profile demo config`. No force-seed or destructive DB run is part of this check. |
| **3b. Eval harness + logs/metrics** | Create `packages/observability/package.json`, `tsconfig.json`, `src/logger.ts`, `src/metrics.ts`, `src/index.ts`, `test/logger.spec.ts`, `test/metrics.spec.ts`; `apps/api/src/common/middleware/request-logging.middleware.ts`, `apps/api/src/metrics/metrics.controller.ts`, `apps/api/src/metrics/metrics.module.ts`; `apps/agent-worker/src/eval/run-eval.ts`, `src/eval/score.ts`, `test/fixtures/eval-cases.json`, `test/eval/eval.spec.ts`; `services/ml-service/app/observability.py`, `services/ml-service/tests/test_observability.py`. Modify `apps/api/src/app.module.ts`, `apps/api/src/main.ts`, `apps/agent-worker/src/processors/investigation.processor.ts`, `apps/agent-worker/src/listeners/queue-events.listener.ts`, `apps/agent-worker/src/agents/orchestrator/investigation.orchestrator.ts`, `apps/agent-worker/src/services/mcp-client.service.ts`, `services/ml-service/app/main.py`, `apps/agent-worker/package.json`, root `package.json`, `.env.example`. | Same env/infra preamble and seed prerequisite as 3a; `pnpm -r build`; `pnpm -r test` (baseline + 3a + eval/log specs); `pnpm eval` prints eight cases with `provider: "mock"` and no API key; start API and `curl -H 'x-api-key: rm_dev_test_key_12345' localhost:3000/api/v1/metrics` returns the sample counter lines; `curl localhost:8000/metrics` returns ML metric lines; E2E and Python suites unchanged plus the new observability spec. |
| **3c. Tenant boundary + walkthrough + close-out** | Create `apps/api/test/api-key-boundary.e2e-spec.ts`, `packages/database/scripts/inject-stale-investigation.ts`, `docs/walkthrough/portfolio-demo.md`, `docs/walkthrough/evidence/2026-11-29-container.md` (or labelled host fallback). Modify `apps/mcp-servers/memory/test/integration/memory-mcp.spec.ts`, root `package.json`, `README.md`, `docs/designs/SITEMAP.md`, `handoffs/handoff.md`, `.env.example`. | Same env/infra preamble; `pnpm -r build`; `pnpm -r test`; stop demo worker and run `pnpm --filter api test:e2e`; `cd services/ml-service && python3 -m pytest`; `docker compose --profile demo config`; run `docs/walkthrough/portfolio-demo.md` once and record evidence; no restore command is used. |

**Verification matrix.** The commands above are repeated in `handoffs/handoff.md` §4 after 3c. Test counts are reported as baseline plus the named new specs rather than an invented final number. The legacy force-seed recovery command remains only in handoff §6 with a mandatory `current_database()` check and a warning that it truncates the demo `trips` table.

**Committed-path correction.** The exact-path cells above reflect the planned steps, not every file in the three committed diffs. Add `apps/agent-worker/test/integration/failure-handling.spec.ts` and `packages/database/package.json` to 3a; `apps/api/package.json`, `apps/agent-worker/src/services/memory-client.service.ts`, `packages/observability/jest.config.js`, and `pnpm-lock.yaml` to 3b; and `apps/agent-worker/Dockerfile`, `apps/api/Dockerfile`, `apps/mcp-servers/memory/src/server.ts`, `packages/database/Dockerfile`, `packages/database/package.json`, `packages/database/tsconfig.scripts.json`, and `handoffs/handoff.md` to 3c. These are instrumentation, boundary-hook, config, and approved packaging changes only.

Performance numbers are labelled targets until measured; no unmeasured number is a pass condition.

---

## 11. Non-goals

* No real TLC download, model retraining, or dependency version change for network slowness.
* No real Gemini call in CI; `LLM_PROVIDER=mock` stays the default.
* No new agent/tool/finding tables, no tenant/user columns, no second auth provider.
* No frontend, SSE `/events` endpoint, Kubernetes, OpenTelemetry collector, or `/ready` route.
* No rewrite of orchestrator decisions, specialists, MCP tools, or ML inference. Only the file list in §6 changes in Phase 0–4 code.

---

## 12. Decisions and trade-offs

| Decision | Alternative rejected | Reason |
|---|---|---|
| Accepted shared-key boundary | Per-user auth with tenant columns | No trusted identity source exists in the demo; public contract would change. Revisit on second tenant. |
| JSONB trace + events + one counter column | Three new audit tables | No current indexed query consumer; avoids duplicate retry state. Revisit on indexed per-tool query. |
| Worker-owned sweeper with shared terminal helper | API scheduler or queue config alone | Only the worker sees queue job state; queue config cannot repair a missing job or a missed DB write. |
| Conditional status writes and DB stall fallback | Unconditional writes / `moveToFailed`-only stall handling | Prevents late success from overwriting terminal failure; guarantees the business row even when the queue API cannot move a job. |
| Fixture-based eval with mock provider | Live Gemini benchmark | Key-free CI and deterministic scoring; prompt/model changes are still gated. |
| Shared Node observability package + Python stdlib metrics | Per-process helpers or OTel collector | One Node field set and one metric registry; no new dependency; ML remains dependency-free. |
| No four new docs | Create four new docs then merge | Files do not exist; blueprint + README + phase docs already cover them via the §9 mapping. |
| Three mandated implementation commits | Split every mixed layer | User-required order; each commit is independently verified and no further mixing is introduced. |

---

## 13. Spec-checklist compliance

| Checklist item | Phase 5 answer |
|---|---|
| §1 Each failing step: owner, caller view | §2.4 tables assign every DB/queue failure an action, event, and `GET` visibility. API DB create failure → `500` + `DATABASE_CREATE_FAILED`; enqueue failure → `202` + pollable ID + sweeper recovery; MCP/ML failures → bounded BullMQ retries unchanged. |
| §1 Retry counts/backoff, retryable vs immediate | BullMQ 3 attempts, exponential 1000/2000 ms; sweeper max 3 PENDING recoveries at interval cadence; one 200 ms queue-op retry; validation/auth/4xx immediate failure. |
| §1 Retry systems, per-attempt events, terminal-only FAILED | `ATTEMPT_STARTED`/`ATTEMPT_FAILED` per attempt; `FAILED` only through `stampTerminalFailure`; stalled and missed-listener cases are repaired; late completion cannot overwrite. |
| §1 Pending rows after crash | PENDING scan re-enqueues with fixed `jobId` and shared options; PROCESSING scan heals/fails from job state; startup sweep repairs shutdown gaps. |
| §1 Timeout on every external call and DB query | Existing `ML_TIMEOUT_MS`, `MCP_TIMEOUT_MS`, `AGENT_TIMEOUT_MS`; `DB_STATEMENT_TIMEOUT_MS` applied to raw `pg` and Prisma via connection options; new tick/queue-op/retry limits; seed and CLI migrations explicitly exempt. |
| §1 Crash recovery | §2.4 decision order and state/reason tables; counter→enqueue→event ordering; terminal reason persisted. |
| §1 Two-step writes | DB insert → enqueue gap closed by PENDING sweep; enqueue → event ordered; job completion → DB update healed from `returnvalue` or stalled/terminal branch. |
| §1 Every terminal state stores a reason | §2.4 reason table; every terminal row has non-empty `error_message` and `SWEEPER_TERMINAL_FAILURE` event. |
| §1 (add) Graceful shutdown order | §2.4: worker timer → worker drain → listener/queue → clients/Redis → Prisma → exit within 5000 ms; API `SIGTERM`/`SIGINT` → `app.close()` drain → queue/Prisma cleanup → exit within `SHUTDOWN_DRAIN_TIMEOUT_MS`; startup sweep before accepting jobs. |
| §1 (add) Retry ownership / nested retries / total time | §2.4 and §6; no nested retry layers; conservative bound computed from published values and labelled a target. |
| §2 Method/path/request/response/status per endpoint | §5 table plus one canonical JSON example for each of PENDING, PROCESSING, COMPLETED, FAILED; `/health` corrected to live path. |
| §2 Auth, validation, not-found | §5 status codes; §9 boundary tests; `404` unknown UUID, `400` malformed UUID, `401` auth failure, `400` scope-header failure. |
| §2 Idempotency | Client `Idempotency-Key` only; canonical JSON SHA-256; 409 different payload; 422 failed replay; 200/202 replays; no key → separate records. |
| §2 Lists/pagination/limits | N/A: no list endpoint; `SWEEPER_SCAN_LIMIT=200` bounds both sweeper scan sets. |
| §2 Health endpoint | `GET /health` is live and unchanged; `/ready` N/A; `/api/v1/metrics` added behind API key. |
| §2 (add) Deterministic pagination | N/A: no paginated query. Future `/events` must add a unique tie-breaker (blueprint §14.1). |
| §3 Tables/keys/indexes/constraints | §4; one counter column, two named indexes, one test marker; `investigation_events` FK and DESC index described as built. |
| §3 ORM type support/workaround | Prisma has no native pgvector/PostGIS scalar operations; `Unsupported(...)` columns and raw SQL unchanged. |
| §3 ORM-side DB defaults | DB defaults `gen_random_uuid()`/`now()` already in migration `2_db_defaults`; marker uses literal checks and no ORM-generated value. |
| §3 Metrics make sense on real dataset | Operational counts/latencies only; no fare metric claimed for real TLC data; dataset remains synthetic 25k. |
| §3 Empty results | Sweeper `updateMany` with no rows → zero counts; averages over zero rows are `null`, not `0`; eval emits `skipped` rather than inventing scores. |
| §3 Dataset/source/fields | `data/seeds/synthetic_25k.csv` is committed; columns listed in `phase-4-fare-ml.md` §2; no download. |
| §3 Seed/import reproduction | `pnpm db:seed` with the committed synthetic CSV (25,000 rows plus header, 3,245,049 bytes; `wc -l -c` in §4) for the dev DB; `pnpm db:test:prepare` creates and migrates an empty marked test DB for destructive seed tests. Large-source download/gate and generator-script naming are N/A because real TLC data is deferred by §11. Seeding skips on a non-empty `trips` table unless `--force` is explicit, so restarts do not duplicate rows. No 210-row fixture is claimed. |
| §3 Extensions/migration order | Existing init creates `postgis`, `vector`, `pgcrypto`; `3_sweeper_recovery` runs after Phase 3 migrations; extension ordering unchanged. |
| §3 Spatial types/SRID/units/query | N/A new work; existing `geography(Point,4326)` uses metres and GiST indexes; unchanged. |
| §3 (add) Numeric/driver mapping | `::int` casts + `parseInt`; Prisma `Decimal` unused by sweeper; JSONB null checked before parse. |
| §4 One source of truth/generation direction | Contracts remain OpenAPI → TypeScript; §2.4 is the only state/reason table; job options come from one contracts factory; JSON payloads shown once in §5. |
| §4 Stub/fake outputs labelled | Eval tool outputs carry `isFixture:true`; model responses still `is_stub:false`; synthetic provenance in `active.json`. |
| §4 Inter-service endpoints/inputs exist | §5 routes; sweeper rebuilds the job payload from stored `request_payload` via `investigationJobPayloadSchema`. |
| §4 MCP transport lifecycle | §5: streamable HTTP with stateless per-call sessions, so no session creation, expiry, reconnect or post-restart recovery state is required. SDK internals are limited to the pinned v1 line in `phase-1-mcp-tools.md` §7.3. |
| §4 MCP protocol error mapping | §5 four-category table: transport/HTTP, JSON-RPC, MCP `isError`, and application/validation errors each map to a caller view and an explicit retry policy. |
| §4 Version fields | `model_version` unchanged on ML outputs; sweeper events carry `attempt`; no new unversioned contract. |
| §5 Numbers labelled target vs measured | Baseline counts are measured in handoff §4; sweeper bound and interval effects are labelled targets; eval latency is report-only. |
| §5 Versions/flags verified | Prisma v6 connection options verified against Prisma docs; BullMQ 5.x, MCP SDK v1 line, Node 24 host / Node 22 container recorded in handoff/phase docs; `moveToFailed` signature marked verify with DB fallback. |
| §5 Pin major of core tools | No external dependency version change; existing major pins retained. `pnpm-lock.yaml` gained 27 workspace importer lines for `@ridemind/observability` links. |
| §5 Diagrams render | Mermaid labels in §3 are quoted; no unquoted special characters. |
| §5 Metadata from user | Author/date confirmed by the user in this session; no guessed names. |
| §5 Computed values generated by command | No new hash is claimed; API key hash in `.env.example` was generated by the documented `sha256sum` command. |
| §5 URLs/package names checked | No new package URL; `packages/observability` is a local workspace package; Prisma docs path is the v6 PostgreSQL connector page. |
| §5 Names match implementation | "Sweeper recovery", "terminal reason", "fixture", and metric names match §10 paths; `fixture` means the committed synthetic CSV, not an observed local row count; no claim of fraud detection or calibrated probability. |
| §5 One method per task | One sweeper class, one `stampTerminalFailure` helper, one job-options factory, one metrics renderer. |
| §5 No unverified library internals | `moveToFailed` marked verify; required outcome and DB fallback are authoritative regardless of API shape. |
| §6 Non-goals respected | No blueprint Phase 6, real data, frontend, or dependency changes in Phase 5 commits. |
| §6 Phase names/numbers | Repo Phase 5 == blueprint Phase 6, stated in §1. |
| §6 Phase list defined once | README roadmap unchanged except status; no renumbering. |
| §6 No premature structure | No new business tables; one counter column, two indexes, one test marker, one small observability package. |
| §6 No second source of truth | Reasons/events in §2.4; payloads in §5 only; eval cases in one JSON file; options in one factory. |
| §6 Revisions keep earlier content | New doc reviewed and rewritten as one coherent draft; SITEMAP line already points to it; no earlier section deleted. |
| §7 Health/startup config/request IDs | §5 health/metrics; §2.3 startup sweep plus `validateStartupConfig` (production fails fast on missing/malformed `API_KEY_HASH`, DB or Redis URL); `.env.example`; `request_id` at API ingress, `trace_id` = investigation ID. |
| §7 Container start commands/root scripts | Three Dockerfiles changed in the approved Step 3c exception to copy `packages/observability/package.json`; compose changed only for env/config; root gains `db:test:prepare`, `eval`, and `demo:inject-stale`; worker gains `eval`. |
| §7 Base image OS verified | No new image; Node 22 bookworm-slim and python 3.11-slim-bookworm already verified in handoff §4. |
| §7 Infra tests fail loudly | Missing `TEST_DATABASE_URL` or marker aborts destructive tests; sweeper tests fail if Redis/Postgres absent. |
| §7 Tests refuse wrong DB | Read-only guard keeps `ridemind`; destructive guard checks `ridemind_test` **and** marker label. |
| §7 Test plan incl. failure path | Unit (sweeper matrix, guard, log/metric fields, eval scoring), integration (sweeper + real DB/queue, memory scope), E2E (existing 9 + boundary spec), Python (17 + observability), failure cases (timeout, 500, injection, unavailable MCP). §2.4 gives the retry/backoff duration formula and test overrides shrink every timeout so no test relies on a long wrapper timeout. |
| §7 Toggle gated by env | `ENABLE_TEST_TOGGLES` unchanged; eval forces `LLM_PROVIDER=mock` and `NODE_ENV=test`; `METRICS_ENABLED` controls metrics route/instrumentation. |
| §7 Compose profile/Dockerfiles/network | `docker compose --profile demo config` remains green; sweeper runs inside the existing worker container with service hostnames; every demo-profile service, including `agent-worker`, has a healthcheck (worker uses a 5 s heartbeat file checked against a 60 s freshness window). |
| §7 One-command local run | `cp .env.example .env && docker compose --profile demo up -d --build`; walkthrough adds host path and build fallback. |
| §7 Credentials defined once | `.env`/`.env.example` define host URLs and `*_CONTAINER` URLs once each; Compose references the container set; metrics inherits API key guard; ML endpoint is internal; no new secret. |
| §7 Fresh clone quickstart | README + walkthrough include `.env.example`, env export, migrations, dev seed, and test DB prep. |
| §7 Configurable host ports | Compose publishes `API_PORT`, `ML_SERVICE_PORT`, and all four `*_MCP_PORT` values from `.env` while container-side ports stay fixed; README distinguishes host-mode URL updates from container-mode host-port overrides. |
| §7 `.env.example`/no secrets | Dev-only defaults; no real key committed. |
| §7 (add) Auth implementation | Missing/empty/malformed/wrong key → `401` in constant time against a 64-char lowercase hex `API_KEY_HASH`; production startup refuses missing/empty/malformed `API_KEY_HASH` as well as empty `MCP_AUTH_TOKEN`; development only warns. |
| §8 Ordered one-commit steps | R, 3a, 3b, 3c in §10; user-mandated three implementation commits with recorded exception; no layer mixing beyond §6 list. |
| §8 Done-when per step | Runnable commands in §10 and final verification matrix in handoff §4. |
| §8 Demo artifacts in a step | Walkthrough, env vars, scripts, and evidence path appear in 3a–3c; no missing Dockerfile for the demo profile. |
| Agents: narrow typed tools | Unchanged Zod-validated MCP tools; no SQL/shell tool added. |
| Agents: validate model output | Eval runner parses outputs with `DecisionSupportTraceV2Schema` and fixture schemas; fixture results labelled. |
| Agents: step/token/timeout budgets | Unchanged Phase 2 budgets; sweeper timeouts added in §2.4; token counts logged, provider cost N/A under mock. |
| Agents: evidence links | Findings keep evidence refs in `result_summary`; each evidence item carries source fields; eval checks numerical grounding. |
| Agents: eval set exists before prompt/model change | Eight cases in §7; `pnpm eval` implemented in 3b before any later prompt change. |
| Agents: memory validated/inspectable/deletable | Phase 3 path unchanged; scope-override and header tests added in 3c. |
| ML: shared features/skew | `ml/features.py` unchanged; metered-vs-haversine skew still documented in `active.json` and surfaced in eval limitations. |
| ML: metrics producer | `rm_ml_inference_duration_ms` and `rm_model_load_failures_total` produced by Python stdlib endpoint; inference logic unchanged. |
