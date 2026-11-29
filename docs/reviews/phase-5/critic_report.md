# RideMind AI — Phase 5 Hardening: Critic Review (Stage 7)

* **Reviewer Lenses:** `egm-design`, `egm-structural`, `egm-style`
* **Target:** FeatureRange (lines 1 to 239)
* **Review basis:** `docs/standards/spec-checklist.md`, `docs/context/blueprint.md`, `handoffs/handoff.md`, `docs/designs/phase-4-fare-ml.md`, and the current source tree. Lines 240+ of the target document were used only as a cross-reference for the requested §13 checklist check; no finding is based solely on text outside the FeatureRange.

## Checklist coverage

Every row in §13 was checked against its answer and against §§1–9 of this document. Findings are ordered by the review prompt: failure and recovery, API contract, data correctness, then structure, scope and style. Checklist rows not named below either restate in-scope text with no detected contradiction or are marked N/A with a stated reason in the spec.

## Prioritized Critic Findings

### Finding C1: Sweeper state matrix leaves reachable rows unresolved
* **Lens:** `egm-design`
* **Severity:** 🔴 Blocker
* **Affected Scope:** §2.4, lines 71–83; §6, line 189
* **Checklist Reference:** §1 (rows left pending after a crash; crash recovery; failures outside normal attempts), §13 rows §1 pending/crash/stalled
* **Discrepancy Description:** The matrix has no row for `PENDING` with a completed or failed job. If the worker completes the job but crashes before the `PROCESSING` update, the row stays `PENDING`; `PENDING | exists` means "no action", so it is never healed. The matrix also has no rule for a job that becomes completed after the sweeper marked the row `FAILED` during the active-job path: the conditional final write skips, and a later sweep sees `FAILED`, not `PROCESSING`, so the completed result is never reconciled. Queue lookup failure is not a matrix row either. These gaps contradict line 189's claim that no row can remain `PROCESSING` indefinitely and §13's "stalled jobs are terminated and repaired".
* **Recommendation:** Add explicit matrix rows for `PENDING + completed`, `PENDING + failed`, `FAILED + completed`, and `queue lookup failure`. Define the result for each: heal, terminal reason, or retry on next tick. Either enforce the "no row stays in progress" claim with those rules or remove it.

### Finding C2: Conditional-write rule does not cover the writers that already exist
* **Lens:** `egm-design`
* **Severity:** 🔴 Blocker
* **Affected Scope:** §2.4, line 89; §6, lines 188–190; §11, line 269 (cross-reference)
* **Checklist Reference:** §1 (two-step writes, crash recovery), §13 rows §1 two-step/crash
* **Discrepancy Description:** Line 89 says all DB writes use `updateMany` with an expected status and that the processor's final write is the only Phase 0–4 change. Current code does not follow that rule. `InvestigationProcessor.process()` sets `PROCESSING` with an unconditional `prisma.investigation.update()`; `QueueEventsListener` stamps `FAILED` with an unconditional `update()`; the API enqueue-failure path stamps `FAILED` with an unconditional `update()`. A delayed listener event can overwrite `COMPLETED`; a stale job can overwrite a sweeper `FAILED` with `PROCESSING`. The spec only fixes the final processor write and therefore leaves two live overwrite paths.
* **Recommendation:** Require expected-status conditional writes in the processor's `PROCESSING` transition, the terminal-failure listener, and the API enqueue-failure path. Define a conflict event for skipped writes. Update §1 and §6 to list every Phase 0–4 writer that changes.

### Finding C3: Enqueue-failure contract traps the caller
* **Lens:** `egm-design`
* **Severity:** 🔴 Blocker
* **Affected Scope:** §5, lines 140 and 173; §6, line 187; §2.4, line 87; code `investigations.service.ts`, lines 144–162
* **Checklist Reference:** §1 (for every failing step: what the caller sees; every terminal state stores a reason), §2 (replay of `FAILED`), §13 rows §1 caller view and §2 idempotency
* **Discrepancy Description:** Current code stamps the row `FAILED` with `Failed to enqueue background job`, then returns `500` with no investigation ID. The spec keeps both behaviours: `500` on enqueue failure and `422` on any same-key replay of a `FAILED` record. The caller receives no ID, cannot poll the stored reason, and cannot retry with the same key. The enqueue failure path also writes no `SWEEPER_TERMINAL_FAILURE` event, so line 87's "every terminal row has a reason in `error_message` and an event" is not met by this path.
* **Recommendation:** Pick one caller contract: return `202` with the ID and let `GET` expose the reason; leave the row `PENDING` for the sweeper and return a retryable status; or allow same-key replay when `FAILED` was caused by enqueue. Add the terminal event regardless of the chosen path.

### Finding C4: Prisma writes do not inherit the stated statement timeout
* **Lens:** `egm-design`
* **Severity:** 🔴 Blocker
* **Affected Scope:** §2.4, line 91; §6, line 191; §13, line 295 (cross-reference)
* **Checklist Reference:** §1 (timeout on every database query), additions to §1 (retry ownership and total time), §13 row §1 timeout
* **Discrepancy Description:** `DB_STATEMENT_TIMEOUT_MS` is read only by `createPgPool()` for raw `pg` pools. Sweeper, processor, listener and API investigation writes use Prisma, whose connection in `.env.example` has no `statement_timeout` option. The spec says DB calls inherit a 3000 ms timeout. Under lock contention a sweeper `updateMany` or listener write can block beyond `SWEEPER_TICK_TIMEOUT_MS` because `Promise.race` does not cancel the underlying Prisma query.
* **Recommendation:** Set the timeout at the Prisma connection level (for example via connection options) or route sweeper writes through a configured `pg` pool. State the migration and seed exemptions. Add a test that proves a slow DB write is bounded.

### Finding C5: Queue-operation failure handling is undefined
* **Lens:** `egm-design`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §2.4, lines 71, 85 and 91; §13, line 291 (cross-reference)
* **Checklist Reference:** §1 (for every failing step: what happens, who records it; retryable vs immediate failures), §13 rows §1 failing step and retries
* **Discrepancy Description:** Line 85 grants one immediate 200 ms retry per queue operation but does not say which operations receive it (`getJob`, `add`, `moveToFailed`), which errors are retryable, or what happens after the second failure. §13 says queue failures are "retried once (queue) or skipped row (DB)", but "skipped" has no event, reason or next-tick rule in §2.4.
* **Recommendation:** Add a per-operation failure table: operation, retryable error classes, action after final failure, event type, stored reason and caller visibility. State whether a skipped row is reconsidered on the next tick.

### Finding C6: Terminal reason taxonomy has an orphan and an empty-value hole
* **Lens:** `egm-design`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §2.4, lines 75, 77, 81 and 87
* **Checklist Reference:** §1 (every terminal failure state stores a reason), §13 row §1 terminal reason
* **Discrepancy Description:** `STALE_PENDING_NO_JOB` appears in the reason list at line 87 but no matrix row emits it; line 75 re-enqueues that case instead. Line 81 stores `job.failedReason` directly; if BullMQ reports an empty or undefined reason, the row is terminal with no reason, contradicting line 87 and §5 line 171. The list also has no reason for the `PENDING + completed` gap in C1.
* **Recommendation:** Provide one table mapping trigger → exact `error_message` string → event type. Remove `STALE_PENDING_NO_JOB` or define its trigger. Add a fallback reason for empty `failedReason`, and add reasons for every new matrix row.

### Finding C7: Recovery counting depends on best-effort event rows
* **Lens:** `egm-design`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §2.4, lines 85 and 89; §4, line 126
* **Checklist Reference:** §1 (retry counts), §3 (tables, keys and constraints), §13 rows §1 retry counts and §3 tables
* **Discrepancy Description:** The recovery attempt number is `count(SWEEPER_RECOVERY) + 1`, but those events are inserts that can fail; line 89 puts the enqueue before the event write, so a crash after enqueue undercounts recoveries. §4 lists no unique constraint on `(investigation_id, event_type, attempt)`, so the stated dedupe key is application-only. A dedupe key of only those three fields would also collapse multiple `STATE_TRANSITION` rows that share an attempt.
* **Recommendation:** Store the recovery counter on the `investigation` row and update it with the same conditional write as status, or add a unique constraint that includes event identity (`state`, `step_name` or a sequence). Define what happens when the recovery event write fails after a successful enqueue.

### Finding C8: Stalled-job ownership and `moveToFailed` are not executable instructions
* **Lens:** `egm-design`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §2.4, lines 64 and 82; §5, line 179; §6, line 189
* **Checklist Reference:** §5 (library flags and tool behaviour marked verify; no unverified internals), §1 (failures outside normal attempts), §13 row §5 unverified internals
* **Discrepancy Description:** Line 64 says BullMQ stalled-job settings can terminally fail a job; line 189 says stalled jobs are terminated through the sweeper's active-job path. Line 82 asks the implementer to force a terminal failure with `moveToFailed` and marks the mechanism "verify at implementation time", which is a research task rather than a decision. No rule states that the forced failure writes `STALLED_JOB_TIMEOUT` into `job.failedReason` for the next tick, and no fallback is defined if the API cannot move an active job owned by another worker.
* **Recommendation:** State the required outcome first: row reaches `FAILED` with `STALLED_JOB_TIMEOUT` even if the job API cannot be moved. Mark the specific library call as verify with a doc reference and define the fallback. Remove the conflicting ownership statement in line 189.

### Finding C9: Shutdown can kill in-flight work with no local recovery
* **Lens:** `egm-design`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §2.4, line 91; §6, line 192; code `main.ts`, lines 72–97
* **Checklist Reference:** additions to §1 (graceful shutdown order and maximum drain timeout), §13 row §1 shutdown
* **Discrepancy Description:** The order stops the sweeper timer before `worker.close()`. Current shutdown races all closes against a 5000 ms timeout and then calls `process.exit(0)`. A job still active at 5000 ms is killed while its row may be `PROCESSING`; no sweeper runs until the process restarts. Spec does not state whether startup performs an immediate sweep or how another worker learns about the abandoned job.
* **Recommendation:** Require an immediate sweep at worker startup, or keep the sweeper alive until active jobs finish, or stamp an explicit interrupted state on drain timeout. State the restart-to-recovery timing.

### Finding C10: Timing bound omits configured interval and retry costs
* **Lens:** `egm-design`
* **Severity:** 🟢 Nit
* **Affected Scope:** §2.4, lines 69, 85 and 91
* **Checklist Reference:** additions to §1 (calculate maximum total execution time), §5 (numbers labelled target until measured), §13 row §1 total time
* **Discrepancy Description:** The stated bound `300 s + 69 s + 3 s` omits `SWEEPER_INTERVAL_MS` (whose default is never given), the 200 ms queue retry, and repeated recoveries. The fixed 300 ms-scale processing threshold is only "longer than" the default attempt time; a configured higher `AGENT_TIMEOUT_MS` invalidates that premise.
* **Recommendation:** Publish the interval default, include it and the 200 ms retry in the bound, and validate at startup that the processing threshold exceeds the configured maximum attempt time.

### Finding C11: Health, ready and model routes do not exist as specified
* **Lens:** `egm-design`
* **Severity:** 🔴 Blocker
* **Affected Scope:** §5, lines 142–145; §13, line 305 (cross-reference)
* **Checklist Reference:** §2 (health endpoint; per endpoint method, path, responses), §5 (names match implementation), §13 row §2 health
* **Discrepancy Description:** The API controller is `@Controller('health')`, so the live route is `/health`; compose healthchecks and E2E use that path. There is no `/ready` route and no public models controller. `/v1/models/active` belongs to the internal FastAPI service. §10 adds `/metrics` but not ready or models routes. The table presents all three as existing public `/api/v1` endpoints.
* **Recommendation:** Change §5 to `/health` and mark `/ready` and `/api/v1/models/active` N/A with reasons, or add the two missing endpoints in step 3b with full request/response/status contracts and tests.

### Finding C12: State-response claim overstates the examples
* **Lens:** `egm-structural`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §5, lines 141 and 147–171; §13, line 301 (cross-reference)
* **Checklist Reference:** §2 (show the response for every state), §6 (no second source of truth), §13 row §2 per endpoint shapes
* **Discrepancy Description:** Only one status JSON example is shown, for `COMPLETED`. `PENDING`, `PROCESSING` and `FAILED` are described in prose. §13 then claims "all four investigation states shown". The spec also does not state that a `PENDING`/`PROCESSING` replay returns the created shape with `statusUrl`/`createdAt` while `GET` returns the status shape with `startedAt`/`completedAt`.
* **Recommendation:** Show one canonical payload per state or replace the §13 claim with "one status example plus prose rules". State explicitly which shape each endpoint/state returns.

### Finding C13: UTC claim is stricter than validation
* **Lens:** `egm-style`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §5, line 140; §5, line 173
* **Checklist Reference:** §5 (names and descriptions match implementation), §2 (request shape), §13 row §5 names
* **Discrepancy Description:** The request DTO uses `z.string().datetime()`, which accepts ISO 8601 values with offsets. No code normalizes or requires `Z`. The spec calls the field "UTC `pickup_datetime`".
* **Recommendation:** Say "ISO 8601 datetime; offsets accepted and converted downstream" or add UTC-only validation and normalization in the DTO.

### Finding C14: MCP error mapping omits tool errors and fixes ambiguous scope behaviour
* **Lens:** `egm-design`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §2.2, lines 46 and 50; §5, line 179; §9, line 232
* **Checklist Reference:** additions to §4 (distinguish transport/HTTP, JSON-RPC protocol, MCP tool and application errors), §7 (authentication implementation), §13 row §7 auth
* **Discrepancy Description:** Line 179 names transport/HTTP and JSON-RPC/application errors but does not separate MCP `isError` tool results from JSON-RPC protocol errors. Line 50 says malformed scope headers are "rejected or ignored"; the memory MCP returns HTTP 400 with a JSON error body. Missing and duplicate scope headers are not assigned a caller view.
* **Recommendation:** Add a four-category mapping table with retry policy and exact error payloads. Change line 50 to the implemented behaviour and define missing/duplicate header handling.

### Finding C15: Shared test-database guard change breaks existing suites
* **Lens:** `egm-design`
* **Severity:** 🔴 Blocker
* **Affected Scope:** §3, line 115; §6, line 194; §10, step 3a (cross-reference); §13, line 341 (cross-reference)
* **Checklist Reference:** §7 (tests refuse wrong DB; infra tests fail loudly), §13 rows §7 wrong DB and infra tests
* **Discrepancy Description:** `assertSafeTestDatabase` is called by `seed.spec.ts`, `memory-repository.spec.ts`, API E2E, and the mobility, analytics and memory MCP integration suites. The spec changes the guard to require the expected database name plus a marker that exists only in `ridemind_test`, but step 3a moves only `seed.spec.ts` to `TEST_DATABASE_URL`. The other suites still connect to the dev database and will abort before any assertion. This breaks the stated `pnpm -r test` done-when check.
* **Recommendation:** Split the guard into a dev guard and a destructive-test guard, or move every suite using the guard to the marked test database. List all affected suites in step 3a and add a `pnpm -r test` check after the change.

### Finding C16: Test database creation path is unspecified
* **Lens:** `egm-design`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §3, lines 115 and 128
* **Checklist Reference:** §3 (seed/import path; extensions and migration order), §7 (one-command local run), §13 rows §3 seed and §7 one-command
* **Discrepancy Description:** `TEST_DATABASE_URL` points to `ridemind_test`, and `pnpm db:test:prepare` is said to "create that database if needed". A client cannot connect to a nonexistent target database to create it; the script must first connect to a maintenance database. The spec does not name that connection, the target-name validation, or whether the marker is inserted before or after migrations.
* **Recommendation:** State the maintenance connection, how the target name is parsed and checked, and the exact order: create database → migrate → insert marker. Make a non-`ridemind_test` name fail before any destructive step.

### Finding C17: Index migration statements contradict each other
* **Lens:** `egm-structural`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §4, lines 125 and 130; §13, line 314 (cross-reference)
* **Checklist Reference:** §3 (extensions and migration order), §8 (every artifact appears in a step), §13 rows §3 migrations and §8 artifacts
* **Discrepancy Description:** Line 130 says no new migration or migration-ordering change is needed for the two sweeper indexes. §13 says the indexes are created by `CREATE INDEX IF NOT EXISTS` in a new migration after Phase 3, and step 3a's file list contains no migration. A fresh clone following step 3a would not receive the indexes.
* **Recommendation:** Add the named migration file to step 3a and change line 130 to say only that extension and ordering dependencies are unchanged. Show the exact index SQL once.

### Finding C18: `investigation_events` schema description does not match the migration
* **Lens:** `egm-design`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §4, line 126
* **Checklist Reference:** §3 (every table: keys, indexes, constraints), §5 (names match implementation), §13 row §3 tables
* **Discrepancy Description:** The spec calls `investigation_id` "FK-less". Migration `1_memory` defines `investigation_events_investigation_fkey` with `ON DELETE CASCADE`. The index is `(state, created_at DESC)`, not plain `(state, created_at)`. These are data-integrity facts, not cosmetic wording.
* **Recommendation:** Describe the FK and index exactly as built, or state the intended schema change and add a migration for it.

### Finding C19: Prisma type-support claim is too absolute
* **Lens:** `egm-style`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §4, line 130; §13, line 308 (cross-reference)
* **Checklist Reference:** §3 (ORM/library type support and workaround), §5 (capability claims match evidence), §13 row §3 ORM types
* **Discrepancy Description:** The spec says Prisma "cannot express" pgvector or PostGIS types. `schema.prisma` already declares `Unsupported("geography(Point, 4326)")` and `Unsupported("vector(32)")`; what Prisma cannot provide is native scalar operations and raw-SQL-free queries.
* **Recommendation:** CALIBRATE to "no native scalar operations; `Unsupported(...)` columns plus raw SQL for writes and spatial/vector queries".

### Finding C20: Queue options would have two sources of truth
* **Lens:** `egm-structural`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §2.4, lines 75 and 85; code `investigations.service.ts`, lines 45–61
* **Checklist Reference:** §6 (no second source of truth), §8 (one method per task), §13 row §6 second source
* **Discrepancy Description:** The API already owns attempts and exponential backoff in `InvestigationsService`. The sweeper is told to enqueue "with the same attempts/backoff options" but no shared factory or config is named. Two call sites will drift if one is changed.
* **Recommendation:** Name a shared queue-options module or environment-derived factory used by both API and sweeper, and describe it once in §5 or §10.

### Finding C21: "Only Phase 0–4 code hook" contradicts the file list
* **Lens:** `egm-structural`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §1, line 24; §3, line 113; §6, lines 188–190; §11, line 269 (cross-reference)
* **Checklist Reference:** §6 (non-goals respected; scope and consistency), §13 row §6 non-goals
* **Discrepancy Description:** §6 says the processor's final status write is the only Phase 0–4 code change the sweeper requires. Step 3a also changes worker queue options, the database guard and database package entry point, seed test, env and compose files; step 3b changes API middleware, adds a route and adds worker logging. Line 113 says the orchestrator, MCP servers and ML service keep their behaviour, which is narrower than "no Phase 0–4 changes".
* **Recommendation:** Replace the absolute claim with an explicit list of Phase 0–4 files and the reason for each change. Keep "no orchestrator decision-logic change" as the real boundary.

### Finding C22: Commit count contradicts the step list
* **Lens:** `egm-structural`
* **Severity:** 🟢 Nit
* **Affected Scope:** §1, line 26; §10, steps R, 3a, 3b, 3c (cross-reference)
* **Checklist Reference:** §8 (ordered small steps, one commit each), §13 row §8 ordered steps
* **Discrepancy Description:** Line 26 says the implementation is three commits, but §10 defines a review commit plus three implementation commits.
* **Recommendation:** Say "one review/doc commit followed by three implementation commits".

### Finding C23: Evidence-field claim is broader than the stored schema
* **Lens:** `egm-style`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §2.3, line 58
* **Checklist Reference:** §5 (capability claims match implementation), agents (every finding links to evidence), §13 row §5 names
* **Discrepancy Description:** `EvidenceItemSchema` carries `sourceServer`, `querySummary`, `extractedMetrics` and `timestamp`. Free-text `summary` values and the hypothesis claim are not individually linked to those items. The sentence says every numerical claim in a finding carries the four fields inside the JSONB document.
* **Recommendation:** CALIBRATE to "each evidence item carries ...; each finding links to at least one evidence item", and rely on the eval grounding check to cover prose numbers.

### Finding C24: Evaluation scoring rules are mutually inconsistent
* **Lens:** `egm-design`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §2.1, line 39; §7, lines 202–215
* **Checklist Reference:** §5 (numbers labelled target until measured; names match implementation), agents (small eval set before model changes), §13 rows §5 numbers and agents eval
* **Discrepancy Description:** Decision (d) says latency is reported, not a pass/fail gate; line 213 makes a configurable ceiling a test pass condition and refers to a documented 95th-percentile target that does not appear in the spec. `toolSelection` is "expected set equality", but case 2 allows two different sets and case 8 describes an attempt rather than a set. `numericalGrounding` says all asserted numbers must appear in tool output without defining number extraction, rounding or unit conversion. Case 8 requires a job to fail terminally, while `run-eval.ts` is described as a direct runner with no queue or worker in the file list.
* **Recommendation:** Publish one scoring table per case with allowed tool sets, a concrete number-matching rule, latency as report-only or gated (not both), and the level at which case 8 is simulated. Remove the undefined percentile target or give its value and measurement source.

### Finding C25: `pnpm eval` is promised without an implementation step
* **Lens:** `egm-structural`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §7, lines 200 and 215; §10, step 3b (cross-reference); §13, line 338 (cross-reference)
* **Checklist Reference:** §8 (every artifact appears in some step; done-when is runnable), §13 row §8 artifacts
* **Discrepancy Description:** Root `package.json` has `build`, `test`, `test:e2e`, `generate:contracts`, `db:migrate`, `db:seed` and demo scripts, but no `eval`. Step 3b lists new eval files and `.env.example` changes, not a root script change. The done-when check and §13 both claim `pnpm eval` works.
* **Recommendation:** Add the root `eval` script to step 3b with its exact command and environment assumptions.

### Finding C26: Observability ownership and fields are incomplete
* **Lens:** `egm-design`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §2.1, line 40; §8, lines 221–226
* **Checklist Reference:** §4 (one source of truth; version fields), §5 (claims match implementation), agents (token and cost budget), §13 rows §4 source, §5 claims and agents budgets
* **Discrepancy Description:** The new package is described as used by API and worker, but the metric list includes MCP tool and ML inference metrics produced in separate processes that do not import this TypeScript package. Line 224 says token/cost fields are recorded by the orchestrator, yet the logger field list at line 223 has neither field and the metric list has no token or cost metric. `rm_model_load_failures_total` has no named producer.
* **Recommendation:** Name the producer and collection path for every metric. Add token fields to the logger or drop the token/cost sentence. State whether ML exports its own metrics or the metric is removed.

### Finding C27: Walkthrough omits Phase 5 failure-recovery evidence
* **Lens:** `egm-design`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §9, line 234
* **Checklist Reference:** §7 (test plan per requirement; one-command local run), §8 (done-when), §13 rows §7 test plan and one-command
* **Discrepancy Description:** The evidence checklist covers model output, findings, events, one metric line and one eval summary. It has no step that creates a stale `PENDING`/`PROCESSING` row and shows `SWEEPER_RECOVERY`, `SWEEPER_STALL_DETECTED` or a terminal reason. It also has no test-database guard evidence. The same line relies on `docker compose --profile demo up -d --build`, which `handoffs/handoff.md` §4.1 records as failing twice on npm registry latency.
* **Recommendation:** Add a deliberate stale-row injection with expected event and status evidence, plus a guard-failure check. State the build prerequisite or a host-run fallback for slow registries.

### Finding C28: Episodic-memory repeat lookup is promised without a retrieval contract
* **Lens:** `egm-style`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §9, line 234
* **Checklist Reference:** §5 (numbers and capability claims labelled or measured), §7 (test plan), §13 rows §5 numbers and §7 test plan
* **Discrepancy Description:** The walkthrough promises that a repeat request shows the first investigation as episodic memory. Phase 3 uses deterministic 32-dimension feature-hash embeddings, not trained semantic retrieval. No query text, scope, similarity threshold or expected record fields are given, so repeating a request does not guarantee recall.
* **Recommendation:** Define the exact repeat query, trusted scope, expected memory fields and threshold; add a test or measured walkthrough result before listing recall as expected evidence.

### Finding C29: Walkthrough prerequisites omit the required env export
* **Lens:** `egm-structural`
* **Severity:** 🟢 Nit
* **Affected Scope:** §9, line 234
* **Checklist Reference:** §7 (fresh clone quickstart; credentials defined once), §13 row §7 fresh clone
* **Discrepancy Description:** The prerequisite list runs `pnpm db:migrate` and `pnpm db:seed` after copying `.env.example`, but does not export the repo-root env. `handoffs/handoff.md` §6 records that Prisma CLI invoked through `pnpm --filter` does not find the repo-root `.env`.
* **Recommendation:** Put `set -a; . ./.env; set +a` before the two package scripts in the walkthrough prerequisites.
