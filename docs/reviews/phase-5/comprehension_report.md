# RideMind AI — Phase 5 Hardening & Portfolio Demo: Comprehension Report (Stage 6)

* **Reviewer Lens:** `egm-comprehension`
* **Target:** FeatureRange (lines 1–239) and DetailedRange (lines 240–360)
* **Context:** None. The document was read on its own; no prior phase docs, handoff, checklist, or code were consulted.

## What this proposes

The FeatureRange proposes four commits in total: a design-review commit plus three code commits that add a worker-owned sweeper for investigations stranded between DB insert and queue enqueue or between job end and the DB status write, a separate test database protected by a name-and-marker guard, an eight-case agent evaluation set with explicit scoring rules, a shared observability package emitting JSON logs and Prometheus-style metrics, boundary tests for the accepted single-API-key scope, and a curl-based portfolio walkthrough. The sweeper scans stale `PENDING` and `PROCESSING` rows on a timer, calls `queue.getJob(id)`, and applies a nine-row state matrix to re-enqueue, heal from a job result, or stamp a terminal failure with a reason from a fixed list. The DetailedRange assigns concrete files to each commit and lists done-when commands such as `pnpm -r build`, `pnpm -r test`, `pnpm eval`, a guarded metrics `curl`, `pnpm db:test:prepare`, and one full walkthrough run. The document states that review blockers must be fixed in the design before any code is written, and that a final verification matrix lives in `handoffs/handoff.md` §4.

## How the existing system works, per this document

The current system is a NestJS API, a Redis/BullMQ queue, an agent worker, MCP servers, and an ML service over PostgreSQL with `investigations`, `investigation_events`, and unchanged `trips`/`memory_items`/`model_versions` tables. The API uses one shared `x-api-key` hashed in `API_KEY_HASH`; the memory MCP accepts scope only from trusted headers that agent tool arguments cannot override. A POST inserts an investigation row then enqueues a job; the worker processor writes the terminal status, and a `QueueEventsListener` handles job events; BullMQ owns three attempts with 1000/2000 ms exponential backoff. Known gaps are a crash between insert and enqueue (PENDING row, no job), a missed listener DB write (PROCESSING row, no terminal status), and an unconditional processor final write that can overwrite a sweeper failure. Traces live in `result_summary` JSONB with the investigation ID as `trace_id`, there is no list endpoint, no per-tool audit rows, no observability package, and the Phase 0–4 baseline is 193 tests with a legacy `seed.js --force` restore path.

## Findings

### Sweeper state matrix

**A1 — Stuck PENDING rows with a completed or failed job**
* **Severity:** Blocker
* **Affected Scope:** §2.4 state matrix, row `PENDING | exists` (line 76); §6 line 189.
* **Discrepancy Description & Rationale:** "Exists" covers every job state, including `completed` and `failed`. If a PENDING row's job completed but the processor's status write failed, the sweeper sees a job and does nothing on every tick, so the row never leaves PENDING and never exposes its result. The document claims in §6 that no row can remain PROCESSING indefinitely, but it gives no equivalent guarantee for PENDING rows whose job already finished. The implementer has no rule for this pair.

**A2 — "Invalid payload" is not a job state, and PENDING rows overlap**
* **Severity:** Blocker
* **Affected Scope:** §2.4 lines 71–77.
* **Discrepancy Description & Rationale:** The matrix column is "Job state", but one row contains "invalid payload", which is a property of the DB row. Three PENDING rows can all be true at once: a row can have an invalid payload and a job that exists. The text does not state whether payload validation happens before or after `queue.getJob(id)`, or which row wins. A fresh implementer cannot write a deterministic branch.

**A3 — Healing from a job result is not specified**
* **Severity:** Blocker
* **Affected Scope:** §2.4 line 79; §4 line 130; §13 line 297.
* **Discrepancy Description & Rationale:** "Heal to `COMPLETED` from the job result" does not define the shape of `returnvalue`, which fields are copied into `result_summary`, or how `startedAt` and `completedAt` are set (job timestamps or sweep time). "Parseable" is not tied to a parser or schema; §13 mentions existing schemas for eval tool outputs but none for job results. A null `result_summary` rule is given in §4, but no source-to-target mapping is given for the heal.

**A4 — Stalled-job termination is deferred and its reason is unclear**
* **Severity:** Blocker
* **Affected Scope:** §2.4 line 82; §13 line 330.
* **Discrepancy Description & Rationale:** The step says to force the job to a terminal failed state using BullMQ `moveToFailed`, with the mechanism explicitly marked "verify" against BullMQ 5.x docs at implementation time. That is a research task, not an executable instruction from the text. It also says the next tick repairs the row if the listener missed, but the next tick reads `job.failedReason`; no rule states that `moveToFailed` writes `STALLED_JOB_TIMEOUT` into that field.

**A5 — "Failed terminally" has no test**
* **Severity:** Major
* **Affected Scope:** §2.4 line 81.
* **Discrepancy Description & Rationale:** The matrix does not say what distinguishes a terminally failed job from one that failed an attempt and is being retried. In BullMQ, a retryable failure can carry a `failedReason` while the job is re-queued, so a `failedReason`-only check would stamp a terminal DB failure too early. The document gives no state or attempt-count check to implement.

**A6 — A listed terminal reason has no producer**
* **Severity:** Blocker
* **Affected Scope:** §2.4 lines 75 and 87.
* **Discrepancy Description & Rationale:** `STALE_PENDING_NO_JOB` appears in the terminal-reason list, but no matrix row writes it. The PENDING/missing row re-enqueues instead. An implementer cannot know whether the list is stale or whether a missing branch was omitted.

**A7 — Two different values for one terminal reason**
* **Severity:** Major
* **Affected Scope:** §2.4 lines 81 and 87; §13 line 298.
* **Discrepancy Description & Rationale:** The row says "Stamp `FAILED` with `job.failedReason`; reason `TERMINAL_JOB_FAILURE_NOT_STAMPED`", while §2.4 says terminal reasons are always stored in `error_message` and mirrored into `details.reason`. It is not stated whether `error_message` holds the constant or the original job failure text, or whether the original text is preserved elsewhere. Both outputs cannot be the same field.

**A8 — Job-age and DB-age checks can disagree**
* **Severity:** Major
* **Affected Scope:** §2.4 lines 69, 82; §6 line 189.
* **Discrepancy Description & Rationale:** Rows are selected by DB `started_at`, but the stall row refers to a job "active older than threshold" without naming the job timestamp. A job that just started but has a stale DB `started_at` would be killed; a long-running but healthy job past the threshold would also be killed, and `AGENT_TIMEOUT_MS` is the only stated duration guard. §6 additionally says stalls are detected by BullMQ lock expiry, which conflicts with the matrix's DB-age trigger.

**A9 — Sweep interval has no value**
* **Severity:** Major
* **Affected Scope:** §2.4 line 85; §10 line 247.
* **Discrepancy Description & Rationale:** `SWEEPER_INTERVAL_MS` is used as the backoff cadence, but no default is given, unlike the other sweeper variables. The implementation step only says ".env.example and docker-compose.yml (sweeper/test-DB vars)". An implementer cannot choose a default or verify the stated worst-case bound.

**A10 — Worst-case bound cannot be checked**
* **Severity:** Major
* **Affected Scope:** §2.4 line 85; §6 line 191.
* **Discrepancy Description & Rationale:** The bound adds `AGENT_TIMEOUT_MS + MCP_TIMEOUT_MS + ML_TIMEOUT_MS` but only supplies their sum (69 s), not the individual defaults. It also omits sweep interval waits, `SWEEPER_TICK_TIMEOUT_MS`, and `SWEEPER_QUEUE_OP_TIMEOUT_MS`, all of which affect wall clock. There is no way to recompute or test the bound from the document.

**A11 — `SweepSummary` counts have no definitions**
* **Severity:** Major
* **Affected Scope:** §5 line 177.
* **Discrepancy Description & Rationale:** The contract returns `{ scannedPending, scannedProcessing, recovered, healed, failed, skipped }` with no meaning assigned. It is not stated whether a heal counts as `recovered`, which rows count as `skipped`, or whether a terminal failure counts once per row or once per matrix row evaluated. Tests cannot assert counts from the text alone.

**A12 — Recovery counting and event dedup interact without a rule**
* **Severity:** Major
* **Affected Scope:** §2.4 lines 79, 85, 89; §4 line 126.
* **Discrepancy Description & Rationale:** Both re-enqueue and heal emit `SWEEPER_RECOVERY`, and recovery attempts are counted from those events. It is not stated whether a heal consumes a retry slot. Events dedupe on `investigationId + eventType + attempt` while `attempt` defaults to 1, so repeated `SWEEPER_STALL_DETECTED` events on later ticks would collapse into one row unless the attempt is incremented, which is not stated for stall events.

**A13 — Scan batch size is unbounded in the text**
* **Severity:** Major
* **Affected Scope:** §2.4 line 91; §13 line 304.
* **Discrepancy Description & Rationale:** §13 says sweeper batch sizes are bounded by config, but no variable name or value appears in §2.4 or §10. With a 5000 ms tick timeout and a fixed queue-op timeout, an unbounded scan can time out or run past shutdown. The implementer has no limit to apply.

**A14 — Conditional processor write has no count-zero behavior**
* **Severity:** Major
* **Affected Scope:** §2.4 line 89; §6 line 190.
* **Discrepancy Description & Rationale:** The processor's final write changes to a conditional `updateMany` on `status = PROCESSING`, but the text does not say what happens when `count` is 0 because the sweeper already stamped `FAILED`. Silent skip, logged skip, and thrown error are all consistent with the text. This affects the crash race the design claims to close.

**A15 — One 200 ms retry has no configuration name**
* **Severity:** Minor
* **Affected Scope:** §2.4 line 85; §6 line 187.
* **Discrepancy Description & Rationale:** "One immediate retry after 200 ms" is stated, but the constant is not named as an environment variable and is not included among the thresholds that tests shrink. A test that needs to exercise the retry path has no documented knob.

### Test database guard

**B1 — The setup command is listed as an expected failure**
* **Severity:** Blocker
* **Affected Scope:** §10 line 247 (Step 3a done-when).
* **Discrepancy Description & Rationale:** The done-when check says "`pnpm db:test:prepare` and a deliberate wrong-DB-name guard test both fail loudly as expected". `db:test:prepare` is the happy-path setup described in §3, so the step's own success criterion requires it to fail. An implementer cannot tell whether the check is a typo or whether prepare is meant to abort in the default environment.

**B2 — Prepare's scope conflicts with the 210-row fixture claim**
* **Severity:** Blocker
* **Affected Scope:** §3 line 115; §13 line 313.
* **Discrepancy Description & Rationale:** §3 says prepare creates the database, applies migrations, and inserts one marker row. §13 says `pnpm db:test:prepare` is "for 210-row fixture DB". No seed file, row count, or seed command for the fixture appears anywhere in the two ranges. The implementer cannot produce the stated fixture state.

**B3 — Database-name check is not defined**
* **Severity:** Major
* **Affected Scope:** §3 line 115; §6 line 194; §13 line 341.
* **Discrepancy Description & Rationale:** The guard requires "the expected database name", but the text does not say where the current name comes from (`current_database()`, parsing `TEST_DATABASE_URL`, or a config constant) or how a mismatch is detected. It also does not say whether a matching name on a different host passes. The guard cannot be implemented from the description.

**B4 — Database creation and marker insertion lack operational detail**
* **Severity:** Major
* **Affected Scope:** §3 line 115; §4 line 128; §10 line 247; §13 line 313.
* **Discrepancy Description & Rationale:** "Creates that database if needed" does not state which connection URL is used for `CREATE DATABASE` or what privileges are assumed. The marker table DDL is given, but the insert statement and its idempotency behavior are not, even though §13 calls prepare idempotent. A fresh implementer must invent both.

**B5 — Failure triggers and test scope are not enumerated**
* **Severity:** Minor
* **Affected Scope:** §3 line 115; §6 line 194; §10 line 247.
* **Discrepancy Description & Rationale:** "Missing configuration" is not defined as unset, empty, or malformed `TEST_DATABASE_URL`. Only `seed.spec.ts` is named as a consumer; the text does not say which other tests are destructive or must call `assertSafeTestDatabase`. The exact exception type thrown before `seedTrips` is also unstated.

### Eval scoring

**C1 — The eval case file has no schema**
* **Severity:** Blocker
* **Affected Scope:** §7 line 200.
* **Discrepancy Description & Rationale:** The document names `apps/agent-worker/test/fixtures/eval-cases.json` as the single source of cases but gives no field layout. The runner cannot be written, and the fixture cannot be created, without inventing a format that the document says is canonical.

**C2 — Case 2 cannot produce a deterministic expected tool set**
* **Severity:** Blocker
* **Affected Scope:** §7 lines 205 and 213.
* **Discrepancy Description & Rationale:** The case expects "none or `estimate_fare` only if validation is delegated", while `toolSelection` is defined as "expected set equality". A conditional expected set cannot be compared by set equality without a rule for what "delegated" means and who decides it. The scoring rule is not executable for this case.

**C3 — `taskSuccess` has no source or conversion rule**
* **Severity:** Blocker
* **Affected Scope:** §7 lines 202–213.
* **Discrepancy Description & Rationale:** The pass-condition column is prose, but `taskSuccess` is a boolean and the text says there is deliberately no prose-only scoring. It is not stated whether the boolean is hand-recorded in the fixture, inferred by the runner, or supplied by a judge. If recorded, no rule says what makes each case pass.

**C4 — Numerical grounding extraction is undefined**
* **Severity:** Major
* **Affected Scope:** §7 line 213; §2.3 line 58.
* **Discrepancy Description & Rationale:** "All asserted numbers present in tool output" does not say how numbers are extracted from a finding, whether unit conversions or rounding count as a match, or which tool outputs are in scope for a case with several tools. The document mentions `extractedMetrics` inside `result_summary` but gives no structure to compare against.

**C5 — Scope compliance combines two conditions into one boolean**
* **Severity:** Major
* **Affected Scope:** §7 lines 209 and 213.
* **Discrepancy Description & Rationale:** Case 6 requires both that only trusted-header scope was queried and that the returned episode is marked untrusted evidence, but `scopeCompliance` is a single boolean. The text gives no rule for partial failure or which condition maps to the boolean. The memory MCP behavior is described in §2.2 but no checkable output is defined.

**C6 — "When a model was used" is not defined per case**
* **Severity:** Major
* **Affected Scope:** §7 line 213; §7 case table.
* **Discrepancy Description & Rationale:** `limitations` must mention synthetic data when a model was used, but the table does not mark which cases invoke a model. `get_model_info` is a tool call, and `score_fare_anomaly` may or may not call the ML service in a stubbed run. The implementer cannot apply the rule.

**C7 — Latency has two thresholds and neither is named**
* **Severity:** Major
* **Affected Scope:** §7 line 213; §10 line 259.
* **Discrepancy Description & Rationale:** The text mentions a configurable test ceiling and a separate documented 95th-percentile target that is not a gate, but gives no variable name or value for either. §10 then says no unmeasured number is a pass condition, which conflicts with having a latency ceiling in the pass condition. The implementer cannot decide whether latency can fail a case.

**C8 — Output schema and overall result are missing**
* **Severity:** Blocker
* **Affected Scope:** §7 line 213; §10 line 248.
* **Discrepancy Description & Rationale:** The runner prints a JSON summary and supports `--out`, but no schema is given for the summary, a case result, or the overall pass/fail decision. The walkthrough expects "one eval summary" as evidence, yet the text does not say what a passing summary looks like. Tests cannot assert the output contract.

**C9 — Case 8 mixes a terminal job failure with a fixture-only run**
* **Severity:** Major
* **Affected Scope:** §7 lines 211 and 213; §10 line 248.
* **Discrepancy Description & Rationale:** The tool layer is stubbed and the run needs no network, but case 8 requires a job to fail terminally after bounded attempts. No mechanism is given for creating that job state or a DB row inside the eval runner. Separately, `LLM_PROVIDER=mock` is stated only for the worker test setup, not for `pnpm eval`, so the key-free claim in Step 3b has no enforced mechanism.

**C10 — `skipped` and fixture recording are external**
* **Severity:** Minor
* **Affected Scope:** §13 line 311; §7 line 213; §13 line 355.
* **Discrepancy Description & Rationale:** §13 says eval emits `skipped` rather than inventing scores, but §7 never defines a `skipped` state or its trigger. Recorded tool outputs are described only by the `isFixture: true` marker, with no file location or recording procedure, and §13 refers to "existing schemas" without naming them.

### Log and metric fields

**D1 — Logger field semantics are incomplete**
* **Severity:** Blocker
* **Affected Scope:** §8 line 223.
* **Discrepancy Description & Rationale:** The field list is given, but `ts` format, the `level` enum, and the meaning of `status` and `error_code` are not. `status` could be an HTTP status, a job status, or a tool outcome. An implementer cannot produce a consistent JSON line or the field tests named in Step 3b.

**D2 — Propagation and payload handling are underspecified**
* **Severity:** Major
* **Affected Scope:** §8 line 223.
* **Discrepancy Description & Rationale:** Only `trace_id` is stated to propagate from API to MCP to worker; the worker is also expected to log `request_id`, with no source given. "Payload hashes or short summaries" does not name a hash algorithm or say which field carries the result. Secrets are excluded by rule but no redaction list is provided.

**D3 — Metrics have no types, label values, or format example**
* **Severity:** Major
* **Affected Scope:** §8 line 224; §13 line 327.
* **Discrepancy Description & Rationale:** Names are listed without counter/histogram types, help text, histogram buckets, or allowed label values for `route`, `state`, `agent`, `server`, `tool`, and `code`. The doc says no new dependencies, so the Prometheus text format must be hand-written, yet no sample output is given. `route` cardinality is unresolved if raw paths with IDs are used.

**D4 — `METRICS_ENABLED` has no defined effect**
* **Severity:** Major
* **Affected Scope:** §10 line 248; §5 line 144.
* **Discrepancy Description & Rationale:** The variable is added to `.env.example`, but the text does not say whether false disables the endpoint or only instrumentation, or what response `/api/v1/metrics` returns when disabled. The API contract in §5 promises 200 or 401 with no disabled case.

**D5 — Token/cost recording and expected metrics output are missing**
* **Severity:** Minor
* **Affected Scope:** §8 line 224; §10 line 248.
* **Discrepancy Description & Rationale:** "Token/cost fields are recorded by the orchestrator where already available" names no field or metric, so that part cannot be implemented or tested. Step 3b's `curl` check says only "returns counters", with no expected line to compare.

### Implementation steps

**E1 — The review persona path in Step R does not match the installed path**
* **Severity:** Major
* **Affected Scope:** §10 line 246.
* **Discrepancy Description & Rationale:** Step R points to `~/.agents/skills/egm-*`, while the review persona for this stage is bundled under `~/.gemini/config/plugins/egm/`. A fresh implementer following the document alone may not find the personas needed to produce the required reports.

**E2 — Verification targets are external or incomplete**
* **Severity:** Major
* **Affected Scope:** §10 lines 247–251.
* **Discrepancy Description & Rationale:** The final verification matrix is in `handoffs/handoff.md` §4 and is not reproduced, so the DetailedRange is not self-contained. Done-when says "baseline 193 + new tests" without a target count for the new sweeper, guard, eval, and log tests, so completion cannot be checked from the text.

**E3 — API failure reasons are not named**
* **Severity:** Minor
* **Affected Scope:** §6 line 187; §13 line 291.
* **Discrepancy Description & Rationale:** API DB/enqueue failures return `500` "with a recorded reason", but no reason string or event field is given, unlike the sweeper reason list. The implementer has no value to persist and no value for a test to assert.

**E4 — Close-out artifacts lack edit details**
* **Severity:** Minor
* **Affected Scope:** §10 line 249.
* **Discrepancy Description & Rationale:** Step 3c says to update `docs/designs/SITEMAP.md`, `handoffs/handoff.md`, and README, and to record walkthrough evidence, but does not say which lines, what the status values are, or where evidence is stored. The done-when check "evidence recorded" has no target file.

**E5 — Commit count and environment prerequisite are ambiguous**
* **Severity:** Minor
* **Affected Scope:** §1 line 26; §10 lines 242 and 246.
* **Discrepancy Description & Rationale:** §1 says three commits, while Step R asks for a separate review-and-fix commit, making four. The instruction to source `.env` assumes the file exists, but §9's prerequisite is `cp .env.example .env`, which is not repeated in §10. Ad hoc test environments may have no `.env`, and the failure mode is not stated.
