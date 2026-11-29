# RideMind AI Phase 5 Hardening & Portfolio Demo — Consolidated Review Report

**Review Status:** Completed  
**Target Document:** `docs/designs/phase-5-hardening.md`  
**Review Standard:** `docs/standards/spec-checklist.md`, `docs/context/blueprint.md`, EGM Goldfish Review Protocol Stages 5–9  
**Stage Reports:** `zoom_out_report.md`, `comprehension_report.md`, `critic_report.md`, `intermediate_zoom_out_report.md`, `implementation_readiness_report.md`

## Executive Summary

The review found that the phase boundary is correctly placed, but the design was not implementation-ready. The main failures were not scope creep: they were incomplete state coverage in the sweeper, two incompatible database-guard models, API routes that do not exist, an enqueue-failure path that traps the caller, eval and observability rules that cannot be executed as written, and a walkthrough that does not demonstrate the riskiest component.

The five stages produced 105 raw findings: 10 zoom-out tensions, 40 comprehension findings, 29 critic findings, 14 intermediate zoom-out findings, and 12 implementation-readiness findings. They consolidate into **9 blockers**, **6 should-fix items**, and **2 nits**. Raw IDs with the `S6-` prefix are Stage 6 findings; `S7-C` is Stage 7; `S8-I` is Stage 8; `S9-R` is Stage 9. Stage 5 tensions use `S5-T`.

The user-mandated commit order (review commit, then 3a sweeper/test DB, 3b eval/observability, 3c tenant/walkcloseout) is retained. Where reviewers asked for more commits, the resolution is a reasoned exception in the design with stronger per-commit done-when checks, not a change to the requested order.

---

## Prioritized Action Items

### 🔴 Blockers (Must Resolve Before Implementation)

1. **[A1] Complete the sweeper decision table and guarantee**
   * **Affected Sections:** §1, §2.3, §6, §13.
   * **Issue:** `PENDING + completed/failed job`, queue lookup failure, non-terminal retry failures, late completion after a terminal row, and startup recovery after shutdown were missing or contradictory. `STALE_PENDING_NO_JOB` had no producer, and heal-from-result had no parser or timestamp mapping.
   * **Action:** Publish one complete DB status × observed job state table, define the terminal-failure predicate, parse `job.returnvalue` with `DecisionSupportTraceV2Schema`, define all reason strings, make `FAILED` final with a late-completion event, and require an immediate startup sweep.

2. **[A2] Make terminal writes conditional and single-owner**
   * **Affected Sections:** §2.3, §6, §10 Step 3a, §11.
   * **Issue:** Processor start, processor completion, `QueueEventsListener`, and API enqueue failure used unconditional writes. A late completion could overwrite a sweeper failure; two terminal writers used different reason conventions.
   * **Action:** Extract `stampTerminalFailure` used by listener and sweeper; convert processor start/completion writes to conditional `updateMany`; define count-zero skip events; replace the “only one Phase 0–4 hook” claim with an explicit allowed-change list.

3. **[A3] Make timing and queue-operation failure handling computable**
   * **Affected Sections:** §2.3, §6, §10, §13.
   * **Issue:** `SWEEPER_INTERVAL_MS`, scan limit, retry delay, individual timeout defaults, Prisma statement timeout, and queue-operation failure rules were missing. `Promise.race` was presented as a cancellation mechanism.
   * **Action:** Publish every default, enforce Prisma `statement_timeout` through connection options, add a per-operation failure table, recompute the worst-case bound, and validate the processing threshold at startup.

4. **[A4] Split the test-database guard model and specify preparation**
   * **Affected Sections:** §3, §4, §6, §10 Step 3a, §13.
   * **Issue:** Changing `assertSafeTestDatabase` to require `ridemind_test` would abort read-only suites still using `ridemind`. `db:test:prepare` was both a success step and an expected failure, and a 210-row fixture was claimed without a seed path.
   * **Action:** Keep the existing dev guard, add a destructive-test guard requiring `TEST_DATABASE_URL`, `ridemind_test`, and a marker row; specify maintenance connection, create→migrate→marker order, idempotent insert, and a separate wrong-name failure test. Remove the 210-row claim.

5. **[A5] Add the index/counter migration and one queue-options source**
   * **Affected Sections:** §4, §10 Step 3a, §13.
   * **Issue:** Two indexes and a recovery counter were required but no migration file was listed. Queue attempts/backoff existed in the API and were copied by prose into the sweeper. Event schema wording did not match the migration.
   * **Action:** Add `3_sweeper_recovery` migration with explicit index SQL and `sweeper_recovery_count`; add a shared contracts factory for job payload validation and queue options; describe `investigation_events` FK and `created_at DESC` index exactly.

6. **[A6] Correct the public API contract and enqueue-failure caller path**
   * **Affected Sections:** §5, §6, §10 Step 3b, §13.
   * **Issue:** `/api/v1/health`, `/api/v1/ready`, and `/api/v1/models/active` were described as public API routes but do not exist. Only one investigation state payload was shown. Enqueue failure stamped `FAILED`, returned `500` with no ID, and then blocked same-key replay with `422`.
   * **Action:** Document `/health` as the live route, mark `/ready` and the public models route N/A with reasons, add `/api/v1/metrics`, show four state payloads, accept ISO 8601 offsets, add the four-category MCP error table, and return `202` with the ID on enqueue failure while leaving the row `PENDING` for the sweeper.

7. **[A7] Make the eval harness executable and key-free**
   * **Affected Sections:** §2.1(d), §7, §10 Step 3b, §13.
   * **Issue:** No fixture schema, output schema, number-matching rule, `taskSuccess` source, allowed-tool-set rule, or root script existed. Latency was both report-only and a gate. Case 8 required a terminal job that a fixture-only runner could not create.
   * **Action:** Publish the fixture and summary schemas, compute all booleans from explicit assertions, make latency report-only, simulate case 8 at the tool boundary, force `LLM_PROVIDER=mock` and `NODE_ENV=test`, and add root/worker `eval` scripts.

8. **[A8] Define observability producers, fields, and metric format**
   * **Affected Sections:** §2.1(e), §3, §8, §10 Step 3b, §13.
   * **Issue:** MCP and ML metrics had no producer in a TypeScript-only package. Logger enum values, `status`, `error_code`, token fields, label values, histogram format, and `METRICS_ENABLED` were undefined. End-to-end `request_id` propagation was claimed without a path.
   * **Action:** Narrow structured logs to API and worker, add a small stdlib ML metrics endpoint, name every metric producer, publish logger field semantics and Prometheus sample lines, define `METRICS_ENABLED`, add memory-search and token fields, and mark blueprint §17.3 spans N/A.

9. **[A9] Make the walkthrough demonstrate hardening and close demo preconditions**
   * **Affected Sections:** §9, §10 Step 3c, §13.
   * **Issue:** No stale-row evidence, guard-failure evidence, container-build preflight, env export, or defined memory-recall claim. The handoff still carried open decisions for audit tables and shared-key scope.
   * **Action:** Add a scripted stale-row injection with expected `SWEEPER_RECOVERY` event, a wrong-name guard check, a labelled container build/hot fallback, exact seed prerequisites, and handoff close-out for both accepted deviations. Drop memory recall as expected evidence.

### 🟡 Should-Fix (Recommended Before Implementation)

10. **[A10] Close documentation coverage and evidence calibration**
    * **Affected Sections:** §2.1(b), §2.2, §2.3, §9, §13.
    * **Issue:** “Every numerical claim in a finding carries evidence fields” was broader than the stored schema. Documentation N/A rested on missing filenames rather than coverage, and the handoff audit-table item stayed open.
    * **Action:** State that each evidence item carries the four fields and each finding links to one; add a blueprint-to-existing-docs mapping; close the audit-table decision in handoff with a revisit trigger.

11. **[A11] Keep the commit plan self-contained**
    * **Affected Sections:** §1, §10, §13.
    * **Issue:** The document announced three commits but listed four including review. Step file lists used globs and descriptions instead of exact paths. Verification targets were external.
    * **Action:** Say “one review/doc commit followed by three implementation commits”, list exact create/modify paths, reproduce the verification command set in §10, and record the user-mandated exception to the split-step guideline.

12. **[A12] Publish configuration and verification details**
    * **Affected Sections:** §5, §8, §10, §13.
    * **Issue:** `TEST_DATABASE_URL`, sweeper variables, compose worker environment, E2E seed prerequisite, and target test counts were not concrete.
    * **Action:** Add exact `.env.example` and compose entries, include `pnpm db:migrate && pnpm db:seed` before E2E, and define expected test-count growth as “baseline plus named new specs” with runnable commands.

13. **[A13] Fix remaining contract wording and test details**
    * **Affected Sections:** §2.3, §5, §10 Step 3a, §13.
    * **Issue:** The processor conditional-write test changes were unnamed, API DB-failure reason was unnamed, and scope-header duplicate/missing behavior was undefined.
    * **Action:** Name the modified processor and API service specs, add `DATABASE_CREATE_FAILED` as a log reason, and define missing scope headers as default `global`/empty and duplicate headers as first-value-wins with no tool-argument override.

14. **[A14] Remove the destructive force-seed block from the implementation plan**
    * **Affected Sections:** §10.
    * **Issue:** §10 still published `node packages/database/dist/seed.js --force` after claiming no restore was needed; that command truncates the demo `trips` table.
    * **Action:** Keep that command only in handoff as a pre-3a recovery procedure with an explicit database-name check; remove it from §10.

15. **[A15] Fix the EGM persona path**
    * **Affected Sections:** §10 Step R.
    * **Issue:** Step R pointed to `~/.agents/skills/egm-*`, but persona and standard files used by the review are under `~/.gemini/config/plugins/egm/`.
    * **Action:** Replace the path with the plugin-root paths and name the report files produced by each stage.

### 🟢 Nits

16. **[A16] Balance detail between sweeper rules and walkthrough evidence**
    * **Affected Sections:** §2.3 and §9.
    * **Issue:** Reason strings and retry arithmetic occupied more space than the walkthrough and decision record.
    * **Action:** Keep one canonical state/reason table and move the saved space into walkthrough evidence and closed-decision mapping.

17. **[A17] Preserve earlier design content while revising**
    * **Affected Sections:** whole document.
    * **Issue:** Several sections contradicted later sections after review fixes.
    * **Action:** Rewrite as one coherent document; keep all earlier sections and add a review-resolution note rather than deleting content.

---

## Traceability Matrix

| Raw Finding ID | Review Stage | Lens | Severity | Spec Checklist Section | Impacted Document Section | Consolidated Action Item |
|---|---|---|---|---|---|---|
| **S5-T1** | Stage 5 | zoom-out | 🔴 Blocker | §7 tests refuse wrong DB | §3, §10 Step 3a | A4 |
| **S5-T2** | Stage 5 | zoom-out | 🔴 Blocker | §7 one-command local run | §9, §10 Step 3c | A9 |
| **S5-T3** | Stage 5 | zoom-out | 🟡 Major | §6 non-goals | §2.1(b), §12 | A10 |
| **S5-T4** | Stage 5 | zoom-out | 🟡 Major | §8 ordered steps | §1, §10 | A11 |
| **S5-T5** | Stage 5 | inventive catalyst | 🟡 Major | §7 test plan | §9 | A9 |
| **S5-T6** | Stage 5 | inventive catalyst | 🟡 Major | §7 health/startup config | §8 | A8 |
| **S5-T7** | Stage 5 | inventive catalyst | 🟡 Major | Agents: eval set | §7 | A7 |
| **S5-T8** | Stage 5 | inventive catalyst | 🟡 Major | §2 auth | §9 | A9, A10 |
| **S5-T9** | Stage 5 | inventive catalyst | 🟡 Major | §6 no second source of truth | §2.3 | A2 |
| **S5-T10** | Stage 5 | inventive catalyst | 🟢 Nit | §6 revisions keep earlier content | §9 | A10 |
| **S6-A1** | Stage 6 | comprehension | 🔴 Blocker | §1 pending rows after crash | §2.3 | A1 |
| **S6-A2** | Stage 6 | comprehension | 🔴 Blocker | §1 crash recovery | §2.3 | A1 |
| **S6-A3** | Stage 6 | comprehension | 🔴 Blocker | §1 two-step writes | §2.3 | A1 |
| **S6-A4** | Stage 6 | comprehension | 🔴 Blocker | §5 unverified library internals | §2.3 | A1 |
| **S6-A5** | Stage 6 | comprehension | 🟡 Major | §1 failures outside attempts | §2.3 | A1 |
| **S6-A6** | Stage 6 | comprehension | 🔴 Blocker | §1 terminal reasons | §2.3 | A1 |
| **S6-A7** | Stage 6 | comprehension | 🟡 Major | §1 terminal reasons | §2.3 | A1 |
| **S6-A8** | Stage 6 | comprehension | 🟡 Major | §1 stalled jobs | §2.3 | A1 |
| **S6-A9** | Stage 6 | comprehension | 🟡 Major | §5 numbers labelled | §2.3 | A3 |
| **S6-A10** | Stage 6 | comprehension | 🟡 Major | §1 total time | §6 | A3 |
| **S6-A11** | Stage 6 | comprehension | 🟡 Major | §2 internal contract | §5 | A1 |
| **S6-A12** | Stage 6 | comprehension | 🟡 Major | §3 event dedupe | §2.3 | A1, A5 |
| **S6-A13** | Stage 6 | comprehension | 🟡 Major | §7 infra tests | §2.3 | A3 |
| **S6-A14** | Stage 6 | comprehension | 🟡 Major | §1 two-step writes | §2.3 | A2 |
| **S6-A15** | Stage 6 | comprehension | 🟢 Nit | §1 retry counts | §2.3 | A3 |
| **S6-B1** | Stage 6 | comprehension | 🔴 Blocker | §8 done-when | §10 Step 3a | A4 |
| **S6-B2** | Stage 6 | comprehension | 🔴 Blocker | §3 seed reproduction | §3, §13 | A4 |
| **S6-B3** | Stage 6 | comprehension | 🟡 Major | §7 tests refuse wrong DB | §3 | A4 |
| **S6-B4** | Stage 6 | comprehension | 🟡 Major | §7 fresh clone | §3, §4 | A4 |
| **S6-B5** | Stage 6 | comprehension | 🟢 Nit | §7 infra tests | §6 | A4 |
| **S6-C1** | Stage 6 | comprehension | 🔴 Blocker | §4 one source of truth | §7 | A7 |
| **S6-C2** | Stage 6 | comprehension | 🔴 Blocker | §5 names match implementation | §7 | A7 |
| **S6-C3** | Stage 6 | comprehension | 🔴 Blocker | §5 numbers labelled | §7 | A7 |
| **S6-C4** | Stage 6 | comprehension | 🟡 Major | Agents: numerical grounding | §7 | A7 |
| **S6-C5** | Stage 6 | comprehension | 🟡 Major | §2 auth | §7 | A7 |
| **S6-C6** | Stage 6 | comprehension | 🟡 Major | §5 limitations | §7 | A7 |
| **S6-C7** | Stage 6 | comprehension | 🟡 Major | §5 numbers labelled | §7 | A7 |
| **S6-C8** | Stage 6 | comprehension | 🔴 Blocker | §8 done-when | §7 | A7 |
| **S6-C9** | Stage 6 | comprehension | 🟡 Major | §7 test plan | §7 | A7 |
| **S6-C10** | Stage 6 | comprehension | 🟢 Nit | §4 stub outputs labelled | §7 | A7 |
| **S6-D1** | Stage 6 | comprehension | 🔴 Blocker | §7 health/startup config | §8 | A8 |
| **S6-D2** | Stage 6 | comprehension | 🟡 Major | §7 request IDs | §8 | A8 |
| **S6-D3** | Stage 6 | comprehension | 🟡 Major | §5 diagrams/format | §8 | A8 |
| **S6-D4** | Stage 6 | comprehension | 🟡 Major | §7 env toggles | §8 | A8 |
| **S6-D5** | Stage 6 | comprehension | 🟢 Nit | Agents: token budget | §8 | A8 |
| **S6-E1** | Stage 6 | comprehension | 🟡 Major | §5 claims match implementation | §10 Step R | A15 |
| **S6-E2** | Stage 6 | comprehension | 🟡 Major | §8 done-when | §10 | A11 |
| **S6-E3** | Stage 6 | comprehension | 🟢 Nit | §1 caller view | §6 | A13 |
| **S6-E4** | Stage 6 | comprehension | 🟢 Nit | §8 artifacts in step | §10 Step 3c | A9 |
| **S6-E5** | Stage 6 | comprehension | 🟢 Nit | §8 ordered steps | §1, §10 | A11 |
| **S7-C1** | Stage 7 | design | 🔴 Blocker | §1 pending/crash/stalled | §2.3 | A1 |
| **S7-C2** | Stage 7 | design | 🔴 Blocker | §1 two-step writes | §2.3 | A2 |
| **S7-C3** | Stage 7 | design | 🔴 Blocker | §1 caller view, §2 idempotency | §5, §6 | A6 |
| **S7-C4** | Stage 7 | design | 🔴 Blocker | §1 timeout on DB query | §2.3 | A3 |
| **S7-C5** | Stage 7 | design | 🟡 Should-Fix | §1 failing steps | §2.3 | A3 |
| **S7-C6** | Stage 7 | design | 🟡 Should-Fix | §1 terminal reasons | §2.3 | A1 |
| **S7-C7** | Stage 7 | design | 🟡 Should-Fix | §1 retry counts | §2.3 | A5 |
| **S7-C8** | Stage 7 | design | 🟡 Should-Fix | §5 unverified internals | §2.3 | A1 |
| **S7-C9** | Stage 7 | design | 🟡 Should-Fix | §1 shutdown | §2.3 | A1 |
| **S7-C10** | Stage 7 | style | 🟢 Nit | §1 total time | §2.3 | A3 |
| **S7-C11** | Stage 7 | design | 🔴 Blocker | §2 health endpoint | §5 | A6 |
| **S7-C12** | Stage 7 | structural | 🟡 Should-Fix | §2 per-state responses | §5 | A6 |
| **S7-C13** | Stage 7 | style | 🟡 Should-Fix | §5 names match implementation | §5 | A6 |
| **S7-C14** | Stage 7 | design | 🟡 Should-Fix | §4 error categories | §5 | A13 |
| **S7-C15** | Stage 7 | design | 🔴 Blocker | §7 wrong DB | §3, §10 Step 3a | A4 |
| **S7-C16** | Stage 7 | design | 🟡 Should-Fix | §3 seed path | §3 | A4 |
| **S7-C17** | Stage 7 | structural | 🟡 Should-Fix | §3 migration order | §4, §10 Step 3a | A5 |
| **S7-C18** | Stage 7 | design | 🟡 Should-Fix | §3 table keys/indexes | §4 | A5 |
| **S7-C19** | Stage 7 | style | 🟡 Should-Fix | §3 ORM type support | §4 | A5 |
| **S7-C20** | Stage 7 | structural | 🟡 Should-Fix | §6 no second source of truth | §2.3 | A5 |
| **S7-C21** | Stage 7 | structural | 🟡 Should-Fix | §6 non-goals | §1, §6, §11 | A2 |
| **S7-C22** | Stage 7 | structural | 🟢 Nit | §8 ordered steps | §1 | A11 |
| **S7-C23** | Stage 7 | style | 🟡 Should-Fix | Agents: evidence links | §2.2 | A10 |
| **S7-C24** | Stage 7 | design | 🟡 Should-Fix | §5 numbers labelled | §7 | A7 |
| **S7-C25** | Stage 7 | structural | 🟡 Should-Fix | §7 root scripts | §7, §10 Step 3b | A7 |
| **S7-C26** | Stage 7 | design | 🟡 Should-Fix | §4 source of truth | §8 | A8 |
| **S7-C27** | Stage 7 | design | 🟡 Should-Fix | §7 test plan | §9 | A9 |
| **S7-C28** | Stage 7 | style | 🟡 Should-Fix | §5 claims match implementation | §9 | A9 |
| **S7-C29** | Stage 7 | structural | 🟢 Nit | §7 fresh clone | §9 | A9 |
| **S8-I1** | Stage 8 | zoom-out | 🔴 Blocker | §1 crash recovery | §2.3 | A1 |
| **S8-I2** | Stage 8 | zoom-out | 🔴 Blocker | §1 terminal ownership | §2.3 | A1, A2 |
| **S8-I3** | Stage 8 | zoom-out | 🔴 Blocker | §2 API contract | §5 | A6 |
| **S8-I4** | Stage 8 | zoom-out | 🔴 Blocker | §7 wrong DB | §3, §10 Step 3a | A4 |
| **S8-I5** | Stage 8 | zoom-out | 🔴 Blocker | §1 caller view | §5 | A6 |
| **S8-I6** | Stage 8 | zoom-out | 🟡 Major | §6 non-goals | §1, §6, §11 | A2 |
| **S8-I7** | Stage 8 | zoom-out | 🔴 Blocker | §1 timeouts and total time | §2.3 | A3 |
| **S8-I8** | Stage 8 | zoom-out | 🟡 Major | §4 source of truth | §8 | A8 |
| **S8-I9** | Stage 8 | zoom-out | 🟡 Major | Agents: eval set | §7 | A7 |
| **S8-I10** | Stage 8 | zoom-out | 🟡 Major | §7 test plan | §9 | A9 |
| **S8-I11** | Stage 8 | zoom-out | 🟡 Major | §6 decisions | §2.2, §9 | A10 |
| **S8-I12** | Stage 8 | zoom-out | 🟡 Major | §8 ordered steps | §10 | A11 |
| **S8-I13** | Stage 8 | zoom-out | 🟡 Major | §6 second source of truth | §4, §10 Step 3a | A5 |
| **S8-I14** | Stage 8 | zoom-out | 🟢 Nit | §8 detail budget | §2.3, §9 | A16 |
| **S9-R1** | Stage 9 | implementation readiness | 🔴 Blocker | §3 keys/indexes | §4, §10 Step 3a | A5 |
| **S9-R2** | Stage 9 | implementation readiness | 🔴 Blocker | §3 seed reproduction | §3, §10 Step 3a | A4 |
| **S9-R3** | Stage 9 | implementation readiness | 🔴 Blocker | §7 root scripts | §7, §10 Step 3b | A7 |
| **S9-R4** | Stage 9 | codebase details | 🔴 Blocker | §2 endpoint contract | §5, §10 Step 3b | A6 |
| **S9-R5** | Stage 9 | implementation readiness | 🔴 Blocker | §7 wrong DB | §10 | A14 |
| **S9-R6** | Stage 9 | implementation readiness | 🟡 Should-Fix | §7 wrong DB | §3, §10 Step 3a | A4, A13 |
| **S9-R7** | Stage 9 | implementation readiness | 🟡 Should-Fix | §8 artifacts in step | §10 | A11 |
| **S9-R8** | Stage 9 | implementation readiness | 🟡 Should-Fix | §8 ordered steps | §10 | A11 |
| **S9-R9** | Stage 9 | implementation readiness | 🟡 Should-Fix | §7 tests alongside code | §10 Step 3a | A13 |
| **S9-R10** | Stage 9 | implementation readiness | 🟡 Should-Fix | §5 flags verified | §2.3, §10 Step 3a | A3, A12 |
| **S9-R11** | Stage 9 | implementation readiness | 🟡 Should-Fix | §7 one-command local run | §10 | A12 |
| **S9-R12** | Stage 9 | codebase details | 🟢 Nit | §5 claims match implementation | §10 Step R | A15 |
