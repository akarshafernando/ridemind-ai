# Portfolio Demo Walkthrough — Phase 5

This is the runbook for the container-path demo. It is intentionally reproducible from a
fresh clone, uses only committed synthetic data, and does **not** download TLC data, call
live Gemini, or run a destructive restore. The system shown here is **read-only decision
support**; an anomaly score is not proof of fraud or wrongdoing.

Evidence from the recorded, container-verified run lives in
[`evidence/2026-11-29-container.md`](./evidence/2026-11-29-container.md), including fresh image
IDs and the live submit/poll trace. If the Node image cannot be rebuilt, the narrower host-run
fallback is described at the end and must be labelled as such; it is not equivalent container
evidence.

---

## 0. Preamble

```bash
cp .env.example .env
set -a; . ./.env; set +a
docker compose up -d postgres redis
pnpm db:migrate
pnpm db:seed
```

Expected observation: migrations report no pending changes after the first run and seed is
idempotent. On a fresh clone `SELECT count(*) FROM trips` is `25000`; an already-seeded
local database may report a smaller row count from earlier local work and `db:seed` prints
`Trips table already seeded; skipping`. That local row count is not a committed fixture and
is not reproducible from a fresh clone. Never use `--force` in this walkthrough.

```bash
psql "${DATABASE_URL%%\?*}" -Atc 'SELECT count(*) FROM trips'
```

---

## 1. Container path preflight

```bash
docker compose --profile demo build
docker compose --profile demo up -d
docker compose --profile demo ps
```

Expected observation: all demo services are healthy or have exited `0` for the one-shot
`migrate-seed`; `api` is published on `:3000` and `ml-service` on `:8000`. The API image
mounts `@ridemind/observability` metrics at `/api/v1/metrics`; the worker image produces
metric values but does not expose an HTTP route.

```bash
curl -fsS localhost:3000/health
curl -fsS localhost:8000/ready
curl -fsS localhost:8000/v1/models/active | jq '{version, is_stub}'
```

Expected observation: API health is `healthy`; ML is ready and serves
`v1.0.0-synthetic25k` with `is_stub: false`.

---

## 2. Live investigation

Submit with the exact created-shape contract and the shared development key:

```bash
curl -sS -X POST localhost:3000/api/v1/investigations \
  -H 'content-type: application/json' \
  -H 'x-api-key: rm_dev_test_key_12345' \
  -H 'Idempotency-Key: portfolio-walkthrough-20261129' \
  -d '{
    "pickup_longitude": -73.987694,
    "pickup_latitude": 40.745518,
    "dropoff_longitude": -73.96747,
    "dropoff_latitude": 40.755774,
    "pickup_datetime": "2015-01-20T15:00:00.000Z",
    "passenger_count": 1
  }' | tee /tmp/opencode/phase-5-submit.json

ID=$(jq -r .investigationId /tmp/opencode/phase-5-submit.json)
```

Expected observation: HTTP `202` and a body with `investigationId`, `status: "PENDING"`,
`statusUrl` and `createdAt`. The same key replayed with the same payload returns the same
record; a different payload returns `409`.

Poll until the terminal state:

```bash
for i in $(seq 1 60); do
  BODY=$(curl -sS -H 'x-api-key: rm_dev_test_key_12345' \
    "localhost:3000/api/v1/investigations/$ID")
  STATUS=$(printf '%s' "$BODY" | jq -r .status)
  printf '%s: %s\n' "$i" "$STATUS"
  if [ "$STATUS" = COMPLETED ] || [ "$STATUS" = FAILED ]; then
    printf '%s\n' "$BODY" | tee /tmp/opencode/phase-5-result.json
    break
  fi
  sleep 1
done
```

Expected observation: `COMPLETED`. The result asserts:

```bash
jq '{status, is_stub: .result.is_stub,
     model_version: .result.modelInference.modelVersion,
     totalSteps: .result.orchestration.totalSteps,
     specialists: [.result.orchestration.specialistFindings[].specialist],
     evidence_tools: [.result.orchestration.specialistFindings[].evidence[]?.sourceTool],
     verdicts: [.result.orchestration.specialistFindings[] | {specialist, verdict}]}' \
  /tmp/opencode/phase-5-result.json
```

- `status == "COMPLETED"`.
- `result.is_stub == false`.
- `modelInference.modelVersion == "v1.0.0-synthetic25k"`.
- Three specialist findings (`mobility`, `market_analytics`, `pricing`) with evidence refs.
- Durable events exist for the run:

```bash
psql "${DATABASE_URL%%\?*}" -Atc \
  "SELECT event_type, count(*) FROM investigation_events \
   WHERE investigation_id = '$ID' GROUP BY event_type ORDER BY event_type"
```

Expected observation: at least `ATTEMPT_STARTED`, state transitions and `STEP_COMPLETED`.

---

## 3. Sweeper recovery of a stale row

```bash
pnpm demo:inject-stale | tee /tmp/opencode/phase-5-stale.json
STALE_ID=$(jq -r .investigationId /tmp/opencode/phase-5-stale.json)
sleep $(( $(jq -r .expectedSweepWithinMs /tmp/opencode/phase-5-stale.json) / 1000 + 10 ))
curl -sS -H 'x-api-key: rm_dev_test_key_12345' \
  "localhost:3000/api/v1/investigations/$STALE_ID" | jq '{status, error}'
psql "${DATABASE_URL%%\?*}" -Atc \
  "SELECT event_type FROM investigation_events \
   WHERE investigation_id = '$STALE_ID' AND event_type = 'SWEEPER_RECOVERY'"
```

Expected observation: the script inserts exactly one new `PENDING` row with no queue job and
prints its ID; after one sweep interval the row is `COMPLETED` and has a `SWEEPER_RECOVERY`
event. The script refuses any database other than `ridemind` and never truncates tables.

---

## 4. Test-database guard

```bash
TEST_DATABASE_URL=postgresql://ridemind:ridemind_local_password@localhost:5432/ridemind \
  pnpm db:test:prepare
```

Expected observation: the command aborts with
`Safety guard aborted: expected TEST_DATABASE_URL database 'ridemind_test', got 'ridemind'`
before any destructive step. The development dataset is unchanged.

---

## 5. Metrics and evaluation

```bash
curl -sS -H 'x-api-key: rm_dev_test_key_12345' localhost:3000/api/v1/metrics \
  | grep '^rm_api_requests_total' | head -3
curl -sS localhost:8000/metrics | grep '^rm_' | head -3
pnpm eval | jq '{provider, caseCount: (.cases | length), allPassed}'
```

Expected observation: Node and ML metric sample lines are present; eval prints eight cases
with `provider: "mock"`, no API key, and `allPassed: true`. Missing, empty, malformed, wrong
and duplicate API keys are covered by
`apps/api/test/api-key-boundary.e2e-spec.ts`, not by sending secrets to a live service.

---

## 6. Boundary claims and deliberate non-claims

- Every caller of `rm_dev_test_key_12345` shares the same trusted memory scope. This is a
  demo limitation, not per-user or per-tenant authorization. Real identity-based tenancy
  is deferred until a trusted identity source exists.
- Scope enforcement is proven by
  `apps/mcp-servers/memory/test/integration/memory-mcp.spec.ts`: tool arguments cannot
  widen a header-derived scope, malformed/missing/duplicate headers follow the contract, and
  a second tenant's search returns no rows.
- No repeat-memory recall is claimed. The 32-dimension deterministic feature hash is not a
  trained semantic retriever. An optional manual `search_memory` call may be shown, but it is
  not a pass condition.
- No force-seed, TLC download, live Gemini call or dependency version change is part of this
  walkthrough.

---

## Host-run fallback (narrower evidence only)

If the Node image rebuild stalls on the registry, use the narrower host fallback. Keep
Postgres, Redis, the ML service and the four MCP servers running from Compose, and stop the
container API and worker so they cannot steal host jobs or hold port `3000`:

```bash
set -a; . ./.env; set +a
export LLM_PROVIDER=mock
docker compose --profile demo up -d
docker compose --profile demo stop api agent-worker
pnpm --filter api start
pnpm --filter agent-worker start
```

Then repeat §§2–5 against `localhost:3000` / `localhost:8000`. The host worker uses the
`localhost` MCP URLs from `.env`; the container fare MCP still reaches the container ML
service on its internal hostname. Start the two host processes in separate terminals (or
as background jobs with logs) and stop them after the run.

Record the evidence file with a prominent `HOST FALLBACK — CONTAINER PATH NOT VERIFIED`
header. Host evidence proves the application flow and does not replace the Compose preflight
in §1.
