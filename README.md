# RideMind AI

**Geospatial & ML Decision Support Platform** — Phases 0–5 implemented

RideMind AI is a distributed backend platform for evaluating urban mobility hypotheses,
spatial trip density, and fare predictions. A deterministic TypeScript orchestrator
coordinates three Google ADK specialist agents over four typed Model Context Protocol
(MCP) servers, with Redis working memory, Postgres/pgvector episodic memory, and a
versioned scikit-learn fare model.

> **Current status:** All phases run end to end on **synthetic** seed data
> (`data/seeds/synthetic_25k.csv`). No TLC download is required. The ML service serves
> `v1.0.0-synthetic25k` (a real `LinearRegression` fit on 25,000 synthetic rows), not a
> stub. The demo defaults to `LLM_PROVIDER=mock` so it is deterministic and key-free;
> live Gemini needs `LLM_PROVIDER=gemini` **and** `GEMINI_API_KEY`.

---

<p align="center">
  <img src="docs/media/ridemind-architecture.gif" alt="RideMind AI: request flows from the API through BullMQ to the orchestrator, three ADK specialists call MCP tools, and a fare estimate returns" width="860">
</p>
<p align="center"><sub>Illustrative walkthrough on synthetic data with the deterministic mock LLM. Numbers shown (1,031 pickups within 500 m, $15.66 fare, holdout MAE) are recomputed from this repo by <code>scripts/verify_facts.py</code>.</sub></p>

---

## Architecture

```mermaid
flowchart TB
    Client["REST Client / curl"] -->|"POST /api/v1/investigations"| API["NestJS API (apps/api)"]
    Client -->|"GET /api/v1/investigations/:id"| API

    subgraph Storage ["Data Storage & Message Queue"]
        DB[("PostgreSQL 16 + PostGIS + pgvector")]
        Redis[("Redis 7 — queue + working memory")]
    end

    API -->|"1. Persist PENDING + enqueue (jobId = investigationId)"| DB
    API -->|"2. BullMQ enqueue"| Redis

    subgraph Execution ["Background Worker (apps/agent-worker)"]
        Worker["InvestigationProcessor"]
        Orchestrator["Deterministic orchestrator + state machine"]
        Specialists["ADK specialists: mobility, market/analytics, pricing"]
        Working["Working memory (Redis, TTL)"]
        Worker --> Orchestrator --> Specialists
        Worker --- Working
    end

    Redis -->|"3. Consume job"| Worker
    Worker -->|"events + COMPLETED/FAILED result"| DB

    subgraph MCP ["MCP Domain Tool Servers (Streamable HTTP)"]
        Fare["Fare MCP (:3001)"]
        Analytics["Analytics MCP (:3002)"]
        Mobility["Mobility MCP (:3003)"]
        Memory["Memory MCP (:3004) — trusted scope headers"]
    end

    Specialists -->|"typed MCP tools"| Fare
    Specialists --> Mobility
    Specialists --> Analytics
    Orchestrator -->|"recall/candidate (best-effort)"| Memory

    Fare -->|"POST /v1/predict/fare, /v1/explain/fare, /v1/anomalies/score"| ML["FastAPI (services/ml-service) — versioned model"]
    ML --- Artifact[("artifacts/fare_model_v1.0.0-synthetic25k.joblib")]
    Mobility -->|"PostGIS spatial SQL"| DB
    Analytics -->|"aggregate SQL"| DB
    Memory -->|"scoped CRUD + vector search"| DB
```

**Naming note:** the orchestrator is an auditable TypeScript state machine; the
specialists are the ADK `LlmAgent`s. `orchestration.agentModel` reports the *specialist*
model (`mock-deterministic-v1` or the configured Gemini model). MCP tools are exposed to
ADK through `AdkMcpToolAdapter` wrapping `McpClientService` — ADK's `MCPToolset` is not
used (see the closed tracked exception in
`docs/designs/phase-1-mcp-tools.md` §7.3/§11.2).

### How one investigation runs

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant A as NestJS API
    participant Q as Redis / BullMQ
    participant W as Worker + orchestrator
    participant S as ADK specialists
    participant M as MCP servers
    participant D as Postgres

    C->>A: POST /api/v1/investigations
    A->>D: persist PENDING
    A->>Q: enqueue (jobId = investigationId)
    A-->>C: 202 Accepted
    Q->>W: consume job
    Note over W: PLANNING
    W->>M: Memory MCP recall (best-effort)
    Note over W: GATHERING_EVIDENCE
    par mobility / market / pricing
        W->>S: run specialist
        S->>M: typed tool calls (allowlisted)
        M->>D: PostGIS / aggregate SQL
        M-->>S: evidence
    end
    Note over W: SYNTHESIZING
    W->>D: events + COMPLETED trace
    C->>A: GET /api/v1/investigations/:id
    A-->>C: status + DecisionSupportTrace
```

### Least-privilege tool access

A specialist can only declare and execute tools in its own list
(`SPECIALIST_TOOL_ASSIGNMENTS` in `apps/agent-worker/src/agents/mcp-tool-registry.ts`).
The Memory MCP is used by the orchestrator, not by the specialists.

| Specialist | MCP server | Allowed tools |
|---|---|---|
| Mobility | Mobility MCP | `get_trips_near_point`, `get_pickup_hotspots`, `compare_area_activity`, `calculate_trip_distance` |
| Market / analytics | Analytics MCP | `get_trip_summary`, `compare_time_periods`, `get_fare_distribution`, `get_top_pickup_areas`, `get_trip_cohort` |
| Pricing | Fare MCP | `estimate_fare`, `score_fare_anomaly`, `explain_fare_estimate`, `get_model_info` |

### Workspace Layout

| Path | Package / Service | Responsibility |
|---|---|---|
| `apps/api` | `@ridemind/api` (NestJS) | HTTP ingress, `x-api-key` guard, Zod validation, SHA-256 canonical payload hashing, `Idempotency-Key` handling, BullMQ producer. |
| `apps/agent-worker` | `@ridemind/agent-worker` (NestJS) | BullMQ consumer, deterministic orchestrator, three ADK specialists, `McpClientService`/`AdkMcpToolAdapter`, memory client, working memory, `QueueEvents` failure listener. |
| `apps/mcp-servers/fare` | `@ridemind/mcp-fare` | MCP wrapper over the versioned ML service: `estimate_fare`, `get_model_info`, `score_fare_anomaly`, `explain_fare_estimate`. Port `127.0.0.1:3001`. |
| `apps/mcp-servers/analytics` | `@ridemind/mcp-analytics` | Read-only aggregate tools: `get_trip_summary`, `compare_time_periods`, `get_fare_distribution`, `get_top_pickup_areas`, `get_trip_cohort`. Port `127.0.0.1:3002`. |
| `apps/mcp-servers/mobility` | `@ridemind/mcp-mobility` | PostGIS spatial tools: `get_trips_near_point`, `get_pickup_hotspots`, `compare_area_activity`, `calculate_trip_distance`. Port `127.0.0.1:3003`. |
| `apps/mcp-servers/memory` | `@ridemind/mcp-memory` | Five scope-bound memory tools: `search_memory`, `save_memory_candidate`, `get_investigation_history`, `get_procedure`, `forget_memory`. Port `127.0.0.1:3004`. |
| `services/ml-service` | FastAPI (Python 3.11) | Versioned fare inference, explanation and anomaly scoring; deterministic training pipeline; env-gated failure simulation. |
| `packages/contracts` | `@ridemind/contracts` | Zod tool schemas/types, generated ML types, `haversineDistanceMiles`, BullMQ job and `DecisionSupportTrace` contracts. |
| `packages/database` | `@ridemind/database` | Prisma 6 schema, PostGIS/pgvector migrations, memory repository, bounded `pg` pool, idempotent 25k CSV seeder. |
| `data/seeds` | Seed data | Committed 25,000-row **synthetic** dataset (`synthetic_25k.csv`). |

---

## Quickstart

### Option 1: Full containerized demo (`--profile demo`)

Runs PostgreSQL (PostGIS + pgvector), Redis, one-shot `migrate-seed`, the ML service,
four MCP servers, the NestJS API, and the agent worker in Docker:

```bash
cp .env.example .env
docker compose --profile demo up -d --build
```

- `migrate-seed` runs `prisma migrate deploy` and idempotently seeds 25,000 synthetic
  trips from `SEED_CSV` (default `data/seeds/synthetic_25k.csv`), then exits `0`.
- The ML image **trains the committed artifact at build time** from that same CSV; there
  is no runtime training and no network dataset download.
- API: `http://localhost:${API_PORT:-3000}`; ML: `http://localhost:${ML_SERVICE_PORT:-8000}`
  (`/ready`, `/v1/models/active`).
- MCP servers bind to `127.0.0.1` only: fare `:${FARE_MCP_PORT:-3001}`, analytics
  `:${ANALYTICS_MCP_PORT:-3002}`, mobility `:${MOBILITY_MCP_PORT:-3003}`, memory
  `:${MEMORY_MCP_PORT:-3004}`.
- **Host port already in use?** Set the matching `POSTGRES_PORT`, `REDIS_PORT`,
  `ML_SERVICE_PORT`, `API_PORT`, or `*_MCP_PORT` in `.env`. In container mode the
  container-side port and service-hostname URL stay fixed, so no URL edit is needed. In
  host-run mode, update the matching host URL (`DATABASE_URL`, `REDIS_URL`,
  `ML_SERVICE_URL`, `*_MCP_URL`) too.
- `MCP_AUTH_TOKEN` is empty by default (development-only bypass). In
  `NODE_ENV=production`, a non-empty token is required at startup.

Convenience scripts:

```bash
pnpm demo:up           # docker compose --profile demo up -d --build
pnpm demo:down         # docker compose --profile demo down
pnpm demo:logs         # docker compose --profile demo logs -f
pnpm demo:inject-stale # insert one fresh PENDING row with no queue job (sweeper demo)
```

The stale-row script requires the exported dev `.env`, refuses any database other than
`ridemind`, inserts only one new row, and never truncates existing data.

### Option 2: Host-based local development

```bash
cp .env.example .env
docker compose up -d                 # postgres + redis only
pnpm install
set -a; . ./.env; set +a            # Prisma CLI needs the root .env exported
pnpm db:migrate
pnpm db:seed
```

Then, in separate terminals:

```bash
# Terminal 1: train once, then serve the versioned artifact
cd services/ml-service
python3 -m ml.train --dataset ../../data/seeds/synthetic_25k.csv --output-dir artifacts
uvicorn app.main:app --host 0.0.0.0 --port 8000

# Terminals 2–5: four MCP servers
pnpm --filter @ridemind/mcp-fare start       # :3001
pnpm --filter @ridemind/mcp-analytics start  # :3002
pnpm --filter @ridemind/mcp-mobility start   # :3003
pnpm --filter @ridemind/mcp-memory start     # :3004

# Terminals 6–7: API and worker
pnpm --filter api start:dev
pnpm --filter agent-worker start:dev
```

> Host Python requires `fastapi`, `uvicorn`, `pydantic`, `scikit-learn`, `pandas`,
> `joblib`, `tzdata` (see `services/ml-service/pyproject.toml`). If you change any
> `*_MCP_PORT`, update the matching `*_MCP_URL`. If you change `ML_SERVICE_PORT`,
> update `ML_SERVICE_URL` too (the container's internal port stays `8000`).

---

## Configuration highlights

| Variable | Default (`.env.example`) | Purpose |
|---|---|---|
| `LLM_PROVIDER` | `mock` | `mock` is deterministic and key-free; `gemini` needs `GEMINI_API_KEY`. |
| `AGENT_MODEL` | `gemini-3.5-flash-lite` | Specialist model when `LLM_PROVIDER=gemini`. |
| `AGENT_MAX_STEPS` / `AGENT_MAX_TOKENS` / `AGENT_TIMEOUT_MS` | `8` / `16000` (max `64000`) / `15000` (max `120000`) | Per-run budgets. Live Gemini needs a larger token/timeout budget than mock. |
| `MEMORY_MCP_URL` / `MEMORY_MCP_PORT` | `http://localhost:3004/mcp` / `3004` | Memory MCP endpoint. |
| `MEMORY_SCOPE_TYPE` / `MEMORY_SCOPE_ID` | `global` / empty | Trusted worker scope headers; never derived from tool input or client headers. |
| `WORKING_MEMORY_TTL_SECONDS` | `3600` | Redis working-state expiry. |
| `MCP_TIMEOUT_MS` / `ML_TIMEOUT_MS` | `5000` / `3000` | Per-call timeouts. |
| `DB_STATEMENT_TIMEOUT_MS` | `3000` | Query timeout (migrations/seed excluded). |
| `TEST_DATABASE_URL` | `.../ridemind_test` | Only database destructive seed tests may write to; guarded by marker table. |
| `SWEEPER_*` | `SWEEPER_ENABLED=true`, 30 s interval | Worker-owned recovery of stale PENDING/PROCESSING rows. |
| `METRICS_ENABLED` | `true` | Node/ML metric producers; `false` hides both metrics endpoints. |
| `MCP_AUTH_TOKEN` | empty | Dev bypass; required non-empty in production. |
| `API_KEY_HASH` | hash of `rm_dev_test_key_12345` | Constant-time API key check. |
| `ENABLE_TEST_TOGGLES` / `SIMULATE_FAILURE` | `false` / empty | E2E-only failure injection; inert unless both configured. |

Credentials and URLs are defined once per mode in `.env`/`.env.example`: host URLs
(`DATABASE_URL`, `REDIS_URL`, `ML_SERVICE_URL`, `*_MCP_URL`) for host-run commands, and
`*_CONTAINER` URLs for Compose. Compose publishes configurable host ports and references
the container URL set, so the same topology is not repeated across service blocks. No
secrets are committed.

---

## API Contracts & Security

### Authentication

All `/api/v1/*` endpoints require `x-api-key`. The API hashes with SHA-256 and compares
in constant time against `API_KEY_HASH`. MCP servers use `x-mcp-token`; the memory MCP
additionally requires `x-ridemind-scope-type` and `x-ridemind-scope-id` (from trusted
caller config — memory tools cannot widen their scope).

**Accepted demo limitation:** every caller of the shared development key
`rm_dev_test_key_12345` gets the same trusted memory scope. This is not per-user or
per-tenant authorization; real identity-based tenancy is deferred until a trusted
identity source exists. Scope-boundary tests prove the current header/tool-argument
boundary, not tenant isolation.

### Endpoints

| Method & Path | Auth | Description |
|---|---|---|
| `GET /health` | None | Health of PostgreSQL and Redis. |
| `POST /api/v1/investigations` | `x-api-key` | Zod validation, persist `PENDING`, enqueue BullMQ job. Optional `Idempotency-Key`. |
| `GET /api/v1/investigations/:id` | `x-api-key` | Status (`PENDING`/`PROCESSING`/`COMPLETED`/`FAILED`) and enriched `DecisionSupportTrace`. |
| `GET /api/v1/metrics` | `x-api-key` | Node Prometheus-style text metrics; `404` when `METRICS_ENABLED=false`. |
| `GET /v1/models/active`, `GET /v1/models/info` | internal | Active model version, metrics, features, known skew. |
| `POST /v1/predict/fare` | internal | Versioned fare prediction with auditable `calculated_features`. |
| `POST /v1/explain/fare`, `POST /v1/anomalies/score` | internal | Model feature contributions; model-relative anomaly scores. |
| `GET /health`, `GET /ready` (ML) | internal | Model readiness; `503` when no artifact is loaded. |

Status codes for `POST /api/v1/investigations`: `202` new/in-progress replay, `200`
identical replay after `COMPLETED`, `400` validation failure, `401` auth failure, `409`
key reused with a different payload, `422` replay of a previously `FAILED` investigation.

```bash
curl -s -X POST http://localhost:3000/api/v1/investigations \
  -H "Content-Type: application/json" \
  -H "x-api-key: rm_dev_test_key_12345" \
  -H "Idempotency-Key: demo-trip-001" \
  -d '{
    "pickup_longitude": -73.987694,
    "pickup_latitude": 40.745518,
    "dropoff_longitude": -73.96747,
    "dropoff_latitude": 40.755774,
    "pickup_datetime": "2015-01-20T15:00:00.000Z",
    "passenger_count": 1
  }'
# then poll GET /api/v1/investigations/<id> with the same x-api-key
```

### Contract generation

TypeScript ML types are generated from the live FastAPI OpenAPI schema:

```bash
pnpm generate:contracts   # scripts/export-openapi.py -> openapi-typescript -> tsc -b
```

MCP tool schemas live in `packages/contracts/src/mcp/*` and are the single source of
truth for server, client and worker validation.

---

## Testing

```bash
set -a; . ./.env; set +a
docker compose up -d postgres redis

pnpm -r test                         # 256 tests across 10 packages after the post-review fixes (237 at baseline)
pnpm --filter api test:e2e           # 12 tests: happy path, idempotency, auth boundary, validation, 2 failure paths
cd services/ml-service && python3 -m pytest   # 21 tests: training + versioned API + metrics
pnpm -r build                        # all TypeScript packages
pnpm eval                            # 8 key-free fixture cases (provider: mock)
```

The E2E suite starts the **real** trained ML service on port 18001 plus in-process MCP
servers, and asserts the happy-path trace reports `modelVersion: v1.0.0-synthetic25k`
and `is_stub: false`. If the Docker demo worker is running it can steal jobs from the
host test worker; stop it first with `docker compose --profile demo stop agent-worker`
(keep Postgres and Redis up), then re-run `pnpm --filter api test:e2e`.

Destructive seed tests now write only to `TEST_DATABASE_URL` (`ridemind_test`), guarded by
the database name, `current_database()` and a marker table. No force-seed or restore step is
part of the verification sequence. The stale-row recovery case is exercised by
`pnpm demo:inject-stale`; see the walkthrough below.

The container-path runbook and its recorded container-verified evidence are in
[`docs/walkthrough/portfolio-demo.md`](./docs/walkthrough/portfolio-demo.md) and
[`docs/walkthrough/evidence/2026-11-29-container.md`](./docs/walkthrough/evidence/2026-11-29-container.md).
Design documents, phase scope, compliance with `docs/standards/spec-checklist.md`, and current
verification results are in `docs/designs/SITEMAP.md` and `handoffs/handoff.md`.

---

## Roadmap

| Phase | Milestone | Focus | Status |
|---|---|---|---|
| **Phase 0** | Repository & Local Foundation | Monorepo, Docker Compose, PostGIS + synthetic 25k seed, NestJS API, BullMQ worker, FastAPI stub, E2E failure suite | **Complete** |
| **Phase 1** | Data & MCP Domain Tools | Fare/Analytics/Mobility MCP servers, PostGIS and aggregate tools, worker MCP refactoring | **Complete** |
| **Phase 2** | ADK Orchestrator & Specialist Agents | Three ADK specialists, deterministic orchestrator/state machine, evidence-linked trace | **Implemented** |
| **Phase 3** | Memory & Guardrails | Memory MCP, pgvector episodic memory, trusted scope headers, Redis working memory, durable events | **Implemented** |
| **Phase 4** | Fare ML Vertical Slice | Shared features, versioned scikit-learn artifact on synthetic 25k, versioned FastAPI inference/explain/anomaly routes | **Implemented** |
| **Phase 5** | Hardening & Portfolio Demo | Evaluation harness, stale-investigation sweeper, isolated test DB, structured logs/metrics, accepted tenant boundary, portfolio walk-through | **Implemented** |

## Known limitations

- Fare metrics come from a **synthetic** holdout and do not generalize to real NYC TLC trips.
- Training uses metered route distance; callers without a route get a straight-line
  haversine fallback. This train/serve skew is documented in `active.json` and echoed in
  `calculated_features` (see `docs/designs/phase-4-fare-ml.md` §3).
- The public API uses one shared `x-api-key`; every caller shares one trusted memory scope.
  This is not tenant/user isolation; real identity-based tenancy needs a trusted identity
  source and remains deferred.
- The 32-dimension memory embedding is deterministic feature hashing, not a trained semantic
  retriever; repeated-investigation recall is not claimed as a pass condition.
- Fare anomaly scores are model-relative signals for read-only decision support, not proof
  of fraud or wrongdoing.
