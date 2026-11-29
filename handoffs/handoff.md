# RideMind AI — Handoff

**Date:** 2026-11-29
**Repo:** `ridemind-ai` (pnpm monorepo)
**Branch:** `master`
**Base commit:** `3820043 feat: add ML service API tests per design draft §3.2.2 and spec-checklist §1.5, §4`
**Session focus:** Phase 2 Step 6 close-out, then **repo Phase 3 (Memory & Guardrails)** and **repo Phase 4 (Fare ML vertical slice on the committed synthetic dataset)**. User explicitly deferred the real TLC download; no dataset download is required for Phase 4. Phase 5 hardening close-out is recorded in §21.
**Session status:** Complete — Phase 5 Step 3c committed as the final implementation commit (`a9339b8e6d3389b608cea90205769d0b485fd1ba`); see §0 implementation log and §21. Post-close-out review fixes are committed in the post-review fix commit and tracked in `docs/reviews/phase-5/2026-11-29_FULL_REVIEW_FINDINGS.md`; no push has been performed.

> Read `AGENTS.md` first: before drafting or reviewing any design, read
> `docs/standards/spec-checklist.md` and answer or mark every item N/A.

---

## 0. Implementation log (this session)

| Step | Commit | State | Verification |
|---|---|---|---|
| Phase 2 Step 6 — compose/env + E2E rewrite | `b84c3ab` | Done | `pnpm -r test` 176 pass; API E2E 9/9 |
| Phase 3 Step 1 — memory/event/model schema + repository | `1a48593` | Done | database package 11/11 tests, `tsc -b` clean, both migrations applied |
| Phase 3 Step 2 — memory MCP server | `0238bc7` | Done | memory MCP 5/5, contracts build, compose config OK |
| Phase 3 Step 3 — working memory + orchestrator/memory wiring + event persistence | `faf846b` | Done | worker 70/70; `pnpm -r test` exit 0; API E2E 9/9 (after stopping the duplicate Docker demo worker); `pnpm -r build` clean |
| Phase 4 Step 1 — train real fare model on `synthetic_25k.csv` | `ac73646` | Done | Python training 5/5; artifact + `active.json` committed; MAE 3.877 vs baseline 4.451, R² 0.294 |
| Phase 4 Step 2 — FastAPI versioned serving + explain/anomaly routes | `abbba0d` | Done | Python suite 16/16; contracts regenerated from live OpenAPI; `tsc -b` clean |
| Phase 4 Step 3 — fare MCP/contracts + E2E assertions | `3d3647f` | Done | fare MCP 9/9; `pnpm -r test` 193 pass; API E2E 9/9 against the trained artifact; `pnpm -r build` clean |
| Docker/ML build fix — robust dataset path + pip retries | `cc9a804` | Done | Python suite 17/17; ML image built + smoke-tested via compose (`/ready`, `/v1/models/active`); Node image rebuild stalled on npm registry (§4.1) |
| Docs close-out (README, SITEMAP, phase-3/4 designs, tracked exception) | `e64ed2f` | Done | Phase 3/4 design docs added; Phase 1 `MCPToolset` exception closed; README/SITEMAP current |
| Phase 5 Step R — hardening design | `0d18082` | Done | Design + sitemap entry drafted against `docs/standards/spec-checklist.md` |
| Phase 5 review reports | `5d18e48`, `d9f51ba` | Done | Seven review reports; all 17 goldfish items marked `FIXED`; zero open 🔴 blockers |
| Phase 5 Step 3a — sweeper + test DB isolation | `929fd1d` | Done | Full §10 verification passed; sweeper, guard and marker-table isolation covered |
| Phase 5 Step 3b — eval + observability | `be043bb` | Done | Full §10 verification passed; `pnpm eval` 8/8 key-free cases; API/ML metrics live-checked |
| Phase 5 Step 3c — tenant boundary + walkthrough + close-out | `HEAD` at close-out | Done | Full §10 verification passed; API key and memory scope boundary tests pass; container-verified walkthrough evidence (§21) |

### Phase 3 Step 1 details

- `packages/database/prisma/migrations/1_memory/migration.sql`: `memory_items` (pgvector `vector(32)`,
  scope/status/validity constraints, HNSW index), `memory_links`, `procedures`,
  `investigation_events`, `model_versions` (one active version per model).
- `2_db_defaults/migration.sql`: adds real DB defaults for `investigations.id` and
  `updated_at` — Prisma's `@updatedAt`/`@default(uuid())` are client-side only, so raw
  SQL inserts failed before this (spec-checklist §3).
- `packages/database/src/memory.ts`: `MemoryRepository` with scope-filtered vector search,
  candidate → curated activation, investigation history, approved-procedure lookup and
  tombstoning that removes the embedding. Embeddings are deterministic 32-dim feature
  hashing (`createEmbedding`), explicitly documented as a local demo stand-in, not a
  trained semantic model. Prisma cannot express `vector`, so vector operations use raw SQL.
- Tests: `test/memory-embedding.spec.ts` (unit) and `test/memory-repository.spec.ts`
  (integration, guarded by `assertSafeTestDatabase`, cleans up its own rows).

### Phase 3 Step 3 details

- `apps/agent-worker/src/memory/working-memory.ts`: bounded (64 entries / 500 chars) task
  state in Redis with `EX TTL` from `WORKING_MEMORY_TTL_SECONDS` (default 3600); keys are
  `ridemind:working:<investigationId>:<runId>`. Postgres remains authoritative.
- `apps/agent-worker/src/services/memory-client.service.ts`: typed, scope-bound MCP client
  for all five memory tools. Scope is sent in **trusted headers** built from server-side
  config; tool arguments cannot override it. All calls are best-effort.
- Orchestrator changes: `memory_recall` step before evidence gathering passes at most three
  400-char summaries to specialists as explicitly untrusted evidence; an episodic
  `candidate` is saved after completion; working-memory init/step/tool-note/finish hooks
  are failure-tolerant. Memory/Redis failures cannot fail an investigation.
- Processor changes: durable `investigation_events` for `ATTEMPT_STARTED`,
  `ATTEMPT_FAILED`, each `STATE_TRANSITION` and each `STEP_COMPLETED` (best-effort audit
  writes). Unit test mocks now assert these; E2E asserts the persisted event types.
- `main.ts` wires `MemoryClientService` + `ioredis` `WorkingMemory` into the processor and
  drains both on shutdown. `.env.example` documents `MEMORY_MCP_URL`,
  `MEMORY_MCP_PORT` and `WORKING_MEMORY_TTL_SECONDS`; compose wires the worker to
  `http://mcp-memory:3004/mcp` with a health-gated dependency.

### Phase 4 Step 1 details

- `services/ml-service/ml/features.py`: one `feature_values()` used by training and
  inference — `trip_distance_miles`, `passenger_count`, NYC-local hour, weekday,
  weekday-peak flag. Naive CSV times are NYC wall-clock; HTTP callers send UTC.
- `services/ml-service/ml/train.py`: time-ordered 80/20 split at `2015-01-27 09:05:00`,
  baseline mean / `LinearRegression` / random-forest challenger, winner by MAE+RMSE.
  On all 25,000 synthetic rows: baseline MAE 4.4509, **linear MAE 3.8769 / RMSE 4.4731 /
  R² 0.2941**, challenger MAE 3.9017. Dataset SHA-256
  `078d560d71b8a6579120555c9baf2212179be7673fde340d62c15567a3de59e5`.
- Committed `artifacts/active.json` + `artifacts/fare_model_v1.0.0-synthetic25k.joblib`.
  `active.json` records synthetic provenance, the metered-distance vs haversine
  train/serve skew, all three candidates' metrics and a heuristic `confidence_score`
  (`0.7855`, explicitly not a calibrated probability).
- Host Python has scikit-learn 1.9.1 / pandas 3.1.1; `pyproject.toml` pins compatible
  major ranges. No real TLC download was performed.

### Phase 4 Step 2 details

- `app/model.py` loads the committed artifact from `ML_MODEL_DIR` (default
  `services/ml-service/artifacts`), validates the feature order, and implements
  prediction, coefficient/ablation explanations and model-relative anomaly scoring.
- Versioned routes: `/ready`, `/v1/predict/fare`, `/v1/explain/fare`,
  `/v1/anomalies/score`, `/v1/models/active`, `/v1/models/info`; legacy
  `/predict/fare` + `/models/info` kept out of OpenAPI. `/health` retained.
- Missing/corrupt artifact or non-finite prediction → `503` (never a silent stub
  fallback). Failure toggles remain gated by `ENABLE_TEST_TOGGLES=true`.
- `pnpm generate:contracts` regenerated `packages/contracts/src/ml-contracts.ts` from
  the live FastAPI OpenAPI schema. The Dockerfile now builds from the repo root so the
  committed CSV is in context and trains the artifact at image build time.

### Phase 4 Step 3 details

- Fare MCP gateway now calls only `/v1/*` routes and Zod-validates every ML response;
  `explain_fare_estimate` and `score_fare_anomaly` are ML-backed. The old
  `src/heuristics.ts` and its test were deleted. Worker tool descriptions and pricing
  specialist instructions no longer describe the model as a stub.
- `packages/contracts/src/mcp/fare.ts` accepts real payloads (`model_version`,
  `is_stub:false`, optional `contribution_usd`/`expected_fare`/`ratio`) while retaining
  optional fields so recorded stub-era traces stay parseable.
- The API E2E actually spawns `uvicorn app.main:app` on port 18001 with the committed
  artifact. Its happy path asserts model version `v1.0.0-synthetic25k` and
  `is_stub:false`, so the E2E now proves the trained model path, not a test double.

---

## 1. Where the project stands

Phase numbering below is the **repo's** six-phase plan (`docs/designs/phase-0-foundation.md`,
`phase-1-mcp-tools.md`, `phase-2-adk-agents.md`). It intentionally differs from the
blueprint's §20 order — see §8 "Open decisions".

| Repo phase | Name | Status |
|---|---|---|
| Phase 0 | Repository & Local Foundation | **Complete** |
| Phase 1 | Data & MCP Domain Tools (fare, analytics, mobility) | **Complete** |
| Phase 2 | ADK Orchestrator & Specialist Agents | **Complete** (Steps 1–6 + docs close-out) |
| Phase 3 | Memory & Guardrails | **Complete** (Steps 1–3) |
| Phase 4 | Fare ML Vertical Slice (real model replaces stub) | **Complete** (Steps 1–3 on synthetic data) |
| Phase 5 | Hardening & Portfolio Demo | **Implemented and verified** (Steps 3a–3c committed — see §21) |

### Blueprint §21 Definition of Done (first backend milestone)

| Requirement | Status |
|---|---|
| Docker Compose infrastructure starts | ✅ (demo profile verified — see §4) |
| PostgreSQL/PostGIS/pgvector + migrations | ✅ |
| Redis + BullMQ enqueue/process | ✅ |
| NestJS creates/retrieves investigations | ✅ |
| FastAPI serves a **versioned fare model** | ✅ `v1.0.0-synthetic25k` linear regression; real artifact, `is_stub:false` |
| ADK worker runs an orchestrator with ≥2 specialists | ✅ 3 specialists (mobility, market/analytics, pricing) |
| ≥2 MCP servers connected with validated results | ✅ 3 servers |
| Findings + evidence references persisted | ✅ inside `result_summary` JSONB (no separate `findings` table) |
| Episodic memory via pgvector | ✅ memory MCP + worker candidate writes (deterministic feature-hash embedding, curated before retrieval) |
| Redis working memory with TTLs | ✅ bounded, TTL'd task state |
| Invalid input / unavailable dependencies fail safely | ✅ E2E failure-injection passes |
| Scope checks prevent unauthorized access | ⚠️ memory tools enforce trusted-header scopes, but the public API still uses a single shared `x-api-key`; no tenant/user isolation. Accepted for the portfolio demo and bounded by tests — see §21 |
| One end-to-end test of the full flow | ✅ rewritten this session; 12/12 passing after Phase 5 boundary cases |

---

## 2. What this session changed

### 2.1 Docker demo profile was broken — fixed

`docker-compose.yml` (`agent-worker` service):

- Added `ANALYTICS_MCP_URL: http://mcp-analytics:3002/mcp` (was missing → Analytics agent
  dialled `127.0.0.1:3002` inside the container → `ECONNREFUSED` → retryable → job `FAILED`).
- Added `mcp-analytics` to `depends_on` (service already existed in the file).
- Added `LLM_PROVIDER` (default `mock`), `AGENT_MODEL`, `GEMINI_API_KEY`,
  `AGENT_MAX_STEPS`, `AGENT_MAX_TOKENS`, `AGENT_TIMEOUT_MS`.
- **Why the provider default matters:** `.env` sets `NODE_ENV=development`, and
  `apps/agent-worker/src/agents/specialists/model-factory.ts` defaults to `gemini`
  when `LLM_PROVIDER` is unset. Without a key every specialist threw
  `GEMINI_API_KEY is required when LLM_PROVIDER=gemini`, so the demo could never
  complete. Default is now `mock` (deterministic, key-free).

`.env.example`:

- Added the Phase 2 block: `LLM_PROVIDER=mock`, `AGENT_MODEL`, `GEMINI_API_KEY=`,
  `AGENT_MAX_STEPS=8`, `AGENT_MAX_TOKENS=16000`, `AGENT_TIMEOUT_MS=15000`.
- Design §7.6 promised these; only `AGENT_MAX_STEPS`/`AGENT_TIMEOUT_MS` were listed
  there, `AGENT_MAX_TOKENS` and `AGENT_MODEL` are also read by code.

### 2.2 E2E suite rewritten for the Phase 2 agent path

`apps/api/test/investigations.e2e-spec.ts`:

- Starts **all three** in-process MCP servers (fare, analytics, mobility) instead of
  fare + mobility. Analytics and mobility share the Postgres fixture via separate pools.
- Forces `LLM_PROVIDER=mock` before the processor is constructed.
- Precondition in `beforeAll`: aborts with a clear message if `trips` is empty
  (`E2E requires seeded trips… run pnpm db:seed`).
- Payload moved inside the seeded dataset (`2015-01-20T15:00:00.000Z`, coordinates from a
  real seed row) so the analytics cohort is non-empty.
- Happy-path assertions now verify the **orchestrator**, not the old bridge:
  - `is_stub: false`, `hypothesis.is_stub: false`, `hypothesis.reasoning` present
  - `orchestration.agentModel === 'mock-deterministic-v1'`, `totalSteps === 5`,
    `totalTokensUsed > 0`
  - exactly 3 `specialistFindings`, each with ≥1 canonical evidence item
  - expected tools per specialist (`calculate_trip_distance`/`get_trips_near_point`,
    `get_trip_summary`/`get_fare_distribution`,
    `estimate_fare`/`get_model_info`/`score_fare_anomaly`)
  - every evidence item has a valid `sourceServer`, `querySummary`, `extractedMetrics`, timestamp
  - at least one specialist verdict is not `INCONCLUSIVE` (proves seed → tools path)
- Failure-injection polls use an explicit 20s ceiling; `testTimeout` raised to 30s
  (`apps/api/test/jest-e2e.json`). Attempt math documented in the test file:
  3 attempts × (ML timeout 500ms + MCP timeout 1000ms) + 100ms backoff.

### 2.3 Jest could not load ADK from the API e2e suite — fixed

First real run failed with `SyntaxError: Unexpected token 'export'` from
`lodash-es@4.18.1`. `@google/adk`'s CommonJS build requires the ESM-only `lodash-es`.
`apps/agent-worker/jest.config.js` already mapped it; the API e2e config did not.

- `apps/api/test/jest-e2e.json`: added
  `"moduleNameMapper": { "^lodash-es$": "lodash" }`.
- `apps/api/package.json`: added `lodash: ^4.18.1` devDependency (same spec as the worker;
  `pnpm-lock.yaml` updated).
- Runtime check passed: `node -e "require('@google/adk')"` works on Node v24.22.1.
  **Docker runtime is Node 22 — verified via the demo run (see §4).**

### 2.4 Worker unit tests depended on the ambient shell — fixed

`pnpm -r test` failed when the shell exported the repo `.env` (`NODE_ENV=development`):
Jest only defaults `NODE_ENV=test` when it is unset, so the model factory chose Gemini
and 6 specialist tests failed without a key. (Running `npx jest` in a clean shell passed,
which is why this was easy to miss.)

- Added `apps/agent-worker/test/setup-env.ts`:
  sets `NODE_ENV=test` and `LLM_PROVIDER=mock` before every suite.
- `apps/agent-worker/jest.config.js`: `setupFiles: ['<rootDir>/test/setup-env.ts']`.

---

## 3. Files touched

```
.env.example                                  # Phase 2 env block
docker-compose.yml                            # agent-worker analytics URL, provider, budgets
apps/api/test/investigations.e2e-spec.ts      # full rewrite of the Phase 2 flow
apps/api/test/jest-e2e.json                   # lodash-es mapping, 30s timeout
apps/api/package.json                         # lodash devDependency
apps/agent-worker/jest.config.js              # setupFiles
apps/agent-worker/test/setup-env.ts           # NEW — deterministic test env
pnpm-lock.yaml                                # from adding lodash to apps/api
```

The **Phase 2 Step 6** changes above contain no production code changes — the
orchestrator, specialists and MCP servers were already correct; the failures were
configuration and test-harness drift. Phase 3 and 4 added/changed:

```
packages/database/prisma/migrations/{1_memory,2_db_defaults}/migration.sql
packages/database/src/memory.ts, test/memory-*.spec.ts
apps/mcp-servers/memory/**                         # new scope-bound memory MCP server
apps/agent-worker/src/memory/working-memory.ts
apps/agent-worker/src/services/memory-client.service.ts
apps/agent-worker/src/agents/orchestrator/**        # memory recall + durable events
apps/agent-worker/src/processors/investigation.processor.ts
services/ml-service/ml/{__init__,features,train}.py # NEW training pipeline
services/ml-service/artifacts/{active.json,fare_model_v1.0.0-synthetic25k.joblib}
services/ml-service/app/model.py                    # NEW artifact loader + inference logic
services/ml-service/app/main.py, app/schemas/predict.py
services/ml-service/Dockerfile, pyproject.toml, tests/test_*.py
apps/mcp-servers/fare/src/{ml-gateway,server}.ts   # ML-backed explain/anomaly
apps/mcp-servers/fare/test/**                      # heuristics spec removed, gateway spec added
packages/contracts/src/mcp/fare.ts, src/ml-contracts.ts, openapi.json
docs/designs/phase-3-memory-guardrails.md          # NEW
docs/designs/phase-4-fare-ml.md                    # NEW
docs/designs/{SITEMAP,phase-1-mcp-tools,phase-2-adk-agents}.md
README.md, .env.example, docker-compose.yml
```

---

## 4. Verification (run these again after any change)

> §4 records the **Phase 4 baseline** verification. §4.2 is the **Phase 5 final**
> verification and is the single source of truth for final counts and status.

Prerequisites: Postgres reachable on the port in `.env` (`.env.example` defaults to
`5432`; the local handoff run used `POSTGRES_PORT=5434`), Redis on `6379`, and a seeded
`trips` table.

```bash
# Prisma CLI does not find the repo-root .env through pnpm --filter; export it first.
set -a; . ./.env; set +a

pnpm -r test                     # 193 tests, 8 packages, exit 0
pnpm --filter api test:e2e       # 9 tests, exit 0
cd services/ml-service && python3 -m pytest   # 17 tests, exit 0
docker compose --profile demo build ml-service  # builds + trains artifact in image
```

Final Phase 4 re-run after the last Phase 4 code edit (`cc9a804`, gateway label + Docker
path fix): `pnpm -r build` exit 0; `pnpm -r test` exit 0 (193); Python pytest exit 0 (17);
API E2E exit 0 (9/9); `docker compose --profile demo config` exit 0. That historical run
used `node packages/database/dist/seed.js --force` to restore the 25,000-row demo dataset;
the Phase 5 final re-run in §4.2 did not use force-seed or restore.

Results from this session:

| Command | Result |
|---|---|
| `pnpm -r test` (with `.env` exported) | **193 passed** — database 11, contracts 25, fare 9, analytics 37, memory 5, api 12, mobility 24, agent-worker 70 |
| `pnpm --filter api test:e2e` | **9/9 passed** — happy path (trained model), timeout retry, 500 retry |
| `pnpm -r build`                 | clean (all 8 packages) |
| `python3 -m pytest` (ml-service) | **17 passed** (6 training, 11 API) |
| `pnpm generate:contracts` | OpenAPI → `ml-contracts.ts`, `tsc -b` clean |
| `docker compose --profile demo config` | OK |
| `docker compose --profile demo build ml-service` | **Built**; image verified with `/ready`, `/v1/models/active`, `/v1/predict/fare` (fare `18.78` for 2.5 mi, `is_stub:false`) |
| `docker compose --profile demo up -d --build` + live investigation | see §4.1 |

The E2E happy-path assertions now verify:

```
status: COMPLETED, is_stub: false, totalSteps: 6 (planning + memory recall + 3 specialists + synthesis)
orchestration.agentModel: mock-deterministic-v1, totalTokensUsed: >0
spatialContext: { historicalTripsWithin500m > 0, historicalAverageFareWithin500m is a number }
modelInference: { modelVersion: 'v1.0.0-synthetic25k', baseFare: <model value>, is_stub: false }
3 specialist findings with evidence; at least one verdict non-INCONCLUSIVE
persisted investigation_events: ATTEMPT_STARTED, STATE_TRANSITION, STEP_COMPLETED
```

### 4.1 Demo-profile check

```bash
cp .env.example .env   # fresh clone; keep your local .env if it already exists
docker compose --profile demo up -d --build
curl -s -X POST http://localhost:3000/api/v1/investigations \
  -H 'Content-Type: application/json' \
  -H 'x-api-key: rm_dev_test_key_12345' \
  -H 'Idempotency-Key: handoff-demo-1' \
  -d '{"pickup_longitude":-73.987694,"pickup_latitude":40.745518,
       "dropoff_longitude":-73.96747,"dropoff_latitude":40.755774,
       "pickup_datetime":"2015-01-20T15:00:00.000Z","passenger_count":1}'
# then poll GET /api/v1/investigations/<id> until COMPLETED
```

**Phase 4 container smoke status (2026-11-29): partial.** The final Phase 5 status is in §4.2.

- ✅ `docker compose --profile demo config` passes; `docker compose --profile demo build ml-service`
  succeeds, and the rebuilt image was smoke-tested both standalone (`-p 18080:8000`) and
  through compose (`http://localhost:8000/ready`):
  `{"status":"ready","model_version":"v1.0.0-synthetic25k","ready":true}` and
  `/v1/models/active` → `linear_regression`, `is_stub:false`. A 2.5-mile prediction
  returned `18.78` USD.
- A fresh full-profile rebuild including the Node images initially stalled on the slow npm
  registry. Once the registry became responsive, the remaining images were rebuilt
  sequentially and the full demo stack passed the end-to-end walkthrough. See §21.2 and
  `docs/walkthrough/evidence/2026-11-29-container.md`.
- To repeat the container check: `docker compose --profile demo up -d --build`, then run the
  curl/poll block above.

The API, agent-worker and migrate-seed Dockerfiles needed the observability package copy
recorded in §21.3. With those fixes a fresh build completed and the container walkthrough
passed. Do **not** change dependency versions to work around transient network conditions.

### 4.2 Phase 5 final verification (3c)

```bash
set -a; . ./.env; set +a
docker compose up -d postgres redis
pnpm db:migrate
pnpm db:seed                         # skipped: local trips already exist
pnpm db:test:prepare
pnpm -r build
pnpm -r test
docker compose --profile demo stop agent-worker
pnpm --filter api test:e2e
cd services/ml-service && python3 -m pytest
cd -
docker compose --profile demo config
docker compose --profile demo build api agent-worker migrate-seed mcp-analytics mcp-mobility
docker compose --profile demo up -d
```

| Command | Result |
|---|---|
| `pnpm db:migrate` / `pnpm db:seed` | migrations current; seed skipped (idempotent, trips already present) |
| `pnpm db:test:prepare` | `ridemind_test` prepared with marker guard |
| `pnpm -r build` | exit 0, all 9 TypeScript packages |
| `pnpm -r test` | **237 passed** — database 19, observability 8, contracts 25, fare 9, analytics 37, memory 7, api 13, mobility 24, agent-worker 95 |
| `pnpm --filter api test:e2e` | **12 passed** — original 9 plus 3 API-key boundary cases (worker stopped first) |
| `python3 -m pytest` (ml-service) | **21 passed** (includes observability) |
| `pnpm eval` | 8 cases, `provider: "mock"`, `allPassed: true` |
| `docker compose --profile demo config` | exit 0 |
| `docker compose --profile demo build` (remaining 5 images) | exit 0; fresh api, worker, migrate-seed and MCP images |
| Container walkthrough | exit 0; full Compose stack, no host API/worker; see evidence file |

No force-seed, restore, TLC download, live Gemini call or dependency version change was
used. The container-verified live walkthrough is recorded in
`docs/walkthrough/evidence/2026-11-29-container.md`.

### 4.3 Post-review fix verification

The table above is the historical `a9339b8` baseline. After the fixes committed in
the post-review fix commit and tracked in `docs/reviews/phase-5/2026-11-29_FULL_REVIEW_FINDINGS.md`, the
following checks were re-run with `set -a; . ./.env; set +a`:

| Command | Result |
|---|---|
| `pnpm -r build` | exit 0, all TypeScript packages |
| `pnpm -r test` | **256 passed** — database 19, observability 8, contracts 25, fare 9, analytics 37, memory 7, api 28, mobility 24, agent-worker 99 |
| `pnpm --filter api test:e2e` | **12 passed** — demo worker stopped first, then restarted after the run |
| `python3 -m pytest` (ml-service) | **21 passed** |
| `pnpm eval` | 8/8 mock cases, `allPassed: true`; no live Gemini call |
| `docker compose --profile demo config` | exit 0 |

Two repeat-run failures were found and fixed during this verification: the sweeper
integration spec used fixed UUIDs and could collide with rows left by an interrupted run,
and the analytics integration fixture could inherit extra rows from the same kind of
interrupted run. Both suites now clean their own fixtures and pass on consecutive runs.
No force-seed, TLC download, live Gemini call, or dependency version change was used.

---

## 5. Remaining work, in order

### 5.1 Documentation close-out — DONE this session

1. **`README.md`** — rewritten: current Phase 0–4 status, orchestrator + 3 ADK specialists
   + 4 MCP servers + trained ML service architecture, all env vars, host/container
   quickstarts, tests, known limitations.
2. **`docs/designs/SITEMAP.md`** — status added to every entry; links to the new Phase 3
   and Phase 4 design docs.
3. **`docs/designs/phase-2-adk-agents.md`** — Status → Implemented; roadmap updated;
   `AGENT_MODEL`/`AGENT_MAX_TOKENS` documented in §7.6; §7.3 notes that
   `steps`/`stateTransitions` are persisted as `investigation_events` (Phase 3), not in
   `result_summary`; deterministic-orchestrator naming clarified in §3.
4. **Phase 1 tracked exception closed** — `phase-1-mcp-tools.md` §7.3 and §11.2 now record
   that the entry gate was executed and `MCPToolset` was deliberately not adopted;
   `AdkMcpToolAdapter` + `McpClientService` is the verified path (unit tests, E2E, demo).
   The v1 SDK pin is **accepted**, not "must verify".
5. **New design docs** — `phase-3-memory-guardrails.md` and `phase-4-fare-ml.md`, each
   with a full `docs/standards/spec-checklist.md` compliance table.

### 5.2 Correctness/observability gaps — status

1. **Persist orchestration metadata** — **DONE in Phase 3**: durable
   `investigation_events` for attempts, state transitions and steps.
2. **`agent_runs` / `tool_invocations` / `findings` tables** — still absent by design;
   trace remains in `result_summary` JSONB plus events. Phase 5 closed this decision with
   a revisit trigger (§21); no new business tables were added.
3. **Tenant/user scope** — unchanged: one shared API key; memory scope headers are
   trusted-config only, not an end-user authorization model. Phase 5 accepted and tested
   this boundary for the portfolio demo (§21); real identity-based tenancy is deferred.
4. **Stale-investigation sweeper** — delivered in Phase 5 Step 3a (§21), including stale
   row recovery, terminal-stamp helper and test-database isolation.

### 5.3 Phase 3 and Phase 4 — DONE this session

Phase 3 delivered the memory MCP on `:3004`, pgvector episodic memory, trusted scope
headers, Redis working memory, and durable events (commits `1a48593`, `0238bc7`,
`faf846b`). Phase 4 delivered the synthetic-data training pipeline and versioned
inference/explain/anomaly service (commits `ac73646`, `abbba0d`, `3d3647f`).
Remaining roadmap work after Phase 4 was Phase 5 only; its close-out is recorded in §21.

---

## 6. Environment notes & gotchas

- **Postgres:** `.env.example` defaults to `POSTGRES_PORT=5432`; the local handoff `.env`
  used **5434** (`POSTGRES_PORT=5434`). Use the value from your own `.env` and do not point
  tests at an unrelated database. Compose maps the configured host port to container `5432`.
- **Redis:** `docker compose up -d redis` (6379).
- **Prisma + `.env`:** `pnpm --filter @ridemind/database exec prisma migrate deploy` does
  **not** pick up the repo-root `.env` (cwd is the package). Export it first:
  `set -a; . ./.env; set +a`.
- **Phase 5 destructive test database.** `packages/database/test/seed.spec.ts` now uses
  `TEST_DATABASE_URL` and refuses to write unless the URL names `ridemind_test`,
  `current_database()` agrees, and `ridemind_test_marker` carries the label
  `ridemind_test`. Prepare it once with `set -a; . ./.env; set +a; pnpm db:test:prepare`.
  `pnpm -r test` no longer replaces the dev dataset; read-only E2E still uses `ridemind`.
  If you explicitly need the legacy force-seed recovery (not used in Phase 5), it is the only destructive
  command below and it truncates the dev `trips` table — check the database name first:
  ```bash
  set -a; . ./.env; set +a
  psql "$DATABASE_URL" -Atc 'SELECT current_database()'   # must print ridemind
  pnpm --filter @ridemind/database build
  node packages/database/dist/seed.js --force
  ```
- **Phase 5 sweeper.** The worker owns `SWEEPER_*` settings in `.env.example`; BullMQ
  `stalledInterval`/`maxStalledCount` are complementary. Startup runs one reconciliation
  sweep before accepting jobs. `packages/database` build regenerates the Prisma client
  after schema changes, so `pnpm -r build` must precede tests.
- **Ports:** API 3000, ML 8000, fare MCP 3001, analytics 3002, mobility 3003,
  memory MCP 3004. MCP servers bind `127.0.0.1` in Compose.
- **⚠️ Stop the Docker demo worker before running host E2E.** The E2E harness shares the
  host Redis (`localhost:6379`) and Postgres with the demo profile. If
  `ridemind-ai-agent-worker-1` is running, it steals jobs from the in-process test worker:
  the happy path gets a stale 5-step trace and the failure-injection jobs succeed because
  the container's fare MCP talks to `http://ml-service:8000`, not the real ML service the
  E2E spawns on 18001 with `ENABLE_TEST_TOGGLES`.
  Fix: `docker compose --profile demo stop agent-worker` (keep postgres/redis up), then
  re-run `pnpm --filter api test:e2e`.
- **Demo default model:** `LLM_PROVIDER=mock` in Compose and `.env.example`. Live Gemini
  requires `LLM_PROVIDER=gemini` **and** `GEMINI_API_KEY`.
- **Node:** host is v24.22.1; containers are `node:22-bookworm-slim`. ADK's CJS build needs
  `require(esm)` support for `lodash-es`; both runtimes passed in this session.
- **Jest:** worker maps `lodash-es` → `lodash` and pins the env via `test/setup-env.ts`;
  API e2e does the same mapping. If you add another package that imports ADK, replicate both.

---

## 7. How to resume

```bash
git log --oneline -12         # Phase 5 design, reviews, 3a/3b and final 3c at the top
git status --short            # clean at close-out

set -a; . ./.env; set +a
docker compose up -d postgres redis
pnpm -r test                  # 256 expected after the post-review fixes (§4.3); 237 at baseline
pnpm --filter api test:e2e    # 12 expected (stop the demo worker first)
cd services/ml-service && python3 -m pytest   # 21 expected
```

If you touch the E2E happy path, keep the two invariants that make it meaningful:
the payload date must fall inside the seeded dataset, and at least one specialist verdict
must be non-`INCONCLUSIVE` (otherwise the test proves nothing about the data path).

---

## 8. Open decisions for the next agent / owner

1. **Phase order vs blueprint.** Resolved by documentation: blueprint §20 puts the real
   fare model at Phase 1, the repo at Phase 4. Repo numbering remains authoritative; the
   README roadmap and design docs state the mapping. All blueprint DoD items are now met.
2. **Demo default provider.** Kept as `LLM_PROVIDER=mock` — deterministic and key-free.
   Live Gemini requires `LLM_PROVIDER=gemini` **and** `GEMINI_API_KEY`; documented in the
   README and `.env.example`. Change only if the portfolio demo must show live LLM calls.
3. **Orchestrator identity.** Kept as a deterministic TypeScript state machine
   (auditable, cheap, no hallucinated plans); naming is fixed in README, phase-2 design
   and worker tool descriptions. Only the three specialists are ADK `LlmAgent`s.
4. **Persistence shape.** JSONB trace + `investigation_events` is sufficient for the
   portfolio demo; `agent_runs`/`tool_invocations`/`findings` tables were reviewed in Phase 5
   and deliberately not added (§21; blueprint §15). Revisit with a real indexed per-tool
   query or a second tenant.
5. **Real TLC data.** Deliberately not downloaded; all reported metrics are explicitly
   synthetic. If a real-data vertical slice is later required, keep the shared feature
   definitions in `ml/features.py` and replace only the dataset + metadata version.

---

## 9. Do not redo

- The orchestrator/specialist/MCP implementation is correct and tested — do not rewrite it.
- The failure classification in `isPartialEvidenceError` is intentional: schema/evidence
  failures become partial-evidence `INCONCLUSIVE`; transport/5xx/timeouts propagate to
  BullMQ for bounded retries. The E2E proves both paths.
- The `mock` scripts in each specialist are deterministic test fixtures, not dead code.
- Do not add a real Gemini call to CI; the suite must stay key-free.

---

## 10. Final state

- **Repo phases 0–4 are implemented and committed.** Phase 5 (hardening/portfolio
  polish) is implemented; see §21 for the final Step 3c state.
- **ML provenance:** `v1.0.0-synthetic25k` trained on the committed synthetic CSV;
  no TLC download, no external data dependency, no runtime training in the image.
- **Design record:** every phase now has a design doc in `docs/designs/` with a
  spec-checklist compliance table; the Phase 1 `MCPToolset` exception is closed.
- **Verification matrix:** see §4 and §4.2. All host tests, builds, contract generation,
  Python tests, compose config and the ML image build/smoke check passed. Phase 5 host
  verification is in §4.2.
- **Final demo-profile live investigation:** §4.1 records the earlier partial container
  check caused by a slow npm registry; Phase 5 walkthrough evidence is recorded under
  `docs/walkthrough/evidence/` (§21).

---

## 21. Phase 5 hardening close-out (2026-11-29)

**Status.** The Phase 5 implementation baseline is pinned to `a9339b8e6d3389b608cea90205769d0b485fd1ba`
(author `Akarsha Fernando`, date `2026-11-29`), preceded by 3a `929fd1d` and 3b `be043bb`.
Step 3c added the API-key boundary E2E, memory scope boundary tests, the stale-row injection
script, the portfolio walkthrough, evidence and the documentation close-out. The commit order
is exactly the one requested: design/review → 3a → 3b → 3c. Post-close-out review fixes are
committed in the post-review fix commit and enumerated in
`docs/reviews/phase-5/2026-11-29_FULL_REVIEW_FINDINGS.md`; no push was performed.

**Evidence status.** The recorded walkthrough is container-verified end to end with the full
Compose demo stack; no host API or worker process was used. The container session ran after
the baseline commit, and the evidence file was corrected afterwards to record its real
chronology and command shapes. See §21.2 and
`docs/walkthrough/evidence/2026-11-29-container.md`.

### 21.1 Decisions closed

| Decision | Closed outcome |
|---|---|
| Tenant scope (design §2.2) | **Accepted for the portfolio demo.** One shared `x-api-key` (`rm_dev_test_key_12345`) maps to one trusted memory scope. Missing/empty/malformed/wrong/duplicate keys are denied; duplicate scope headers use the first value; tool arguments cannot widen the header-derived scope; cross-scope search returns no rows. Real identity-based tenancy needs a trusted identity source and is deferred. Two callers with the demo key can still read the same investigations — this is stated in README, `.env.example`, the walkthrough and the design. |
| Persistence shape (design §2.3) | **No new business tables.** `result_summary` JSONB + `investigation_events` remain authoritative. Only `sweeper_recovery_count` and two indexes were added. Revisit indexed per-tool queries or a second tenant before adding `agent_runs`/`tool_invocations`/`findings`. |
| Sweeper ownership (design §2.4) | Worker-owned timer with one shared `stampTerminalFailure` helper; terminal rows authoritative, conditional status writes, late completion emits `LATE_COMPLETION_AFTER_TERMINAL_FAILURE`. BullMQ stalled settings are complementary only. |
| Test database | Destructive seed tests require `TEST_DATABASE_URL`, database name `ridemind_test`, `current_database()` agreement and the marker table. `pnpm -r test` no longer rewrites the dev dataset. |
| Observability | Shared `packages/observability` for Node JSON logs/metrics; stdlib Python metrics. `METRICS_ENABLED=false` disables producers and returns 404 from both metrics endpoints. No external dependency version changes; internal workspace links were added. |
| Eval | Eight fixture cases run with `LLM_PROVIDER=mock NODE_ENV=test`; no API key and no live Gemini call. |

### 21.2 Verification and evidence

The full Step 3c baseline command sequence is in §4.2: builds clean, 237 Node tests,
12 API E2E tests, 21 Python tests, `pnpm eval` 8/8 mock cases, and
`docker compose --profile demo config` exit 0. The post-review fix re-run is in §4.3
(256 Node tests, 12 API E2E tests, 21 Python tests). No force-seed or destructive restore
was run; the legacy recovery command remains only in §6 and still carries its mandatory
`current_database()` check.

The runbook is `docs/walkthrough/portfolio-demo.md`. Its recorded run is
`docs/walkthrough/evidence/2026-11-29-container.md`. After the earlier registry stall, all
remaining demo images were rebuilt, `docker compose --profile demo up -d` started the full
stack, and the container worker was confirmed with `LLM_PROVIDER=mock` and zero host
API/worker processes. The evidence is **container-verified**: a live submit/poll with the
trained non-stub model (`COMPLETED`, six steps, three specialists with seven evidence tools),
persisted `investigation_events`, container-worker stale-row recovery via
`pnpm demo:inject-stale`, the wrong-DB guard, API/ML metrics, 401 auth probes and the key-free
eval. The walkthrough explicitly makes no claim of repeat-memory semantic recall, live
Gemini, TLC data, a fresh-clone 25k dataset, or fraud proof.

### 21.3 Checklist exception (one commit per layer)

`docs/standards/spec-checklist.md` §8 prefers one commit per independently testable step.
The user mandated exactly three implementation commits (3a, 3b, 3c), each crossing more
than one file/layer. This is the reasoned exception already recorded in
`docs/designs/phase-5-hardening.md` §1 and §13: the commits are in the required order,
each has its own full verification run, and no further layer mixing was introduced. The
design/review commits are separate.

One additional, explicitly approved exception is included here: Step 3b added
`@ridemind/observability` as a workspace dependency but the committed 3b did not copy that
package into the API, agent-worker and migrate-seed Dockerfiles, so
`docker compose --profile demo build` failed before the walkthrough could run. The user
approved carrying those small Dockerfile fixes in Step 3c rather than amending the
already-committed 3b, preserving the required commit order. No external dependency version
changed; `pnpm-lock.yaml` gained 27 workspace importer lines for the internal
`@ridemind/observability` links.

