# EGM Stage 5 Review — zoom-out + inventive-catalyst

**Target:** `docs/designs/phase-5-hardening.md`, lines 1–598 (entire file; no implementation-plan boundary found)
**Date:** 2026-11-29
**Goldfish context:** none. No linked external files were read as context.
**Modes:** `egm-zoom-out` REVIEW (against `resources/document_standards/zoom-out-standard.md`); `egm-inventive-catalyst` REVIEW.
**Codebase searches:** performed for every proposed new utility/module (logger, metrics registry, sweeper, terminal writer, test-DB guard, idempotency hashing, queue options, eval runner). Findings Z3 and Z4 come from those searches.

---

## Part 1 — egm-zoom-out (Skeptical Architect)

**Verdict:** Context is sufficient; the objective and motivation are clear from §1–§2, so the prerequisite check passes. No blocker. Seven findings: six Major, one Nit.

### Z1 — Major | Altitude drop (weeds)

**Affected scope:** §2.4 (`Per-row decision order`, `Canonical state/action/reason table`, `Queue-operation failure table`, `Retry, backoff and worst-case time`, `Idempotency, conditional writes and crash safety`); §4 (`Exact migration`); §7 (`Fixture schema`, scoring regex); §8 (`Metric producers`, buckets, sample exposition).

**Simplicity rationale:** This is a 598-line "high-level design" whose decision sections contain code-level detail: `updateMany({ where: { id, status: { in: expectedStatuses } }, data })` and count checks (§2.4), `Promise.race` and `job.getState()` (§2.4), the full `ALTER TABLE`/`CREATE INDEX` SQL (§4), a TypeScript `interface EvalCase` plus the numeric-extraction regex `/-?\d+(?:\.\d+)?/` (§7), and exact histogram buckets and rendered Prometheus lines (§8). Zoom-Out Standard §3 requires high-level sections to cover architecture, interfaces and data flow, not helper signatures, regexes and literal exposition output. A fresh reader cannot see the shape of the phase; they are handed an implementation transcript. None of this detail changes an architectural decision, so it all belongs in §10 steps or a code appendix.

**Action:** Reduce §2.4 to the four structural outcomes (PENDING without job → re-enqueue, completed job → heal row, stale/terminal job → stamp FAILED, everything else → skip) plus the reason vocabulary. Move the 15-row matrix, per-operation retry table and timing arithmetic to an appendix. Remove the TS interface and regex from §7; describe the fields in prose.

### Z2 — Major | YAGNI / premature optimization: two indexes with no measured scan

**Affected scope:** §4 `Exact migration`; §1 scope list; §13 `§3 Tables/keys/indexes/constraints` and `§6 No premature structure`.

**Simplicity rationale:** `investigations_status_created_at_idx (status, created_at)` and `investigations_status_started_at_idx (status, started_at)` exist only to speed the sweeper's periodic scan. The demo's investigation table holds tens of rows — the 25k figure in §4 is `trips`, not `investigations`. No scan duration, row count or bottleneck is presented for `investigations`. Two indexes add permanent write amplification, migration surface and two `@@index` entries in the schema for an unproven need. Zoom-Out Standard §2 forbids complexity before a bottleneck is proven, and the project's own checklist §6 forbids premature indexes. Claiming in §13 that they are "used" is circular: they are used only because the sweeper was written to scan by those columns.

**Action:** Drop both indexes from the migration and schema. Reintroduce one only if a measured scan on a realistic investigation volume shows a problem.

### Z3 — Major | Reinventing the wheel: second database safety guard

**Affected scope:** §3 `Test database flow`; §6 `Test database safety`; §10 step 3a (`packages/database/src/test-db.ts`).

**Simplicity rationale:** `assertSafeTestDatabase(pool)` already exists in `packages/database/src/index.ts` (lines 65–92) and already performs `SELECT current_database()`, rejects a wrong database name, and checks required tables with `to_regclass`. The design introduces `assertSafeDestructiveTestDatabase(pool)` in `src/test-db.ts`, which repeats the same `SELECT current_database()` and wrong-name rejection with a different expected name, then adds the marker-table and marker-label checks. Two near-identical safety components in one package will drift; the marker logic is new, the name guard is not. Zoom-Out Standard §4 requires reuse of existing utilities before writing new ones.

**Action:** Replace both with one parameterized guard, for example `assertSafeDatabase(pool, { expectedName, requiredTables?, marker? })`. Keep the marker check as an optional argument used only by destructive tests. One query path, one error vocabulary.

### Z4 — Nit | Duplicated canonical-JSON hash helper

**Affected scope:** §9 step 4 / §10 step 3c (`packages/database/scripts/inject-stale-investigation.ts`); existing helper at `apps/api/src/common/utils/hash.ts` lines 7–29.

**Simplicity rationale:** `canonicalJson` and `hashPayload` already exist in the API. The proposed stale-row injection script reconstructs the same request hash with a local `canonicalJson` copy (confirmed in the committed script, lines 5–10). This is the second implementation of a hash-critical function. A direct import from a `packages/` script into `apps/api` crosses the wrong dependency direction, so the honest fix is relocation, not duplication.

**Action:** Move `canonicalJson`/`hashPayload` into `packages/contracts`, have the API and the injection script both import it, and delete the local copy.

### Z5 — Major | Over-configured sweeper for a single-worker demo

**Affected scope:** §2.4 `Configuration (single source of truth in .env.example)` (13 variables), plus `BULLMQ_STALLED_INTERVAL_MS`, `BULLMQ_MAX_STALLED_COUNT`, `DB_STATEMENT_TIMEOUT_MS`; §13 startup-validation entry.

**Simplicity rationale:** One worker, one queue, one database and tens of investigation rows are governed by 16 environment variables. Several have no observed failure behind them: `SWEEPER_SCAN_LIMIT=200` bounds a set that never reaches 200, `SWEEPER_TICK_TIMEOUT_MS=5000` and `SWEEPER_QUEUE_OP_TIMEOUT_MS=2000` are speculative ceilings, and `SWEEPER_QUEUE_OP_RETRY_DELAY_MS=200` is a single hardcoded retry that does not need to be user-tunable. Every variable adds a default, a validation rule, a test override in `setup-env.ts`, a README entry and one more reason a reviewer cannot reason about the system. This is configuration surface built for scale that the non-goals explicitly exclude.

**Action:** Keep as environment variables only what changes correctness or is needed by the startup formula: enabled, interval, pending-after, processing-after, max recoveries. Make scan limit, tick timeout, queue-op timeout and retry delay code constants with test overrides.

### Z6 — Major | Hand-rolled metrics registry instead of the ecosystem standard

**Affected scope:** §8 (`packages/observability`, `Metric producers`, histogram buckets, sample text); §10 step 3b; §12 trade-off row.

**Simplicity rationale:** The design writes its own counter/histogram registry, bucket math, label escaping and Prometheus-style renderer (roughly 200 lines in `packages/observability/src/metrics.ts` plus tests). The stated reason is "no new dependency". Adding `prom-client` is a different operation from changing a dependency version, and the non-goal says "dependency version changes", not "no new dependencies". Zoom-Out Standard §4 prefers established ecosystem frameworks over bespoke solutions. A hand-maintained exposition renderer carries format-correctness risk for no functional gain in a demo, and the only consumer is a single sample `curl` in §9.

**Action:** Either use `prom-client` for the Node side and document it as an exception to the version-freeze non-goal, or state explicitly that zero new dependencies is a hard user constraint and that the bespoke renderer is the accepted cost. The current text asserts both positions without resolving the conflict.

### Z7 — Major | Status and §10 present already-implemented work as future work

**Affected scope:** header `Status:` line 5; §1 `Commit plan`; §10 steps R/3a/3b/3c (`Exact create/modify paths`); §9 `Handoff close-out`; README roadmap.

**Simplicity rationale:** The header says "Reviewed draft — all EGM review blockers resolved; ready for implementation", and §10 lists every artifact as "Create". Git history shows `929fd1d`, `be043bb` and `a9339b8` already landed the sweeper, test DB, eval, observability, boundary guards and walkthrough, and README marks Phase 5 "Implemented". A fresh reader cannot tell whether this file is a spec to execute or a record of work already done; §9 step 6 tells them to run commands whose results are already committed. That is an accuracy and scope-consistency failure under checklist §5/§6 and removes the context a reviewer needs to judge what remains.

**Action:** Change the status line to reflect as-built state and convert §10 from "Create/Modify" to "as-built paths plus verification commands", or explicitly scope the document as the pre-implementation baseline with a dated revision note.

---

## Part 2 — egm-inventive-catalyst (Mode: REVIEW)

**No false compromise detected.**

Checked for genuine contradictions rather than manufacturing transforms:

* Shared-key tenant boundary (§2.2) is a scope decision, not "isolation requires an identity provider". Isolation is not a Phase 5 goal, the limitation is stated in four places, and a revisit trigger exists. No hidden trade-off.
* JSONB trace plus events instead of three audit tables (§2.3) has no current indexed read path; the rejected alternative adds duplicate retry state. This is YAGNI, not a contradiction between two wanted parameters.
* Worker-owned sweeper (§2.4) matches the process that already owns the terminal listener. The DB/queue split is a system invariant, not a technical contradiction, so a compensating reconciler is the expected resolution.
* Mock-provider fixture eval (§7), no OTel collector (§8) and synthetic 25k data (§4) each trade fidelity for deterministic, key-free CI; the design states that cost and does not present it as inevitable law.
* Stall handling (§2.4) attempts to move the job to failed and keeps the DB row authoritative when that call fails. The late-completion event is a declared secondary liability, not an unexamined compromise.

No architectural pattern from the catalog removes a real contradiction here without adding operational cost that exceeds the problem it would solve. No advisory findings are reported.

---

## Reviewer status

* `egm-zoom-out` REVIEW: completed with findings Z1–Z7.
* `egm-inventive-catalyst` REVIEW: completed; "No false compromise detected".
