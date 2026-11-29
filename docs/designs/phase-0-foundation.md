# Technical Design Document: RideMind AI Phase 0 Foundation

* **Author:** Akarsha Fernando
* **Date:** 2026-11-24
* **Status:** Approved (Phase 0 Baseline)

---

## 1. Project Phase Roadmap

To ensure alignment across all design and implementation artifacts, the delivery sequence follows the roadmap defined in the blueprint:

| Phase | Blueprint Name | Focus | Key Deliverables |
|---|---|---|---|
| **Phase 0** | **Repository and Local Foundation** *(This Document)* | **API Foundation** | Monorepo layout, Docker Compose (Postgres + Redis), NestJS API, BullMQ worker, stub ML service, 25k seed. |
| **Phase 1** | **Data & MCP Domain Tools** | **Data + Tools** | Domain-specific MCP servers (Fare, Analytics, Mobility), PostGIS spatial queries, historical data access (Memory MCP deferred to Phase 3). |
| **Phase 2** | **ADK Orchestrator & Specialist Agents** | **Multi-Agent Engine** | Google ADK TypeScript runtime, investigation state machine, orchestrator, specialist agents. |
| **Phase 3** | **Memory & Guardrails** | **Memory Layers** | Long-term episodic/semantic memory, pgvector embeddings, procedural playbooks, injection defenses. |
| **Phase 4** | **Fare ML Vertical Slice** | **Real ML & Analytics** | Real feature preprocessing, scikit-learn model training, FastAPI inference replacing stub. |
| **Phase 5** | **Hardening & Portfolio Demonstration** | **Verification & Polish** | End-to-end integration suite, evaluation harness, stale-investigation sweeper cron, portfolio walk-through. |

---

## 2. The Problem

Taxi and ride-hailing datasets contain deep operational signals, but evaluating mobility hypotheses, anomaly flags, and fare estimates requires connecting geospatial data, relational trip logs, statistical baselines, and predictive models. 

Building an agentic intelligence platform (RideMind AI) that automates these multi-source investigations requires a solid distributed backend foundation. Without this foundation, developing multi-agent workflows (Google ADK) or training ML models in isolation leads to brittle architecture, tight coupling between HTTP requests and long-running analytics, schema drift, and unmanageable local development setups.

Phase 0 addresses this challenge by establishing the complete, reliable backend infrastructure baseline: a modular pnpm monorepo, a NestJS HTTP API, an independent BullMQ background worker, a PostgreSQL database enabled with PostGIS and pgvector, a deterministic Python FastAPI ML stub, and a local Docker Compose topology.

---

## 3. Overview

RideMind AI Phase 0 provides the foundational architecture and execution pipeline for all subsequent delivery milestones. 

The milestone establishes an end-to-end asynchronous investigation workflow:
1. **API Ingress:** A NestJS API receives analytical requests, validates payloads with Zod (mapping validation issues to a uniform error envelope), enforces header-based API-key authentication, supports client-supplied `Idempotency-Key` headers backed by a stored `request_hash`, creates a persistent investigation record in PostgreSQL, and enqueues a background job to Redis/BullMQ.
2. **Worker Processing:** An independent NestJS worker dequeues the job, queries spatial context from PostgreSQL using PostGIS (`geography(Point, 4326)` for true meter calculations), dispatches an HTTP request to the Python FastAPI stub ML service, and synthesizes a structured Decision Support Trace.
3. **Stub Heuristics:** In Phase 0, fields such as `hypothesis` and `confidenceScore` are deterministically generated and flagged as stub outputs (`is_stub: true`), establishing the contract and state machine without premature agent or model complexity.
4. **Single Source of Truth:** FastAPI OpenAPI schemas generate TypeScript types in `@ridemind/contracts`, while Zod is reserved strictly for NestJS HTTP request DTO validation.

---

## 4. Goals and Non-Goals

### 4.1 In-Scope Goals
* **Modular Monorepo Structure:** Establish a clean pnpm workspace separating `apps/api`, `apps/agent-worker`, `services/ml-service`, `packages/contracts`, and `packages/database`.
* **Containerized Infrastructure & Dual-Profile DX:** Provide a local Docker Compose setup featuring PostgreSQL 16 (with PostGIS 3.4 and pgvector extensions pre-installed) and Redis 7, using `profiles: [demo]` in a single `docker-compose.yml` to support both a fast host-based dev workflow (`pnpm dev`) and a full multi-container demonstration profile (`docker compose --profile demo up`). Includes an idempotent, one-shot `migrate-seed` service to automatically run migrations and load seed data on demo startup.
* **Relational & Spatial Schema:** Define Prisma schemas (pinned to exact version `6.0.1`) with PostGIS geography types (`geography(Point, 4326)`) for trips and investigations (with unique `idempotency_key` and `request_hash`).
* **Deterministic Seeding & Dataset Tooling:** Provide a reproducible seed extraction script that samples 25,000 valid trips using a fixed random seed from candidate 2015 NYC TLC data (`yellow_tripdata_2015-01.csv`) into an approximately 2.4MB CSV (`data/seeds/tlc_manhattan_sample_25k.csv`), and an idempotent batch insert seed script (target: < 3 seconds runtime, < 50MB RAM). The TLC sample is a future-data artifact and is **not committed**; the committed dev seed is `data/seeds/synthetic_25k.csv`. Real TLC extraction requires the separately downloaded raw file.
* **Async Job Lifecycle & Failure Resilience:** Implement full BullMQ queue coordination with idempotent job IDs, 3 attempts with exponential backoff, immediate dead-lettering for non-retryable errors, terminal failure logging via `QueueEvents`, and ML call timeout/5xx retries with configurable `ML_TIMEOUT_MS`.
* **Contract-First ML Stub with Test Toggle:** Build a lightweight Python 3.11 FastAPI service exposing `/health`, `/models/info`, and `/predict/fare` with strict Pydantic models exporting OpenAPI definitions to generate TypeScript interfaces. Includes an environment-based test failure toggle (`SIMULATE_FAILURE="timeout"|"500"`, active only when `ENABLE_TEST_TOGGLES=true`), where `"timeout"` sleeps for 5s (exceeding the worker's configurable `ML_TIMEOUT_MS`).
* **Security & Ingress Guardrails:** Enforce API-key validation (`x-api-key`) in NestJS using constant-time hash comparison and request payload validation.

### 4.2 Out-of-Scope Non-Goals
* **Model Registry (Phase 4):** No `ModelRegistry` database table or artifact version tracking tables in Phase 0; deferred to Phase 4 (Fare ML Vertical Slice).
* **Autonomous LLM Agents (Phase 2):** No Google ADK orchestrator or LLM-driven decision logic in Phase 0.
* **MCP Domain Tools (Phase 1):** No Model Context Protocol servers in Phase 0.
* **Trained Machine Learning Models (Phase 4):** No scikit-learn, XGBoost, or regression training scripts.
* **Vector Embeddings & Semantic Retrieval (Phase 3):** No vector columns, HNSW index generation, or text embedding operations.
* **External Write Actions:** The system is strictly read-only decision support; no ride dispatching or external API mutations.
* **Web or Mobile UI:** Frontend interfaces are deferred to later delivery milestones.
* **Stale Investigation Sweeper (Phase 5):** Automated background sweepers recovering unqueued `PENDING` records are deferred to Phase 5 hardening.

---

## 5. Technical Plan

### 5.1 System Architecture & Data Flow

Phase 0 separates the HTTP ingress layer from the background execution worker while establishing typed communication with the ML service:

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
    Worker -->|"5. PostGIS Spatial Queries (ST_DWithin metres)"| DB
    Worker -->|"6. HTTP POST /predict/fare (with ML_TIMEOUT_MS timeout)"| ML["FastAPI ML Stub (services/ml-service)"]
    Worker -->|"7. Update Record (COMPLETED or FAILED)"| DB
```

### 5.2 Workspace Layout & Component Boundaries

The project is organized as a pnpm monorepo:

* **`apps/api` (NestJS):**
  * Responsibilities: Public HTTP API, API-key authentication guard (`x-api-key`), Zod validation pipes with custom exception filter mapping, idempotency key validation, creating initial `Investigation` rows in PostgreSQL, pushing jobs to BullMQ, and querying investigation statuses.
  * Invariants: Does not execute spatial calculations directly. Does not call the ML stub directly. Logs include `traceId` correlation.
* **`apps/agent-worker` (NestJS BullMQ Consumer):**
  * Responsibilities: Listens on the `investigations` queue. Loads investigation parameters, queries local trip density from PostgreSQL using PostGIS (`ST_DWithin`), requests fare estimates from the ML service, compiles the structured `DecisionSupportTrace`, and persists final outputs.
  * Invariants: Runs as an independent process from `apps/api`. Logs include `traceId` correlation.
* **`services/ml-service` (Python 3.11 + FastAPI):**
  * Responsibilities: Serves `/health`, `/models/info`, and `/predict/fare` endpoints using Pydantic request/response schemas. Exports OpenAPI specifications (`openapi.json`) used by the monorepo build pipeline to generate TypeScript types.
  * Invariants: Returns fixed deterministic values in Phase 0 with metadata `model_version: "v0.1.0-stub"`. Supports environment-driven failure simulation when enabled.
* **`packages/contracts` (TypeScript Library):**
  * Responsibilities: Houses generated TypeScript interfaces from the FastAPI OpenAPI schema via `openapi-typescript`, along with BullMQ job payload and result interfaces.
* **`packages/database` (Prisma & Query Library):**
  * Responsibilities: Houses `schema.prisma`, database migrations, custom SQL extension init scripts, typed raw spatial queries, connection pool configuration with statement timeouts, and the idempotent CSV raw SQL batch insert seed script.

### 5.3 Database Schema & PostGIS Modeling

The project pins **Prisma 6.0.1**. In Prisma 6.0.1, `typedSql` is enabled via preview features. Extensions (`postgis`, `vector`) are created directly in the initial SQL migration script. `Investigation.id` is typed as `@db.Uuid` to match `Trip.id`:

```prisma
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

generator client {
  provider        = "prisma-client-js"
  previewFeatures = ["typedSql"]
}

enum InvestigationStatus {
  PENDING
  PROCESSING
  COMPLETED
  FAILED
}

model Trip {
  id               String                                 @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  pickup_datetime  DateTime
  dropoff_datetime DateTime
  passenger_count  Int
  trip_distance    Decimal                                @db.Decimal(10, 2)
  fare_amount      Decimal                                @db.Decimal(10, 2)
  pickup_location  Unsupported("geography(Point, 4326)")
  dropoff_location Unsupported("geography(Point, 4326)")
  created_at       DateTime                               @default(now())

  @@map("trips")
}

model Investigation {
  id               String              @id @default(uuid()) @db.Uuid
  idempotency_key  String?             @unique
  request_hash     String?
  status           InvestigationStatus @default(PENDING)
  request_payload  Json
  result_summary   Json?
  error_message    String?
  started_at       DateTime?
  completed_at     DateTime?
  created_at       DateTime            @default(now())
  updated_at       DateTime            @updatedAt

  @@map("investigations")
}
```

* **Spatial Indexing & Migration Setup:**
  Only `pickup_location` is indexed in Phase 0 because proximity queries filter solely on the pickup point. Generated using `prisma migrate dev --create-only`:
  ```sql
  CREATE EXTENSION IF NOT EXISTS postgis;
  CREATE EXTENSION IF NOT EXISTS vector;
  CREATE INDEX IF NOT EXISTS trips_pickup_location_idx ON trips USING GIST (pickup_location);
  ```

* **Dataset Verification, Sampling & Seed Tooling:**
  * **Coordinate Verification (`to verify`):** Monthly TLC data prior to July 2016 contains floating-point coordinate columns (`pickup_longitude`, `pickup_latitude`, `dropoff_longitude`, `dropoff_latitude`). Target candidate source is January 2015 Yellow Taxi records (`yellow_tripdata_2015-01.csv`), to be formally verified upon initial data pull.
  * **Failure Path for Missing Coordinates:** If the candidate dataset is inspected and lacks coordinate columns, `scripts/extract-seed.py` aborts immediately with a descriptive fatal error: `"Fatal: Dataset lacks pickup_latitude/pickup_longitude coordinate columns. Verification failed; supply pre-July 2016 Yellow Taxi data."`
  * **Seed Generation Tool (`scripts/extract-seed.py`):**
    * Streams raw NYC TLC CSV data from `data/raw/` (which is excluded via `.gitignore`).
    * Filters for valid Manhattan bounding box (lat `[40.7000, 40.8200]`, lon `[-74.0200, -73.9300]`), `passenger_count > 0`, and `fare_amount > 2.50`.
    * Performs deterministic uniform reservoir sampling using a **fixed random seed** (`seed=42`) to extract exactly 25,000 trips.
    * Exports to `data/seeds/tlc_manhattan_sample_25k.csv` (approximate file size: ~2.4MB uncompressed, ~650KB gzipped). This output is deferred until real TLC data is downloaded and verified; it is not present in a fresh clone. `pnpm db:seed` defaults to the committed `data/seeds/synthetic_25k.csv`.
  * **Idempotent Batch Ingestion Script (`pnpm db:seed`):**
    * Checks existing table row count: `SELECT COUNT(*)::int FROM trips`.
    * **Default Behavior:** If `trips` is non-empty (>0 rows), logs `"Trips table already seeded; skipping (use --force to truncate and re-seed)"` and exits cleanly with code 0.
    * **Force Flag (`--force`):** Truncates `trips` (`TRUNCATE TABLE trips;`) before executing insertion.
    * Executes multi-row batch inserts of 1,000 trips over `pg` directly, omitting `id` and `created_at` to use PostgreSQL server defaults:
      ```sql
      -- Parameter annotations: $6, $8 = longitude; $7, $9 = latitude
      INSERT INTO trips (
        pickup_datetime, dropoff_datetime, passenger_count, trip_distance, fare_amount, pickup_location, dropoff_location
      ) VALUES (
        $1, $2, $3, $4, $5,
        ST_SetSRID(ST_MakePoint($6 /* lon */, $7 /* lat */), 4326)::geography,
        ST_SetSRID(ST_MakePoint($8 /* lon */, $9 /* lat */), 4326)::geography
      )
      ```
    * **Performance targets:** Target < 3 seconds total runtime; target < 50MB peak heap usage.

* **Spatial Query in Metres (`ST_DWithin`) with Statement Timeout:**
  Executed with connection-level `statement_timeout = 3000ms` (governed by `DB_STATEMENT_TIMEOUT_MS`, default 3000ms for API and worker queries; migrate and seed operations use no timeout). Parameter order for `ST_MakePoint` is `$1 = longitude`, `$2 = latitude`. If no trips match within 500m, `historicalAverageFareWithin500m` returns `NULL`:
  ```sql
  -- Parameter annotations: $1 = longitude, $2 = latitude
  SELECT 
    COUNT(*)::int AS "historicalTripsWithin500m",
    AVG(fare_amount)::float AS "historicalAverageFareWithin500m"
  FROM trips
  WHERE ST_DWithin(
    pickup_location,
    ST_SetSRID(ST_MakePoint($1 /* lon */, $2 /* lat */), 4326)::geography,
    500
  );
  ```

### 5.4 FastAPI ML Stub Contract & Distance Calculation

#### Trip Distance Calculation & Train/Serve Skew Note
* In Phase 0, before calling `/predict/fare`, the worker computes straight-line geodesic distance in miles using the Haversine formula from pickup and dropoff coordinates.
* **Train/Serve Skew Note:** The historical TLC dataset records odometer/taximeter road distance in `trip_distance`. Straight-line Haversine distance is an approximation and differs systematically from road distance (typically by a Manhattan street-grid tortuosity factor of ~1.2–1.4x). In Phase 4, the ML feature pipeline must explicitly standardize on either routing-engine road distance or haversine distance across both training and serving to avoid feature skew.

#### Endpoints & Contract Definitions

* **`POST /predict/fare`**
  * **Request Shape (Pydantic / TS Contract):**
    ```json
    {
      "pickup_latitude": 40.7484,
      "pickup_longitude": -73.9851,
      "dropoff_latitude": 40.7489,
      "dropoff_longitude": -73.9855,
      "pickup_datetime": "2026-11-24T10:00:00Z",
      "passenger_count": 1,
      "trip_distance_miles": 0.52
    }
    ```
  * **Response Shape (200 OK):**
    ```json
    {
      "model_version": "v0.1.0-stub",
      "base_fare": 18.50,
      "currency": "USD",
      "confidence_score": 0.85,
      "is_stub": true,
      "calculated_features": {
        "trip_distance_miles": 0.52,
        "is_peak_hour": false
      }
    }
    ```

* **`GET /models/info`**
  * **Response Shape (200 OK):**
    ```json
    {
      "model_name": "fare_prediction_stub",
      "active_version": "v0.1.0-stub",
      "model_type": "heuristic_baseline",
      "is_stub": true,
      "supported_regions": ["Manhattan, NY"]
    }
    ```

### 5.5 API Contract & Ingress Specifications

All API endpoints require the `x-api-key` header unless noted otherwise.

> [!NOTE]
> **List Endpoints & Pagination:** N/A for Phase 0. Phase 0 provides point lookups by ID (`GET /api/v1/investigations/:id`). Search, list queries, and pagination are introduced in Phase 1 (Data & Analytics MCP).

#### Error Format & Zod Mapping
A custom NestJS `ZodValidationFilter` maps Zod validation issues into the standard NestJS exception envelope:
```json
{
  "statusCode": 400,
  "message": ["pickup_latitude must be between -90 and 90"],
  "error": "Bad Request"
}
```

#### Endpoints

1. **`GET /health`**
   * **Auth:** None (Public)
   * **Response (200 OK):**
     ```json
     {
       "status": "healthy",
       "services": {
         "database": "connected",
         "redis": "connected"
       },
       "timestamp": "2026-11-24T10:05:00.000Z"
     }
     ```

2. **`POST /api/v1/investigations`**
   * **Auth:** Required (`x-api-key`)
   * **Headers:** Optional `Idempotency-Key: <string>`
   * **Request Body:**
     ```json
     {
       "pickup_longitude": -73.9851,
       "pickup_latitude": 40.7484,
       "dropoff_longitude": -73.9855,
       "dropoff_latitude": 40.7489,
       "pickup_datetime": "2026-11-24T10:00:00.000Z",
       "passenger_count": 1
     }
     ```
   * **Responses:**
     * **202 Accepted:** Investigation created or currently in progress.
       ```json
       {
         "investigationId": "c8a14b18-7b94-4d89-9a74-d4b9b9a67451",
         "status": "PENDING",
         "statusUrl": "/api/v1/investigations/c8a14b18-7b94-4d89-9a74-d4b9b9a67451",
         "createdAt": "2026-11-24T10:05:00.000Z"
       }
       ```
     * **200 OK:** If an `Idempotency-Key` was previously completed, returns the completed investigation record directly (uses the same shape as `GET /api/v1/investigations/:id` State 1: `COMPLETED` below).
     * **400 Bad Request:** Payload validation fails.
     * **401 Unauthorized:** Missing or invalid `x-api-key`.
     * **409 Conflict:** If an `Idempotency-Key` is replayed with a payload differing from the initial submission.
     * **422 Unprocessable Entity:** If an `Idempotency-Key` is replayed for an investigation that previously reached `FAILED` status, returning the failure reason (uses the same shape as `GET /api/v1/investigations/:id` State 3: `FAILED` below).
     * **500 Internal Server Error:** Database insert or Redis enqueue failure.

3. **`GET /api/v1/investigations/:id`**
   * **Auth:** Required (`x-api-key`)
   * **Responses (200 OK):**
     * **State 1: `COMPLETED`** (Canonical single copy of the `DecisionSupportTrace` schema):
       ```json
       {
         "investigationId": "c8a14b18-7b94-4d89-9a74-d4b9b9a67451",
         "status": "COMPLETED",
         "startedAt": "2026-11-24T10:05:01.000Z",
         "completedAt": "2026-11-24T10:05:03.000Z",
         "result": {
           "traceId": "c8a14b18-7b94-4d89-9a74-d4b9b9a67451",
           "status": "COMPLETED",
           "is_stub": true,
           "hypothesis": {
             "claim": "Estimated fare is consistent with historical 500m cluster average.",
             "is_stub": true
           },
           "spatialContext": {
             "historicalTripsWithin500m": 142,
             "historicalAverageFareWithin500m": 17.80,
             "searchRadiusMeters": 500,
             "is_stub": false
           },
           "modelInference": {
             "modelVersion": "v0.1.0-stub",
             "baseFare": 18.50,
             "confidenceScore": 0.85,
             "is_stub": true
           },
           "timestamps": {
             "enqueuedAt": "2026-11-24T10:05:00.000Z",
             "completedAt": "2026-11-24T10:05:02.150Z",
             "durationMs": 2150
           }
         },
         "error": null
       }
       ```
     * **State 2: `PENDING` / `PROCESSING`**
       ```json
       {
         "investigationId": "c8a14b18-7b94-4d89-9a74-d4b9b9a67451",
         "status": "PROCESSING",
         "startedAt": "2026-11-24T10:05:01.000Z",
         "completedAt": null,
         "result": null,
         "error": null
       }
       ```
     * **State 3: `FAILED`**
       ```json
       {
         "investigationId": "c8a14b18-7b94-4d89-9a74-d4b9b9a67451",
         "status": "FAILED",
         "startedAt": "2026-11-24T10:05:01.000Z",
         "completedAt": "2026-11-24T10:05:04.000Z",
         "result": null,
         "error": "ML service connection timeout after 3 attempts"
       }
       ```
   * **Error Responses:**
     * **404 Not Found:** `investigationId` does not exist.
     * **401 Unauthorized:** Missing or invalid `x-api-key`.

### 5.6 Decision Support Trace Interface

The canonical JSON shape of `DecisionSupportTrace` is documented in Section 5.5 under `GET /api/v1/investigations/:id` (State 1: COMPLETED). In TypeScript, this contract is exported from `packages/contracts/src/queue-contracts.ts` as:

```typescript
export interface DecisionSupportTrace {
  traceId: string;
  status: 'COMPLETED';
  is_stub: boolean;
  hypothesis: {
    claim: string;
    is_stub: boolean;
  };
  spatialContext: {
    historicalTripsWithin500m: number;
    historicalAverageFareWithin500m: number | null;
    searchRadiusMeters: number;
    is_stub: boolean;
  };
  modelInference: {
    modelVersion: string;
    baseFare: number;
    confidenceScore: number;
    is_stub: boolean;
  };
  timestamps: {
    enqueuedAt: string;
    completedAt: string;
    durationMs: number;
  };
}
```

### 5.7 BullMQ Job Lifecycle & Ingress Atomicity

#### Idempotency & Payload Hashing
* When `Idempotency-Key` is provided, `apps/api` computes `request_hash = sha256(canonicalJson(request_payload))`.
* **Insert Attempt & Concurrent Duplicates:**
  * `apps/api` attempts to insert the record storing both `idempotency_key` and `request_hash`.
  * If two identical requests arrive concurrently, the second insert fails with a unique constraint violation on `idempotency_key`. The catch handler intercepts this, re-reads the existing record from the database, compares its `request_hash` to the incoming hash, and proceeds to return `202 Accepted` (or `200 OK` if already completed) pointing to the existing `investigationId`.
* **Conflict & Hash Validation:**
  * If a record exists with the same `idempotency_key`:
    * If `existing.request_hash !== incoming.request_hash`: Returns **`409 Conflict`** (`"Idempotency-Key reuse with different request payload"`).
    * If hashes match and `existing.status === "COMPLETED"`: Returns **`200 OK`** with completed result.
    * If hashes match and `existing.status === "FAILED"`: Returns **`422 Unprocessable Entity`** (`"Cannot replay failed investigation with same idempotency key; use a new key to retry"`).
    * If hashes match and status is `PENDING` or `PROCESSING`: Returns **`202 Accepted`**.
* **Requests Without `Idempotency-Key`:**
  * Each submission without an idempotency header is treated as a separate investigation: generates a new `investigationId = uuid()`, persists a new row, and enqueues a job with `jobId: investigationId`.

#### DB-Insert vs. Enqueue Failure Handling
1. NestJS writes initial record in PostgreSQL with status `PENDING`.
2. NestJS enqueues job to Redis (`investigationsQueue.add(jobName, payload, { jobId: investigationId })`).
3. If Redis enqueue fails:
   * NestJS updates database record to `status: FAILED`, `error_message: "Failed to enqueue background job"`.
   * Returns `500 Internal Server Error`.
4. **Stale-PENDING Limitation:** A process crash between DB insert and Redis enqueue leaves the record in `PENDING`. In Phase 0, this is treated as a known edge-case; a background recovery sweeper cron is scheduled for Phase 5 (Hardening).

### 5.8 Failure Handling & Error Classification

1. **BullMQ Attempts & Exponential Backoff:**
   * Default queue configuration: `attempts: 3`, backoff `type: 'exponential', delay: 1000` (1s, 2s, 4s).
   * **Test-Suite Backoff Configuration:** For automated integration and E2E tests, the backoff delay is configurable via environment variable `BULLMQ_BACKOFF_DELAY_MS` (defaulting to 1000ms in production/dev, but lowered to 100ms in test environments with an explicit Jest test timeout of 10000ms) to prevent slow test execution.
2. **Error Classification, Timeouts & Database Statement Limits:**
   * **Database Statement Timeout:** Database connection pool sets `statement_timeout: 3000` (governed by `DB_STATEMENT_TIMEOUT_MS`, default 3000ms) for API and worker connections only; migrate and seed operations use no statement timeout. A database statement timeout is classified as a retryable error, ensuring runaway spatial queries fail fast and trigger worker retry handling.
   * **Retryable Errors:** ML service network timeout (governed by configurable `ML_TIMEOUT_MS`, default 3000ms in production/dev, lowered to 500ms in tests), ML service HTTP 5xx responses, PostgreSQL query statement timeout (`DB_STATEMENT_TIMEOUT_MS`) / connection pool timeout, transient Redis connection drops. BullMQ retries up to attempt 3.
   * **Non-Retryable Errors:** Invalid payload coordinates unhandled by Zod, PostGIS geometry calculation errors, or HTTP 4xx response from internal services. If encountered, the worker throws an `UnrecoverableError`, causing BullMQ to halt retries immediately.
3. **Terminal Failure Handling (Outcome-Driven via `QueueEvents`):**
   * *Mechanism (`to verify` against BullMQ docs):* A centralized `QueueEvents` listener intercepts all terminal job failure events (whether caused by exhausted retry attempts, an explicit `UnrecoverableError`, or worker timeout).
   * Upon receiving the failed event, the listener executes a PostgreSQL update:
     * `status = "FAILED"`
     * `error_message = failedReason`
     * `completed_at = new Date()`
   * This guarantees that regardless of which failure path terminates the job, the database record is consistently stamped with terminal failure status.

### 5.9 Local Infrastructure & Environment Topology

* **Environment Configuration (`.env.example`):**
  Provides ready-to-run development defaults for both host-run mode and container mode:
  ```bash
  # Database Credentials (Single Source of Truth)
  POSTGRES_USER=ridemind
  POSTGRES_PASSWORD=ridemind_local_password
  POSTGRES_DB=ridemind
  POSTGRES_PORT=5432

  # Redis Configuration
  REDIS_PORT=6379

  # Host-Run Mode URLs (Default for pnpm dev on Fedora host)
  DATABASE_URL=postgresql://ridemind:ridemind_local_password@localhost:5432/ridemind?schema=public
  REDIS_URL=redis://localhost:6379
  ML_SERVICE_URL=http://localhost:8000

  # API Ingress Security (Demo API Key and SHA-256 Hash)
  # Demo Key: "rm_dev_test_key_12345"
  # Hash: sha256("rm_dev_test_key_12345")
  API_KEY_HASH=2119f1c8240b0d114928d35ff42dc0cf47cda1e9ec0413729e33acc979cc7d96

  # Application Config
  PORT=3000
  NODE_ENV=development
  DB_STATEMENT_TIMEOUT_MS=3000
  ML_TIMEOUT_MS=3000
  BULLMQ_BACKOFF_DELAY_MS=1000

  # Test-Only Toggles (Disabled by default)
  ENABLE_TEST_TOGGLES=false
  SIMULATE_FAILURE=""
  ```

* **Single `docker-compose.yml` with Profiles:**
  Credentials and ports are sourced exclusively from `.env`. Service hostnames are used for inter-container communication:
  ```yaml
  services:
    postgres:
      build: ./infrastructure/docker/postgres
      environment:
        POSTGRES_USER: ${POSTGRES_USER:-ridemind}
        POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-ridemind_local_password}
        POSTGRES_DB: ${POSTGRES_DB:-ridemind}
      ports: ["${POSTGRES_PORT:-5432}:5432"]
      healthcheck:
        test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER:-ridemind}"]
        interval: 5s
        timeout: 5s
        retries: 5

    redis:
      image: redis:7-alpine
      ports: ["${REDIS_PORT:-6379}:6379"]
      healthcheck:
        test: ["CMD", "redis-cli", "ping"]
        interval: 5s
        timeout: 5s
        retries: 5

    ml-service:
      build: ./services/ml-service
      profiles: ["demo"]
      ports: ["8000:8000"]
      env_file: .env
      environment:
        PORT: 8000
      healthcheck:
        test: ["CMD", "curl", "-f", "http://localhost:8000/health"]
        interval: 5s
        timeout: 5s
        retries: 5

    migrate-seed:
      build:
        context: .
        dockerfile: ./packages/database/Dockerfile
      profiles: ["demo"]
      env_file: .env
      environment:
        DATABASE_URL: postgresql://${POSTGRES_USER:-ridemind}:${POSTGRES_PASSWORD:-ridemind_local_password}@postgres:5432/${POSTGRES_DB:-ridemind}?schema=public
      depends_on:
        postgres: { condition: service_healthy }
      restart: "no"

    api:
      build:
        context: .
        dockerfile: ./apps/api/Dockerfile
      profiles: ["demo"]
      ports: ["3000:3000"]
      env_file: .env
      environment:
        DATABASE_URL: postgresql://${POSTGRES_USER:-ridemind}:${POSTGRES_PASSWORD:-ridemind_local_password}@postgres:5432/${POSTGRES_DB:-ridemind}?schema=public
        REDIS_URL: redis://redis:6379
        ML_SERVICE_URL: http://ml-service:8000
        PORT: 3000
      depends_on:
        postgres: { condition: service_healthy }
        redis: { condition: service_healthy }
        ml-service: { condition: service_healthy }
        migrate-seed: { condition: service_completed_successfully }
      healthcheck:
        test: ["CMD", "curl", "-f", "http://localhost:3000/health"]
        interval: 5s
        timeout: 5s
        retries: 5

    agent-worker:
      build:
        context: .
        dockerfile: ./apps/agent-worker/Dockerfile
      profiles: ["demo"]
      env_file: .env
      environment:
        DATABASE_URL: postgresql://${POSTGRES_USER:-ridemind}:${POSTGRES_PASSWORD:-ridemind_local_password}@postgres:5432/${POSTGRES_DB:-ridemind}?schema=public
        REDIS_URL: redis://redis:6379
        ML_SERVICE_URL: http://ml-service:8000
      depends_on:
        postgres: { condition: service_healthy }
        redis: { condition: service_healthy }
        ml-service: { condition: service_healthy }
        migrate-seed: { condition: service_completed_successfully }
  ```

---

## 6. Alternatives Considered

### 6.1 Dual-Contract Authoring (Manual Zod + Manual Pydantic)
* **Description:** Manually writing Zod schemas in `packages/contracts` and independently maintaining Pydantic models in `services/ml-service`.
* **Decision:** *Rejected by author.* Maintaining separate, duplicate schemas across TypeScript and Python invariably causes contract drift as fields, units, and nullability evolve. Using FastAPI’s auto-generated `openapi.json` as the authoritative single source of truth via `openapi-typescript` guarantees 100% type safety across the network boundary, while keeping Zod strictly scoped to NestJS HTTP request DTO validation.

### 6.2 Parquet vs. CSV Ingestion for Local Seeding
* **Description:** Seeding the 25,000-trip NYC TLC Manhattan sample directly from raw parquet files using a Node.js parquet reader library (e.g., `parquetjs-lite` or `hyparquet`).
* **Decision:** *Rejected by author.* Node.js parquet parsing libraries introduce heavy native dependencies, complex buffer handling, and potential runtime incompatibilities on Fedora. Seeding from a clean, pre-filtered CSV export (`data/seeds/tlc_manhattan_sample_25k.csv`) from candidate 2015 NYC TLC data using Node.js stream processing and raw SQL parameterized batch inserts targets `< 3 seconds` runtime and `< 50MB RAM`.

### 6.3 Immediate pgvector Column Modeling in Phase 0
* **Description:** Defining `embedding Unsupported("vector(1536)")` columns and creating HNSW vector indexes on database tables in the initial Phase 0 Prisma migration.
* **Decision:** *Rejected by author.* No embeddings or semantic retrieval models exist in Phase 0. Defining unused vector columns introduces dead schema weight and unnecessary index build overhead. Installing the `vector` extension in PostgreSQL during Docker initialization is sufficient to prepare the infrastructure, deferring column definitions to Phase 3 (Memory Architecture).

### 6.4 Monolithic Single-Process Architecture (Combined API + Worker)
* **Description:** Running BullMQ queue producers and background workers inside the exact same NestJS process instance.
* **Decision:** *Rejected by author.* While easier to launch with a single command, running background tasks and HTTP listeners in one Node.js process obscures worker queue failure modes and prevents testing independent container restarts. Separating `apps/api` and `apps/agent-worker` reflects the target architecture required when CPU-intensive agent workflows (Google ADK) are introduced in Phase 2.

### 6.5 In-Memory / Mock ML Endpoint Inside NestJS
* **Description:** Simulating ML predictions entirely inside a NestJS service method instead of creating a separate Python FastAPI service.
* **Decision:** *Rejected by author.* A mock inside NestJS fails to validate the inter-service HTTP communication path, network timeout handling, and OpenAPI code generation pipeline. Establishing the Python FastAPI service on day one ensures zero architectural churn when scikit-learn models replace the stub in Phase 4 (Fare ML vertical slice).

---

## 7. Detailed Implementation Plan

The implementation is broken down into small, ordered, independently verifiable steps. Each step corresponds to a single commit, references every file touched with its rationale, includes unit/integration tests alongside, and defines an unambiguous completion condition ("Done when").

```
                                  IMPLEMENTATION PIPELINE
┌─────────────────────────┐     ┌─────────────────────────┐     ┌─────────────────────────┐
│ Step 0: Data Gate       │ ──> │ Step 1: Workspace/Infra │ ──> │ Step 2: Database & Seed │
│ TLC download & sample   │     │ pnpm, Compose, .env     │     │ Prisma, PostGIS, CSV    │
└─────────────────────────┘     └─────────────────────────┘     └─────────────────────────┘
                                                                             │
┌─────────────────────────┐     ┌─────────────────────────┐     ┌────────────▼────────────┐
│ Step 4b: Worker Spatial │ ──> │ Step 4a: Ingress API    │ <── │ Step 3: ML Stub & Types │
│ Haversine, PostGIS, ML  │     │ Auth, Zod, Idempotency  │     │ FastAPI, fail-toggle, TS│
└─────────────────────────┘     └─────────────────────────┘     └─────────────────────────┘
             │
┌────────────▼────────────┐     ┌─────────────────────────┐     ┌─────────────────────────┐
│ Step 4c: Failure Listen │ ──> │ Step 4d: Dockerfiles    │ ──> │ Step 5: Verification    │
│ QueueEvents & dead-let  │     │ api, worker, ml, seed   │     │ E2E failure-suite, demo │
└─────────────────────────┘     └─────────────────────────┘     └─────────────────────────┘
```

---

### Step 0: Data Gate — TLC 2015 Source Verification and Sample Extraction

* **Goal:** Verify coordinate presence in 2015 NYC TLC Yellow Taxi records, extract a reproducible 25,000-trip Manhattan sample using a fixed random seed, place the pre-committed CSV in the repo, and ignore raw downloads.
* **Source Download (to verify):** If raw data is not present in `data/raw/yellow_tripdata_2015-01.csv`, download from the third-party mirror via curl:
  ```bash
  mkdir -p data/raw && curl -sSL -f -o data/raw/yellow_tripdata_2015-01.csv "https://modin-datasets.s3.amazonaws.com/testing/yellow_tripdata_2015-01.csv" # to verify mirror URL
  ```
* **Files Touched:**
  * `.gitignore`: Ensure `data/raw/` is explicitly ignored.
  * `scripts/extract-seed.py`: Python CLI tool streaming raw 2015 TLC CSV from `data/raw/` (or via source URL / mirror), checking coordinate columns (failing loudly with exit code 1 if missing), applying bounding box filters and uniform reservoir sampling (`seed=42`), and writing CSV.
  * `data/seeds/tlc_manhattan_sample_25k.csv`: 25,000-row CSV file (~2.4MB uncompressed, committed to git for instant fresh-clone readiness).
  * `scripts/tests/test_extract_seed.py`: Unit test verifying missing coordinate detection, bounding box filtering, and exact 25,000 row output.
* **Done when:** Running `python scripts/extract-seed.py` successfully validates raw data coordinates, generates `data/seeds/tlc_manhattan_sample_25k.csv` with exactly 25,000 rows, and `pytest scripts/tests/` passes.

---

### Step 1: Workspace Skeleton, Base Packages, and Local Infrastructure

* **Goal:** Establish the pnpm monorepo structure, shared TypeScript configurations, environment templates with startup validation, root scripts (including `db:migrate`), and base Docker Compose.
* **Files Touched:**
  * `package.json` (root): Add monorepo scripts (`pnpm dev`, `pnpm build`, `pnpm test`, `pnpm test:e2e`, `pnpm generate:contracts`, `pnpm db:migrate`, `pnpm db:seed`) and workspace devDependencies.
  * `pnpm-workspace.yaml` (root): Define workspace paths (`apps/*`, `packages/*`, `services/*`).
  * `.env.example` (root): Document all environment variables with single-source DB credentials (`POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_PORT`, `REDIS_PORT`), host-run URLs (`localhost`), a pre-configured demo API key (`rm_dev_test_key_12345`) with its SHA-256 hash (`API_KEY_HASH`), and test toggles.
  * `packages/tsconfig/base.json`: Base TypeScript compiler options (Node 20/22 target, strict mode).
  * `packages/tsconfig/nestjs.json`: NestJS TypeScript options (decorators, reflection).
  * `packages/tsconfig/package.json`: Manifest for `@ridemind/tsconfig`.
  * `infrastructure/docker/postgres/Dockerfile`: Dockerfile extending `postgis/postgis:16-3.4` with `postgresql-16-pgvector`.
  * `docker-compose.yml`: Base Compose file defining `postgres` and `redis` with health checks.
* **Done when:** `docker compose up -d` starts `postgres` and `redis`, both reach `healthy` status via `docker compose ps`, and `pnpm install` succeeds across the workspace.

---

### Step 2: Database Schema, Migrations, and Curated Seed Ingestion

* **Goal:** Initialize PostgreSQL extensions (`postgis`, `vector`), define Prisma models (with `Investigation.id @db.Uuid`), generate migration with `--create-only`, and implement the fast raw SQL batch seeder with idempotency checks.
* **Files Touched:**
  * `packages/database/package.json`: Register `@ridemind/database` with `prisma@6.0.1`, `@prisma/client@6.0.1`, `pg`, `@types/pg`.
  * `packages/database/tsconfig.json`: TypeScript config extending `@ridemind/tsconfig/base.json`.
  * `packages/database/prisma/schema.prisma`: Define Prisma datasource, generator (`typedSql` preview), enums, and models (`Trip`, `Investigation`).
  * `packages/database/prisma/migrations/0_init/migration.sql`: Generated using `prisma migrate dev --create-only`, creating `postgis`/`vector` extensions, tables, and GiST index `trips_pickup_location_idx`.
  * `packages/database/src/seed.ts`: Stream-based Node.js batch insertion script (`pnpm db:seed`) executing parameterized multi-row batch inserts of 1,000 rows over `pg`. Includes idempotency check: skips insertion if `trips` already has rows unless `--force` is passed (which truncates).
  * `packages/database/src/index.ts`: Export Prisma client instance and database pool configuration with `statement_timeout: 3000` (governed by `DB_STATEMENT_TIMEOUT_MS`).
  * `packages/database/test/seed.spec.ts`: Integration test verifying 25,000 rows inserted with valid PostGIS geometry and verifying idempotent skip behavior on repeat runs.
* **Done when:** `pnpm --filter @ridemind/database prisma migrate deploy` succeeds, `pnpm db:seed` inserts 25,000 trips into PostgreSQL with recorded seed runtime (target < 3 seconds), and zero memory errors.

---

### Step 3: FastAPI ML Stub, Failure Toggle, and TypeScript Contract Generation

* **Goal:** Build the Python FastAPI stub service with strict Pydantic schemas and env-driven test failure toggle, generating TypeScript types into `@ridemind/contracts`.
* **Files Touched:**
  * `services/ml-service/pyproject.toml`: Python project metadata (`fastapi`, `uvicorn`, `pydantic`, `pytest`).
  * `services/ml-service/app/schemas/predict.py`: Pydantic request/response schemas for `/predict/fare` and `/models/info`.
  * `services/ml-service/app/main.py`: FastAPI app exposing `GET /health`, `GET /models/info`, and `POST /predict/fare`. When `ENABLE_TEST_TOGGLES=true`, checks `SIMULATE_FAILURE`: if `"timeout"`, sleeps for 5s; if `"500"`, raises HTTP 500.
  * `services/ml-service/tests/test_api.py`: Pytest suite testing normal responses and env-driven failure simulation.
  * `scripts/export-openapi.py`: Script exporting FastAPI OpenAPI schema to `packages/contracts/openapi.json`.
  * `packages/contracts/package.json`: Register `@ridemind/contracts` with `openapi-typescript` devDependency and script `generate:contracts`.
  * `packages/contracts/tsconfig.json`: TypeScript compiler options.
  * `packages/contracts/src/ml-contracts.ts`: Generated TypeScript interfaces from OpenAPI.
  * `packages/contracts/src/queue-contracts.ts`: BullMQ investigation job payload and `DecisionSupportTrace` interface.
  * `packages/contracts/src/index.ts`: Public export barrel.
* **Done when:** `pytest` in `services/ml-service` passes 100%, and running root `pnpm generate:contracts` populates `packages/contracts/src/ml-contracts.ts` with clean TypeScript types.

---

### Step 4a: Ingress API — Auth, Zod Validation, Hash & Idempotency

* **Goal:** Implement NestJS API ingress with API key authentication, Zod validation filter mapping, canonical JSON payload hashing, and idempotent job creation.
* **Files Touched:**
  * `apps/api/package.json`: Register `api` dependencies.
  * `apps/api/src/common/guards/api-key.guard.ts`: Header guard verifying `x-api-key` using constant-time crypto comparison against `API_KEY_HASH`.
  * `apps/api/src/common/filters/zod-validation.filter.ts`: Exception filter mapping Zod validation errors to NestJS error envelope.
  * `apps/api/src/common/utils/hash.ts`: Canonical JSON serialization and SHA-256 calculation.
  * `apps/api/src/investigations/dto/create-investigation.dto.ts`: Zod request schema.
  * `apps/api/src/investigations/investigations.controller.ts`: Controller with `POST /api/v1/investigations` and `GET /api/v1/investigations/:id`.
  * `apps/api/src/investigations/investigations.service.ts`: Business logic handling DB write, conflict detection, and BullMQ dispatch with `traceId` logging.
  * `apps/api/src/health/health.controller.ts`: Health check endpoint.
  * `apps/api/src/main.ts`: Bootstrap with global pipes, filters, and env validation.
  * `apps/api/test/unit/hash.spec.ts`: Unit tests verifying deterministic hash calculation across key order.
  * `apps/api/test/unit/zod-filter.spec.ts`: Unit tests verifying error envelope mapping.
* **Done when:** API starts up, validates API keys and payload schemas, unit tests for hash and error filter pass, and `POST /api/v1/investigations` creates `PENDING` DB records and enqueues BullMQ jobs.

---

### Step 4b: Agent Worker — Spatial Query, Haversine, and ML Client

* **Goal:** Implement the BullMQ background worker executing Haversine distance calculations, PostGIS spatial queries (with 3000ms query timeout), and ML service communication with configurable `ML_TIMEOUT_MS`.
* **Files Touched:**
  * `apps/agent-worker/package.json`: Worker dependencies.
  * `apps/agent-worker/src/common/utils/haversine.ts`: Utility function calculating straight-line geodesic distance in miles.
  * `apps/agent-worker/src/services/spatial.service.ts`: Service executing raw SQL `ST_DWithin` query returning `historicalTripsWithin500m` and average fare (or null).
  * `apps/agent-worker/src/services/ml-client.service.ts`: HTTP client calling FastAPI `/predict/fare` with configurable `ML_TIMEOUT_MS` (default 3000ms, test 500ms) and retryable 5xx handling.
  * `apps/agent-worker/src/processors/investigation.processor.ts`: BullMQ processor synthesizing and persisting `DecisionSupportTrace` with `traceId` logging.
  * `apps/agent-worker/src/main.ts`: Worker entry point.
  * `apps/agent-worker/test/unit/haversine.spec.ts`: Unit tests verifying distance accuracy against known Manhattan coordinate pairs.
* **Done when:** Worker picks up jobs from BullMQ, queries PostGIS successfully, calls FastAPI stub, updates PostgreSQL to `COMPLETED`, and unit tests pass.

---

### Step 4c: Terminal Failure Handling & Dead-Lettering

* **Goal:** Implement BullMQ `QueueEvents` listener and unrecoverable error handling to guarantee terminal failure states are recorded in PostgreSQL.
* **Files Touched:**
  * `apps/agent-worker/src/common/errors/unrecoverable.error.ts`: Custom error class halting BullMQ retries for non-retryable errors.
  * `apps/agent-worker/src/listeners/queue-events.listener.ts`: `QueueEvents` listener catching job failure events and marking DB record `status: FAILED` with error reason.
  * `apps/agent-worker/test/integration/failure-handling.spec.ts`: Integration test verifying exhausted attempts or unrecoverable errors set DB status to `FAILED`.
* **Done when:** Injecting a failure or unrecoverable error results in a terminal `FAILED` status and descriptive error message in PostgreSQL.

---

### Step 4d: Containerization — Dockerfiles for API, Worker, ML Service & Seed Service

* **Goal:** Author production-ready Dockerfiles for all applications, package the seed CSV into the database migration image with explicit entrypoint CMD, and integrate them into `docker-compose.yml` under the `demo` profile with full healthchecks and dependency wiring.
* **Files Touched:**
  * `apps/api/Dockerfile`: Multi-stage Dockerfile building NestJS API with curl for healthchecks.
  * `apps/agent-worker/Dockerfile`: Multi-stage Dockerfile building NestJS Worker.
  * `services/ml-service/Dockerfile`: Python 3.11 Dockerfile running uvicorn with curl for healthchecks.
  * `packages/database/Dockerfile`: Container image copying `data/seeds/tlc_manhattan_sample_25k.csv`, packaging migrations, Prisma CLI (which must be retained in the final runtime image), and idempotent seed runner with entrypoint `CMD ["sh", "-c", "pnpm prisma migrate deploy && pnpm db:seed"]`.
  * `docker-compose.yml`: Update service definitions for `api`, `agent-worker`, `ml-service`, and one-shot `migrate-seed` under `profiles: ["demo"]`.
* **Done when:** `docker compose --profile demo build` completes without errors for all images.

---

### Step 5: Test Automation, Failure Injection, and Portfolio Polish

* **Goal:** Build the complete end-to-end integration and failure test suite, and finalize documentation.
* **Files Touched:**
  * `apps/api/test/investigations.e2e-spec.ts`: Comprehensive E2E suite (configured with Jest timeout 10000ms, `BULLMQ_BACKOFF_DELAY_MS=100`, and `ML_TIMEOUT_MS=500`):
    1. Happy path: submit -> process -> poll -> status `COMPLETED`.
    2. Idempotency: replay identical key -> existing record; replay with altered body -> `409 Conflict`; replay of `FAILED` record -> `422`.
    3. Failure paths: E2E setup spins up or configures the FastAPI stub process with `ENABLE_TEST_TOGGLES=true` and `SIMULATE_FAILURE="timeout"` (triggers 5s sleep, exceeding `ML_TIMEOUT_MS=500`) or `"500"` -> verifies worker retries 3 times -> verifies DB record marked `FAILED` with descriptive error reason.
  * `README.md`: Portfolio guide documenting architecture, quickstart (`cp .env.example .env && docker compose --profile demo up`), API contracts, and roadmap positioning.
* **Done when:** Root `pnpm test:e2e` passes 100% of integration and failure-path tests, and `docker compose --profile demo up` launches all services into healthy states.
