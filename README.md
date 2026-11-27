# RideMind AI

**Geospatial & ML Decision Support Platform** — Phase 0 Foundation

RideMind AI is a distributed backend platform for evaluating urban mobility hypotheses, spatial trip density, and fare predictions. Phase 0 establishes the asynchronous investigation pipeline: an authenticated NestJS ingress API, a BullMQ/Redis job queue, an independent NestJS worker querying PostGIS spatial clusters, and a contract-first Python FastAPI ML service.

> **Current Status:** Phase 0 runs end to end on **synthetic** seed data (`data/seeds/synthetic_25k.csv`). The real-data run using extracted NYC TLC trip records (`tlc_manhattan_sample_25k.csv`) is pending.

---

## Architecture (Phase 0)

```mermaid
flowchart TB
    Client["REST Client / curl"] -->|"POST /api/v1/investigations"| API["NestJS API (apps/api)"]
    Client -->|"GET /api/v1/investigations/:id"| API

    subgraph Storage ["Data Storage & Message Queue"]
        DB[("PostgreSQL 16 + PostGIS 3.4 + pgvector")]
        Redis[("Redis 7")]
    end

    API -->|"1. Persist Initial Record (PENDING)"| DB
    API -->|"2. Enqueue Job (jobId = investigationId)"| Redis

    subgraph Execution ["Background Worker"]
        Worker["Agent Worker (apps/agent-worker)"]
    end

    Redis -->|"3. Consume Job (BullMQ)"| Worker
    Worker -->|"4. Update Status (PROCESSING)"| DB
    Worker -->|"5. PostGIS Spatial Queries (ST_DWithin 500m)"| DB
    Worker -->|"6. HTTP POST /predict/fare (ML_TIMEOUT_MS)"| ML["FastAPI ML Stub (services/ml-service)"]
    Worker -->|"7. Update Record (COMPLETED or FAILED)"| DB
```

### Workspace Layout

| Path | Package / Service | Responsibility |
|---|---|---|
| `apps/api` | `@ridemind/api` (NestJS) | HTTP ingress, `x-api-key` guard, Zod validation filter, SHA-256 payload hashing, `Idempotency-Key` handling, BullMQ producer. |
| `apps/agent-worker` | `@ridemind/agent-worker` (NestJS) | BullMQ consumer, Haversine distance, PostGIS `ST_DWithin` spatial queries, ML HTTP client, `QueueEvents` terminal failure listener. |
| `services/ml-service` | FastAPI (Python 3.11) | Contract-first ML stub (`/health`, `/models/info`, `/predict/fare`) with env-driven failure simulation (`ENABLE_TEST_TOGGLES`). |
| `packages/contracts` | `@ridemind/contracts` | TypeScript interfaces generated from FastAPI OpenAPI (`openapi-typescript`) + BullMQ job & `DecisionSupportTrace` contracts. |
| `packages/database` | `@ridemind/database` | Prisma 6.0.1 schema, PostGIS/pgvector migrations, `pg` pool with `DB_STATEMENT_TIMEOUT_MS`, idempotent 25k-row CSV seeder (`SEED_CSV`). |
| `packages/tsconfig` | `@ridemind/tsconfig` | Shared base and NestJS TypeScript configurations. |
| `data/seeds` | Seed Data | Generated 25,000-row synthetic test dataset (`synthetic_25k.csv`). Real NYC TLC extraction via `scripts/extract-seed.py` is pending (see `data/seeds/README.md`). |

---

## Quickstart

### Option 1: Full Containerized Demo (`--profile demo`)

Runs PostgreSQL (PostGIS + pgvector), Redis, one-shot `migrate-seed`, FastAPI ML stub, NestJS API, and Agent Worker in Docker:

```bash
cp .env.example .env
docker compose --profile demo up --build
```

- `migrate-seed` automatically runs `prisma migrate deploy` and idempotently seeds 25,000 synthetic trips (from `SEED_CSV`, defaulting to `data/seeds/synthetic_25k.csv`), then exits with code `0`.
- `api` is exposed on `http://localhost:3000` and `ml-service` on `http://localhost:8000`.
- **Port `5432` already in use?** Set `POSTGRES_PORT` in `.env` **and** update the matching port in `DATABASE_URL` (e.g., `POSTGRES_PORT=5434` and `localhost:5434`).

### Option 2: Host-Based Local Development

Start only the backing infrastructure (`postgres` and `redis`) in Docker and run services on the host:

```bash
cp .env.example .env
docker compose up -d
pnpm install
pnpm db:migrate
pnpm db:seed
```

Then start the services in separate terminals:

```bash
# Terminal 1: FastAPI ML stub
cd services/ml-service && uvicorn app.main:app --host 0.0.0.0 --port 8000

# Terminal 2: NestJS API
pnpm --filter api start:dev

# Terminal 3: Agent Worker
pnpm --filter agent-worker start:dev
```

---

## API Contracts & Security

### Authentication

All `/api/v1/*` endpoints require an `x-api-key` header. The API computes `sha256(x-api-key)` and performs a constant-time comparison against `API_KEY_HASH` from `.env`.

- **Default demo key (`.env.example`):** `rm_dev_test_key_12345`

### Endpoints

| Method & Path | Auth | Description |
|---|---|---|
| `GET /health` | None | Health status for PostgreSQL and Redis connectivity. |
| `POST /api/v1/investigations` | `x-api-key` | Validates payload with Zod, persists `PENDING` investigation, enqueues BullMQ job. Supports optional `Idempotency-Key`. |
| `GET /api/v1/investigations/:id` | `x-api-key` | Returns investigation status (`PENDING`, `PROCESSING`, `COMPLETED`, `FAILED`) and `DecisionSupportTrace` result. |

#### Idempotency & Status Codes (`POST /api/v1/investigations`)

- **`202 Accepted`**: New investigation created (or replay of an in-progress `PENDING`/`PROCESSING` key).
- **`200 OK`**: Replay of an identical `Idempotency-Key` + payload that already reached `COMPLETED`.
- **`400 Bad Request`**: Zod payload validation failure.
- **`401 Unauthorized`**: Missing or invalid `x-api-key`.
- **`409 Conflict`**: `Idempotency-Key` reused with a different request payload.
- **`422 Unprocessable Entity`**: Replay of an `Idempotency-Key` whose investigation previously `FAILED`.

#### Example Request

```bash
curl -s -X POST http://localhost:3000/api/v1/investigations \
  -H "Content-Type: application/json" \
  -H "x-api-key: rm_dev_test_key_12345" \
  -H "Idempotency-Key: demo-trip-001" \
  -d '{
    "pickup_longitude": -73.9851,
    "pickup_latitude": 40.7484,
    "dropoff_longitude": -73.9855,
    "dropoff_latitude": 40.7489,
    "pickup_datetime": "2026-11-24T10:00:00.000Z",
    "passenger_count": 1
  }'
```

Poll the returned `statusUrl`:

```bash
curl -s http://localhost:3000/api/v1/investigations/<investigationId> \
  -H "x-api-key: rm_dev_test_key_12345"
```

### Contract Generation

TypeScript types in `packages/contracts/src/ml-contracts.ts` are generated directly from the FastAPI OpenAPI schema:

```bash
pnpm generate:contracts
```

---

## Testing

### Unit & Integration Tests

```bash
# Workspace TypeScript unit & integration tests
pnpm test

# FastAPI ML service tests
cd services/ml-service && pytest

# Seed extraction script tests
pytest scripts/tests/
```

### End-to-End & Failure Injection Suite

Requires PostgreSQL and Redis running (`docker compose up -d`). The E2E suite runs with `BULLMQ_BACKOFF_DELAY_MS=100` and `ML_TIMEOUT_MS=500`, spawns the FastAPI ML stub in-process, and verifies happy-path completion, idempotency (`200`/`409`/`422`), auth (`401`), validation (`400`), and 3-attempt BullMQ retry exhaustion + `FAILED` DB stamping for both `SIMULATE_FAILURE="timeout"` and `SIMULATE_FAILURE="500"`:

```bash
pnpm test:e2e
```

---

## Roadmap

| Phase | Milestone | Focus | Status |
|---|---|---|---|
| **Phase 0** | **Repository & Local Foundation** | Monorepo, Docker Compose, PostGIS + synthetic 25k seed, NestJS API, BullMQ worker, FastAPI ML stub, E2E failure suite | **Synthetic Baseline (Real-data run pending)** |
| **Phase 1** | **Data & MCP Domain Tools** | Domain MCP servers (Analytics, Mobility, Memory), spatial queries, historical data access | Planned |
| **Phase 2** | **ADK Orchestrator & Specialist Agents** | Google ADK TypeScript runtime, investigation state machine, specialist agents | Planned |
| **Phase 3** | **Memory & Guardrails** | Long-term episodic/semantic memory, pgvector embeddings, procedural playbooks, injection defenses | Planned |
| **Phase 4** | **Fare ML Vertical Slice** | Feature preprocessing, scikit-learn model training, real FastAPI inference replacing stub | Planned |
| **Phase 5** | **Hardening & Portfolio Demo** | Evaluation harness, stale-investigation sweeper cron, end-to-end portfolio walk-through | Planned |
