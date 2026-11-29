# Technical Design Document: RideMind AI Phase 3 — Memory & Guardrails

* **Author:** Akarsha Fernando
* **Date:** 2026-11-29
* **Status:** Implemented (repo phase numbering is authoritative; see §1)
* **Source of truth for requirements:** `docs/context/blueprint.md` §10, §15–§17;
  `docs/standards/spec-checklist.md` (every item answered in §10).

---

## 1. Phase identity and scope

This document records the phase that this repository calls **Phase 3 — Memory &
Guardrails**. It follows Phase 2 (ADK Orchestrator & Specialist Agents) and precedes
Phase 4 (Fare ML Vertical Slice). The blueprint's §20 order differs; the repo order is
not renumbered here.

**In scope:** a fourth MCP server (`mcp-memory`, `:3004`), Postgres-backed episodic /
semantic / procedural memory with pgvector retrieval, scope-bound access, Redis working
memory with TTL, durable investigation events, and prompt-injection-resistant handling
of retrieved text.

**Out of scope (Phase 4/5):** real fare model training/serving, tenant-aware public API
auth, `agent_runs`/`tool_invocations`/`findings` tables, and a stale-investigation
sweeper. Those remain tracked in `handoffs/handoff.md` §8.

---

## 2. Architecture

```mermaid
flowchart TB
    Worker["Agent Worker (InvestigationProcessor + Orchestrator)"] -->|"typed MCP tools + trusted scope headers"| MemoryMCP["Memory MCP (:3004)"]
    Worker -->|"get/set task state, TTL"| Redis[("Redis 7 — ridemind:working:*:*)"]
    MemoryMCP -->|"raw SQL vector search + scoped CRUD"| DB[("PostgreSQL 16 + pgvector")]
    Worker -->|"durable lifecycle events"| DB
    MemoryMCP -->|"GET /health: SELECT 1"| DB
```

* **Trusted header scope.** `MemoryClientService` builds `x-ridemind-scope-type` and
  `x-ridemind-scope-id` from server-side config. The MCP server parses these headers
  once per request and binds every tool handler to that scope. Tool arguments and model
  output cannot widen it. Missing/invalid headers are rejected with `400`.
* **Retrieved text is untrusted.** `search_memory` and `get_procedure` return text plus
  explicit notes; the orchestrator injects at most three 400-char summaries into the
  specialist prompt as labelled evidence, never as instructions.
* **Best-effort.** All memory I/O in the worker is wrapped in catch/log blocks. A memory
  or Redis outage degrades the investigation to its Phase 2 behaviour and cannot fail it.
  Postgres remains authoritative; Redis working state is a cache.

---

## 3. Data model and migrations

`packages/database/prisma/migrations/1_memory/migration.sql` (extension `vector` first):

| Table | Key / constraints | Purpose |
|---|---|---|
| `memory_items` | `id uuid PK`, scope (`scope_type`, `scope_id`), `memory_type`, `status` (`candidate`/`curated`/`tombstoned`), `valid_from`/`valid_to`, `embedding vector(32)` | Episodic/semantic records. HNSW index on `embedding`; scope/type/status indexes. Only `curated` rows are retrievable. |
| `memory_links` | `(from_id, to_id)` PK with FKs to `memory_items` | Explicit relations between memories. |
| `procedures` | `id uuid PK`, `procedure_id`, `version`, unique `(procedure_id, version)` | Versioned playbooks referenced by ID + version, never by free text. |
| `investigation_events` | `id uuid PK`, `investigation_id`, `event_type`, `created_at` | Durable audit trail of attempts, state transitions and steps. |
| `model_versions` | `model_name`, `version`, `is_active`; partial unique index enforcing one active version per model | Registry for Phase 4's versioned artifact. |

`2_db_defaults/migration.sql` adds `gen_random_uuid()` and `now()` defaults for
`investigations.id` / `updated_at`: Prisma's `@default(uuid())` and `@updatedAt` are
client-side only, so raw SQL inserts otherwise failed (spec-checklist §3).

**Embedding:** `createEmbedding()` is a deterministic 32-dimensional feature hash over
normalised text. It is a local, reproducible stand-in — **not** a trained semantic model.
Prisma cannot express `vector`, so all vector operations use raw SQL with explicit casts;
the type and SRID/units question is N/A for `vector` (no spatial geometry is involved).

---

## 4. MCP contract (stateless Streamable HTTP)

| Tool | Input (required) | Output | Failure mapping |
|---|---|---|---|
| `search_memory` | `query`, optional `memoryTypes`, `limit`, `minSimilarity`, `traceId` | `{scope, count, memories}` | Zod failure → MCP tool error `VALIDATION_ERROR` (400, non-retryable); DB failure → `INTERNAL_ERROR` (500). |
| `save_memory_candidate` | `memoryType`, `title`, `content`, optional metadata/sourceRef/version | `{status:'candidate', memory, note}` — never retrievable until curated | same |
| `get_investigation_history` | `investigationId`, optional `limit` | `{scope, history}` | same |
| `get_procedure` | `procedureId`, optional `version` | `{procedure, note}` (untrusted reference) | same |
| `forget_memory` | `memoryId` | `{memoryId, deleted}`; tombstone removes embedding | same |

* `POST /mcp` only; `GET`/`DELETE /mcp` → `405`. `sessionIdGenerator: undefined` — sessions
  are not required (stateless protocol). A restart loses no state.
* `GET /health` → `200` with `dependency.database: connected`, else `503`.
* Auth: `x-mcp-token` SHA-256 + constant-time compare; duplicate header lines, empty and
  whitespace-only values → `401`. `NODE_ENV=production` refuses to start with an empty
  `MCP_AUTH_TOKEN`; development-only bypass otherwise. Graceful shutdown drains HTTP for
  5s, closes transports then the pool.
* No client-supplied idempotency key: duplicate tool calls create separate reads/writes;
  `save_memory_candidate` stores a new row each time. Lists are bounded by `limit`
  (max enforced by Zod) and ordered deterministically by similarity then `id`.

---

## 5. Failure & recovery

* Every DB query uses `createPgPool()` with `DB_STATEMENT_TIMEOUT_MS` (default 3000ms);
  migrations/seed use their own unrestricted connection.
* The worker's `McpClientService` enforces `MCP_TIMEOUT_MS` per call and reconnects a
  stale transport. Memory failures are logged and swallowed; no retry layer is nested in
  the worker for memory calls.
* Orchestrator steps write best-effort `investigation_events`:
  `ATTEMPT_STARTED`, `ATTEMPT_FAILED`, `STATE_TRANSITION`, `STEP_COMPLETED`. A failure to
  write an event is logged and does not change the investigation outcome.
* If the worker crashes between state writes, the `PROCESSING` row is detectable from the
  event trail; automatic sweeping is **deferred to Phase 5** (documented limitation).
* Retries remain owned by BullMQ (3 attempts, configured backoff), unchanged from Phase 2.

---

## 6. Verification

* `packages/database`: 11 tests, including `memory-repository.spec.ts` guarded by
  `assertSafeTestDatabase` (checks DB name) and cleaning up its own rows.
* `apps/mcp-servers/memory`: 5 tests (scope headers, all five tools, auth/validation).
* `apps/agent-worker`: 70 tests, including memory recall, candidate write, working-memory
  bounds/TTL, and event persistence.
* `pnpm -r test`: 193 tests across 8 packages; `pnpm -r build`: clean.
* API E2E: 9/9, including persisted event types on the happy path.
* Full commands and observed results: `handoffs/handoff.md` §4.

---

## 7. Non-goals / deferred

1. Trained semantic embeddings (feature hashing is explicitly a stand-in).
2. Per-tenant public API authorization (the single `x-api-key` remains).
3. `agent_runs`/`tool_invocations`/`findings` tables and stale-job sweeper.
4. Curated-procedure authoring UI; procedures are versioned rows inserted by operators.

---

## 8. Ops

`docker-compose.yml` defines `mcp-memory` on `127.0.0.1:3004` with `MEMORY_MCP_URL`,
`MEMORY_MCP_PORT` and `WORKING_MEMORY_TTL_SECONDS` in `.env.example`. The worker depends
on a healthy memory server. Startup validation: `DATABASE_URL`, numeric port/timeout/pool
config, and production token requirement. Logs carry `[traceId: …] tool=… durationMs=…
status=…`. No secrets are committed; `.env.example` has dev-only defaults.

---

## 9. Decisions and trade-offs

| Decision | Alternative rejected | Reason |
|---|---|---|
| Deterministic 32-dim feature hash | Trained embedding model | No training corpus/key-free CI; reproducible tests and no new service. |
| Scope from trusted headers | Scope in tool arguments | Model/tool output must not widen access. |
| Stateless MCP server | Stateful sessions | Simpler reconnect/restart; no session expiry state to reconcile. |
| Best-effort memory writes | Fail investigation on memory error | Phase 2 correctness must be preserved when optional memory is down. |
| Raw SQL for vectors | Prisma unsupported-field workaround via model | Prisma has no `vector` type; raw SQL keeps one source of truth for queries. |

---

## 10. Spec-checklist compliance

| Checklist item | Phase 3 answer |
|---|---|
| §1 Each failing step: who records it, caller sees what | Tool errors returned as MCP tool results with `McpToolError`; worker logs and swallows; DB failures surfaced as `503`/`500` from `/health` or tool error. |
| §1 Retry counts/backoff, retryable vs immediate | No memory retries; invalid input/4xx is non-retryable; BullMQ owns investigation retries (3 attempts) unchanged. |
| §1 Retry systems / failure events per attempt vs final | Events are emitted by the worker on each attempt (`ATTEMPT_STARTED`/`ATTEMPT_FAILED`); BullMQ stamps `FAILED` on the final attempt. |
| §1 Pending rows after crash | Event trail exposes stuck `PROCESSING`; automatic sweep deferred to Phase 5 (explicit limitation). |
| §1 Timeout on external calls and DB queries | `MCP_TIMEOUT_MS` per MCP call; `DB_STATEMENT_TIMEOUT_MS` via `createPgPool`; migrations/seed excluded. |
| §1 Crash recovery | Transport reconnect on next call; Redis state key expires via TTL; DB is authoritative. |
| §1 Two-step writes | Memory writes are single-row; no save-then-publish path. Investigation enqueue is unchanged from Phase 0/2. |
| §1 Terminal failure reason | `investigation_events` + `investigations.error_message` record the reason. |
| §2 Endpoint method/path/request/response/status | §4 table; `/health` and `/mcp` documented; state-dependent responses: `candidate` vs `curated`, procedure found vs `null`. |
| §2 Auth/validation/not-found | §4 auth rules; Zod 400 tool errors; `forget_memory` returns `deleted:false` and `get_procedure` returns `null` for absent rows (no HTTP 404 on stateless tool calls). |
| §2 Idempotency | No client key; duplicates create separate records. Unique `(procedure_id, version)` and scoped `memory_links` PK prevent duplicate identity. |
| §2 Lists/pagination/limits | `limit` with Zod bounds; deterministic ordering; no cursor pagination (small bounded result sets). |
| §2 Health endpoint | `GET /health` with DB dependency check. |
| §3 Tables/keys/indexes/constraints | §3 table. |
| §3 ORM type support/workaround | `vector` unsupported by Prisma → raw SQL; `Unsupported("vector(32)")` in schema. |
| §3 ORM-side DB defaults | `2_db_defaults` supplies real DB defaults for raw inserts. |
| §3 Metrics make sense on real dataset | No dataset-derived metrics in Phase 3; memory operates on investigation-scoped rows. |
| §3 Empty results | `search_memory` returns `{count:0, memories:[]}`, `average` over zero rows remains `null` (no average computed here). |
| §3 Dataset/source/fields | N/A — Phase 3 introduces no dataset-backed metric. |
| §3 Seed/import reproducibility | N/A — no seed added; existing 25k CSV seed unchanged. |
| §3 Extensions/migration order | `vector` extension in `1_memory`, then `2_db_defaults`; `prisma migrate deploy`. |
| §3 Spatial types/SRID/units/query | N/A — no geometry; `vector(32)` is a similarity type, not spatial geometry. |
| §4 One source of truth/generation direction | `@ridemind/contracts` Zod schemas → TS types; MCP schemas consumed by server, client and worker. No generated code in Phase 3. |
| §4 Stub/fake outputs labelled | Feature-hash embedding and candidate status are labelled in metadata/notes; no `is_stub` payload added to memory records. |
| §4 Inter-service request/response; caller has inputs | All five tool inputs are in the worker's possession; scope is supplied by trusted config headers, not model output. |
| §4 Version fields | `procedures.version` and `memory_items.version`; MCP server reports version `0.1.0`. |
| §5 Numbers labelled target vs measured | All test counts in §6 are measured; no latency target claimed. |
| §5 Versions/flags verified | Prisma 6.0.1, MCP SDK `^1.32.2`, Node 22 containers / Node 24 host — verified by builds and demo run. |
| §5 Pin major of core tools | `zod ^3`, `@modelcontextprotocol/sdk ^1`, Prisma 6, Express 5. |
| §5 Diagrams render | Mermaid above quotes labels with special characters. |
| §5 Metadata from user | Author/date taken from the user's design docs and session date. |
| §5 Computed values generated by command | `dataset_sha256` in Phase 4 is generated by `sha256_file()` during training and printed by `python3 -m ml.train`. |
| §5 URLs/package names checked | No new URLs; packages installed via pnpm/pip and built successfully. |
| §5 Names match implementation | "Memory MCP", "feature-hash embedding", "candidate/curated" match code. |
| §5 One method per task | `search_memory` is the single retrieval method; `save_memory_candidate` the single write path. |
| §5 No unverified internals | Lifecycle statements are derived from the implemented code, not library claims. |
| §6 Non-goals respected | §7 lists deferred items; no Phase 4/5 code added in Phase 3 commits. |
| §6 Phase names/numbers | Repo Phase 3 throughout; blueprint difference recorded in §1. |
| §6 Phase list defined once | Roadmap lives in README; not reordered. |
| §6 No premature structure | Every table is used by a tool or the worker; `model_versions` was created in Phase 3 and first used in Phase 4 (documented). |
| §6 No second source of truth | Tool schemas only in `@ridemind/contracts`. |
| §6 Revisions keep earlier content | Phase 0–2 design docs unmodified except explicit status/exception closure notes. |
| §7 Health/startup config/request IDs | §8; all MCP logs include `traceId`. |
| §7 Container start commands; root scripts | `mcp-memory` Dockerfile/compose CMD; `pnpm db:migrate`, `db:seed`, `test`, `test:e2e`. |
| §7 Base image OS verified by build | Node 22 bookworm-slim containers built and ran healthy in the demo profile. |
| §7 Infra tests fail loudly | Memory repository tests throw if `assertSafeTestDatabase` fails; E2E aborts on empty trips. |
| §7 Tests refuse wrong DB | `assertSafeTestDatabase` checks database name before destructive writes. |
| §7 Test plan incl. failure path | Unit (embedding/schema), integration (repository/MCP), E2E (events); failure injection via invalid scope/token and env-gated ML toggles. |
| §7 Toggle gated by env | `ENABLE_TEST_TOGGLES=true` required for ML failure simulation. |
| §7 Compose profile/Dockerfiles/healthchecks/network | `docker compose --profile demo config` passes; each service has a Dockerfile, service-hostname URLs and healthchecks. |
| §7 One-command local run | `cp .env.example .env && docker compose --profile demo up -d --build`. |
| §7 Credentials defined once | `.env`/`.env.example`; compose references variables. |
| §7 Fresh clone quickstart | README quickstart with copy-env step; no dataset download. |
| §7 Configurable host ports | `POSTGRES_PORT`, `*_MCP_PORT` in `.env`; README documents matching URL changes. |
| §7 `.env.example`/no secrets | Committed with dev-only defaults; no secrets. |
| §8 Ordered one-commit steps | Phase 3 Steps 1–3 each have a commit and runnable checks (handoff §0). |
| §8 Done-when per step | Recorded in commit history and handoff verification column. |
| Agents: narrow typed tools | Five Zod-validated tools; no SQL/shell exposure. |
| Agents: validate model output | `DecisionSupportTraceV2Schema`/`EvidenceItemSchema` before persistence. |
| Agents: step/token/timeout budgets | `AGENT_MAX_STEPS`, `AGENT_MAX_TOKENS`, `AGENT_TIMEOUT_MS` from Phase 2. |
| Agents: evidence links | Findings/evidence items persisted in `result_summary`. |
| Agents: eval set | Deterministic mock fixtures + E2E assertions (portfolio eval harness deferred to Phase 5). |
| Agents: memory validated/inspectable/deletable | Zod inputs, candidate status, `forget_memory` tombstone. |
| ML: shared features/skew | Answered in the Phase 4 design §10. |
