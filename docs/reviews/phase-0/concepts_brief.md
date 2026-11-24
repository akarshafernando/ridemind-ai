# RideMind AI — Phase 1 Foundation: Architecture & Concept Brief

* **Author:** Akarsha Fernando
* **Date:** 2026-11-24
* **Scope:** Phase 1 (Foundation)

## Overview

RideMind AI Phase 1 establishes the production backend foundation for an agentic mobility intelligence and taxi-fare analytics platform. This milestone constructs a modular, local development and portfolio demonstration stack on Fedora (20GB RAM) without introducing speculative complexity. 

The system provides an end-to-end asynchronous decision and investigation pipeline: an HTTP API dispatches investigation requests to a resilient Redis/BullMQ queue, an independent worker processes the request by querying historical spatial context from PostgreSQL and requesting fare predictions from a Python FastAPI ML service, and records the complete decision trace back into PostgreSQL for client retrieval.

In this foundation phase, the ML service operates as a deterministic contract-first stub, and the worker executes a deterministic decision-support state machine. No real ML models or autonomous agent frameworks (Google ADK) are executed until subsequent phases, but all communication boundaries, schemas, and container topologies are established.

---

## Analysis & Core Contradictions

The multi-lens Goldfish review swarm identified three core design tensions and their inventive resolutions:

### 1. Portfolio Rigor vs. Stub Simplicity
* **Contradiction:** Labeling the project as "Agentic Mobility Intelligence" while using a deterministic ML stub and basic BullMQ worker risks appearing trivial or misleading to reviewers.
* **Resolution:** Structure the worker around a formal **Decision Support Trace Contract** (`{ traceId, hypothesis, spatialContext, retrievedHistoricalMetrics, modelInferenceContract, decisionRecommendation, confidenceScore }`), where fields such as `hypothesis` and `confidenceScore` are explicitly flagged as `is_stub: true` / stub-generated in Phase 1. This demonstrates production-grade agent harness engineering and observable state machine design before LLMs/real models are swapped in.

### 2. Modern Spatial + Vector Capabilities vs. Prisma Limitations
* **Contradiction:** PostgreSQL with PostGIS and pgvector is required, but Prisma ORM has limited native handling for spatial operations (`ST_DWithin`, `ST_Distance`).
* **Resolution:** Install the `pgvector` and `postgis` PostgreSQL extensions during Docker initialization. Defer actual vector column definitions (`embedding vector(...)`) to the Memory Phase (Phase 5). Maintain Prisma for relational schemas, migrations, and standard entity queries, while encapsulating PostGIS spatial columns (`pickup_location geometry(Point, 4326)`) and operations within a dedicated query layer using Prisma typed raw queries (`$queryRawTyped`).

### 3. Local Developer Velocity vs. Containerized Multi-Service Overhead
* **Contradiction:** Continuously rebuilding and running five containers (Postgres, Redis, API, Worker, Python ML) on a laptop slows down local developer iteration.
* **Resolution (Dual-Profile Topology):**
  * **Development Profile (`pnpm dev`):** Docker Compose manages stateful infrastructure only (Postgres + Redis). NestJS applications and FastAPI run natively on the host with hot-reloading.
  * **Demonstration Profile (`docker compose --profile demo up`):** All services build and run containerized with strict container health checks for a single-command evaluator walkthrough.

---

## Goals vs. Non-Goals

### In-Scope Goals (Phase 1)
* **pnpm Monorepo:** Structured workspace containing `apps/api`, `apps/agent-worker`, `services/ml-service`, `packages/contracts`, and `packages/database`.
* **Single Source of Truth for Contracts:** FastAPI OpenAPI schema (`openapi.json`) serves as the single source of truth for inter-service ML contracts, generating TypeScript types into `packages/contracts` (`openapi-typescript`). Zod is strictly reserved for NestJS HTTP request/input validation.
* **Database & Seed Pipeline:** PostgreSQL 16 image with PostGIS 3.4 and pgvector installed; Prisma schema with spatial geometry column support (vector columns deferred); fast seeding script loading a curated 25,000-trip slice of NYC TLC data (Manhattan cluster) directly from a local CSV export (`data/seeds/tlc_manhattan_sample_25k.csv`).
* **Async Job Processing:** BullMQ investigation queue with job state transitions (`PENDING` -> `PROCESSING` -> `COMPLETED` / `FAILED`) persisted in PostgreSQL.
* **FastAPI ML Stub:** Python 3.11 service exposing `/health`, `/models/info`, and `/predict/fare` adhering strictly to Pydantic schemas, generating the TS contract types.
* **API Ingress & Security:** NestJS API with simple, secure header-based API-key authentication (`x-api-key`) and input validation.
* **Reproducible Docker Compose:** Dual-mode setup with explicit service health checks.

### Out-of-Scope Non-Goals (Deferred to Later Phases)
* **Vector Columns & Semantic Retrieval:** `embedding vector(...)` columns and HNSW vector indexing are deferred to the Memory Phase (pgvector extension is enabled now in Postgres).
* **Autonomous LLM Agents:** No Google ADK orchestrators, prompt chains, or tool-calling agents in Phase 1.
* **Trained ML Models:** No scikit-learn/XGBoost training pipelines or real regression model artifacts.
* **External Write Actions:** System is read-only with respect to external mobility platforms; no ride booking or live dispatch.
* **Frontend Web/Mobile UI:** Headless backend API and CLI curl workflows only.
* **Parquet File Ingestion:** No parquet parsing libraries in the Node.js runtime for seeding; standard CSV stream parsing used instead.

---

## Alternatives Weighed

1. **Parquet vs. CSV for 25k Trip Seed**
   * *Rejected by author:* Parquet requires heavy native dependencies (e.g. `parquetjs` or Python conversions) during Node database seeding. A curated CSV export of 25,000 trips parses rapidly in Node.js via standard stream pipelines with minimal overhead.
2. **Dual-Contract Authoring (Manual Zod + Manual Pydantic)**
   * *Rejected by author:* Maintaining separate manual Zod schemas and Pydantic models creates drift. Using FastAPI's OpenAPI output as the authoritative schema to generate TypeScript types ensures 100% type safety, keeping Zod scoped strictly to NestJS input DTO validation.
3. **Immediate Vector Column Definition in Phase 1**
   * *Rejected by author:* Embedding columns without active embedding generation or vector queries add unnecessary migration schema complexity. Installing the extension now and defining vector columns in the Memory Phase avoids dead schema weight.
4. **Monolithic Single Process (API + Worker combined)**
   * *Rejected by author:* Combines HTTP serving and background execution in one Node.js runtime. While simpler to boot, it prevents testing independent queue failure modes and does not reflect the architecture required when ADK agent workers are introduced in Phase 3.

---

## Key Decisions & Staging for Next Steps

1. **Docker Custom Base for Postgres:** Create a simple `infrastructure/docker/postgres/Dockerfile` combining `postgis/postgis:16-3.4` with `postgresql-16-pgvector`. Extensions `postgis` and `vector` are initialized.
2. **Deterministic TLC Seed:** Curate 25k Manhattan trips in `data/seeds/tlc_manhattan_sample_25k.csv` with a fast TypeScript CSV-stream seed script.
3. **Single Contract Pipeline:** FastAPI Pydantic -> `openapi.json` -> `openapi-typescript` -> `packages/contracts`.
4. **Handoff Target:** Ready for formal specification via `/egm-draft` section-by-section.
