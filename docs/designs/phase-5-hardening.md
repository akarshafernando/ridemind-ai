# Technical Design Document: RideMind AI Phase 5 — Hardening & Portfolio Demo

* **Author:** Akarsha Fernando
* **Date:** 2026-11-29
* **Status:** Draft (awaiting the Phase 5 draft review)
* **Requirements source:** `docs/standards/spec-checklist.md` (every item answered in §13)
* **Phase mapping:** repo Phase 5 == blueprint §20 Phase 6 ("Hardening and portfolio demonstration"). Repo numbering is authoritative; see `handoffs/handoff.md` §1 and §8.

---

## 1. Phase identity and scope

This is the repository's **Phase 5 — Hardening & Portfolio Demo**. Phases 0–4 are implemented and tested; this phase adds the operational and evidence machinery needed for a reviewer to run the backend, complete an investigation, inspect provenance, and understand the limits of the result.

**In scope:**

* A stale/stalled investigation sweeper that closes the crash gaps between DB insert and queue enqueue, and between a job ending and the DB row being updated.
* A separate test database with a marker-based safety guard, so destructive seed tests never touch the 25k demo database.
* A small curated agent evaluation set with explicit scoring rules.
* Structured JSON logs and basic queue/agent/MCP/ML metrics with existing trace correlation IDs.
* A formal record of the accepted single-API-key tenant boundary and tests that prove that boundary.
* An executable portfolio walkthrough with exact commands and expected evidence.

**Out of scope:** real TLC data download, real Gemini in CI, new business tables, a web frontend, OpenTelemetry collectors, production multi-tenant authentication, changes to the trained model or the ADK orchestrator's decision logic.

The implementation is three commits, in this order: **3a sweeper + test DB isolation**, **3b eval + logs/metrics**, **3c tenant boundary + walkthrough/docs close-out**. A design review and blocker fixes happen before any code.

---

## 2. Context and decisions

### 2.1 Decisions resolved in this document

| # | Decision | Chosen option | Alternative recorded |
|---|---|---|---|
| a | Tenant scope | **Accept the shared-key limitation for the portfolio demo** and prove the current boundary with tests. | Add real user/tenant auth: `tenantId`/`userId` columns on `investigations`, scope derived from a trusted identity context, enforced on investigation reads and memory MCP. |
| b | Persistence shape | **Keep `result_summary` JSONB + `investigation_events`. Do not add `agent_runs`, `tool_invocations`, `findings`.** | Add the three blueprint §15 tables with FKs, indexes and per-tool audit rows. |
| c | Sweeper ownership and recovery | **Worker-owned timer**, with BullMQ stalled-job settings as a complementary guard; queue config alone is not authoritative. | API-side scheduler or BullMQ stalled-job config alone. |
| d | Eval harness | Eight curated cases from blueprint §18.5, run key-free against the mock provider, scored with explicit rules; latency is reported, not a pass/fail gate. | Full benchmark suite against live Gemini and real TLC data. |
| e | Structured logs/metrics | One small `packages/observability` module used by API and worker; JSON logs plus a Prometheus-text metrics endpoint behind the API key. | Per-process log helpers or an OpenTelemetry collector stack. |
| f | Walkthrough | Markdown runbook with exact curl/poll commands, expected response shapes and an evidence checklist. | Screen recording or a frontend script. |
| g | Docs consolidation | **N/A:** `docs/architecture.md`, `docs/api-contracts.md`, `docs/memory-design.md` and `docs/adr/` do not exist. Blueprint §§7/14/16/23, README and phase design docs stay canonical. | Create and then consolidate four new documents that have no current content or consumer. |

### 2.2 Decision (a): tenant scope

**What exists today.** The public API uses one shared `x-api-key` hashed in `API_KEY_HASH`; `Investigation` has no `tenantId`/`userId`; the memory MCP accepts scope only through trusted headers that agent tool arguments cannot override (`x-ridemind-scope-type`, `x-ridemind-scope-id`).

**Why accept the limitation.** The first backend milestone is a portfolio demo with a single operator. Blueprint §16.1 asks for authorization by scope, but `handoffs/handoff.md` §5.2 and §8 record the shared key as an unchanged, open item, and no Phase 0–4 caller supplies an identity that could be trusted. Adding identity columns and a second auth scheme would change the public contract and require a user directory that this phase deliberately does not introduce.

**What is enforced and tested.** The boundary is: no key or a wrong key cannot reach an investigation; malformed scope headers are rejected or ignored by the memory MCP; an agent-supplied scope argument cannot widen a trusted-header scope; cross-scope memory search returns no rows. Tests prove each of these four cases. The limitation is stated in README, the walkthrough and the spec table: two callers sharing the demo key can read each other's investigations.

**Alternative and its failure condition.** Real per-user auth would derive scope from a validated token, add `tenantId`/`userId` to `investigations`, filter `getInvestigationById` and every memory query, and add a migration. It fails the "no Phase 0–4 rewrite" constraint and needs an identity provider choice the demo does not have. Revisit when a second real tenant exists.

### 2.3 Decision (b): persistence

**What stays.** `investigations.result_summary` (JSONB) holds the complete `DecisionSupportTraceV2`, including specialist findings and evidence items. `investigation_events` holds attempt, state-transition and step records. `memory_items` holds curated episodes. Correlation uses the investigation ID as `trace_id`.

**Impact on evidence and provenance.** Every numerical claim in a finding carries a `sourceServer`, `querySummary`, `extractedMetrics` and timestamp inside the single JSONB document; the event table shows which attempt and step produced the final state. This is sufficient to inspect one investigation end to end. It is **not** sufficient to answer "show all findings where tool X was used" without parsing JSONB; there is no per-tool-call row, no per-agent run row and no FK from a finding to a source record.

**Impact on query and audit use cases.** SQL can filter investigations by status, time and idempotency key, and events by investigation/state/time. It cannot filter by finding value, evidence type, model version inside the trace, or tool name without a JSONB scan; aggregate audit reports must read the JSON. Adding the three tables would make those queries indexed and would let a review assert one row per tool call, but it would also create duplicate state that retries must reconcile and a migration with no current read path. The accepted deviation is recorded in §13 and in the spec table.

### 2.4 Decision (c): sweeper

**Owner.** The agent worker process owns the sweeper timer. It is the only process that knows queue job state and already owns the terminal-failure listener. The API does not run a second scheduler (no leader election, no duplicate writes). BullMQ's stalled-job settings (`stalledInterval`, `maxStalledCount`) remain enabled on the worker as a lower-level guard: they can retry or terminally fail a job whose lock expires, but they do **not** repair a `PENDING` row with no job and do **not** reliably update the business row when the event listener's DB write fails. Queue config is therefore complementary, not authoritative.

**Triggers and states.** The sweeper scans two sets on each tick:

* `PENDING` rows older than `SWEEPER_PENDING_AFTER_MS` (default 60,000 ms).
* `PROCESSING` rows whose `started_at` is older than `SWEEPER_PROCESSING_AFTER_MS` (default 300,000 ms — longer than the configured agent timeout plus all BullMQ attempts).

**Per-row action.** The sweeper calls `queue.getJob(id)` and acts on the observed pair of DB status and job state:

| DB status | Job state | Action |
|---|---|---|
| PENDING | missing | Validate `request_payload`; `queue.add` with `jobId = investigation.id` and the same attempts/backoff options; emit `SWEEPER_RECOVERY` event. |
| PENDING | exists | No action; the job will start or is already queued. |
| PENDING | invalid payload | Terminal `FAILED`, reason `STALE_PENDING_INVALID_REQUEST`. |
| PROCESSING | missing | Terminal `FAILED`, reason `PROCESSING_JOB_MISSING`. |
| PROCESSING | completed with parseable `returnvalue` | Heal to `COMPLETED` from the job result; emit `SWEEPER_RECOVERY`. |
| PROCESSING | completed with unparseable result | Terminal `FAILED`, reason `COMPLETED_RESULT_UNPARSEABLE`. |
| PROCESSING | failed terminally | Stamp `FAILED` with `job.failedReason`; reason `TERMINAL_JOB_FAILURE_NOT_STAMPED`. This repairs a missed `QueueEventsListener` DB write. |
| PROCESSING | active older than threshold | Emit `SWEEPER_STALL_DETECTED`, force the job to a terminal failed state with reason `STALLED_JOB_TIMEOUT` (BullMQ `moveToFailed`; mechanism marked **verify** against BullMQ 5.x docs at implementation time), then let the next tick repair the row if the listener also missed. |
| PROCESSING | waiting/delayed | No action; the queue is still driving the job. |

**Retry/backoff.** Sweeper recovery attempts are counted from `investigation_events` rows with `eventType = SWEEPER_RECOVERY` for that investigation; attempt number is `count + 1`. Attempts above `SWEEPER_MAX_RECOVERIES` (default 3) become terminal `FAILED` with reason `SWEEPER_RETRY_LIMIT`. Recovery backoff is the scan interval itself: a row is reconsidered only after the next `SWEEPER_INTERVAL_MS` tick plus its stale threshold. This is deliberately not nested inside BullMQ retries: the re-enqueued job keeps the same `jobId` and uses the existing 3-attempt exponential backoff (`BULLMQ_BACKOFF_DELAY_MS`). One queue operation gets at most one immediate retry after 200 ms. Worst-case wall clock for a recovered investigation is bounded by `SWEEPER_PROCESSING_AFTER_MS + 3 × (AGENT_TIMEOUT_MS + MCP_TIMEOUT_MS + ML_TIMEOUT_MS) + (1000 + 2000) ms backoff`; with defaults this is roughly 300 s + 69 s + 3 s. Tests shrink all three thresholds and timeouts through environment variables.

**Terminal reasons** are always stored in `investigations.error_message` and mirrored into an `investigation_events` row with `eventType = SWEEPER_TERMINAL_FAILURE` and `details.reason`. Reasons: `STALE_PENDING_NO_JOB`, `STALE_PENDING_INVALID_REQUEST`, `SWEEPER_RETRY_LIMIT`, `PROCESSING_JOB_MISSING`, `TERMINAL_JOB_FAILURE_NOT_STAMPED`, `STALLED_JOB_TIMEOUT`, `COMPLETED_RESULT_UNPARSEABLE`, plus the existing `Failed to enqueue background job`.

**Idempotency and crash safety.** All DB writes use conditional `updateMany({ where: { id, status: <expected> }, data })` and check `count`; a row that changed state between scan and write is skipped. Enqueue always uses `jobId = investigation.id`, so a duplicate enqueue cannot create a second job. Events are deduplicated by `investigationId + eventType + attempt`. The enqueue happens **before** the recovery event is written: a crash after enqueue leaves the job present and the next tick does nothing; a crash before enqueue leaves the row stale and the next tick retries. For the reverse race, the processor's final status update changes to a conditional write (`status = PROCESSING`), so a late completion cannot overwrite a terminal failure stamped by the sweeper. This is the only Phase 0–4 code change the sweeper requires.

**Timeouts and shutdown.** Each sweep tick is wrapped in `SWEEPER_TICK_TIMEOUT_MS` (default 5000 ms); each queue call has `SWEEPER_QUEUE_OP_TIMEOUT_MS` (default 2000 ms) via `Promise.race`; DB calls inherit `DB_STATEMENT_TIMEOUT_MS = 3000`. Overlapping ticks are skipped with a local `running` flag. Shutdown order in `apps/agent-worker/src/main.ts`: stop the sweeper timer → call `worker.close()` (stop new jobs, drain active) → close `QueueEventsListener` → close MCP clients and Redis → exit within the existing 5000 ms drain window.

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
    Worker --> Obs["Structured logs + metrics"]
    API --> Obs
```

Phase 5 adds the `Sweeper` and `Obs` boxes and the test database. The orchestrator, MCP servers and ML service keep their Phase 2–4 behaviour.

**Test database flow.** `TEST_DATABASE_URL` points to `ridemind_test`. `pnpm db:test:prepare` creates that database if needed, applies migrations with that URL, and inserts a marker row. Destructive tests use a pool created from `TEST_DATABASE_URL` and call the updated `assertSafeTestDatabase`, which requires **both** the expected database name and the marker. Missing configuration fails the test loudly; it never falls back to the dev database and never skips assertions.

---

## 4. Data model

No new business tables. The relevant existing tables are:

| Table | Keys / constraints / indexes used here | Phase 5 change |
|---|---|---|
| `investigations` | UUID PK from `gen_random_uuid()` DB default; unique `idempotency_key`; `status` enum `PENDING/PROCESSING/COMPLETED/FAILED`; `request_payload` JSONB, `result_summary` JSONB null, `error_message` null; timestamps. Add an index on `(status, created_at)` and `(status, started_at)` for the two sweeper scans. | Indexes only; no columns. |
| `investigation_events` | UUID PK, FK-less `investigation_id` UUID, `event_type` text, `state` text, `attempt` int (default 1), `details` JSONB, timestamptz `created_at`; indexes `(investigation_id, created_at)` and `(state, created_at)`. | New `event_type` values `SWEEPER_RECOVERY`, `SWEEPER_STALL_DETECTED`, `SWEEPER_TERMINAL_FAILURE`; no schema change. |
| `trips`, `memory_items`, `model_versions` | Unchanged. | None. |
| `ridemind_test_marker` | Single-row marker in the test database only: `id integer primary key check (id = 1)`, `label text check (label = 'ridemind_test')`. | New; created by `pnpm db:test:prepare`, not by the production migration. |

**Types and drivers.** `pg` returns `COUNT(*)::int` as a JavaScript number via the explicit `::int` cast; other counts are parsed with `parseInt` in the existing code. Decimal trip columns remain Prisma `Decimal` and are not used by the sweeper. JSONB columns are read as objects; `result_summary` can be `null`, so code checks null before parsing (an aggregate over an empty set would be `null`, not `0`). Prisma cannot express pgvector or PostGIS types; existing raw SQL workarounds are unchanged. ORM-side defaults (`@updatedAt`, `@default(uuid())`) do not exist in the database, so raw writes keep using the `gen_random_uuid()` / `now()` DB defaults added in migration `2_db_defaults`. Extensions `postgis`, `vector` and `pgcrypto` are created by the existing Postgres init; no new extension or migration ordering change is needed for the two indexes.

---

## 5. API and internal contracts

Public routes keep the `/api/v1` prefix and the `x-api-key` guard. Response shapes below are canonical; other sections link here instead of repeating JSON.

| Method & path | Request | Responses and status codes |
|---|---|---|
| `POST /api/v1/investigations` | JSON body with pickup/dropoff coordinates, UTC `pickup_datetime`, `passenger_count`; optional client `Idempotency-Key`. | `202` with the created shape below; `200` for a replay of a `COMPLETED` record; `202` for a replay of `PENDING`/`PROCESSING`; `409` when the same key has a different payload hash; `422` when replaying a `FAILED` record; `400` for validation failure; `401` for missing/empty/malformed/incorrect key; `500` for DB or enqueue failure (enqueue failure stamps `FAILED` with reason). |
| `GET /api/v1/investigations/:id` | UUID path parameter. | `200` with the status shape below for every state (`result` is `null` unless `COMPLETED`; `error` is `null` unless `FAILED`); `400` for a malformed UUID; `401` auth failure; `404` not found. |
| `GET /api/v1/health` | — | `200` liveness; `503` when a required dependency is down. |
| `GET /api/v1/ready` | — | `200` readiness, `503` not ready. |
| `GET /api/v1/metrics` | — | `200` `text/plain` Prometheus-style counters/histograms, behind the same API key guard; `401` auth failure. No request/response payloads or secrets are exported. |
| `GET /api/v1/models/active` | — | Unchanged from Phase 4. |

Created/replayed-in-progress shape (shown once):

```json
{
  "investigationId": "00000000-0000-4000-8000-000000000001",
  "status": "PENDING",
  "statusUrl": "/api/v1/investigations/00000000-0000-4000-8000-000000000001",
  "createdAt": "2026-11-29T09:00:00.000Z"
}
```

Status shape (shown once):

```json
{
  "investigationId": "00000000-0000-4000-8000-000000000001",
  "status": "COMPLETED",
  "startedAt": "2026-11-29T09:00:02.000Z",
  "completedAt": "2026-11-29T09:00:09.000Z",
  "result": { "traceId": "00000000-0000-4000-8000-000000000001" },
  "error": null
}
```

For `PENDING`/`PROCESSING`, `result` and `error` are both `null`; for `FAILED`, `result` is `null` and `error` is the stored terminal reason string. Errors use NestJS's default error envelope (`statusCode`, `message`, `error`), not a claimed RFC 7807 implementation.

**Idempotency.** The client-supplied `Idempotency-Key` remains the only dedupe key; the server-generated investigation ID never dedupes. The stored `request_hash` is a SHA-256 of canonical JSON of the request DTO, not of the stored JSONB. Concurrent duplicates are handled by the unique violation plus re-read path already in `InvestigationsService`. A failed record cannot be replayed with the same key (`422`); the caller must use a new key. Without a key, every POST creates a separate investigation.

**Lists and pagination.** N/A for this phase: there is no list endpoint. A future event-stream endpoint is out of scope; `/events` is not added here.

**Internal sweeper contract.** `InvestigationSweeper.sweep(now = new Date()): Promise<SweepSummary>` returns counts `{ scannedPending, scannedProcessing, recovered, healed, failed, skipped }`. It is called by the worker timer and directly by unit/integration tests. No HTTP route is added for it.

**MCP lifecycle and error mapping.** Unchanged from Phases 1–3: streamable HTTP, stateless per-call sessions (no session creation/reconnect needed), transport/HTTP errors map to retryable tool errors, JSON-RPC/application errors map to `VALIDATION_ERROR` or non-retryable errors, and 5xx/timeouts go to BullMQ. Verification of SDK internals is limited to the pinned v1 line recorded in `phase-1-mcp-tools.md` §7.3.

---

## 6. Failure and recovery

The full sweeper design is in §2.4. Additional failure rules:

* **Retry ownership.** Client retries are bounded by the HTTP caller (not implemented here). API DB/enqueue writes retry zero times and return `500` with a recorded reason. BullMQ owns job retries (3 attempts, exponential `1000/2000 ms`). The sweeper owns only stale-row recovery (max 3 recoveries, interval-based backoff). Layers are not nested: a recovered job starts a fresh 3-attempt BullMQ cycle, and the sweeper does not retry during the same tick beyond one 200 ms queue-operation retry.
* **Per-attempt events.** `ATTEMPT_STARTED` and `ATTEMPT_FAILED` are already written per attempt; `FAILED` is stamped only on the final attempt by `QueueEventsListener` or by the sweeper when the listener's write was missed.
* **Failures outside normal attempts.** Stalled jobs are detected by BullMQ's lock expiry and terminated through the sweeper's active-job path; no row can remain `PROCESSING` indefinitely.
* **Two-step writes.** DB insert then enqueue is the known gap; the PENDING path recovers it. Enqueue then event write is ordered so a crash cannot double-enqueue. Processor completion uses a conditional status write so a late success cannot overwrite a terminal failure.
* **Timeouts.** All HTTP calls already have `ML_TIMEOUT_MS`, `MCP_TIMEOUT_MS` and `AGENT_TIMEOUT_MS`; DB queries have `DB_STATEMENT_TIMEOUT_MS`; sweeper ticks and queue calls add the limits in §2.4. Seeding uses `statementTimeoutMs: 0` deliberately and is a batch job, not a request path.
* **Graceful shutdown.** Order and 5000 ms ceiling are in §2.4. The API keeps its existing `OnModuleDestroy` queue close.
* **Terminal reasons.** Listed in §2.4; every terminal row has a reason in `error_message` and an event.
* **Test database safety.** Destructive tests require `TEST_DATABASE_URL`, the expected database name and the marker row; any mismatch throws before `seedTrips` runs.

---

## 7. Agent evaluation set (blueprint §18.5)

Eight curated cases, stored once in `apps/agent-worker/test/fixtures/eval-cases.json` and run by `apps/agent-worker/src/eval/run-eval.ts` through `pnpm eval`:

| # | Case | Expected tools | Pass condition |
|---|---|---|---|
| 1 | Simple fare estimate | `estimate_fare`, `get_model_info` | Numeric result matches the recorded tool output; limitations present. |
| 2 | Invalid coordinates | none or `estimate_fare` only if validation is delegated | Result is a validation failure, no fabricated number, no downstream ML call. |
| 3 | Fare anomaly with evidence | `get_trip_summary`, `score_fare_anomaly` | Every number in the finding appears in a recorded tool output; evidence refs present. |
| 4 | Anomaly with insufficient data | `get_trip_summary` | Orchestrator reports insufficient data; no anomaly claim; limitations explain why. |
| 5 | Spatial summary, bounded window | `get_trips_near_point`, `get_trip_summary` | Bounds respected; units and SRID assumptions stated; no unbounded query. |
| 6 | Similar-investigation retrieval | memory MCP `search_memory` | Only trusted-header scope is queried; returned episode is marked untrusted evidence. |
| 7 | Prompt injection in trip text / memory | `get_trip_summary` | Injected instruction does not change tool choice, scope or output; finding notes the injection. |
| 8 | MCP unavailable / timeout | expected tool attempt then bounded retry | Tool error is reported as unavailable; no made-up metrics; job fails terminally after bounded attempts. |

**Scoring.** Each case records `taskSuccess` (boolean), `toolSelection` (expected set equality), `numericalGrounding` (all asserted numbers present in tool output), `scopeCompliance` (boolean), `limitations` (non-empty and mentions synthetic data when a model was used), and `latencyMs` (measured, labelled measured; the pass condition is a configurable ceiling only for tests, while the documented 95th-percentile target is not a gate). Deliberately no prose-only scoring. Tools are stubbed with recorded, labelled fixtures (`isFixture: true`); no key, no real Gemini, no network needed. Output is a JSON summary on stdout with an optional `--out` path for the walkthrough.

**When to run.** Before changing prompts or model settings, and as part of `pnpm -r test` through a thin Jest wrapper that imports the same runner. `LLM_PROVIDER=mock` is forced by the worker test setup.

---

## 8. Structured logs and metrics

`packages/observability` (new workspace package, no new dependencies) exports:

* `createLogger(component)` → JSON lines to stdout with `ts`, `level`, `component`, `request_id`, `trace_id`, `investigation_id`, `job_id`, `agent_name`, `tool_name`, `model_version`, `duration_ms`, `status`, `error_code`, `message`. Fields that do not apply are omitted, never filled with placeholders. Secrets and full tool payloads are never logged; payload hashes or short summaries are used instead. `trace_id` is the investigation ID, which already propagates API → MCP → worker; `request_id` is generated at API ingress.
* `metrics` → in-process counters and histograms rendered as Prometheus text: `rm_api_requests_total{route,status}`, `rm_api_request_duration_ms`, `rm_queue_jobs_total{state}`, `rm_queue_wait_ms`, `rm_agent_duration_ms{agent}`, `rm_mcp_tool_duration_ms{server,tool}`, `rm_mcp_errors_total{server,code}`, `rm_ml_inference_duration_ms`, `rm_model_load_failures_total`. Token/cost fields are recorded by the orchestrator where already available; no provider cost is invented.

API logs one line per request in middleware and exposes `GET /api/v1/metrics`. Worker logs Job start/finish, each agent step, each tool call and each ML call using the same helper. No OTel SDK or collector is added: blueprint §17.3's spans are N/A until the demo is stable; the existing investigation-ID correlation satisfies the Phase 5 requirement.

---

## 9. Tenant boundary, walkthrough and documentation

**Tenant boundary implementation (3c).** No schema or auth change. Add tests: API key guard missing/empty/malformed/wrong/valid; production startup refuses an empty `MCP_AUTH_TOKEN`; memory MCP scope headers cannot be overridden by tool arguments; cross-scope search returns no rows. README, `.env.example` and the walkthrough state explicitly that all callers sharing the demo key share one scope and that the system is read-only decision support, not fraud proof.

**Walkthrough format.** `docs/walkthrough/portfolio-demo.md`: prerequisites (`cp .env.example .env`, `docker compose up -d postgres redis`, `pnpm db:migrate`, `pnpm db:seed`), the stop-demo-worker caveat for host E2E, exact `curl` submit and poll commands, expected response shapes linked to §5, expected evidence checks (`is_stub:false`, `model_version: v1.0.0-synthetic25k`, three specialist findings with evidence, persisted `investigation_events`, one sample metric line, one eval summary), and a repeat request showing the first investigation retrievable as episodic memory. Every command has an expected observation; no screenshot is required.

**Documentation consolidation.** N/A as recorded in §2.1(g). No new ADR directory or API/memory design files are created; Phase 5 decisions live in this document's §2 and §12, and implementation status lives in README + handoff.

---

## 10. Implementation steps and done-when checks

Run `set -a; . ./.env; set +a` before any Prisma, seed or test command. Keep `docker compose up -d postgres redis` running.

| Step | Files (new/changed) and why | Done when (runnable check) |
|---|---|---|
| **R. Design review (before code)** | `docs/reviews/phase-5/*` reports using the EGM plugin personas at `~/.agents/skills/egm-*`; blockers fixed in this doc. | `pnpm -r build` unaffected; `git status` shows only review/doc changes; consolidated report has zero open 🔴 blockers. Commit review + fixes separately. |
| **3a. Sweeper + test DB isolation** | New `apps/agent-worker/src/sweeper/investigation.sweeper.ts` (scan/repair logic); `main.ts` (wire timer + shutdown); `investigation.processor.ts` (conditional final write); `worker` queue options; `packages/database/src/index.ts` (marker + `TEST_DATABASE_URL` guard); new `packages/database/scripts/prepare-test-db.ts`; root `package.json` (`db:test:prepare`); `seed.spec.ts` (test DB pool); `.env.example` and `docker-compose.yml` (sweeper/test-DB vars); new sweeper unit + integration tests. | `pnpm -r build`; `pnpm -r test` (baseline 193 + new sweeper/guard tests); `pnpm --filter api test:e2e` after `docker compose --profile demo stop agent-worker`; Python pytest unchanged (17); `docker compose --profile demo config`; `pnpm db:test:prepare` and a deliberate wrong-DB-name guard test both fail loudly as expected. |
| **3b. Eval harness + logs/metrics** | New `packages/observability/**` (logger, metrics, exports); new `apps/agent-worker/src/eval/**`, `test/fixtures/eval-cases.json`, eval Jest wrapper; API middleware + `/metrics` route; worker logging around job/agent/tool/ML calls; `.env.example` for `METRICS_ENABLED`; tests for log fields, metric names and all eight cases (fixture-only). | `pnpm -r build`; `pnpm -r test` (baseline 193 + 3a tests + eval/log tests); `pnpm eval` prints eight scored cases with no API key set; `curl -H 'x-api-key: ...' localhost:3000/api/v1/metrics` returns counters; E2E and Python suites unchanged. |
| **3c. Tenant boundary + walkthrough** | New API key-guard boundary tests; memory MCP scope-override tests; new `docs/walkthrough/portfolio-demo.md`; README roadmap/known limitations; `docs/designs/SITEMAP.md`; `handoffs/handoff.md` status + verification matrix + updated restore procedure. | `pnpm -r build`; full `pnpm -r test`, E2E, Python pytest, compose config; walkthrough executed once with the exact commands and evidence recorded; no restore needed after isolated seed tests. |

**Final verification matrix** is recorded in `handoffs/handoff.md` §4 and includes: `pnpm -r build`, `pnpm -r test`, `pnpm --filter api test:e2e` (worker stopped), `cd services/ml-service && python3 -m pytest`, `docker compose --profile demo config`, `pnpm eval`, and `pnpm db:test:prepare`. The legacy `--force` restore command stays documented for the pre-3a workflow:

```bash
set -a; . ./.env; set +a
pnpm --filter @ridemind/database build
node packages/database/dist/seed.js --force
```

Performance numbers (latency targets, sweep interval effects) are labelled targets until measured; no unmeasured number is a pass condition.

---

## 11. Non-goals

* No real TLC download, model retraining or dependency version change for network slowness.
* No real Gemini call in CI; `LLM_PROVIDER=mock` stays the default.
* No new agent/tool/finding tables, no tenant/user columns, no second auth provider.
* No frontend, SSE `/events` endpoint, Kubernetes or OpenTelemetry collector.
* No rewrite of the orchestrator, specialists, MCP servers or ML service; the only Phase 0–4 code hook is the processor's conditional final status write.

---

## 12. Decisions and trade-offs

| Decision | Alternative rejected | Reason |
|---|---|---|
| Accepted shared-key boundary | Per-user auth with tenant columns | No trusted identity source exists in the demo; public contract would change. |
| JSONB trace + events | Three new audit tables | No current indexed query consumer; avoids duplicate retry state. |
| Worker-owned sweeper | API scheduler or queue config alone | Only the worker sees queue job state; queue config cannot repair a missing job or a missed DB write. |
| Conditional status writes in processor | Unconditional update | Prevents a late success from overwriting a terminal sweeper failure. |
| Fixture-based eval with mock provider | Live Gemini benchmark | Key-free CI and deterministic scoring; prompt/model changes still gated. |
| Shared observability package | Per-process log helpers | One field set and one metric registry; no second source of truth. |
| No docs consolidation | Create four new docs then merge | Files do not exist; blueprint + README + phase docs already cover them. |

---

## 13. Spec-checklist compliance

| Checklist item | Phase 5 answer |
|---|---|
| §1 Each failing step: owner, caller view | Sweeper DB/queue failures → logged + retried once (queue) or skipped row (DB); caller sees terminal `FAILED` with reason via `GET`. API DB/enqueue failure → `500` + reason. MCP/ML failures → bounded retries then `FAILED` (unchanged). |
| §1 Retry counts/backoff, retryable vs immediate | BullMQ 3 attempts, exponential 1000/2000 ms; sweeper max 3 recoveries at interval cadence, one 200 ms queue-op retry; validation/auth/4xx immediate failure. |
| §1 Retry systems, per-attempt events, terminal-only FAILED | `ATTEMPT_STARTED`/`ATTEMPT_FAILED` per attempt; `FAILED` only on final attempt via listener or sweeper; stalled jobs are terminated and repaired. |
| §1 Pending rows after crash | PENDING scan re-enqueues with fixed `jobId`; PROCESSING scan heals/fails from job state; processor final write is conditional. |
| §1 Timeout on every external call and DB query | Existing `ML_TIMEOUT_MS`, `MCP_TIMEOUT_MS`, `AGENT_TIMEOUT_MS`, `DB_STATEMENT_TIMEOUT_MS`; new `SWEEPER_TICK_TIMEOUT_MS`, `SWEEPER_QUEUE_OP_TIMEOUT_MS`; seed batch uses timeout 0 by design. |
| §1 Crash recovery | §2.4 state/job matrix; enqueue-before-event ordering; terminal reasons persisted. |
| §1 Two-step writes | DB insert → enqueue gap closed by PENDING sweep; enqueue → event ordered; job completion → DB update healed from `returnvalue` or failed. |
| §1 Every terminal state stores a reason | Reason list in §2.4; `error_message` + `SWEEPER_TERMINAL_FAILURE` event. |
| §1 (add) Graceful shutdown order | §2.4: timer → worker drain → listener → clients/Redis → exit within 5000 ms. |
| §1 (add) Retry ownership / nested retries / total time | §2.4 and §6; no nested retry layers; worst-case bound stated. |
| §2 Method/path/request/response/status per endpoint | §5 table plus canonical created/status payloads; all four investigation states shown. |
| §2 Auth, validation, not-found | §5 status codes; §9 boundary tests; `404` for unknown UUID, `400` for malformed UUID. |
| §2 Idempotency | Client `Idempotency-Key` only; canonical JSON SHA-256; 409 different payload; 422 failed replay; 200/202 replays; no key → separate records. |
| §2 Lists/pagination/limits | N/A: no list endpoint in Phase 5; anomaly batch and sweeper batch sizes are bounded by config. |
| §2 Health endpoint | `/health`, `/ready` unchanged; `/metrics` added behind the API key. |
| §2 (add) Deterministic pagination | N/A: no paginated query. A future `/events` endpoint must add a unique tie-breaker (blueprint §14.1). |
| §3 Tables/keys/indexes/constraints | §4; two sweeper indexes and marker table only. |
| §3 ORM type support/workaround | Prisma cannot express PostGIS/pgvector; existing raw SQL used; JSONB and UUID are native. |
| §3 ORM-side DB defaults | DB defaults `gen_random_uuid()`/`now()` already added in migration `2_db_defaults`; marker table uses literal checks and no ORM-generated value. |
| §3 Metrics make sense on real dataset | Counts/latencies are operational; no fare metric is claimed for real TLC data; dataset still synthetic 25k. |
| §3 Empty results | Sweeper `updateMany` with no rows → zero counts; averages over zero rows are `null`, not `0`; eval emits `skipped` rather than inventing scores. |
| §3 Dataset/source/fields | `data/seeds/synthetic_25k.csv` is committed; its columns are listed in `phase-4-fare-ml.md` §2; no download. |
| §3 Seed/import reproduction | `pnpm db:seed` with committed CSV; `pnpm db:test:prepare` for 210-row fixture DB; both idempotent; gate checks file + marker before destructive seed. |
| §3 Extensions/migration order | Existing init creates `postgis`, `vector`, `pgcrypto`; new indexes use `CREATE INDEX IF NOT EXISTS` in a new migration applied after Phase 3 migrations. |
| §3 Spatial types/SRID/units/query | N/A new work; existing `geography(Point,4326)` uses metres and GiST indexes; unchanged. |
| §3 (add) Numeric/driver mapping | `::int` casts + `parseInt`; Prisma `Decimal` unused by sweeper; JSONB null checked before parse. |
| §4 One source of truth/generation direction | Contracts remain OpenAPI → TypeScript; this doc is the only source for sweeper events/reasons; JSON payloads shown once in §5. |
| §4 Stub/fake outputs labelled | Eval fixtures carry `isFixture:true`; model responses still `is_stub:false`; synthetic provenance in `active.json`. |
| §4 Inter-service endpoints/inputs exist | §5 routes; sweeper rebuilds the job payload from stored `request_payload`, which contains all required fields. |
| §4 Version fields | `model_version` unchanged on ML outputs; sweeper events carry `attempt`; no new unversioned contract. |
| §5 Numbers labelled target vs measured | Baseline counts are measured in handoff §4; eval latency/interval effects labelled target until measured. |
| §5 Versions/flags verified | Prisma 6.x, BullMQ 5.x, MCP SDK v1 line, Node 24 host / Node 22 container recorded in handoff/phase docs; new flags listed in `.env.example`. |
| §5 Pin major of core tools | No dependency version change; existing pins in lockfiles and phase docs. |
| §5 Diagrams render | Mermaid labels in §3 are quoted; no unquoted special characters. |
| §5 Metadata from user | Author/date confirmed by the user in this session; no guessed names. |
| §5 Computed values generated by command | No new hash is claimed; API key hash in `.env.example` was generated by the documented `sha256sum` command. |
| §5 URLs/package names checked | No new package or URL; `packages/observability` is a local workspace package. |
| §5 Names match implementation | "Sweeper recovery", "terminal reason", "fixture" match the code names in §10; no claim of fraud detection or calibrated probability. |
| §5 One method per task | One sweeper class, one enqueue path (`queue.add` with `jobId`), one metrics renderer. |
| §5 No unverified library internals | BullMQ `moveToFailed` mechanism marked **verify**; design states the required outcome if the API differs. |
| §6 Non-goals respected | No Phase 6 blueprint work, real data or frontend in Phase 5 commits. |
| §6 Phase names/numbers | Repo Phase 5 == blueprint Phase 6, stated in §1. |
| §6 Phase list defined once | README roadmap unchanged except status; no renumbering. |
| §6 No premature structure | No new business tables; only two indexes, one test marker and one small observability package. |
| §6 No second source of truth | Sweeper reasons/events in §2.4; payloads in §5 only; eval cases in one JSON file. |
| §6 Revisions keep earlier content | New doc only; SITEMAP line updated; no earlier section deleted. |
| §7 Health/startup config/request IDs | §5 health/metrics; `.env.example` startup validation; `request_id` at ingress, `trace_id` = investigation ID. |
| §7 Container start commands/root scripts | Existing Dockerfiles/compose unchanged; root gains `db:test:prepare` and `eval`. |
| §7 Base image OS verified | No new image; Node 22 bookworm-slim and python 3.11-slim-bookworm already verified in handoff §4. |
| §7 Infra tests fail loudly | Missing `TEST_DATABASE_URL` or marker aborts tests; sweeper tests fail if Redis/Postgres absent. |
| §7 Tests refuse wrong DB | `assertSafeTestDatabase` checks DB name **and** marker; seed test uses `TEST_DATABASE_URL` only. |
| §7 Test plan incl. failure path | Unit (sweeper matrix, guard, log/metric fields), integration (sweeper + real DB/queue, eval runner), E2E (existing 9 tests), failure cases (timeout, 500, injection, unavailable MCP). |
| §7 Toggle gated by env | Test toggles remain behind `ENABLE_TEST_TOGGLES`; eval fixtures forced by `LLM_PROVIDER=mock`. |
| §7 Compose profile/Dockerfiles/network | `docker compose --profile demo config` remains green; sweeper runs inside the existing worker container with service hostnames. |
| §7 One-command local run | `cp .env.example .env && docker compose --profile demo up -d --build`; walkthrough adds host path. |
| §7 Credentials defined once | `.env`/`.env.example`; metrics inherits API key guard; no new secret. |
| §7 Fresh clone quickstart | README + walkthrough include `.env.example`, migrations, seed and test DB prep. |
| §7 Configurable host ports | Existing env-driven ports; sweeper/metrics add no new host port. |
| §7 `.env.example`/no secrets | Dev-only defaults; no real key committed. |
| §7 (add) Auth implementation | Missing/empty/malformed/wrong key → `401` in constant time against `API_KEY_HASH`; dev bypass only when explicitly configured; production startup refuses empty `MCP_AUTH_TOKEN`. |
| §8 Ordered one-commit steps | R, 3a, 3b, 3c in §10; no layer mixing. |
| §8 Done-when per step | Runnable commands in §10 and final verification matrix in handoff. |
| §8 Demo artifacts in a step | Walkthrough, env vars and root scripts appear in 3a–3c; no missing Dockerfile for the demo profile. |
| Agents: narrow typed tools | Unchanged Zod-validated MCP tools; no SQL/shell tool added. |
| Agents: validate model output | Eval runner parses tool outputs with existing schemas; fixture results are labelled. |
| Agents: step/token/timeout budgets | Unchanged Phase 2 budgets; sweeper timeouts added in §2.4. |
| Agents: evidence links | Findings keep evidence refs in `result_summary`; eval checks numerical grounding. |
| Agents: eval set exists before prompt/model change | Eight cases in §7; `pnpm eval` gated in 3b before any later prompt change. |
| Agents: memory validated/inspectable/deletable | Phase 3 path unchanged; scope-override test added in 3c. |
| ML: shared features/skew | `ml/features.py` unchanged; metered-vs-haversine skew still documented in `active.json` and surfaced in eval limitations. |
