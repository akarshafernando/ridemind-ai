# CONTAINER WALKTHROUGH — VERIFIED

**Recorded run:** 2026-11-29, 10:19–10:20 UTC. This file was originally committed before
that run; it was corrected after the run to record the actual outputs and chronology.

**Source tree:** implementation baseline `a9339b8` (author `Akarsha Fernando`, date
`2026-11-29`), including the observability package copy in the API, agent-worker and
migrate-seed Dockerfiles. The corrected evidence text was added in a later fix commit.

**Mode:** full `docker compose --profile demo` stack. Host API/worker process counts were
`0` / `0` throughout the run.

## Build and stack proof

Earlier full and sequential builds stalled on a slow npm registry. On this run the registry
was responsive and all remaining demo images were rebuilt sequentially: `mcp-analytics`,
`mcp-mobility`, `api`, `agent-worker`, `migrate-seed`. `ml-service`, `mcp-fare` and
`mcp-memory` had already been rebuilt earlier in the session. `migrate-seed` initially failed
because its Dockerfile lacked the `packages/observability/package.json` copy needed by
`pnpm install`; adding that manifest fixed it. No dependency version changed and
`pnpm-lock.yaml` is untouched.

Fresh image IDs used by this run:

```text
ridemind-ai-api:latest            d97598237f29
ridemind-ai-agent-worker:latest   1f99e12045df
ridemind-ai-migrate-seed:latest   86fc0272d8fe
ridemind-ai-mcp-analytics:latest  f1708d7c5166
ridemind-ai-mcp-fare:latest       73a51c7e2146
ridemind-ai-mcp-memory:latest     c3f150ba4ae6
ridemind-ai-mcp-mobility:latest   dd1db61861e7
ridemind-ai-ml-service:latest     c75b9b54f272
```

Running containers:

```text
agent-worker  a89ab543aa54  running
api           f0ff56e8748f  running (healthy)
mcp-analytics 0a7ec1e305a7  running (healthy)
mcp-fare      8ae98012d630  running (healthy)
mcp-memory    11e6ba05e3d8  running (healthy)
mcp-mobility  44e8546ec9c0  running (healthy)
ml-service    1737e1991c8e  running (healthy)
postgres      b96e4529ead5  running (healthy)
redis         54477bc1af19  running (healthy)
```

The container worker used the mock provider, verified directly:

```text
docker compose --profile demo exec -T agent-worker printenv LLM_PROVIDER
mock
```

## 0. Preflight

```text
curl localhost:3000/health
{"status":"healthy","services":{"database":"connected","redis":"connected"},"timestamp":"2026-11-29T10:19:31.588Z"}

curl localhost:8000/v1/models/active | jq '{version, is_stub}'
{ "version": "v1.0.0-synthetic25k", "is_stub": false }

SELECT count(*) FROM trips;
210
```

The local dev database already had 210 rows, not the fresh-clone 25k dataset. This is an
observed local state, not a committed fixture; `pnpm db:seed` was skipped because trips
already exist. No force-seed or restore was run.

## 1. Live submit and poll

```text
POST /api/v1/investigations
http=202
{"investigationId":"f481e5f2-4bc3-4148-ac10-43491ea565e8","status":"PENDING","statusUrl":"/api/v1/investigations/f481e5f2-4bc3-4148-ac10-43491ea565e8","createdAt":"2026-11-29T10:19:31.630Z"}

poll (each request includes the shared dev key):
curl -sS -H 'x-api-key: rm_dev_test_key_12345' \
  localhost:3000/api/v1/investigations/f481e5f2-4bc3-4148-ac10-43491ea565e8 | jq -r .status
01 PROCESSING
02 COMPLETED
```

Result assertions — produced by this projection of the saved GET body:

```bash
jq '{status, is_stub: .result.is_stub,
     model_version: .result.modelInference.modelVersion,
     totalSteps: .result.orchestration.totalSteps,
     specialists: [.result.orchestration.specialistFindings[].specialist],
     evidence_tools: [.result.orchestration.specialistFindings[].evidence[]?.sourceTool],
     verdicts: [.result.orchestration.specialistFindings[] | {specialist, verdict}]}' \
  /tmp/opencode/phase-5-result.json
```

```json
{
  "status": "COMPLETED",
  "is_stub": false,
  "model_version": "v1.0.0-synthetic25k",
  "totalSteps": 6,
  "specialists": ["mobility", "market_analytics", "pricing"],
  "evidence_tools": [
    "calculate_trip_distance",
    "get_trips_near_point",
    "get_trip_summary",
    "get_fare_distribution",
    "estimate_fare",
    "get_model_info",
    "score_fare_anomaly"
  ],
  "verdicts": [
    {"specialist": "mobility", "verdict": "NORMAL"},
    {"specialist": "market_analytics", "verdict": "NORMAL"},
    {"specialist": "pricing", "verdict": "NORMAL"}
  ]
}
```

Persisted events for the investigation:

```text
ATTEMPT_STARTED|1
STATE_TRANSITION|4
STEP_COMPLETED|6
```

Container worker log confirms the container handled the job:

```text
{"ts":"2026-11-29T10:19:31.640Z","level":"info","component":"processor",
 "trace_id":"f481e5f2-4bc3-4148-ac10-43491ea565e8",
 "investigation_id":"f481e5f2-4bc3-4148-ac10-43491ea565e8",
 "job_id":"f481e5f2-4bc3-4148-ac10-43491ea565e8",
 "status":"started","message":"Processing job ... attempt 1"}
{"ts":"2026-11-29T10:19:31.834Z","level":"info","component":"processor",
 "trace_id":"f481e5f2-4bc3-4148-ac10-43491ea565e8",
 "investigation_id":"f481e5f2-4bc3-4148-ac10-43491ea565e8",
 "job_id":"f481e5f2-4bc3-4148-ac10-43491ea565e8",
 "model_version":"v1.0.0-synthetic25k","total_tokens":530,
 "status":"completed","message":"Investigation COMPLETED"}
```

## 2. Sweeper recovery of a stale row

```text
pnpm demo:inject-stale
{
  "investigationId": "8ba0665b-b762-48b2-a8e1-8287e35bec25",
  "status": "PENDING",
  "createdAt": "2026-11-29T10:18:32.675Z",
  "pendingAfterMs": 60000,
  "expectedSweepWithinMs": 30000,
  "queueJobCreated": false
}

GET /api/v1/investigations/8ba0665b-b762-48b2-a8e1-8287e35bec25 \
  -H 'x-api-key: rm_dev_test_key_12345'
{"status":"COMPLETED","error":null}

SELECT event_type FROM investigation_events
WHERE investigation_id = '8ba0665b-b762-48b2-a8e1-8287e35bec25'
  AND event_type = 'SWEEPER_RECOVERY';
SWEEPER_RECOVERY

SELECT sweeper_recovery_count FROM investigations WHERE id = '...';
1

SELECT count(*) FROM trips;
210
```

The script inserted one new row with no queue job. The container worker recovered it without
a queue job and did not modify the existing trip dataset.

## 3. Wrong-DB guard

```text
TEST_DATABASE_URL=postgresql://ridemind:ridemind_local_password@localhost:5432/ridemind \
  pnpm db:test:prepare
exit=1
Safety guard aborted: expected TEST_DATABASE_URL database 'ridemind_test', got 'ridemind'.
SELECT count(*) FROM trips;
210
```

The guard aborted before destructive work; the dev dataset was unchanged.

## 4. Metrics, auth boundary and eval

```text
curl -H 'x-api-key: rm_dev_test_key_12345' localhost:3000/api/v1/metrics | grep '^rm_api_requests_total'
rm_api_requests_total{route="/api/v1/investigations",status="202"} 1
rm_api_requests_total{route="/api/v1/investigations/:id",status="200"} 3
rm_api_requests_total{route="/health",status="200"} 13

curl localhost:8000/metrics | grep '^rm_' | head -3
rm_ml_inference_duration_ms_bucket{model_version="v1.0.0-synthetic25k",le="5"} 4
rm_ml_inference_duration_ms_bucket{model_version="v1.0.0-synthetic25k",le="25"} 4
rm_ml_inference_duration_ms_bucket{model_version="v1.0.0-synthetic25k",le="100"} 4

GET /api/v1/metrics without key  -> 401
GET /api/v1/metrics with wrong key -> 401

pnpm eval | jq '{provider, caseCount: (.cases | length), allPassed}'
{ "provider": "mock", "caseCount": 8, "allPassed": true }
```

Missing/empty/malformed/wrong/duplicate API keys and the `METRICS_ENABLED=false` 404 are
covered by `apps/api/test/api-key-boundary.e2e-spec.ts`; the live probe above only repeats
the missing and wrong-key cases.

## 5. What this does not claim

- No live Gemini call, TLC download, force-seed, restore or dependency version change.
- No fresh-clone 25k dataset; the local dev DB had 210 rows from earlier local work.
- No repeat-memory semantic recall. The 32-dimension embedding is deterministic feature
  hashing; scope enforcement is proven by the memory MCP tests, not by this trace.
- No per-user or per-tenant isolation. All callers of `rm_dev_test_key_12345` share one
  trusted memory scope. Anomaly verdicts are read-only decision support, not fraud proof.

## Host verification referenced by this run

`pnpm -r build` clean; `pnpm -r test` **237 passed**; API E2E **12 passed**; Python
**21 passed**; `docker compose --profile demo config` exit 0; `pnpm eval` 8/8 mock cases.
These are the `a9339b8` baseline counts; the post-review fix re-run is in
`handoffs/handoff.md` §4.3.
