# Technical Design Document: RideMind AI Phase 1 — Data & MCP Domain Tools

* **Author:** Akarsha Fernando
* **Date:** 2026-11-27
* **Status:** Revised (Post-EGM Review)

---

## 1. Project Phase Roadmap

To maintain alignment across all design and implementation artifacts, Phase 1 builds directly on the Phase 0 baseline (following the 6-phase ordering established in [phase-0-foundation.md](file:///home/sandula-sanchana/Desktop/nest/ridemind-ai/docs/designs/phase-0-foundation.md), which consolidates Blueprint §20's earlier 7-phase numbering):

| Phase | Blueprint Name | Focus | Key Deliverables |
|---|---|---|---|
| **Phase 0** | **Repository and Local Foundation** | **API Foundation** | Monorepo layout, Docker Compose (Postgres + Redis), NestJS API, BullMQ worker, stub ML service, 25k seed (`synthetic_25k.csv`). |
| **Phase 1** | **Data & MCP Domain Tools** *(This Document)* | **Data + Tools** | Typed, bounded MCP servers (`apps/mcp-servers/fare`, `analytics`, `mobility`), PostGIS & aggregate query tools, worker refactored to call MCP tools instead of direct DB/ML calls. |
| **Phase 2** | **ADK Orchestrator & Specialist Agents** | **Multi-Agent Engine** | Google ADK TypeScript runtime, investigation state machine, orchestrator, specialist agents. |
| **Phase 3** | **Memory & Guardrails** | **Memory Layers** | Memory MCP server (`:3004`), long-term episodic/semantic memory, pgvector embeddings, procedural playbooks, injection defenses. |
| **Phase 4** | **Fare ML Vertical Slice** | **Real ML & Analytics** | Real feature preprocessing, scikit-learn model training, FastAPI inference replacing stub. |
| **Phase 5** | **Hardening & Portfolio Demonstration** | **Verification & Polish** | End-to-end integration suite, evaluation harness, stale-investigation sweeper cron, portfolio walk-through. |

---

## 2. The Problem

In Phase 0, `apps/agent-worker` executes investigation work by holding direct PostgreSQL pool connections (`SpatialService` running raw `ST_DWithin` SQL) and making direct HTTP calls to the FastAPI ML stub (`MlClientService` calling `/predict/fare`). That coupling creates three problems before Phase 2 (Google ADK agents) can be built:

1. **No tool boundary for agents:** ADK specialist agents need discrete, typed, schema-validated tools exposed over the Model Context Protocol (MCP), not raw `pg.Pool` instances or internal service classes.
2. **Missing analytical and spatial query capabilities:** Phase 0 only supports a single 500m `ST_DWithin` count/average query. Analysts and future agents cannot query trip summaries, time-period comparisons, fare quantiles, top pickup areas, trip cohorts, pickup hotspots, or area-to-area activity without writing ad-hoc SQL.
3. **Unbounded data access risk:** Without a dedicated MCP gateway layer enforcing Zod argument validation, allowlisted dimensions/metrics, row limits, maximum date ranges, and database statement timeouts, any caller or agent could trigger expensive full-table scans or return oversized payloads.

Phase 1 solves this by extracting all domain data access and ML gateway logic out of `apps/agent-worker` into three independent, typed, bounded MCP servers under `apps/mcp-servers/` (`fare`, `analytics`, and `mobility`), and refactoring `apps/agent-worker` to consume those MCP tools.

---

## 3. Overview

Phase 1 introduces the **Model Context Protocol (MCP)** domain tool layer between `apps/agent-worker` and the underlying data/ML services (`PostgreSQL + PostGIS` and `services/ml-service`).

1. **Three Domain MCP Servers:**
   * **Fare MCP (`apps/mcp-servers/fare`):** Wraps `services/ml-service` (`estimate_fare`, `get_model_info`) and provides bounded, stub-flagged anomaly scoring (`score_fare_anomaly`) and estimate explanation (`explain_fare_estimate`) aligned with Phase 0's stub ML contract (`is_stub: true`).
   * **Analytics MCP (`apps/mcp-servers/analytics`):** Provides read-only, allowlisted aggregate queries over the `trips` table (`get_trip_summary`, `compare_time_periods`, `get_fare_distribution`, `get_top_pickup_areas`, `get_trip_cohort`) with strict date-range bounds, row limits, and `DB_STATEMENT_TIMEOUT_MS` enforcement.
   * **Mobility MCP (`apps/mcp-servers/mobility`):** Provides PostGIS-backed geospatial queries over `trips` (`get_trips_near_point`, `get_pickup_hotspots`, `compare_area_activity`, `calculate_trip_distance`) using `geography(Point, 4326)` for metre-accurate distances and explicit straight-line vs. road-distance labeling.
2. **Worker Refactoring (Temporary Phase 1 Bridge):** The target system architecture (completed in Phase 2) is **BullMQ Worker → ADK Orchestrator → Specialist Agents → MCP Servers**. In Phase 1 (before ADK is introduced), `apps/agent-worker` remains the BullMQ execution manager and removes direct `SpatialService` PostGIS SQL and direct `MlClientService` HTTP calls from `InvestigationProcessor`, replacing them with a temporary, direct `McpClientService` bridge that invokes `mobility` (`get_trips_near_point`) and `fare` (`estimate_fare`) over MCP. This validates the MCP boundary while preserving the existing `DecisionSupportTrace` contract, BullMQ retry classification, and `QueueEvents` terminal failure handling until Phase 2 inserts the ADK orchestrator and specialist agents.
3. **Shared Contracts & Workspace Wiring:** `pnpm-workspace.yaml` is updated to include `"apps/mcp-servers/*"`, and `@ridemind/contracts` exports shared MCP tool input/output Zod schemas, TypeScript types, and the shared `haversineDistanceMiles` utility so servers, the worker, and tests share one source of truth.

---

## 4. Goals and Non-Goals

### 4.1 Goals
* **Workspace & Package Structure:** Register `apps/mcp-servers/*` in `pnpm-workspace.yaml` and create three buildable, testable TypeScript MCP server packages: `apps/mcp-servers/fare`, `apps/mcp-servers/analytics`, and `apps/mcp-servers/mobility`.
* **Typed, Bounded Domain Tools:** Implement all 13 initial tools from Blueprint Section 9 across the three servers with server-side Zod input validation, allowlisted filter/grouping dimensions, maximum row/batch limits, maximum date-range bounds, `DB_STATEMENT_TIMEOUT_MS` on all DB queries, and `ML_TIMEOUT_MS` on all ML HTTP calls.
* **No Free-Form SQL or Shell:** Enforce parameterized SQL queries and fixed query templates in `analytics` and `mobility`; never expose `execute_sql`, shell, filesystem, or arbitrary HTTP tools.
* **Decoupled Agent Worker:** Remove direct PostGIS queries (`SpatialService`) and direct ML HTTP calls (`MlClientService`) from `apps/agent-worker`, routing `InvestigationProcessor` through MCP tool calls while keeping Phase 0's `POST /api/v1/investigations` and `GET /api/v1/investigations/:id` E2E behavior and `DecisionSupportTrace` shape intact.
* **Stub Transparency & Provenance:** Every tool response includes provenance metadata (`dataset: "synthetic_25k.csv"` for DB-backed tools, `searchRadiusMeters`, `model_version` / `baseline_ref`, and `is_stub: true` where backed by the Phase 0 ML stub or heuristic rules) and explicit units (`USD`, `miles`, `meters`, `minutes`).
* **Operational Readiness:** Each MCP server exposes `GET /health`, validates environment config at startup, logs `traceId` for correlation, handles graceful HTTP-before-pool shutdown, and runs both in host dev mode (`pnpm dev`) and inside Docker Compose (`--profile demo`, including a smoke check exercising `mcp-analytics`).

### 4.2 Non-Goals
* **Memory MCP & pgvector (Phase 3):** `apps/mcp-servers/memory`, vector embeddings, `memory_items` tables, and semantic retrieval are out of scope and deferred to Phase 3.
* **ADK Orchestrator & Specialist Agents (Phase 2):** No Google ADK runtime, LLM calls, prompt templates, or multi-agent delegation state machine in Phase 1.
* **Real ML Training & Inference (Phase 4):** No scikit-learn training, feature pipelines, `ModelRegistry` tables, or replacement of the Phase 0 FastAPI ML stub. `score_fare_anomaly` and `explain_fare_estimate` use bounded deterministic/rule-based logic over the Phase 0 stub and are explicitly flagged `is_stub: true`.
* **External Routing Providers:** No Google Maps, OSRM, or road-network distance APIs; `calculate_trip_distance` computes straight-line Haversine distance and labels it as such.
* **Stale-Investigation Sweeper (Phase 5):** Automated cron recovery of `PENDING`/`PROCESSING` rows remains deferred to Phase 5.
* **Public API Expansion:** `apps/api` continues to expose Phase 0 endpoints only; no new public REST endpoints for analytics or synchronous fare estimates are added in Phase 1.

---

## 5. Open Questions

*No open architectural questions remain. Resolved decisions:*
* **MCP Transport:** Stateless Streamable HTTP (`sessionIdGenerator: undefined`, `POST /mcp`) on independent networked MCP services (`3001`, `3002`, `3003`) — selected by author.
* **Fare MCP Stub Coverage:** Deterministic stubs inside `apps/mcp-servers/fare` (`is_stub: true`), keeping `services/ml-service` unchanged until Phase 4 — selected by author.

---

## 6. Critical User Journeys (CUJs)

### CUJ 1: Investigation Execution via MCP Tools
* **Given**: PostgreSQL has run migrations (the `trips` table and indexes exist), the `trips` table is either seeded with `synthetic_25k.csv` or populated with the small deterministic test fixture (see §7.7), Redis is running, `services/ml-service` is healthy, and the three MCP servers (`fare`, `analytics`, `mobility`) are running and healthy.
* **When**: A client submits `POST /api/v1/investigations` with valid Manhattan pickup/dropoff coordinates, timestamp, and passenger count.
* **Then**: `apps/agent-worker` dequeues the job, invokes `mobility` (`get_trips_near_point`) and `fare` (`estimate_fare`) over MCP (with zero direct DB `trips` queries or direct `ml-service` HTTP calls in `agent-worker`), persists a `COMPLETED` `DecisionSupportTrace` matching the Phase 0 contract, and `GET /api/v1/investigations/:id` returns `200 OK`.

### CUJ 2: Bounded Analytical & Spatial Tool Invocation
* **Given**: The `analytics` and `mobility` MCP servers are running against a PostgreSQL instance with migrations applied and the `trips` table populated (full seed or test fixture).
* **When**: An MCP client (integration test, smoke check, or MCP Inspector) calls `get_trip_summary`, `compare_time_periods`, `get_fare_distribution`, `get_top_pickup_areas`, `get_trip_cohort`, `get_pickup_hotspots`, `compare_area_activity`, or `calculate_trip_distance` with valid bounded parameters.
* **Then**: The server validates arguments with Zod, executes parameterized SQL within `DB_STATEMENT_TIMEOUT_MS`, enforces row limits, returns typed JSON with units and provenance (returning `null` for averages/quantiles/deltas over zero matching rows), and rejects out-of-bounds inputs (e.g., date range `> 31` days, invalid coordinates, `minFare > maxFare`, unallowlisted `sortBy`) with a structured validation error without hitting the database.

### CUJ 3: Downstream Failure Propagation Through MCP
* **Given**: `ENABLE_TEST_TOGGLES=true` and `SIMULATE_FAILURE="500"` or `"timeout"` on `services/ml-service`, or an MCP server is unreachable.
* **When**: `apps/agent-worker` processes an investigation job and calls `fare` MCP `estimate_fare`.
* **Then**: The `fare` MCP server classifies ML 5xx/timeouts as retryable tool errors and ML 4xx/validation failures as non-retryable tool errors; `apps/agent-worker` retries transient MCP/ML errors up to 3 attempts with backoff, halts immediately via `UnrecoverableError` on validation/4xx/401/-32602 errors, and records `FAILED` with the failure reason in PostgreSQL via `QueueEvents`.

---

## 7. Technical Plan (Architecture)

### 7.1 System Architecture & Data Flow

The target end-state architecture is **BullMQ Worker → ADK Orchestrator → Specialist Agents → MCP Servers**. Phase 1 inserts three independent **Stateless Streamable HTTP MCP servers** between `apps/agent-worker` and the backing stores (`PostgreSQL + PostGIS` and `services/ml-service`). As a **temporary Phase 1 bridge** (prior to Phase 2 ADK integration), `apps/agent-worker` calls `fare` and `mobility` directly via `McpClientService` instead of holding raw `trips` DB pools or calling `ml-service` over HTTP; it retains only its Prisma connection for `investigations` state transitions (`PROCESSING`, `COMPLETED`, `FAILED`) and `QueueEvents` failure recording.

```mermaid
flowchart TB
    Client["REST Client / curl"] -->|"POST /api/v1/investigations"| API["NestJS API (apps/api)"]
    API -->|"Persist PENDING"| DB[("PostgreSQL 16 + PostGIS 3.4")]
    API -->|"Enqueue Job"| Redis[("Redis 7 / BullMQ")]

    Redis -->|"Dequeue Job"| Worker["Agent Worker (apps/agent-worker)"]
    Worker -->|"Update Investigation Status"| DB

    Worker -->|"Phase 1 Temp Bridge: MCP :3001/mcp"| FareMCP["Fare MCP (apps/mcp-servers/fare)"]
    Worker -->|"Phase 1 Temp Bridge: MCP :3003/mcp"| MobilityMCP["Mobility MCP (apps/mcp-servers/mobility)"]
    Worker -.->|"Phase 2 Target"| ADK["ADK Orchestrator -> Specialist Agents"]
    ADK -.->|"MCP :3001/mcp"| FareMCP
    ADK -.->|"MCP :3002/mcp"| AnalyticsMCP["Analytics MCP (apps/mcp-servers/analytics)"]
    ADK -.->|"MCP :3003/mcp"| MobilityMCP

    FareMCP -->|"POST /predict/fare, GET /models/info"| ML["FastAPI ML Stub (services/ml-service :8000)"]
    AnalyticsMCP -->|"Parameterized Read-Only SQL (DB_STATEMENT_TIMEOUT_MS)"| DB
    MobilityMCP -->|"PostGIS Spatial SQL (DB_STATEMENT_TIMEOUT_MS)"| DB
```

### 7.2 Component Boundaries & Workspace Layout

`pnpm-workspace.yaml` currently lists `"apps/*"`, which only matches one directory level. Expanding it to include `"apps/mcp-servers/*"` registers the three MCP servers.

* **`packages/contracts` (`@ridemind/contracts`):** *(established in Phase 0; replaces `packages/shared-types` in Blueprint §7)*
  * Single source of truth for MCP tool input/output Zod schemas, TypeScript types (`z.infer`), `McpToolError` / `CallToolResult` schemas, and the shared `haversineDistanceMiles` utility (`EARTH_RADIUS_MILES = 3958.8`).
  * Continues to export `openapi-typescript` generated types from `services/ml-service` (`ml-contracts.ts`) and BullMQ job/trace types (`queue-contracts.ts`).
* **`packages/database` (`@ridemind/database`):**
  * `createPgPool()` adds `connectionTimeoutMillis: 2000`, `max: parseInt(process.env.DB_POOL_MAX ?? '5', 10)`, and `idleTimeoutMillis: 30000` alongside `statement_timeout`.
  * `seed.ts` explicitly passes `statementTimeoutMs: 0` to `createPgPool()` so seeding is never aborted by `DB_STATEMENT_TIMEOUT_MS`.
* **`apps/mcp-servers/fare` (`@ridemind/mcp-fare`, port `3001`):**
  * Exposes 4 Fare domain tools over stateless MCP Streamable HTTP (`POST /mcp`) and `GET /health`.
  * Calls `services/ml-service` via `ML_SERVICE_URL` with `ML_TIMEOUT_MS` (default `3000ms`).
  * Implements `explain_fare_estimate` and `score_fare_anomaly` deterministically in TypeScript (`is_stub: true`) without touching PostgreSQL (Blueprint §6.1's `Fare MCP → DB` edge is deferred to Phase 4 when `model_versions`/`model_runs` are introduced) and without modifying `services/ml-service`.
* **`apps/mcp-servers/analytics` (`@ridemind/mcp-analytics`, port `3002`):**
  * Exposes 5 bounded aggregate/cohort tools over `trips` using `createPgPool()` (`statement_timeout = DB_STATEMENT_TIMEOUT_MS`, default `3000ms`), registering `pool.on('error', ...)`.
  * Uses fixed parameterized SQL templates and allowlisted filter/grouping enums. Never accepts raw SQL strings.
* **`apps/mcp-servers/mobility` (`@ridemind/mcp-mobility`, port `3003`):**
  * Exposes 4 PostGIS spatial and distance tools over `trips` using `createPgPool()` (`statement_timeout = DB_STATEMENT_TIMEOUT_MS`, default `3000ms`), registering `pool.on('error', ...)`.
  * Enforces `geography(Point, 4326)` for metre-accurate radius queries (`ST_DWithin`) and explicitly labels `calculate_trip_distance` as straight-line Haversine distance.
* **`apps/agent-worker`:**
  * Removes `src/services/spatial.service.ts`, `src/services/ml-client.service.ts`, and `src/common/utils/haversine.ts`.
  * Adds `src/services/mcp-client.service.ts` using `@modelcontextprotocol/sdk` (`^1.32.2`):
    * `import { Client } from '@modelcontextprotocol/sdk/client/index.js';`
    * `import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';`
  * Connects lazily per server on first tool call (with automatic transport re-initialization if a server restarts) and enforces `MCP_TIMEOUT_MS` (default `5000ms`).
  * `InvestigationProcessor` calls `mobility` (`get_trips_near_point`) and `fare` (`estimate_fare`), mapping responses into the unchanged `DecisionSupportTrace` schema.

### 7.3 MCP Transport, Auth & Health Contract

#### SDK Version Decision: v1 Maintenance Line vs. v2 Stable Packages
* **v1 Maintenance Line (`@modelcontextprotocol/sdk` `^1.32.2`):** Monolithic package bundling client, server, and `StreamableHTTPServerTransport` / `StreamableHTTPClientTransport`; receives critical bug fixes and security patches.
* **v2 Stable Packages (`@modelcontextprotocol/server`, `@modelcontextprotocol/client`, `@modelcontextprotocol/core`, `@modelcontextprotocol/express`, `@modelcontextprotocol/node`):** Modular split aligned with the 2026-07-28 MCP specification revision, adopting Standard Schema (Zod v4+, Valibot, ArkType) and stateless-by-default HTTP adapters.
* **Compatibility & Blocker Analysis:** v2 is preferred *if* interoperability with `@google/adk`'s `MCPToolset` over Streamable HTTP is verified. However, `@google/adk` is not yet installed in this repository (deferred to Phase 2), so live `MCPToolset` ↔ v2 server interoperability is **unverified**. Upstream `@google/adk` (`google/adk-js`) targets `@modelcontextprotocol/sdk` `^1.x` for `MCPToolset` / `MCPSessionManager`, and this monorepo (`apps/api`, `@ridemind/contracts`) currently pins `zod: ^3.24.1` (whereas v2 Standard Schema examples target Zod v4+, and mixing Zod v3/v4 in pnpm triggers `TS2589` type instantiation errors).
* **Decision (Tracked Exception):** Phase 1 pins `@modelcontextprotocol/sdk` `^1.32.2` as a **temporary, explicitly tracked exception** (alongside `express` `^5.3.0`, matching `@types/express: ^5.0.0` in `apps/api`). **ADK compatibility is not claimed as verified in Phase 1.** When `@google/adk` is installed in Phase 2, an entry-gate integration test must verify `MCPToolset` over Streamable HTTP and evaluate migrating `apps/mcp-servers/*` to the v2 modular packages (and Zod v4 if compatible).

  > **Resolution (Phase 2, 2026-11-29):** the entry gate was executed and the
  > `MCPToolset` path was **deliberately not adopted**. Phase 2 uses
  > `AdkMcpToolAdapter` + `McpClientService` (`@modelcontextprotocol/sdk` `^1.32.2`,
  > Streamable HTTP) to expose each contract-defined MCP tool as an ADK
  > `FunctionDeclaration`. Unit tests, the full 9-case API E2E suite and the live
  > Docker demo all pass over that path, so the interoperability requirement is met
  > without an `MCPToolset` gate test or a v2/Zod-4 migration. The v1 SDK pin is
  > therefore **accepted, not pending**: see `phase-2-adk-agents.md` §5.1. Revisit only
  > if the platform needs ADK-managed MCP sessions.

* Server imports:
  ```typescript
  import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
  import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
  ```
* **Stateless Streamable HTTP Mode:** All three servers instantiate `new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })` per request in `POST /mcp` (no in-memory `mcp-session-id` state, ensuring container restarts never break worker sessions). `GET /mcp` and `DELETE /mcp` return `405 Method Not Allowed` (`{ "error": "Method Not Allowed", "message": "Stateless MCP server supports POST /mcp only" }`).
* **Request Size Cap:** `express.json({ limit: '64kb' })` rejects oversized MCP payloads with `413 Payload Too Large`.
* **Endpoints per Server:**
  1. `GET /health` (unauthenticated): Runs a lightweight dependency check (`SELECT 1` for `analytics`/`mobility`; `GET ${ML_SERVICE_URL}/health` with `1000ms` timeout for `fare`) and returns `200 OK` (`status: "healthy"`) or `503 Service Unavailable` (`status: "unhealthy"`). Note: Fare MCP `/health` checks `ml-service` process liveness only and is intentionally unaffected by `SIMULATE_FAILURE` toggles on `POST /predict/fare`.
     ```json
     {
       "status": "healthy",
       "service": "mcp-mobility",
       "dependency": { "postgres": "connected" },
       "timestamp": "2026-11-27T13:30:00.000Z"
     }
     ```
  2. `POST /mcp`: Standard MCP Streamable HTTP JSON-RPC endpoint.
* **Internal Auth (`MCP_AUTH_TOKEN`):**
  * **Startup Guard:** If `NODE_ENV === 'production'` and `MCP_AUTH_TOKEN.trim().length === 0`, the server throws at startup and refuses to boot.
  * **Development-Only Bypass:** Explicitly **development-only** — when `NODE_ENV !== 'production'` and `MCP_AUTH_TOKEN.trim().length === 0`, auth middleware is skipped to support local host-mode MCP Inspector and dev testing.
  * **Header Validation & Constant-Time Verification:** When `MCP_AUTH_TOKEN.trim().length > 0`, `POST /mcp` requires exactly one `x-mcp-token: <token>` header:
    * **Missing Headers:** If `req.headers['x-mcp-token']` is `undefined`, reject immediately with `401 Unauthorized`.
    * **Duplicate Headers:** Use `req.headersDistinct['x-mcp-token']` (Express/Node.js ≥ 18.3) to obtain the array of all `x-mcp-token` values. If `headersDistinct['x-mcp-token']` has length ≠ 1, reject with `401 Unauthorized` before hashing. This correctly detects two separate `x-mcp-token:` header lines sent by an HTTP client (which `req.headers['x-mcp-token']` would silently concatenate with `, `).
    * **Empty/Whitespace-Only:** If the single value is empty or whitespace-only (`value.trim().length === 0`), reject with `401 Unauthorized`.
    * **Constant-Time Comparison:** Both the configured token and the single incoming header value are SHA-256 hashed to 32-byte digests and compared via `crypto.timingSafeEqual` (avoiding `RangeError` on mismatched lengths). Mismatches return `401 Unauthorized`:
      ```json
      { "error": "Unauthorized", "message": "Invalid or missing x-mcp-token" }
      ```
  * `McpClientService` passes `{ requestInit: { headers: { 'x-mcp-token': token } } }` to `StreamableHTTPClientTransport` when `MCP_AUTH_TOKEN` is non-empty.
* **Observability & Trace Correlation:**
  * Every tool input schema inherits `traceId: z.string().min(1).max(128).optional()`. When omitted, the server generates `crypto.randomUUID()` as the fallback `traceId`.
  * Servers log `[<service>] [traceId: <id>] tool=<name> durationMs=<ms> status=<ok|error>` to stdout.
* **Graceful Shutdown Order (`SIGINT` / `SIGTERM`):**
  1. `httpServer.close()` stops accepting new HTTP connections.
  2. Active connections are drained up to `5000ms`, then `httpServer.closeAllConnections()` forces idle sockets closed.
  3. Only after HTTP draining completes, DB-backed servers run `await pool.end()`.

### 7.4 Tool Catalogue, Bounds, SQL & Contracts

All tool inputs are validated server-side with Zod schemas from `@ridemind/contracts` (even if the caller already validated them). Common Zod primitives in `packages/contracts/src/mcp/common.ts`:

```typescript
export const TraceIdSchema = z.string().min(1).max(128).optional();
export const LatitudeSchema = z.number().min(-90).max(90);
export const LongitudeSchema = z.number().min(-180).max(180);
export const IsoUtcDatetimeSchema = z.string().datetime({ offset: true }); // ISO-8601 UTC

export const MAX_DATE_RANGE_DAYS = 31;
export const MAX_DATE_RANGE_MS = MAX_DATE_RANGE_DAYS * 24 * 60 * 60 * 1000;

export const DateRangeSchema = z.object({
  startDate: IsoUtcDatetimeSchema,
  endDate: IsoUtcDatetimeSchema,
}).refine(
  (d) => Date.parse(d.startDate) < Date.parse(d.endDate),
  { message: 'startDate must be strictly before endDate' },
).refine(
  (d) => Date.parse(d.endDate) - Date.parse(d.startDate) <= MAX_DATE_RANGE_MS,
  { message: `Date range must not exceed ${MAX_DATE_RANGE_DAYS} days` },
);

export const PaginationSchema = z.object({
  limit: z.number().int().min(1).max(100).default(20),
  offset: z.number().int().min(0).default(0),
});
```

**Common Data & Empty-Result Rules:**
* **Dataset & Units:** DB-backed tools query `trips` seeded from `synthetic_25k.csv` (2015 NYC TLC Manhattan sample). All columns (`pickup_datetime`, `dropoff_datetime`, `passenger_count`, `trip_distance`, `fare_amount`, `pickup_location`, `dropoff_location`) are `NOT NULL` in `0_init/migration.sql`. `trip_distance` is in **miles** (odometer/taximeter road distance); `fare_amount` is in **USD**.
* **Numeric Precision:** `DECIMAL(10,2)` columns returned by `pg` as strings are explicitly cast `::float` (`float8`, ~15-digit precision — accepted for analytical summaries and cohorts).
* **Date Filtering & Timezone Mapping (NYC Wall-Clock Ranges):**

  **Query contract:** Phase 1 date-bounded tools accept ISO-8601 `timestamptz` parameters (`startDate`, `endDate`) and interpret them as **NYC wall-clock range endpoints**. The SQL converts each `timestamptz` parameter to its `America/New_York` wall-clock representation and compares against the naive `TIMESTAMP(3)` column:
  ```sql
  pickup_datetime >= ($1::timestamptz AT TIME ZONE 'America/New_York')
    AND pickup_datetime < ($2::timestamptz AT TIME ZONE 'America/New_York')
  ```
  This means the tools filter trips whose **local NYC wall-clock pickup time** falls within the half-open interval `[startDate converted to NYC, endDate converted to NYC)`.

  **Why not absolute UTC-instant ranges:** Because `trips.pickup_datetime` is `TIMESTAMP(3)` (without time zone) storing naive New York local wall-clock timestamps from `synthetic_25k.csv`, the column does not encode UTC offsets. Converting both UTC endpoints to naive local timestamps cannot correctly represent an arbitrary UTC interval that spans the autumn DST fall-back repeated hour (`01:00–01:59 America/New_York` occurs twice on the first Sunday of November). Specifically:
  * During the fall-back, two distinct UTC instants (e.g., `2015-11-01T05:30:00Z` EDT and `2015-11-01T06:30:00Z` EST) both convert to the same naive local time `01:30:00`. A query over the UTC interval `[2015-11-01T05:30:00Z, 2015-11-01T06:30:00Z)` — which spans exactly 60 real minutes — converts to the degenerate local interval `[01:30, 01:30)` (empty), because both endpoints map to the same wall-clock value. The query returns zero rows despite trips existing in that absolute time range.
  * Phase 1 does **not** claim to support unrestricted UTC-instant filtering. Callers wanting absolute UTC precision during the repeated DST hour must be aware that results may be incomplete or empty.
  * Fixing this requires migrating `pickup_datetime` to `timestamptz` (storing the original UTC offset), which is out of scope for Phase 1.

  `trips.pickup_datetime` is unindexed in Phase 0/1 (acceptable at 25k rows under `DB_STATEMENT_TIMEOUT_MS=3000`; add a B-tree index if dataset volume grows).
* **Empty Results:** `COUNT` returns `0`; `AVG`, `MIN`, `MAX`, quantiles (`p10`, `p50`, `p90`, `p99`), and comparison deltas over nullable averages return `null` (never `0`); list/cohort arrays return `[]`.

---

#### A. Fare MCP (`apps/mcp-servers/fare`, port `3001`)

1. **`estimate_fare`**
   * **Input Schema:**
     ```typescript
     export const EstimateFareInputSchema = z.object({
       traceId: TraceIdSchema,
       pickup_latitude: LatitudeSchema,
       pickup_longitude: LongitudeSchema,
       dropoff_latitude: LatitudeSchema,
       dropoff_longitude: LongitudeSchema,
       pickup_datetime: IsoUtcDatetimeSchema,
       passenger_count: z.number().int().min(1).max(8),
       trip_distance_miles: z.number().gt(0).max(500).optional(),
     });
     ```
     *Note:* If `trip_distance_miles` is omitted, the server computes `haversineDistanceMiles(...)` from `@ridemind/contracts`. If `computedDistance <= 0` (i.e. `pickup == dropoff`) or `> 500`, it returns `VALIDATION_ERROR` (`retryable: false`) before calling `ml-service`.
   * **Backing:** Calls `POST ${ML_SERVICE_URL}/predict/fare` (`ML_TIMEOUT_MS`).
   * **Output Contract:**
     ```typescript
     export interface EstimateFareOutput {
       model_version: string;
       base_fare: number;
       currency: 'USD';
       confidence_score: number;
       is_stub: boolean;
       calculated_features: {
         trip_distance_miles: number;
         is_peak_hour: boolean;
       };
     }
     ```

2. **`get_model_info`**
   * **Input Schema:** `z.object({ traceId: TraceIdSchema })`
   * **Backing:** Calls `GET ${ML_SERVICE_URL}/models/info` (`ML_TIMEOUT_MS`).
   * **Output Contract:**
     ```typescript
     export interface GetModelInfoOutput {
       model_name: string;
       active_version: string;
       model_type: string;
       is_stub: boolean;
       supported_regions: string[];
     }
     ```

3. **`explain_fare_estimate`**
   * **Input Schema:**
     ```typescript
     export const ExplainFareEstimateInputSchema = z.object({
       traceId: TraceIdSchema,
       pickup_datetime: IsoUtcDatetimeSchema,
       trip_distance_miles: z.number().gt(0).max(500),
       passenger_count: z.number().int().min(1).max(8),
       predicted_fare: z.number().min(0),
     });
     ```
   * **Backing:** Deterministic TypeScript heuristic (`is_stub: true`): evaluates distance contribution and weekday peak-hour flag (`16:00–20:00`).
   * **Output Contract:**
     ```typescript
     export interface ExplainFareEstimateOutput {
       explanation_method: 'stub_heuristic_factors';
       is_stub: true;
       currency: 'USD';
       predicted_fare: number;
       factors: Array<{
         feature: string;
         value: string | number | boolean;
         impact: 'positive' | 'neutral';
         description: string;
       }>;
       limitations: string[];
     }
     ```

4. **`score_fare_anomaly`**
   * **Input Schema:**
     ```typescript
     export const ScoreFareAnomalyInputSchema = z.object({
       traceId: TraceIdSchema,
       trips: z.array(z.object({
         trip_id: z.string().min(1).max(128).optional(),
         fare_amount: z.number().min(0),
         trip_distance_miles: z.number().gt(0).max(500),
         pickup_datetime: IsoUtcDatetimeSchema,
       })).min(1).max(20),
     });
     ```
   * **Backing:** Deterministic rule-based checks (`is_stub: true`): `FARE_PER_MILE_LOW` (`< 1.5 USD/mi`), `FARE_PER_MILE_HIGH` (`> 15.0 USD/mi`), `BELOW_BASE_MINIMUM` (`< $2.50`), `EXTREME_FARE` (`> $250`).
   * **Output Contract:**
     ```typescript
     export interface ScoreFareAnomalyOutput {
       baseline_ref: 'stub_heuristic_v1';
       is_stub: true;
       currency: 'USD';
       results: Array<{
         trip_id: string | null;
         anomaly_score: number; // 0..1
         is_anomalous: boolean;
         reason_codes: Array<'FARE_PER_MILE_LOW' | 'FARE_PER_MILE_HIGH' | 'BELOW_BASE_MINIMUM' | 'EXTREME_FARE'>;
       }>;
     }
     ```

---

#### B. Analytics MCP (`apps/mcp-servers/analytics`, port `3002`)

1. **`get_trip_summary`**
   * **Input Schema:**
     ```typescript
     export const FareFilterSchema = z.object({
       minFare: z.number().min(0).optional(),
       maxFare: z.number().min(0).optional(),
     }).refine(
       (f) => f.minFare === undefined || f.maxFare === undefined || f.minFare <= f.maxFare,
       { message: 'minFare must be <= maxFare' },
     );

     export const GetTripSummaryInputSchema = DateRangeSchema.and(FareFilterSchema).and(z.object({
       traceId: TraceIdSchema,
       passengerCount: z.number().int().min(1).max(8).optional(),
     }));
     ```
   * **SQL:**
     ```sql
     SELECT
       COUNT(*)::int AS "tripCount",
       AVG(fare_amount)::float AS "avgFareUsd",
       AVG(trip_distance)::float AS "avgDistanceMiles",
       AVG(EXTRACT(EPOCH FROM (dropoff_datetime - pickup_datetime)) / 60.0)::float AS "avgDurationMinutes"
     FROM trips
     WHERE pickup_datetime >= ($1::timestamptz AT TIME ZONE 'America/New_York')
       AND pickup_datetime < ($2::timestamptz AT TIME ZONE 'America/New_York')
       AND ($3::numeric IS NULL OR fare_amount >= $3)
       AND ($4::numeric IS NULL OR fare_amount <= $4)
       AND ($5::int IS NULL OR passenger_count = $5);
     ```
   * **Output Contract:**
     ```typescript
     export interface GetTripSummaryOutput {
       dataset: 'synthetic_25k.csv';
       units: { fare: 'USD'; distance: 'miles'; duration: 'minutes' };
       tripCount: number;
       avgFareUsd: number | null;
       avgDistanceMiles: number | null;
       avgDurationMinutes: number | null;
     }
     ```

2. **`compare_time_periods`**
   * **Input Schema:**
     ```typescript
     export const CompareTimePeriodsInputSchema = z.object({
       traceId: TraceIdSchema,
       periodA: DateRangeSchema,
       periodB: DateRangeSchema,
     });
     ```
   * **Execution:** Runs `get_trip_summary` SQL (using `($1::timestamptz AT TIME ZONE 'America/New_York')`) for `periodA` and `periodB` concurrently via `Promise.all`. Note: `Promise.all` rejects on the first failure without cancelling the sibling PostgreSQL query; each in-flight query remains bounded by `DB_STATEMENT_TIMEOUT_MS` (`3000ms`) and releases its pool connection upon completion or SQLSTATE `57014` (`pg_cancel_backend` is not needed at 25k rows/`DB_POOL_MAX=5`).
   * **Output Contract:**
     ```typescript
     export interface CompareTimePeriodsOutput {
       dataset: 'synthetic_25k.csv';
       units: { fare: 'USD'; distance: 'miles'; duration: 'minutes' };
       periodA: Omit<GetTripSummaryOutput, 'dataset' | 'units'>;
       periodB: Omit<GetTripSummaryOutput, 'dataset' | 'units'>;
       deltas: {
         tripCountDelta: number; // periodB.tripCount - periodA.tripCount
         avgFareDelta: number | null; // null if either period has tripCount === 0
         avgDistanceDelta: number | null;
         avgDurationDelta: number | null;
       };
     }
     ```

3. **`get_fare_distribution`**
   * **Input Schema:**
     ```typescript
     export const GetFareDistributionInputSchema = DateRangeSchema.and(z.object({
       traceId: TraceIdSchema,
       passengerCount: z.number().int().min(1).max(8).optional(),
     }));
     ```
   * **SQL:**
     ```sql
     SELECT
       COUNT(*)::int AS "tripCount",
       MIN(fare_amount)::float AS "minFareUsd",
       MAX(fare_amount)::float AS "maxFareUsd",
       AVG(fare_amount)::float AS "avgFareUsd",
       PERCENTILE_CONT(ARRAY[0.1, 0.5, 0.9, 0.99]) WITHIN GROUP (ORDER BY fare_amount)::float[] AS "quantiles"
     FROM trips
     WHERE pickup_datetime >= ($1::timestamptz AT TIME ZONE 'America/New_York')
       AND pickup_datetime < ($2::timestamptz AT TIME ZONE 'America/New_York')
       AND ($3::int IS NULL OR passenger_count = $3);
     ```
     *Note:* On 0 matching rows, PostgreSQL returns scalar `NULL` for `quantiles`; the service maps `quantiles === null` to `{ p10: null, p50: null, p90: null, p99: null }`.
   * **Output Contract:**
     ```typescript
     export interface GetFareDistributionOutput {
       dataset: 'synthetic_25k.csv';
       unit: 'USD';
       tripCount: number;
       minFareUsd: number | null;
       maxFareUsd: number | null;
       avgFareUsd: number | null;
       quantiles: {
         p10: number | null;
         p50: number | null;
         p90: number | null;
         p99: number | null;
       };
     }
     ```

4. **`get_top_pickup_areas`**
   * **Input Schema:**
     ```typescript
     export const GetTopPickupAreasInputSchema = DateRangeSchema.and(z.object({
       traceId: TraceIdSchema,
       gridPrecision: z.union([z.literal(0.005), z.literal(0.01), z.literal(0.02)]).default(0.01),
       limit: z.number().int().min(1).max(100).default(10),
       sortBy: z.enum(['trip_count', 'avg_fare']).default('trip_count'),
     }));
     ```
   * **SQL (fixes P0 `ROUND` bug using `ST_SnapToGrid` on `geometry(Point, 4326)`):**
     Two static parameterized templates selected by allowlisted `sortBy` (`ORDER BY "tripCount" DESC, "centerLat" ASC, "centerLon" ASC` or `ORDER BY "avgFareUsd" DESC, "tripCount" DESC`):
     ```sql
     SELECT
       ST_Y(ST_SnapToGrid(pickup_location::geometry, $3))::float AS "centerLat",
       ST_X(ST_SnapToGrid(pickup_location::geometry, $3))::float AS "centerLon",
       COUNT(*)::int AS "tripCount",
       AVG(fare_amount)::float AS "avgFareUsd"
     FROM trips
     WHERE pickup_datetime >= ($1::timestamptz AT TIME ZONE 'America/New_York')
       AND pickup_datetime < ($2::timestamptz AT TIME ZONE 'America/New_York')
     GROUP BY ST_SnapToGrid(pickup_location::geometry, $3)
     ORDER BY "tripCount" DESC, "centerLat" ASC, "centerLon" ASC
     LIMIT $4;
     ```
     *Spatial Note:* Casting `pickup_location::geometry` preserves SRID 4326 in **degrees** and bypasses `trips_pickup_location_idx` (filtered instead by `pickup_datetime`). Degree cells are anisotropic: at NYC latitude (~40.75°N), `0.01°` is `~1.11 km` N–S by `~0.84 km` E–W. `ST_SnapToGrid` returns the snapped grid point.
   * **Output Contract:**
     ```typescript
     export interface GetTopPickupAreasOutput {
       dataset: 'synthetic_25k.csv';
       unit: 'USD';
       gridPrecisionDegrees: 0.005 | 0.01 | 0.02;
       areas: Array<{
         centerLat: number;
         centerLon: number;
         tripCount: number;
         avgFareUsd: number;
       }>; // [] when 0 matching rows
     }
     ```

5. **`get_trip_cohort`**
   * **Input Schema:**
     ```typescript
     export const GetTripCohortInputSchema = DateRangeSchema
       .and(FareFilterSchema)
       .and(PaginationSchema)
       .and(z.object({ traceId: TraceIdSchema }));
     ```
   * **SQL (single-query `COUNT(*) OVER()` so DB stays `<= 3000ms`):**
     ```sql
     SELECT
       id,
       pickup_datetime AS "pickupDatetime",
       dropoff_datetime AS "dropoffDatetime",
       passenger_count::int AS "passengerCount",
       trip_distance::float AS "tripDistanceMiles",
       fare_amount::float AS "fareAmountUsd",
       COUNT(*) OVER()::int AS "totalCount"
     FROM trips
     WHERE pickup_datetime >= ($1::timestamptz AT TIME ZONE 'America/New_York')
       AND pickup_datetime < ($2::timestamptz AT TIME ZONE 'America/New_York')
       AND ($3::numeric IS NULL OR fare_amount >= $3)
       AND ($4::numeric IS NULL OR fare_amount <= $4)
     ORDER BY pickup_datetime DESC, id ASC
     LIMIT $5 OFFSET $6;
     ```
     *Pagination & Drift Note:* Deterministic `ORDER BY pickup_datetime DESC, id ASC` (unique tie-breaker `id`). Because `trips` is a static, read-only seeded dataset (`synthetic_25k.csv`) in Phase 1, no concurrent inserts/deletes occur between pages. If live trip ingestion is added in a later phase, `LIMIT/OFFSET` can experience page drift and should be replaced with keyset pagination on `(pickup_datetime, id)`.
   * **Output Contract:**
     ```typescript
     export interface GetTripCohortOutput {
       dataset: 'synthetic_25k.csv';
       units: { fare: 'USD'; distance: 'miles' };
       totalCount: number;
       hasMore: boolean;
       trips: Array<{
         id: string;
         pickupDatetime: string;
         dropoffDatetime: string;
         passengerCount: number;
         tripDistanceMiles: number;
         fareAmountUsd: number;
       }>; // [] with totalCount: 0, hasMore: false when empty
     }
     ```

---

#### C. Mobility MCP (`apps/mcp-servers/mobility`, port `3003`)

1. **`get_trips_near_point`**
   * **Input Schema:**
     ```typescript
     export const GetTripsNearPointInputSchema = PaginationSchema.and(z.object({
       traceId: TraceIdSchema,
       longitude: LongitudeSchema,
       latitude: LatitudeSchema,
       radiusMeters: z.number().min(50).max(5000).default(500),
       includeTrips: z.boolean().default(false),
     }));
     ```
   * **SQL (`geography(Point, 4326)`, uses `trips_pickup_location_idx` GiST index, units in metres):**
     *Note:* Scans all-time `trips` intentionally so Phase 0/1 investigations (which may use current 2026 timestamps) match the 2015 `synthetic_25k.csv` seed.
     When `includeTrips === false`:
     ```sql
     SELECT
       COUNT(*)::int AS "tripCount",
       AVG(fare_amount)::float AS "averageFare"
     FROM trips
     WHERE ST_DWithin(
       pickup_location,
       ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
       $3
     );
     ```
     When `includeTrips === true` (runs aggregate + deterministic paginated query concurrently via `Promise.all`; sibling query is not cancelled on first rejection and remains bounded by `DB_STATEMENT_TIMEOUT_MS=3000`; `LIMIT/OFFSET` assumes static `synthetic_25k.csv` with no between-page mutations—see `get_trip_cohort` for keyset migration note):
     ```sql
     SELECT
       id,
       pickup_datetime AS "pickupDatetime",
       passenger_count::int AS "passengerCount",
       trip_distance::float AS "tripDistanceMiles",
       fare_amount::float AS "fareAmountUsd",
       ST_Distance(pickup_location, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography)::float AS "distanceMeters"
     FROM trips
     WHERE ST_DWithin(
       pickup_location,
       ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
       $3
     )
     ORDER BY "distanceMeters" ASC, id ASC
     LIMIT $4 OFFSET $5;
     ```
   * **Output Contract:**
     ```typescript
     export interface GetTripsNearPointOutput {
       dataset: 'synthetic_25k.csv';
       unit: 'USD';
       searchRadiusMeters: number;
       tripCount: number;
       averageFare: number | null;
       trips?: Array<{
         id: string;
         pickupDatetime: string;
         passengerCount: number;
         tripDistanceMiles: number;
         fareAmountUsd: number;
         distanceMeters: number;
       }>; // omitted when includeTrips === false; [] when tripCount === 0
     }
     ```

2. **`get_pickup_hotspots`**
   * **Input Schema:**
     ```typescript
     export const GetPickupHotspotsInputSchema = DateRangeSchema.and(z.object({
       traceId: TraceIdSchema,
       cellSizeDegrees: z.number().min(0.002).max(0.05).default(0.005),
       minTrips: z.number().int().min(1).default(5),
       limit: z.number().int().min(1).max(100).default(20),
     }));
     ```
   * **SQL (`geometry(Point, 4326)` in degrees, bypasses `trips_pickup_location_idx`, bounded by `pickup_datetime`):**
     ```sql
     SELECT
       ST_Y(ST_SnapToGrid(pickup_location::geometry, $3))::float AS "centerLat",
       ST_X(ST_SnapToGrid(pickup_location::geometry, $3))::float AS "centerLon",
       COUNT(*)::int AS "tripCount",
       AVG(fare_amount)::float AS "avgFareUsd"
     FROM trips
     WHERE pickup_datetime >= ($1::timestamptz AT TIME ZONE 'America/New_York')
       AND pickup_datetime < ($2::timestamptz AT TIME ZONE 'America/New_York')
     GROUP BY ST_SnapToGrid(pickup_location::geometry, $3)
     HAVING COUNT(*) >= $4
     ORDER BY "tripCount" DESC, "centerLat" ASC, "centerLon" ASC
     LIMIT $5;
     ```
   * **Output Contract:**
     ```typescript
     export interface GetPickupHotspotsOutput {
       dataset: 'synthetic_25k.csv';
       unit: 'USD';
       cellSizeDegrees: number;
       hotspots: Array<{
         centerLat: number;
         centerLon: number;
         tripCount: number;
         avgFareUsd: number;
       }>; // [] when 0 hotspots meet minTrips
     }
     ```

3. **`compare_area_activity`**
   * **Input Schema:**
     ```typescript
     const AreaCircleSchema = z.object({
       longitude: LongitudeSchema,
       latitude: LatitudeSchema,
       radiusMeters: z.number().min(50).max(5000).default(500),
     });

     export const CompareAreaActivityInputSchema = z.object({
       traceId: TraceIdSchema,
       areaA: AreaCircleSchema,
       areaB: AreaCircleSchema,
     });
     ```
   * **SQL (executed concurrently for `areaA` and `areaB` via `Promise.all`, uses `trips_pickup_location_idx`; `Promise.all` does not cancel the sibling query on failure, with resource usage bounded by `DB_STATEMENT_TIMEOUT_MS=3000`):**
     ```sql
     SELECT
       COUNT(*)::int AS "tripCount",
       AVG(fare_amount)::float AS "averageFare",
       AVG(trip_distance)::float AS "avgDistanceMiles"
     FROM trips
     WHERE ST_DWithin(
       pickup_location,
       ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
       $3
     );
     ```
   * **Output Contract:**
     ```typescript
     export interface AreaActivityStats {
       tripCount: number;
       averageFare: number | null;
       avgDistanceMiles: number | null;
       radiusMeters: number;
     }

     export interface CompareAreaActivityOutput {
       dataset: 'synthetic_25k.csv';
       units: { fare: 'USD'; distance: 'miles'; radius: 'meters' };
       areaA: AreaActivityStats;
       areaB: AreaActivityStats;
       deltas: {
         tripCountDelta: number;
         averageFareDelta: number | null; // null if either area has tripCount === 0
         avgDistanceMilesDelta: number | null;
       };
     }
     ```

4. **`calculate_trip_distance`**
   * **Input Schema:**
     ```typescript
     export const CalculateTripDistanceInputSchema = z.object({
       traceId: TraceIdSchema,
       pickup_latitude: LatitudeSchema,
       pickup_longitude: LongitudeSchema,
       dropoff_latitude: LatitudeSchema,
       dropoff_longitude: LongitudeSchema,
     });
     ```
   * **Backing:** Pure geodesic Haversine calculation (`haversineDistanceMiles` from `@ridemind/contracts`, no DB call).
   * **Output Contract:**
     ```typescript
     export interface CalculateTripDistanceOutput {
       distanceMiles: number;
       distanceMeters: number;
       distanceType: 'straight_line_haversine';
       note: 'Straight-line geodesic distance; not road-network distance.';
     }
     ```

---

### 7.5 Failure Handling, Timeouts & Error Classification

1. **No Multiplicative Retries:** MCP servers do **not** retry failed PostgreSQL or `ml-service` calls, and `McpClientService` performs **0** internal retries per BullMQ attempt. MCP servers fail fast at `DB_STATEMENT_TIMEOUT_MS` (`3000ms`) or `ML_TIMEOUT_MS` (`3000ms`) and return a standard MCP `CallToolResult`:
   ```json
   {
     "content": [
       {
         "type": "text",
         "text": "{\"code\":\"UPSTREAM_TIMEOUT\",\"retryable\":true,\"statusCode\":504,\"message\":\"ML service request timed out after 3000ms\"}"
       }
     ],
     "isError": true
   }
   ```
   Supported `McpToolError.code` values: `UPSTREAM_TIMEOUT | UPSTREAM_5XX | UPSTREAM_4XX | VALIDATION_ERROR | RESPONSE_VALIDATION_ERROR | DB_ERROR | INTERNAL_ERROR`.
2. **Error Classification Matrix:**
   * **Non-Retryable (`retryable: false` → `UnrecoverableError` in `apps/agent-worker`):**
     * Zod input validation failure (`VALIDATION_ERROR`) or `@modelcontextprotocol/sdk` JSON-RPC `-32602` (`Invalid params`).
     * HTTP `400`, `401`, `403`, `404` from `ml-service` (`UPSTREAM_4XX`) or HTTP `401` (`x-mcp-token`) from `/mcp`.
     * Malformed JSON or Zod output-schema mismatch (`RESPONSE_VALIDATION_ERROR`) in `ml-gateway.ts` or `McpClientService`.
     * Permanent PostgreSQL SQLSTATEs (`22*` data exception, `42*` syntax/undefined table, `XX000` internal geometry error) and unhandled server exceptions (`INTERNAL_ERROR`).
     * Safe fallback: if `isError: true` content is not valid `McpToolError` JSON, `McpClientService` wraps it in `UnrecoverableError` (or retryable error only if transport-level).
   * **Retryable (`retryable: true` → rethrown in `apps/agent-worker` for BullMQ backoff up to `attempts: 3`):**
     * PostgreSQL `57014` (`DB_STATEMENT_TIMEOUT_MS` exceeded) and PG connection/pool errors (`DB_ERROR`).
     * `ml-service` HTTP `429` or `5xx` (`UPSTREAM_5XX`), `ml-service` timeout (`UPSTREAM_TIMEOUT`).
     * MCP server unreachable, transport disconnect (triggers lazy reconnect on next BullMQ attempt), or `MCP_TIMEOUT_MS` (`5000ms`) exceeded.
3. **Worker Two-Step Write, Retry Duration & Stalled Job Recovery:**
   * `InvestigationProcessor` marks `PROCESSING` → calls `mobility` (`get_trips_near_point`) → calls `fare` (`estimate_fare`) → writes `COMPLETED` + `result_summary`. Because both MCP tools are read-only, if the final `COMPLETED` DB write fails, BullMQ safely retries the job.
   * **Maximum Configured MCP Retry Budget (Derived from `apps/api/src/investigations/investigations.service.ts`):** BullMQ enqueues jobs with `attempts: 3` and `backoff: { type: 'exponential', delay: BULLMQ_BACKOFF_DELAY_MS }` (where `delay` defaults to `1000ms`, yielding `1000ms` after attempt 1 and `2000ms` after attempt 2, with no backoff after attempt 3). Per attempt, `InvestigationProcessor` executes up to 2 sequential MCP calls (`2 × MCP_TIMEOUT_MS`), plus minor local Prisma DB read/write overhead. Note: This budget covers only the MCP call portion of a worker attempt; other worker operations (Prisma status writes, BullMQ overhead) add minor additional latency not bounded by this calculation:
     * **Prod/Dev Defaults (`MCP_TIMEOUT_MS=5000`, `BULLMQ_BACKOFF_DELAY_MS=1000`):** `3 × (2 × 5000ms) + (1000ms + 2000ms) = 33,000ms` (`33s`) maximum configured MCP retry budget (plus local DB overhead). Per-attempt MCP budget (`10s`) fits within BullMQ's default `30s` `lockDuration`.
     * **Test Config (`MCP_TIMEOUT_MS=1000`, `BULLMQ_BACKOFF_DELAY_MS=100`):** `3 × (2 × 1000ms) + (100ms + 200ms) = 6,300ms` (`6.3s`) worst-case MCP retry budget when both MCP calls time out on every attempt (`3.3s` for single-call timeout); integration/E2E tests use an explicit `10000ms` Jest timeout.
   * **Database Query Cancellation (`Promise.all`):** Concurrent queries in `compare_time_periods`, `get_trips_near_point` (`includeTrips: true`), and `compare_area_activity` use `Promise.all`, which rejects on the first failure without cancelling the sibling in-flight PostgreSQL query (and HTTP client aborts do not cancel in-flight `pg` queries). Resource usage remains bounded by `DB_STATEMENT_TIMEOUT_MS` (`3000ms`, SQLSTATE `57014`) and `DB_POOL_MAX=5`; `pg_cancel_backend` is not added in Phase 1.
   * If a worker crashes or stalls past `maxStalledCount`, or if all 3 attempts fail, `QueueEventsListener` stamps `status = 'FAILED'`, `error_message`, and `completed_at` in PostgreSQL.
   * *Known Phase 5 Limitation:* If PostgreSQL remains unreachable when `QueueEventsListener` attempts to stamp `FAILED`, the row remains in `PROCESSING` until the Phase 5 stale-investigation sweeper cron.

### 7.6 Environment & Docker Compose Topology

* **Blueprint Reconciliation:** Blueprint §19.3 proposed ports `8781–8784` and `MCP_*_URL`; Phase 1 standardizes on `3001–3003` (`FARE_MCP_PORT`, `ANALYTICS_MCP_PORT`, `MOBILITY_MCP_PORT`, reserving `3004` for Phase 3 Memory MCP) and `FARE_MCP_URL`, `ANALYTICS_MCP_URL`, `MOBILITY_MCP_URL`.
* **New `.env.example` variables (single source of truth):**
  ```dotenv
  # MCP Servers (Host-Run Mode; if you change *_MCP_PORT, update the matching *_MCP_URL)
  FARE_MCP_PORT=3001
  ANALYTICS_MCP_PORT=3002
  MOBILITY_MCP_PORT=3003
  FARE_MCP_URL=http://localhost:3001/mcp
  ANALYTICS_MCP_URL=http://localhost:3002/mcp
  MOBILITY_MCP_URL=http://localhost:3003/mcp
  MCP_TIMEOUT_MS=5000
  MCP_AUTH_TOKEN="" # Development-only empty-token bypass (NODE_ENV !== 'production'); required non-empty in production
  DB_POOL_MAX=5
  ```
* **`docker-compose.yml` (`--profile demo`):**
  * Adds `mcp-fare`, `mcp-analytics`, and `mcp-mobility` under `profiles: ["demo"]` with:
    * **Loopback-Only Host Binding:** `ports: ["127.0.0.1:${FARE_MCP_PORT:-3001}:3001"]` (and `127.0.0.1:${ANALYTICS_MCP_PORT:-3002}:3002`, `127.0.0.1:${MOBILITY_MCP_PORT:-3003}:3003`) while pinning internal container `FARE_MCP_PORT=3001`, `ANALYTICS_MCP_PORT=3002`, `MOBILITY_MCP_PORT=3003` in `environment:` so host port overrides never break internal container URLs. Binding to `127.0.0.1` allows local host-mode tests/MCP Inspector while preventing `0.0.0.0` network exposure. No other Compose service or profile publishes MCP ports.
    * Container-network `DATABASE_URL` (`@postgres:5432`) and `ML_SERVICE_URL=http://ml-service:8000`.
    * `healthcheck: test: ["CMD", "curl", "-f", "http://localhost:3001/health"]` (with `curl` installed in the `node:22-bookworm-slim` runner stage, matching `apps/api/Dockerfile`).
  * `agent-worker` removes `ML_SERVICE_URL` and `ml-service` from `depends_on`, adds `depends_on` for `mcp-fare` (`service_healthy`) and `mcp-mobility` (`service_healthy`), and overrides `FARE_MCP_URL=http://mcp-fare:3001/mcp` and `MOBILITY_MCP_URL=http://mcp-mobility:3003/mcp` (`ANALYTICS_MCP_URL` is omitted from `agent-worker` until Phase 2).

### 7.7 Dataset Provisioning — Deferred

The 25k dataset (`synthetic_25k.csv`) download and full-dataset seeding are **deferred until explicitly requested by the developer**. Phase 1 infrastructure must not require the dataset to set up, build, or start:

1. **No Automatic Download:** Docker builds, Docker Compose startup (`docker compose up` / `--profile demo`), Prisma migrations, seed scripts, and `pnpm install` must not download `synthetic_25k.csv` or any external dataset. The `data/raw/` and `data/seeds/` directories may be empty.
2. **Migrations Run Without Data:** `prisma migrate deploy` creates all tables, indexes (`trips_pickup_location_idx`), and extensions (`postgis`, `vector`) without requiring any CSV file or seed data. An empty `trips` table is a valid post-migration state.
3. **MCP Servers & Worker Start Without Data:** All three MCP servers (`fare`, `analytics`, `mobility`) and `apps/agent-worker` must boot, pass healthchecks (`GET /health`), and accept requests against an empty `trips` table (returning `tripCount: 0`, `null` averages, `[]` arrays). `services/ml-service` has no data dependency.
4. **Small Deterministic Test Fixture:** SQL and MCP integration tests (Steps 2–5) use a **small, in-process test fixture** (≤ 50 rows) inserted directly in the test `beforeAll` via parameterized `INSERT` SQL (not CSV parsing and not requiring internet access). The fixture includes:
   * Rows with known pickup/dropoff coordinates within the Manhattan bounding box.
   * Rows spanning winter (`EST`, e.g., `2015-01-15`), summer (`EDT`, e.g., `2015-07-15`), half-open boundary edges, and the autumn DST fall-back hour (`2015-11-01 01:30:00` naive local).
   * Rows at known distances from test query points for deterministic `ST_DWithin` / `ST_Distance` assertions.
   * The fixture is cleaned up in `afterAll` (`DELETE FROM trips WHERE id = ANY($1)`).
5. **Optional Full Seed:** `pnpm db:seed` (from Phase 0) remains the developer-triggered command to load `synthetic_25k.csv`. If `data/seeds/synthetic_25k.csv` is missing, the seed script exits with a clear message:
   ```
   Error: data/seeds/synthetic_25k.csv not found.
   Place the seed CSV at data/seeds/synthetic_25k.csv and re-run: pnpm db:seed
   See README.md for download instructions.
   ```
6. **Schema & Data Assumptions Preserved:** All Zod schemas, SQL templates, output contracts, column types, units, `NOT NULL` constraints, and provenance metadata (`dataset: 'synthetic_25k.csv'`) remain unchanged. When the full dataset is seeded, tools operate identically. The deferred provisioning affects only startup and test infrastructure, not the query contract.

---

## 8. Alternatives Considered

### 8.1 Stdio Subprocess MCP Servers Spawned by `apps/agent-worker`
* **Description:** Spawn `fare`, `analytics`, and `mobility` as child processes over stdio directly inside the `apps/agent-worker` container instead of running independent HTTP services.
* **Pros:** Zero network serialization overhead, no exposed HTTP ports, and no `x-mcp-token` auth plumbing required.
* **Cons:** Couples worker lifecycle to all MCP servers, forces `apps/agent-worker` to hold `DATABASE_URL` (for `trips`) and `ML_SERVICE_URL` secrets directly, prevents independent Docker healthchecks and scaling, and complicates Phase 2 ADK / MCP Inspector debugging.
* **Reason for Rejection:** Rejected by author: Streamable HTTP provides clean process/credential isolation, independent Docker healthchecks, and direct compatibility with Phase 2 ADK and MCP Inspector workflows.

### 8.2 Adding Stub Endpoints (`/v1/explain/fare`, `/v1/anomalies/score`) to `services/ml-service` in Phase 1
* **Description:** Implement `explain_fare_estimate` and `score_fare_anomaly` inside the Python FastAPI `services/ml-service` and have Fare MCP proxy them over HTTP.
* **Pros:** Keeps all fare-related logic in Python alongside `/predict/fare`, reducing TypeScript-to-Python migration work in Phase 4.
* **Cons:** Modifies `services/ml-service` and its OpenAPI schema during Phase 1 for temporary heuristics that will be replaced in Phase 4, adding cross-language test surface.
* **Reason for Rejection:** Rejected by author: keeping `services/ml-service` unchanged and implementing deterministic `is_stub: true` heuristics inside `apps/mcp-servers/fare` isolates Phase 1 to the TypeScript MCP layer until Phase 4.

### 8.3 Single Monolithic MCP Server (`apps/mcp-servers/core`)
* **Description:** Combine all 13 tools (`fare`, `analytics`, and `mobility`) into a single Express/MCP server process with one shared PostgreSQL pool.
* **Pros:** Simpler Docker Compose topology (1 container instead of 3), fewer ports to manage, and a single `DB_POOL_MAX` pool.
* **Cons:** Breaks Blueprint §9's domain separation, prevents least-privilege tool scoping per Phase 2 specialist agent (e.g., Fare agent without DB access), and couples ML gateway restarts to DB-backed tools.
* **Reason for Rejection:** Rejected by author: Blueprint §9 separates `Fare MCP`, `Analytics MCP`, and `Mobility MCP` for Phase 2 least-privilege agent scoping. Phase 1 accepts the operational cost of 3 small containers/pools (`DB_POOL_MAX=5` each) to establish the exact Phase 2 service boundary now.

### 8.4 Generic `execute_sql` Tool with Read-Only DB Role
* **Description:** Expose a single `execute_sql` MCP tool backed by a read-only PostgreSQL role instead of 9 typed analytical and spatial tools.
* **Pros:** Maximum query flexibility for future LLM agents with minimal upfront TypeScript boilerplate.
* **Cons:** Allows arbitrary full-table scans, unbounded result sets, Cartesian joins, and prompt-injection SQL abuse; violates typed tool contracts and schema-level guardrails.
* **Reason for Rejection:** Rejected by author: violates Blueprint §3.2 and `spec-checklist.md`; all DB access must go through typed, Zod-validated, parameterized query templates.

---

## 9. Non-Functional Requirements

* **Security & Auth:** `MCP_AUTH_TOKEN` enforces SHA-256 + `crypto.timingSafeEqual` on single-valued `x-mcp-token` (using `req.headersDistinct['x-mcp-token']` to detect duplicate header lines; rejecting missing, empty, whitespace-only, duplicate, and invalid tokens with `401`; `NODE_ENV=production` fails startup if empty; empty-token bypass is strictly development-only); Docker host ports bind to `127.0.0.1` only; `express.json({ limit: '64kb' })`; `agent-worker` drops direct `ML_SERVICE_URL` usage; all SQL is parameterized with allowlisted enums.
* **Connection Budget:** `DB_POOL_MAX=5` per DB-backed MCP server (`analytics` + `mobility` = 10 max) alongside `api` and `agent-worker` Prisma pools, well within PostgreSQL's default `max_connections=100`.
* **Performance & Latency (Targets):** Analytics and Mobility queries target `< 200ms` on `synthetic_25k.csv` with a hard `DB_STATEMENT_TIMEOUT_MS=3000` ceiling (`connectionTimeoutMillis=2000`); Fare MCP enforces `ML_TIMEOUT_MS=3000`; worker enforces `MCP_TIMEOUT_MS=5000`.
* **Rollout & Rollback:** `apps/agent-worker` preserves the exact Phase 0 `DecisionSupportTrace` contract. Rollback to direct DB/ML calls is achieved by `git revert` of Step 5 without schema or API changes.

---

## 10. Detailed Implementation Plan

Each step is scoped to a single commit, touches one layer, includes unit/integration tests alongside, and defines a runnable **"Done when"** check.

### Step 1: Workspace Wiring, Environment Config & Shared MCP Contracts
* **Goal:** Register `apps/mcp-servers/*` in pnpm, add MCP env vars to `.env.example`, and define all 13 MCP tool Zod schemas, `McpToolError`, and `haversineDistanceMiles` in `@ridemind/contracts`.
* **Files Touched & Rationales:**
  * `pnpm-workspace.yaml` (Modify): Add `"apps/mcp-servers/*"` so pnpm resolves nested MCP server packages.
  * `.env.example` (Modify): Add `FARE_MCP_PORT`, `ANALYTICS_MCP_PORT`, `MOBILITY_MCP_PORT`, `FARE_MCP_URL`, `ANALYTICS_MCP_URL`, `MOBILITY_MCP_URL`, `MCP_TIMEOUT_MS`, `MCP_AUTH_TOKEN` (dev-only empty bypass comment), and `DB_POOL_MAX` as the single source of truth with port-to-URL coupling comments.
  * `packages/contracts/package.json` (Modify): Add `"zod": "^3.24.1"` (matching `apps/api`) to validate MCP schemas at compile and runtime.
  * `packages/contracts/src/utils/haversine.ts` (Create): Shared `haversineDistanceMiles` (`EARTH_RADIUS_MILES = 3958.8`) eliminating duplicate geodesic math between `fare`, `mobility`, and `agent-worker`.
  * `packages/contracts/src/mcp/common.ts` (Create): Shared `TraceIdSchema`, `LatitudeSchema`, `LongitudeSchema`, `DateRangeSchema`, `PaginationSchema`, `FareFilterSchema`, and `McpToolErrorSchema` so all 3 servers enforce identical bounds.
  * `packages/contracts/src/mcp/fare.ts`, `analytics.ts`, `mobility.ts` (Create): Single source of truth for all 13 tool input/output Zod schemas and inferred TypeScript types.
  * `packages/contracts/src/index.ts` (Modify): Re-export `./utils/haversine` and `./mcp/*` for workspace consumers.
  * `packages/database/src/index.ts` & `seed.ts` (Modify): Add `connectionTimeoutMillis: 2000`, `max`, `idleTimeoutMillis: 30000` to `createPgPool()` for bounded pool behavior; pass `statementTimeoutMs: 0` in `seed.ts` so bulk seeding is never aborted.
  * `packages/contracts/test/mcp-schemas.spec.ts` (Create): Unit tests for bounds, `minFare <= maxFare`, `<= 31d`, `trips.min(1).max(20)`, and `haversineDistanceMiles`.
* **Done when:** `pnpm --filter @ridemind/contracts build && pnpm --filter @ridemind/contracts test` passes.

### Step 2: Fare MCP Server (`apps/mcp-servers/fare`)
* **Goal:** Build the stateless Streamable HTTP Fare MCP server (`@modelcontextprotocol/sdk` `^1.32.2` tracked exception, `express` `^5.3.0`).
* **Files Touched & Rationales:**
  * `apps/mcp-servers/fare/package.json` & `tsconfig.json` (Create): Package manifest and TypeScript build config extending `@ridemind/tsconfig`.
  * `apps/mcp-servers/fare/src/config.ts` (Create): Startup env validation (`PORT`, `ML_SERVICE_URL`, `ML_TIMEOUT_MS`, `MCP_AUTH_TOKEN` production guard).
  * `apps/mcp-servers/fare/src/ml-gateway.ts` (Create): Typed HTTP client to `services/ml-service` with `ML_TIMEOUT_MS` abort, `0` retries, and `McpToolError` mapping (`UPSTREAM_TIMEOUT`, `UPSTREAM_5XX`, `UPSTREAM_4XX`, `RESPONSE_VALIDATION_ERROR`).
  * `apps/mcp-servers/fare/src/heuristics.ts` (Create): Deterministic `is_stub: true` implementations for `explain_fare_estimate` and `score_fare_anomaly`.
  * `apps/mcp-servers/fare/src/server.ts` & `main.ts` (Create): Express app (`64kb` body cap, `x-mcp-token` validation using `req.headersDistinct` to reject missing/empty/duplicate/invalid headers, `GET /health`, stateless `POST /mcp`, `405` on `GET`/`DELETE`) and `SIGINT`/`SIGTERM` HTTP drain (`5000ms`).
  * `apps/mcp-servers/fare/test/unit/heuristics.spec.ts` & `test/integration/fare-mcp.spec.ts` (Create): Unit tests for heuristics and `0`-distance rejection; integration tests (`ML_TIMEOUT_MS=500`, total `< 4s`) covering all 4 tools, `x-mcp-token` rejection tests (missing header, empty value, whitespace-only value, invalid token, and **two separate `x-mcp-token` header lines sent over raw HTTP** verifying `401`), `UPSTREAM_4XX` (`retryable: false`), and `SIMULATE_FAILURE=500|timeout` (`retryable: true`).
* **Done when:** `pnpm --filter @ridemind/mcp-fare build && pnpm --filter @ridemind/mcp-fare test` passes.

### Step 3: Analytics MCP Server (`apps/mcp-servers/analytics`)
* **Goal:** Build the stateless Streamable HTTP Analytics MCP server exposing 5 bounded aggregate/cohort tools with `America/New_York` timezone mapping.
* **Files Touched & Rationales:**
  * `apps/mcp-servers/analytics/package.json` & `tsconfig.json` (Create): Package manifest and TypeScript build config.
  * `apps/mcp-servers/analytics/src/config.ts` (Create): Startup env validation (`DATABASE_URL`, `DB_STATEMENT_TIMEOUT_MS`, `DB_POOL_MAX`, `MCP_AUTH_TOKEN` production guard).
  * `apps/mcp-servers/analytics/src/analytics.service.ts` (Create): Parameterized SQL templates using `($1::timestamptz AT TIME ZONE 'America/New_York')`, allowlisted `sortBy` templates, `ST_SnapToGrid`, `COUNT(*) OVER()`, `PERCENTILE_CONT` `NULL` mapping, and `Promise.all` for `compare_time_periods`.
  * `apps/mcp-servers/analytics/src/server.ts` & `main.ts` (Create): Stateless Streamable HTTP Express server, `x-mcp-token` middleware, `GET /health` (`SELECT 1`), and HTTP-before-`pool.end()` shutdown.
  * `apps/mcp-servers/analytics/test/unit/validation.spec.ts` & `test/integration/analytics-mcp.spec.ts` (Create): Unit tests for Zod validation (`> 31d`, `minFare > maxFare`, `sortBy`, `limit > 100`). Integration tests using the **small deterministic test fixture** (§7.7, no CSV/internet), calling `assertSafeTestDatabase(pool)` first, testing all 5 tools, **winter (`EST`, UTC-5), summer (`EDT`, UTC-4), half-open `[startDate, endDate)` boundary, DST boundary cases, and a specific test calling `get_trip_summary` with `startDate=2015-11-01T05:30:00Z` and `endDate=2015-11-01T06:30:00Z` to demonstrate the DST fall-back limitation (expected: degenerate empty interval, `tripCount: 0`)**, empty-window `null`/`[]` behavior, `x-mcp-token` rejection tests (missing, empty, whitespace-only, invalid, and **two separate `x-mcp-token` header lines sent over raw HTTP** verifying `401`), `SET LOCAL statement_timeout = 1` (`DB_ERROR`, `retryable: true`), **sibling query failure in `compare_time_periods` `Promise.all` (verifying `DB_ERROR` and healthy pool)**, and **HTTP request abort mid-flight (verifying no unhandled rejection or leaked pool connections)**.
* **Done when:** `pnpm --filter @ridemind/mcp-analytics build && pnpm --filter @ridemind/mcp-analytics test` passes.

### Step 4: Mobility MCP Server (`apps/mcp-servers/mobility`)
* **Goal:** Build the stateless Streamable HTTP Mobility MCP server exposing 4 PostGIS spatial and geodesic distance tools.
* **Files Touched & Rationales:**
  * `apps/mcp-servers/mobility/package.json` & `tsconfig.json` (Create): Package manifest and TypeScript build config.
  * `apps/mcp-servers/mobility/src/config.ts` (Create): Startup env validation (`DATABASE_URL`, `DB_STATEMENT_TIMEOUT_MS`, `DB_POOL_MAX`, `MCP_AUTH_TOKEN` production guard).
  * `apps/mcp-servers/mobility/src/mobility.service.ts` (Create): `geography(Point, 4326)` `ST_DWithin` / `ST_Distance` queries, `ST_SnapToGrid` hotspots with `($1::timestamptz AT TIME ZONE 'America/New_York')`, `Promise.all` for `compare_area_activity` / `includeTrips`, and `haversineDistanceMiles` delegation.
  * `apps/mcp-servers/mobility/src/server.ts` & `main.ts` (Create): Stateless Streamable HTTP Express server, `x-mcp-token` middleware, `GET /health` (`SELECT 1`), and HTTP-before-`pool.end()` shutdown.
  * `apps/mcp-servers/mobility/test/unit/haversine.spec.ts` & `test/integration/mobility-mcp.spec.ts` (Create): Unit tests for `calculate_trip_distance` (`straight_line_haversine`). Integration tests using the **small deterministic test fixture** (§7.7, no CSV/internet), calling `assertSafeTestDatabase(pool)` first, testing all 4 tools over `/mcp`, **winter/summer/half-open boundary cases for `get_pickup_hotspots`**, `x-mcp-token` rejection tests (missing, empty, whitespace-only, invalid, and **two separate `x-mcp-token` header lines** verifying `401`), `SET LOCAL statement_timeout = 1` (`DB_ERROR`, `retryable: true`), and **`Promise.all` sibling query failure in `compare_area_activity` / HTTP abort resilience**.
* **Done when:** `pnpm --filter @ridemind/mcp-mobility build && pnpm --filter @ridemind/mcp-mobility test` passes.

### Step 5: Refactor `apps/agent-worker` to Consume MCP Tools (Temporary Phase 1 Bridge)
* **Goal:** Replace `SpatialService`, `MlClientService`, and local `haversine.ts` with `McpClientService` as a temporary Phase 1 bridge before Phase 2 ADK integration.
* **Files Touched & Rationales:**
  * `apps/agent-worker/package.json` (Modify): Add `@modelcontextprotocol/sdk` `^1.32.2` (tracked exception); remove `pg` if unused.
  * `apps/agent-worker/src/services/spatial.service.ts`, `ml-client.service.ts`, `common/utils/haversine.ts` (Delete): Remove direct PostGIS/ML/geodesic coupling from the worker.
  * `apps/agent-worker/src/services/mcp-client.service.ts` (Create): Lazy Streamable HTTP client with `MCP_TIMEOUT_MS`, `x-mcp-token`, `0` internal retries, and error mapping (`McpToolError.retryable === false`, JSON-RPC `-32602`, HTTP `401`, `RESPONSE_VALIDATION_ERROR` → `UnrecoverableError`).
  * `apps/agent-worker/src/processors/investigation.processor.ts` (Modify): Map `get_trips_near_point` (`tripCount` → `historicalTripsWithin500m`, `averageFare` → `historicalAverageFareWithin500m`) and `estimate_fare` (`model_version` → `modelVersion`, `base_fare` → `baseFare`, `confidence_score` → `confidenceScore`) into `DecisionSupportTrace`.
  * `apps/agent-worker/src/main.ts` (Modify): Wire `McpClientService` and call `await mcpClient.close()` on shutdown.
  * `apps/agent-worker/test/unit/investigation.processor.spec.ts` & `test/integration/worker.spec.ts` (Modify): Update mocks/integration tests with `MCP_TIMEOUT_MS=1000`, `BULLMQ_BACKOFF_DELAY_MS=100`, Jest timeout `10000ms` (derived worst-case retry duration `<= 6.3s` for 2 timeouts, `3.3s` for 1 timeout).
* **Done when:** `pnpm --filter agent-worker build && pnpm --filter agent-worker test` passes, and `grep -rn -E "ST_DWithin|/predict/fare" apps/agent-worker/src` returns 0 matches.

### Step 6: Dockerfiles, Compose Demo Profile & Full E2E Verification
* **Goal:** Containerize all three MCP servers (`node:22-bookworm-slim` + `curl` in runner stage), bind Compose host ports to `127.0.0.1`, wire `--profile demo`, and run E2E + smoke checks.
* **Files Touched & Rationales:**
  * `apps/mcp-servers/{fare,analytics,mobility}/Dockerfile` (Create): Multi-stage `node:22-bookworm-slim` builds with `curl` in runner stage for Compose healthchecks.
  * `docker-compose.yml` (Modify): Add `mcp-fare`, `mcp-analytics`, `mcp-mobility` (`--profile demo`, `127.0.0.1` host port bindings) and rewire `agent-worker` dependencies to `mcp-fare` and `mcp-mobility`.
  * `package.json` & `README.md` (Modify): Update root dev/smoke scripts if needed and document `127.0.0.1:3001–3003` ports, matching `*_MCP_URL` updates, and dev-only empty `MCP_AUTH_TOKEN` behavior.
* **Done when:** `docker compose --profile demo up -d --build` reaches `healthy` for all services, a smoke check invokes `mcp-analytics` `get_trip_summary` over `/mcp`, and `pnpm test && pnpm test:e2e` passes including failure-path tests.

---

## 11. Spec Checklist Compliance & Traceability

### 11.1 Spec Checklist Summary

| Checklist Section | Status / How Addressed in Phase 1 |
|---|---|
| **1. Failure & recovery** | Covered in §7.5: `DB_STATEMENT_TIMEOUT_MS=3000`, `connectionTimeoutMillis=2000`, `ML_TIMEOUT_MS=3000`, `MCP_TIMEOUT_MS=5000`, `0` retries in servers/client, derived maximum configured MCP retry budget (`33s` prod/dev, `6.3s` test), `Promise.all` non-cancellation & bounded `3000ms` pool release, complete error matrix (`-32602`, `401`, `RESPONSE_VALIDATION_ERROR`, permanent PG SQLSTATEs), worker two-step write retry/sweeper note, and HTTP-before-pool shutdown (`5000ms`). |
| **2. API contract** | Covered in §7.3–7.4: `GET /health` (`200`/`503`), stateless `POST /mcp` (`405` on `GET`/`DELETE`), single-valued `x-mcp-token` using `req.headersDistinct` (`401` on missing/empty/duplicate/invalid), `64kb` body cap (`413`), Zod validation, deterministic `ORDER BY` pagination (`limit <= 100`, `offset >= 0`) with static-seed drift assumption. Public REST API (`apps/api`) unchanged. |
| **3. Data & storage** | Covered in §7.4 & §7.7: `synthetic_25k.csv` (`NOT NULL`, `trip_distance` in miles, `TIMESTAMP(3)` NYC local time mapped via `($1::timestamptz AT TIME ZONE 'America/New_York')`, query contract defined as NYC wall-clock ranges, autumn DST fall-back limitation documented with concrete example, `timestamptz` migration noted for future), `trips_pickup_location_idx` GiST index for `geography` queries, `ST_SnapToGrid` SQL + degree anisotropy note, `null` on empty `AVG`/`PERCENTILE_CONT`/deltas. Dataset provisioning deferred; migrations and servers run without data; small deterministic test fixture for integration tests. |
| **4. Cross-service contracts** | Covered in §7.2 & §7.4: `@ridemind/contracts` single source of truth + shared `haversineDistanceMiles`; explicit TS output contracts for all 13 tools; `DecisionSupportTrace` field mapping; `is_stub: true` flags; MCP transport lifecycle & protocol error mapping. |
| **5. Claims & accuracy** | Covered in §7.2–7.4 & §9: `@modelcontextprotocol/sdk` (`^1.32.2` tracked exception vs. v2, ADK compatibility unverified until Phase 2), `express` (`^5.3.0`), and `zod` (`^3.24.1`) pinned; `straight_line_haversine` labeled; `< 200ms` marked target. |
| **6. Scope & consistency** | Covered in §1, §3, §4.2, §7.1, §7.6: Phase names/numbers reconciled with Phase 0; target `BullMQ Worker → ADK Orchestrator → Specialist Agents → MCP Servers` architecture preserved (Phase 1 Worker → MCP marked temporary bridge); Memory MCP (Phase 3), ADK agents (Phase 2), and real ML (Phase 4) excluded. |
| **7. Ops & testing** | Covered in §7.6, §7.7 & §10: `.env.example` single source of truth, `127.0.0.1` Compose host port bindings, dev-only empty `MCP_AUTH_TOKEN` bypass, `curl` in `node:22-bookworm-slim` Dockerfiles, `assertSafeTestDatabase(pool)`, small deterministic test fixture (no CSV/internet), winter/summer/boundary/DST-fall-back-limitation timestamp tests, `SET LOCAL statement_timeout = 1`, `Promise.all` sibling failure & HTTP abort tests, duplicate `x-mcp-token` header line integration tests, and derived retry durations. |
| **8. Implementation plan** | Covered in §10: 6 ordered, single-commit steps with per-file implementation rationales, tests per step, and runnable "Done when" checks. |
| **Agents / LLMs** | **Narrow typed tools (no SQL/shell):** Covered (§4.1, §7.4). **Payload size guardrails:** Covered (`31d`, `limit <= 100`, `batch <= 20`, `64kb` body cap). **LLM output schema validation:** N/A (Phase 2 ADK). **Max steps / token budget:** N/A (Phase 2 ADK; tool timeouts enforced in Phase 1). **Finding-to-evidence links:** N/A (Phase 2 ADK; tool provenance returned in Phase 1). **Eval set:** N/A (Phase 5). **Memory writes/deletion:** N/A (Phase 3). **ML train/serve skew:** Inherited from Phase 0 (Haversine vs TLC road distance documented; real pipeline in Phase 4). |

### 11.2 Finding-to-Section Traceability Table

| Finding / Audit Item | Implementation Requirement | Spec Section | Verification Method | Verdict |
|---|---|---|---|---|
| **P0 — Timestamp correctness** | Use `($1::timestamptz AT TIME ZONE 'America/New_York')` for half-open `[startDate, endDate)` filters on `TIMESTAMP(3)`; define query contract as NYC wall-clock ranges; document that absolute UTC-instant filtering across the DST fall-back hour is not supported; demonstrate with `[2015-11-01T05:30:00Z, 2015-11-01T06:30:00Z)` test | §7.4 (Common Rules, Analytics #1–5, Mobility #2) | Integration tests in Step 3 & Step 4 covering winter (`EST`), summer (`EDT`), half-open boundary, DST boundary, and `[2015-11-01T05:30:00Z, 2015-11-01T06:30:00Z)` degenerate-interval demonstration test | **CONDITIONAL PASS** — query contract (NYC wall-clock ranges) is explicit; UTC-instant limitation is documented and tested; full PASS requires implementer to confirm degenerate-interval test returns `tripCount: 0` |
| **P1 — Docker exposure** | Bind Compose host MCP ports to `127.0.0.1`; confirm no other public MCP ports; keep empty `MCP_AUTH_TOKEN` bypass dev-only | §7.3, §7.6, §9, §10 (Step 6) | `docker-compose.yml` inspection + Step 6 `--profile demo` smoke check + `401` / production startup guard tests | **PASS** |
| **SDK v1 vs v2 decision** | Compare v1 maintenance vs v2 modular packages; document `@google/adk` `MCPToolset` & `zod ^3.24.1` blocker; track v1 `^1.32.2` as temporary exception without claiming ADK compat | §7.3, §10 (Step 2, Step 5) | Phase 1 build/tests against `^1.32.2`; Phase 2 entry gate resolved by `AdkMcpToolAdapter` + `McpClientService` (no `MCPToolset`), verified by worker unit tests, 9-case E2E and the live demo | **CLOSED IN PHASE 2** — v1 pin accepted; see §7.3 resolution note and `phase-2-adk-agents.md` §5.1 |
| **DB query cancellation** | Document `Promise.all` non-cancellation & bounded `3000ms` `DB_STATEMENT_TIMEOUT_MS` behavior; omit `pg_cancel_backend` | §7.4 (`compare_time_periods`, `get_trips_near_point`, `compare_area_activity`), §7.5 | Step 3 & Step 4 integration tests for `Promise.all` sibling query failure and HTTP request abort mid-flight | **PASS** |
| **BullMQ MCP retry budget** | Derive maximum configured MCP retry budget from `attempts: 3`, `BULLMQ_BACKOFF_DELAY_MS`, and `2 × MCP_TIMEOUT_MS` (`33s` prod, `6.3s` test); note budget covers MCP calls only | §7.5, §10 (Step 5) | Step 5 integration test (`MCP_TIMEOUT_MS=1000`, `BULLMQ_BACKOFF_DELAY_MS=100`, Jest timeout `10000ms`) | **PASS** |
| **Pagination drift** | Document `LIMIT/OFFSET` deterministic `ORDER BY` + static `synthetic_25k.csv` assumption & keyset migration path | §7.4 (`get_trip_cohort`, `get_trips_near_point`) | Step 3 & Step 4 deterministic pagination integration tests | **PASS** |
| **`x-mcp-token` validation** | Reject missing, empty/whitespace, and invalid tokens with `401`; use `req.headersDistinct['x-mcp-token']` (not `Array.isArray`) to detect and reject duplicate header lines; constant-time SHA-256 compare | §7.3, §9, §10 (Step 2–4) | Step 2–4 integration tests: missing header, empty value, whitespace-only, invalid token, and **raw HTTP request sending two separate `x-mcp-token:` header lines** verifying `401` | **CONDITIONAL PASS** — spec and test plan are correct; full PASS requires implementer to confirm the duplicate-header integration test sends two actual HTTP header lines (not a comma-joined value) and receives `401` |
| **Pros/Cons & file rationales** | Include Description, Pros, Cons, Rejection in §8 and per-file rationales in §10 | §8.1–8.4, §10 (Steps 1–6) | Document inspection against checklist §6 & §8 | **PASS** |
| **Target architecture** | Preserve `BullMQ Worker → ADK Orchestrator → Specialist Agents → MCP Servers`; label Phase 1 Worker → MCP as temporary bridge | §3, §7.1, §10 (Step 5) | §3 & §7.1 architecture/diagram review + Step 5 `grep` check (`0` direct `ST_DWithin` / `/predict/fare` in worker) | **PASS** |
| **Dataset provisioning** | Do not require dataset download for setup/start; migrations run without data; MCP servers start with empty `trips`; integration tests use small in-process fixture; full seed optional and explicitly triggered; clear error if CSV missing | §6, §7.7, §10 (Steps 1–6) | Step 3–4 integration tests run against fixture (no CSV); `pnpm db:seed` without CSV prints guidance; `docker compose up` without CSV starts all services | **PASS** |

---

*Revised post-audit — final corrections applied*
