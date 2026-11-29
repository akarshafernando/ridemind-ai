# RideMind AI — Phase 5 Hardening & Portfolio Demo: Intermediate Zoom Out Report (Stage 8)

* **Reviewer Lens:** `egm-zoom-out`
* **Target:** `docs/designs/phase-5-hardening.md` (full document, 360 lines), re-read after the Stage 5 zoom-out, Stage 6 comprehension and Stage 7 critic reports. Cross-checks: `docs/standards/spec-checklist.md`, `docs/context/blueprint.md`, `handoffs/handoff.md`, `docs/designs/phase-4-fare-ml.md`, and the current TypeScript source tree.

## High-Level Assessment

The phase boundary is still in the right place at 10,000 feet. Phase 5 adds recovery, test isolation, evaluation, observability and a walkthrough; it does not rewrite the orchestrator, specialists, MCP servers or ML service. No new business tables are proposed, and the two explicit deviations — shared API key and JSONB trace instead of blueprint §15 audit tables — are stated rather than hidden.

The new findings do not add feature creep. They expose hidden scope and broken commitments inside the existing scope. Three high-level claims no longer hold after Stage 6 and Stage 7:

1. The sweeper is said to close the crash gaps, but its state matrix leaves reachable rows unresolved and its recovery bound cannot be recomputed. The root problem is only partly covered.
2. The API contract in §5 presents routes and states that do not exist as described. Adding them would be new Phase 5 scope; documenting them as current is inaccurate.
3. The claim that the processor's conditional write is the only Phase 0–4 code hook is false. The step file list and the critic findings show more existing writers and configuration sites must change.

Decisions (c), (d) and (e) need rework at the decision level, not just at implementation level. Decision (c) says queue config is complementary, yet stall recovery still depends on a BullMQ call marked "verify" and a second terminal writer. Decision (d) says latency is report-only, while §7 makes a configurable ceiling a pass condition. Decision (e) says one shared observability package produces API, worker, MCP and ML signals, but only API and worker import it.

Code search supports the "no reinvention" claim for new components: no existing sweeper, metrics renderer, eval runner, second database or test marker was found. Reuse gaps remain. `QueueEventsListener` already stamps terminal failures; `withTimeout` already exists in `investigation.orchestrator.ts`; `assertSafeTestDatabase` and `createPgPool` already provide the guard and pool seam; queue options already live in `InvestigationsService`; Nest `Logger` and existing `console` call sites are available. The design extends the database guard pattern only. Where it duplicates a writer, a timeout, or queue options, it creates a second source of truth for the same fact.

The detail level is mostly forced by `spec-checklist.md`, but §2.4 and §13 spend more space on sweeper micro-rules than on the walkthrough that defines the blueprint §20 Phase 6 exit criterion. The Stage 5 blockers were not fixed: this document is unchanged and the report set now contains two more layers of unresolved findings.

## Zoom-Out Tensions: Contradictions and Resolutions

### I1 — Sweeper's root-problem guarantee is incomplete

* **Severity:** 🔴 Blocker
* **Affected section:** §1 in-scope claim; §2.4 state matrix (lines 71–87); §6 line 189; §13 §1 crash-recovery rows.
* **Contradiction / risk:** The phase claims to close the crash gaps, and §6 says no row can remain `PROCESSING` indefinitely. The matrix has no action for `PENDING` with a completed or failed job, no action for a failed queue lookup, and no reconciliation for a row the sweeper marked `FAILED` while the job later completed. `STALE_PENDING_NO_JOB` is listed as a terminal reason with no producer. A fresh reader cannot implement "no stuck row" from this text. Prior findings A1, A6 and critic C1 change the high-level story: the stated root problem is not fully solved.
* **Resolution:** Write one complete table of database status × observed job state × action × reason, covering all four investigation states and queue lookup failure. Define whether `FAILED + completed` is healed or left terminal, and add startup reconciliation if shutdown can abandon active jobs. Either enforce the guarantee with those rows or remove the guarantee from §1, §6 and §13.

### I2 — Worker-owned sweeper still delegates its critical outcome to unverified queue behaviour

* **Severity:** 🔴 Blocker
* **Affected section:** §2.1(c); §2.4 lines 81–85; §5 line 179; §11 line 269; `queue-events.listener.ts`.
* **Contradiction / risk:** Decision (c) says BullMQ stalled-job settings are complementary, not authoritative. The stall path then asks the implementer to call `moveToFailed`, marked "verify", and assumes the next tick can read `STALLED_JOB_TIMEOUT` from `job.failedReason`. No fallback exists if the API cannot move an active job. `QueueEventsListener` already owns terminal stamping, so the design creates two writers with different reason conventions while §11 says only the processor changes. Prior findings A3, A4 and critic C8 change the high-level story: ownership of terminal state is unresolved.
* **Resolution:** State the required outcome first: the row reaches `FAILED` with a defined reason even if the job API cannot be moved. Mark the exact library call as verify with a doc reference and define the fallback. Extract one terminal-stamping helper from `QueueEventsListener` and call it from both the listener and the sweeper. Update §11 to list that refactor as an allowed Phase 0–4 change.

### I3 — Public API surface does not match the code or the build step

* **Severity:** 🔴 Blocker
* **Affected section:** §5 lines 140–171; §10 step 3b; §13 §2 health row. Code: `apps/api/src/health/health.controller.ts`.
* **Contradiction / risk:** The table presents `/api/v1/health`, `/api/v1/ready` and `/api/v1/models/active` as existing public routes. The live controller is `@Controller('health')`, so the route is `/health`; no `/ready` route exists, and `/v1/models/active` belongs to the internal FastAPI service. §13 also claims all four investigation states are shown, but only one `COMPLETED` status payload is given. Prior critic C11, with C12 and C13, changes the high-level story: the public contract in §5 is not the current contract, and adding the missing routes would expand Phase 5 scope.
* **Resolution:** Replace the table with the real route map: `/health` unchanged, `/ready` and public models route marked N/A with reasons, and `/metrics` added in 3b. If the missing routes are required, add explicit request/response/status contracts and tests to 3b. Correct the §13 claim to "one status example plus prose rules" and change "UTC `pickup_datetime`" to the validated ISO 8601 behaviour.

### I4 — Test-database isolation describes two incompatible ownership models

* **Severity:** 🔴 Blocker
* **Affected section:** §3 test database flow; §4 marker table; §10 step 3a; §13 §3 and §7 guard rows. Code: `packages/database/src/index.ts:49`, `packages/database/test/seed.spec.ts`, `packages/database/test/memory-repository.spec.ts`, `apps/api/test/investigations.e2e-spec.ts`, MCP integration suites.
* **Contradiction / risk:** The design changes `assertSafeTestDatabase` to require `ridemind_test` plus a marker, but only `seed.spec.ts` is moved to `TEST_DATABASE_URL`. The memory repository, API E2E and MCP integration suites use the same guard on `ridemind` and will abort. `pnpm db:test:prepare` is both the happy-path setup in §3 and an expected failure in the 3a done-when. §13 says prepare produces a 210-row fixture, while §3 says it inserts only a marker; the E2E happy path still needs a seeded 2015-01-20 row and five trips within 500 m. Prior findings B1, B2, B3 and critic C15, C16 change the high-level story: the §3 architecture flow cannot be implemented as written and the `pnpm -r test` done-when is false.
* **Resolution:** Choose one model explicitly. Preferred: split the destructive-write guard from the read-only integration guard, parameterize expected database name and marker, keep read-only suites on the dev database, and point destructive seed tests at `ridemind_test`. State the fixture contents, creation order (maintenance connection → create database → migrate → marker → fixture), and the owner of each database in §10. Fix the prepare done-when to expect success and keep a separate deliberate wrong-name failure check.

### I5 — Enqueue-failure contract traps the caller and breaks the terminal-reason rule

* **Severity:** 🔴 Blocker
* **Affected section:** §5 lines 140 and 173; §6 line 187; §2.4 line 87. Code: `investigations.service.ts:144–162`.
* **Contradiction / risk:** Current code stamps the row `FAILED`, returns `500` with no investigation ID, and §5 then rejects same-key replay of any `FAILED` row with `422`. The caller cannot poll the stored reason or retry with the same key. That path also writes no terminal event, so "every terminal row has a reason in `error_message` and an event" is not true. Prior critic C3 changes the high-level story: this is an API contract decision, not a detail.
* **Resolution:** Pick one caller contract and write it once: return `202` with the ID and let `GET` expose the reason; or leave the row `PENDING` for the sweeper and return a retryable status; or allow same-key replay when `FAILED` came from enqueue. Add the terminal event for whichever path is chosen and update §13 §1 caller-view and idempotency rows.

### I6 — The Phase 0–4 boundary claim is narrower than the actual file list

* **Severity:** 🟡 Major
* **Affected section:** §1 line 24; §3 line 113; §6 lines 188–190; §11 line 269; §10 steps 3a and 3b; §13 §6 non-goals.
* **Contradiction / risk:** §11 says the processor's conditional final write is the only Phase 0–4 code hook. Step 3a also changes worker queue options, the database package entry point and guard, seed test, env and compose files; step 3b changes API middleware, adds a route and instruments the worker. Critic C2 adds conditional writes in the processor's `PROCESSING` transition, the terminal listener and the API enqueue path. Prior critic C2 and C21 change the high-level story: the stated boundary is wrong even though no orchestrator decision logic changes.
* **Resolution:** Replace the absolute sentence with an explicit list of existing files that change and one reason per file. Keep the real boundary: no orchestrator, specialist, MCP or ML decision-logic rewrite. Update §1 and §6 to use the same list.

### I7 — Bounded recovery and "timeout on every DB query" are published without a computable basis

* **Severity:** 🔴 Blocker
* **Affected section:** §2.4 lines 68–91; §6 line 191; §13 §1 timeout and total-time rows.
* **Contradiction / risk:** `SWEEPER_INTERVAL_MS` has no default, scan batch size has no name or value, the 200 ms queue retry is unnamed, and the individual timeout defaults behind the "69 s" sum are not published. The stated worst-case bound omits sweep interval waits, tick and queue-operation timeouts, and repeated recoveries. `DB_STATEMENT_TIMEOUT_MS` is applied by `createPgPool()` only; Prisma writes in the sweeper, processor, listener and API do not inherit it. `Promise.race` does not cancel the underlying Prisma query. Queue-operation failure handling has no table, reason or next-tick rule. Prior findings A9, A10, A13, A15 and critic C4, C5, C10 change the high-level story: "bounded and timed" is a claim without a number or a single timeout owner.
* **Resolution:** Publish every sweeper default and the batch-size knob. Set the statement timeout at the Prisma connection level or route sweeper writes through a configured `pg` pool; state migration and seed exemptions. Add a per-operation failure table with retryable classes, final action, event, reason and caller visibility. Recompute the worst-case bound from published values and add a startup check that the processing threshold exceeds the configured maximum attempt time.

### I8 — Observability is described as end-to-end but is implemented in two processes

* **Severity:** 🟡 Major
* **Affected section:** §2.1(e); §3 architecture diagram; §8 lines 221–226; §13 §7 and agents rows.
* **Contradiction / risk:** The architecture diagram connects `Obs` only to API and worker. §8 then lists MCP tool and ML inference metrics, and says `trace_id` propagates API → MCP → worker. MCP servers and the ML service keep their existing console logging and do not import `packages/observability`. `request_id` is generated at API ingress with no forwarding path into the job, although the worker is asked to log it. Token/cost fields are said to be recorded by the orchestrator but appear in neither the logger field list nor the metric list. `rm_model_load_failures_total` has no named producer, and `METRICS_ENABLED` has no defined effect on `/metrics`. Prior findings D1–D5 and critic C26 change the high-level story: decision (e) and the §3 diagram disagree. The nine metric names also exceed the walkthrough's needs for a demo with no measured consumer.
* **Resolution:** Narrow the claim to API and worker logs and mark blueprint §17.3 tracing N/A for Phase 5, or instrument the MCP and ML call sites with thin adapters and define header forwarding. Name the producer for every retained metric and delete the ones with no producer. Trim the metric list to what the walkthrough reads plus the baseline queue and API signals; mark memory, token/cost and drift metrics N/A with reasons. Define `METRICS_ENABLED`, the disabled response, field semantics, label values and one sample line.

### I9 — The eval harness cannot enforce the decision it is supposed to gate

* **Severity:** 🟡 Major
* **Affected section:** §2.1(d); §7 lines 200–215; §10 step 3b; §13 §5 and agents rows.
* **Contradiction / risk:** Decision (d) says latency is reported, not a gate, while §7 makes a configurable ceiling a test pass condition and refers to an undefined 95th-percentile target. `toolSelection` is set equality, but case 2 allows two sets and case 8 describes an attempt. No fixture schema, output schema, `taskSuccess` source, number-matching rule or overall pass decision is defined. Case 8 needs a terminal job state that a fixture-only runner cannot create. `pnpm eval` has no root script in `package.json`. Prior comprehension findings C1–C9 and critic C24, C25 change the high-level story: the claim "prompt/model changes are gated by a key-free eval set" is not executable.
* **Resolution:** Publish one scoring table per case with allowed tool sets, a concrete number-matching rule, a per-field pass rule and an overall pass decision. Make latency report-only or gated, not both; remove the percentile target or publish its value and measurement source. Define fixture and JSON summary schemas, simulate case 8 at the tool layer, force `LLM_PROVIDER=mock` for `pnpm eval`, and add the root script to step 3b.

### I10 — The walkthrough does not demonstrate the riskiest component or close the demo prerequisite

* **Severity:** 🟡 Major
* **Affected section:** §9 walkthrough format; §10 step 3c; `handoffs/handoff.md` §4.1 and §6.
* **Contradiction / risk:** The sweeper is the largest new mechanism, but the evidence checklist contains tool findings, events, one metric line, one eval summary and a repeat memory request. No step creates a stranded row and shows `SWEEPER_RECOVERY` or a terminal reason. `docker compose --profile demo up -d --build` is listed as a prerequisite although the handoff records two timed-out full rebuilds and no final live container investigation. The repeat-memory claim relies on deterministic 32-dimension feature hashing with no query text, scope, threshold or expected fields. Prior Stage 5 findings T2 and T5 and critic C27, C28 change the high-level story: the blueprint §20 Phase 6 exit criterion is not demonstrated for hardening.
* **Resolution:** Add one scripted stale-row case with exact commands and expected event/status evidence, plus a guard-failure check. Add a `docker compose --profile demo build` preflight and one live submit-and-poll run to 3c with a named evidence path; label the host E2E fallback as narrower evidence. Define the exact repeat query, trusted scope, memory fields and threshold, or drop the recall claim from expected evidence.

### I11 — The two accepted deviations are not closed as decisions

* **Severity:** 🟡 Major
* **Affected section:** §2.1(b) and (g); §2.3 line 58; §12; `handoffs/handoff.md` §5.2, §8; blueprint §§7, 14, 15, 16, 23.
* **Contradiction / risk:** The handoff says `agent_runs` / `tool_invocations` / `findings` were deferred to Phase 5 and calls the persistence shape an open decision. This design rejects them permanently, but the handoff item stays open, so a fresh reader cannot tell whether Phase 5 dropped committed work. §2.3 says every numerical claim in a finding carries four evidence fields, while free-text summaries and the hypothesis are not individually linked to evidence items. The documentation N/A rests on four filenames not existing, not on blueprint §20's "document architecture decisions and API usage" being covered elsewhere. Prior Stage 5 findings T3 and T10 and critic C23 change the high-level story: a deviation must be recorded as a closed decision with a revisit trigger.
* **Resolution:** Amend handoff §5.2 and §8 to close the audit-table item, name the owner and state the revisit trigger (a real indexed per-tool query). Calibrate §2.3 to "each evidence item carries these fields; each finding links to at least one item". Add a short mapping from blueprint §§7, 14, 16 and 23 to the README sections, phase docs and walkthrough that already carry that content; leave the four new files uncreated.

### I12 — The step plan is not self-contained and still mixes layers

* **Severity:** 🟡 Major
* **Affected section:** §1 line 26; §10 lines 242–251; §13 §8 rows.
* **Contradiction / risk:** §1 announces three commits; §10 defines a review commit plus three code commits. Step 3b combines a workspace package, API middleware, a metrics route, worker instrumentation and the eval runner, which checklist §8 says to split. Step R points to `~/.agents/skills/egm-*`, while the installed personas used by these reports sit under `~/.gemini/config/plugins/egm/`. The final verification matrix lives only in the handoff, and target test counts are "baseline 193 + new tests" with no number. §10 sources `.env` without repeating the `cp .env.example .env` prerequisite. Prior critic C22, C25 and comprehension E1, E2, E5 keep this open.
* **Resolution:** Say "one review/doc commit followed by three implementation commits". Split 3b into package plus API, worker instrumentation and eval runner, each with a runnable done-when, or add a one-line reasoned exception beside the current steps. Fix the persona path, reproduce the verification commands in §10 or link them with exact check names, publish target counts, and add the env-copy prerequisite.

### I13 — Queue options, index migration and ORM claims still have two sources of truth

* **Severity:** 🟡 Major
* **Affected section:** §2.4 lines 75 and 85; §4 lines 125 and 130; §10 step 3a; §13 §3 and §6 rows.
* **Contradiction / risk:** The API already owns attempts and exponential backoff in `InvestigationsService`; the sweeper is told to enqueue "with the same options" with no shared factory. §4 says no new migration is needed for the two indexes, while §13 says a new migration creates them and step 3a lists no migration file. §4 says Prisma cannot express pgvector or PostGIS types, but `schema.prisma` already declares `Unsupported(...)` columns. Prior critic C17, C19 and C20 change the high-level consistency claim without changing the phase boundary.
* **Resolution:** Name one environment-derived queue-options factory used by API and sweeper. Add the index migration file to step 3a and change §4 to say only extension and ordering dependencies are unchanged. Replace the Prisma claim with "no native scalar operations; `Unsupported(...)` columns plus raw SQL for writes and spatial/vector queries".

### I14 — Detail budget is still tilted toward sweeper weeds

* **Severity:** 🟢 Nit
* **Affected section:** §2.4 and §13 versus §9 and §10 step 3c.
* **Contradiction / risk:** The document gives more space to reason strings, event dedupe and retry arithmetic than to the walkthrough and the decision record that define the phase's success. Stage 6 and Stage 7 then found that those same micro-rules are incomplete, which confirms the imbalance.
* **Resolution:** Keep one canonical executable state/reason table to which §13 links, and move the saved space into the walkthrough evidence steps and the closed-decision mapping in I11. Do not add more low-level pseudocode to §1 or §3.

## Prior findings that change the high-level story

| Stage 6 / Stage 7 / Stage 5 finding | High-level change | Intermediate ID |
|---|---|---|
| A1, A6, C1 — unresolved sweeper rows and orphan reason | Root problem not fully closed | I1 |
| A3, A4, C8 — heal mapping and `moveToFailed` marked verify | Terminal-state ownership unresolved | I2 |
| C11, with C12 and C13 — routes and state shapes do not exist as described | Public API surface is wrong | I3 |
| B1, B2, C15, C16 — guard and fixture conflict | Test-database architecture not implementable | I4 |
| C3 — enqueue failure traps caller | API and sweeper responsibility changes | I5 |
| C2, C21 — more existing writers than admitted | Phase 0–4 boundary redrawn | I6 |
| A9, A10, A13, A15, C4, C5, C10 — missing defaults, Prisma timeout, queue failure handling | "Bounded and timed" claim unsupported | I7 |
| D1–D5, C26 — partial instrumentation and undefined metrics | Decision (e) and architecture diagram disagree | I8 |
| C1–C9 in comprehension, C24, C25 — eval scoring and root script | Decision (d) gate not executable | I9 |
| T2, T5, C27, C28 — missing failure evidence, build prerequisite, memory recall | Blueprint Phase 6 exit criterion not demonstrated | I10 |
| T3, T10, C23 — open handoff decision and documentation N/A | Deviation not closed as a decision | I11 |
| C22, C25, E1, E2, E5 — commit count, persona path, external verification | Step plan not self-contained | I12 |
| C17, C19, C20 — migration, ORM wording, queue options | Second sources of truth | I13 |

Everything else in the comprehension and critic reports is detail-level work: sweep summary count definitions, event dedupe keys, reason-string fallbacks, logger field enums, metric label values and env export wording. Those details still need fixes before implementation, but they do not change the phase boundary, the decisions or the high-level component map.

## False-compromise check

Not false compromises: the shared API key is accepted with its limitation and revisit trigger; the JSONB trace is accepted with the JSONB-scan limitation; eval fixtures are labelled as fixtures; the worker timer is a real owner choice once one terminal-stamping helper and a stall fallback exist.

False or partly false compromises found here:

* **I1 and I7:** "crash gaps closed" and "worst-case bound stated" keep the guarantee without the complete state matrix, published defaults or an applied Prisma statement timeout.
* **I5 and I6:** "no caller impact" and "only one Phase 0–4 hook" hide a live caller trap and several existing writers that must change.
* **I8:** "one observability source of truth" keeps metrics whose producers are in processes that do not import the package, and "end-to-end correlation" keeps a `request_id` with no forwarding path.
* **I9:** "latency reported, not a gate" keeps a test ceiling and an undefined percentile target at the same time.
* **I11:** "docs N/A" treats missing filenames as proof of coverage, and the persistence deviation is recorded in the design but left open in the handoff.
* **I13:** "no new migration" coexists with two new indexes and a §13 row that says a migration creates them.
