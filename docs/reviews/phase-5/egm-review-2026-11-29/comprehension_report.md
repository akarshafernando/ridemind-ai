**What this proposes**

The document proposes a Phase 5 hardening pass that does not change business logic. It adds a worker-owned sweeper to repair investigations left PENDING, PROCESSING, or stalled after crashes, plus a separate guarded test database for destructive seed tests. It adds an eight-case deterministic eval set, JSON logs and Prometheus-style Node and Python metrics, and tests documenting the accepted single API key scope boundary. It also adds a portfolio walkthrough, updates the handoff and docs mapping, and splits implementation into commit R, 3a, 3b, and 3c with exact paths and commands.

**How the existing system works, per this document**

The document describes a NestJS API, PostgreSQL, Redis/BullMQ, an agent worker with an orchestrator and three specialists, MCP servers, and a FastAPI ML service. Investigations are stored in PostgreSQL; `result_summary` JSONB holds a `DecisionSupportTraceV2`, `investigation_events` records attempts and state transitions, and the investigation ID is used as `trace_id`. The API checks one shared `x-api-key`, uses an `Idempotency-Key` for dedupe, inserts a PENDING row, and enqueues a BullMQ job with `jobId = investigation.id`. The worker processes the job through orchestrator, MCP, and ML calls and writes COMPLETED or FAILED; a queue event listener stamps terminal failures, and missed writes are the gaps Phase 5 repairs.

## Findings

Scope tested: FeatureRange 1..598 (entire document). DetailedRange: N/A; no separate implementation-plan boundary was found. No section failed the paraphrase test; the findings below are definition, link, and assumed-knowledge gaps.

1. **Severity**: Major
   **Affected Scope**: §2.3 lines 62–64; §2.4 lines 115 and 120; §7 line 592 — `DecisionSupportTraceV2`, `DecisionSupportTraceV2Schema`
   **Discrepancy Description & Rationale**: The document says `result_summary` holds the complete `DecisionSupportTraceV2` and later uses `DecisionSupportTraceV2Schema.safeParse(job.returnvalue)` to decide whether a completed job can heal a stale row. It lists four evidence fields and says findings link to evidence, but it does not define the trace schema, link to its definition, or explain `trace.timestamps.enqueuedAt` and `trace.timestamps.completedAt`. A fresh reader cannot verify what a valid trace is, what makes it unparseable, or which fields the sweeper copies. This gap affects the recovery contract and eval validation, not only naming.

2. **Severity**: Major
   **Affected Scope**: §2.4 line 98; §6 line 331; §13 line 554 — `investigationJobPayloadSchema`
   **Discrepancy Description & Rationale**: The sweeper is told to validate `request_payload` with `investigationJobPayloadSchema` before any queue call, and §13 says the sweeper rebuilds the job payload through that schema. §5 gives only prose request fields; §6 says a file will contain a job payload schema but does not define or link to the exact schema. The document does not state coordinate format, units, SRID, required fields, or nullable fields. A fresh reader cannot decide which stale PENDING rows count as `payload invalid` or reproduce the canonical request hash.

3. **Severity**: Major
   **Affected Scope**: §3 lines 194–206; §5 lines 294–303; §7 lines 378–385 — MCP, Fare/Analytics/Mobility/Memory MCP, tool names
   **Discrepancy Description & Rationale**: The target never expands MCP, never defines what the four named MCP servers do, and never maps `estimate_fare`, `get_model_info`, `get_trip_summary`, `score_fare_anomaly`, `get_trips_near_point`, and `search_memory` to those servers. The link to `phase-1-mcp-tools.md` is limited to SDK internals. §3 also says the orchestrator, MCP servers, and ML service keep “Phase 2–4 decision behaviour” without saying what that behaviour is. A fresh reader can draw the boxes but cannot understand which process supplies which capability or judge whether the eval tool sets are valid.

4. **Severity**: Major
   **Affected Scope**: §2.4 lines 125 and 128 — `SweepSummary`, `skipped`
   **Discrepancy Description & Rationale**: The matrix says FAILED and COMPLETED rows are “not scanned” but still assigns them the `skipped` count. The next paragraph says `skipped` counts rows deliberately left unchanged, “including queue lookup failures and final-state rows not scanned.” A fresh reader cannot tell whether final-state rows are counted, scanned, or excluded from the tick. That ambiguity affects the internal sweep contract and any test asserting `SweepSummary`.

5. **Severity**: Major
   **Affected Scope**: §8 line 430 — `MemoryClientService`, `rm_memory_search_duration_ms`
   **Discrepancy Description & Rationale**: The metric table names `Worker MemoryClientService` as the only producer of `rm_memory_search_duration_ms`, but no section introduces this service, gives its path, or links to its documentation. §6 names a generic MCP client file and memory integration tests separately; the document never connects them. A fresh reader cannot locate the instrumentation point or know whether the metric covers an MCP call, a local memory store call, or both.

6. **Severity**: Major
   **Affected Scope**: §7 lines 350 and 553; §9 line 461 — `isFixture`, `is_stub`
   **Discrepancy Description & Rationale**: The document says eval tool outputs carry `isFixture: true`, model responses still have `is_stub: false`, and the walkthrough checks `is_stub: false`. It does not define either field, link to the response schema, or say which component emits `is_stub`. A fresh reader cannot tell where to observe the flag or why it counts as evidence rather than an assertion copied from prose.

7. **Severity**: Nit
   **Affected Scope**: §2.4 lines 76–91 and line 160 — `BULLMQ_BACKOFF_DELAY_MS`
   **Discrepancy Description & Rationale**: The configuration table is introduced as the single source of truth in `.env.example`, but it omits `BULLMQ_BACKOFF_DELAY_MS`. Line 160 then uses that variable to explain exponential `1000/2000 ms` BullMQ retries. `.env.example` supplies `1000`, but the target does not say the table is partial. A fresh reader has to leave the stated source of truth to reconcile the retry timing.

8. **Severity**: Nit
   **Affected Scope**: §13 line 580 — `ENABLE_TEST_TOGGLES`
   **Discrepancy Description & Rationale**: The checklist says `ENABLE_TEST_TOGGLES` is unchanged, but the target does not state its purpose, allowed values, or which behavior it gates. `.env.example` only labels it as a test-only toggle off by default. A fresh reader cannot know whether it affects eval forcing, simulated failures, memory behavior, or something else.

9. **Severity**: Nit
   **Affected Scope**: §13 line 574 — cross-reference to §2.3
   **Discrepancy Description & Rationale**: The checklist sends the reader to §2.3 for “startup sweep and validation.” §2.3 is about persistence; startup reconciliation is in §2.4 lines 177 and 183, and validation is in §2.4 line 93. The wrong section reference breaks the document's own navigation path.

10. **Severity**: Nit
    **Affected Scope**: §13 line 597 — metered-vs-haversine skew, `active.json`
    **Discrepancy Description & Rationale**: The final checklist item says metered-vs-haversine skew is documented in `active.json` and surfaced in eval limitations. The target never defines the skew, does not give the `active.json` path, and does not tie it to any of the eight eval cases beyond generic “synthetic” limitations. A fresh reader cannot know which limitation should be present or how to check it.
