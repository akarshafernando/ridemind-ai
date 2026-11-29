# 2026-11-29 Full Review Findings — Phase 5

## Scope

- Reviewed range: `dccc9893297c3224bfcf06246846f881e175d106...HEAD`
- Reviewed HEAD: `a9339b8e6d3389b608cea90205769d0b485fd1ba`
- Review standard: `docs/standards/spec-checklist.md`
- Commit order confirmed: design/review → `929fd1d` → `be043bb` → `a9339b8`
- Fix commit: `fix: resolve Phase 5 review findings` (the commit containing this report)
- Verdict: **all findings fixed and committed; no push performed**

## Current fix status

All 2 blockers, 21 majors, and 4 nits are fixed in the fix commit. The working tree is clean. F27 was resolved by including both new review reports and the `egm-review-2026-11-29/` directory in that commit; nothing was archived or removed.

| Severity | Total | Fixed | Open findings |
|---|---:|---:|---:|
| Blocker | 2 | 2 | 0 |
| Major | 21 | 21 | 0 |
| Nit | 4 | 4 | 0 |
| **Total** | **27** | **27** | **0** |

### Fix summary by finding

- **F01:** sweeper now treats any `failed` job with `finishedOn` as terminal; regression test added at attempt 1; design predicate corrected.
- **F02/F08/F09/F10/F12/F24:** evidence file, runbook, and handoff now state the real post-commit chronology, exact `jq` projections, observed-but-not-committed local row count, and API-key headers in snippets.
- **F03:** `validateStartupConfig()` fails production bootstrap on missing/malformed auth or URLs; six unit tests added.
- **F04:** API signal handler drains via `app.close()` with `SHUTDOWN_DRAIN_TIMEOUT_MS`; Prisma disconnected in API and worker; lifecycle/drain tests added.
- **F05:** `pending` and `stalled` queue metric producers added and asserted in unit tests; design table/producer list corrected.
- **F06/F17/F18/F25:** design status, committed-path inventory, anomaly-field contract, and retry bound corrected.
- **F07:** handoff counts scoped by phase, branch/hash/port/dependency/force-seed/assertion claims corrected.
- **F11/F26:** runbook uses `/v1/models/active` `version`; metrics route attributed to API only.
- **F13/F15:** Compose host ports are env-driven; container URLs single-sourced through `*_CONTAINER` variables; README updated.
- **F14:** worker heartbeat and Compose healthcheck added; heartbeat unit test added.
- **F16:** TLC seed documentation marked future-only across Phase 0 design and `data/seeds/README.md`.
- **F19:** `MEMORY_SCOPE_TYPE`/`MEMORY_SCOPE_ID` added to `.env.example`, README, and Compose.
- **F20–F23:** pre-existing working-tree fixes retained with their new unit tests.
- **F27:** both 2026-11-29 review reports and the EGM review directory were included in the fix commit; `git status --short` is clean.

### Verification already run

- `pnpm --filter agent-worker test -- --runTestsByPath test/unit/investigation.sweeper.spec.ts`: 15 passed, including the new unrecoverable-at-attempt-1 and stalled-metric cases.
- `pnpm --filter api test -- --runTestsByPath test/unit/startup-config.spec.ts`: 6 passed.
- `pnpm --filter api test -- --runTestsByPath test/unit/graceful-shutdown.spec.ts test/unit/investigations.service.spec.ts test/unit/startup-config.spec.ts`: 15 passed.
- `pnpm --filter api test -- --runTestsByPath test/unit/investigations.service.spec.ts` and the worker sweeper suite: passed with the new `rm_queue_jobs_total{state="pending"|"stalled"}` assertions.
- `pnpm --filter agent-worker test -- --runTestsByPath test/unit/heartbeat.spec.ts test/unit/investigation.sweeper.spec.ts`: 16 passed.
- `docker compose --profile demo config`: exit 0; all demo-profile services now have healthchecks.
- Port override check with `API_PORT=3100 FARE_MCP_PORT=3101 ANALYTICS_MCP_PORT=3102 MOBILITY_MCP_PORT=3103 MEMORY_MCP_PORT=3104 ML_SERVICE_PORT=8100`: published ports changed to `3100:3000`, `3101:3001`, `3102:3002`, `3103:3003`, `3104:3004`, and `8100:8000` while container-side ports stayed fixed.
- `pnpm -r build` after all fixes: exit 0 for all TypeScript packages.
- `set -a; . ./.env; set +a; pnpm -r test`: **256 passed** (database 19, observability 8, contracts 25, fare 9, analytics 37, memory 7, api 28, mobility 24, agent-worker 99). The first full re-run exposed two repeat-run fixture collisions; both were fixed and the suites passed on consecutive runs.
- `pnpm --filter api test:e2e`: **12 passed** after stopping the Docker demo worker per handoff §6, then restarted the worker. The initial 8/12 failure was the documented duplicate-worker race, not a code regression.
- `python3 -m pytest` in `services/ml-service`: **21 passed**.
- `pnpm eval`: 8/8 mock cases, `allPassed: true`; no live Gemini call.
- `docker compose --profile demo config`: exit 0 after the healthcheck and port changes.

## Findings

### F01 — Blocker — FIXED (committed)

- **file:line:** `apps/agent-worker/src/sweeper/investigation.sweeper.ts:264-272`; `docs/designs/phase-5-hardening.md:100-103`; `apps/agent-worker/src/listeners/queue-events.listener.ts:17-36`; `apps/agent-worker/test/unit/investigation.sweeper.spec.ts:225-247`
- **claim/expected behavior:** A missed terminal failure event must still reach `FAILED`. The design defines terminal failure as `state=failed`, `finishedOn != null`, and either exhausted attempts or `failedReason` starting with `UnrecoverableError`.
- **actual code/config/evidence:** BullMQ stores `err.message`, not `err.name`, in `failedReason`. Project unrecoverable messages are `MCP Non-retryable error [...]`, `MCP tool error: ...`, `RESPONSE_VALIDATION_ERROR: ...`, `VALIDATION_ERROR: ...`, and `UNAUTHORIZED: ...`. With default `attempts: 3`, an unrecoverable failure at attempt 1 has `attemptsMade < attempts` and is skipped as retry-pending.
- **why it matters:** If the QueueEvents DB write is missed, the row stays `PENDING`/`PROCESSING` forever with no terminal reason, violating checklist §1.
- **suggested fix:** Treat any `state === 'failed' && finishedOn != null` as terminal, or record an explicit terminal marker and check that. Add an unrecoverable-at-attempt-1 regression test.

### F02 — Blocker — FIXED (committed)

- **file:line:** `docs/walkthrough/evidence/2026-11-29-container.md:3-7`, `:60`, `:77`; `handoffs/handoff.md:543-552`
- **claim/expected behavior:** Evidence records a container run at `2026-11-29 10:19–10:20 UTC` against the final Step 3c tree at close-out.
- **actual code/config/evidence:** `a9339b8` author/committer time is `2026-11-29T15:35:00+05:30` = `10:05:00Z`; the commit added this evidence file. The file records a run about 14 minutes after its own commit.
- **why it matters:** The central container-verified artifact is chronologically impossible as committed.
- **suggested fix:** Correct the run window to the actual pre-commit run, or re-commit accurate post-run evidence with the real hash and update handoff references.

### F03 — Major — FIXED (committed)

- **file:line:** `apps/api/src/main.ts:18-20`; `apps/api/src/common/guards/api-key.guard.ts:20-23`; `apps/api/src/health/health.controller.ts:40-49`; `docs/designs/phase-5-hardening.md:587`
- **claim/expected behavior:** Production startup must reject missing credentials; all `/api/v1/*` routes require a valid key.
- **actual code/config/evidence:** Missing `API_KEY_HASH` only logs a warning. The API still listens and `/health` can return `200` while every API request is denied `401`.
- **why it matters:** A deployment can look healthy while the public API is unusable.
- **suggested fix:** Fail bootstrap in production when `API_KEY_HASH` is missing, empty, or malformed; add a startup-config test.

### F04 — Major — FIXED (committed)

- **file:line:** `docs/designs/phase-5-hardening.md:183`, `:315`, `:534`; `apps/api/src/main.ts:10-36`; `apps/api/src/investigations/investigations.service.ts:58-68`; `apps/agent-worker/src/main.ts:111-142`
- **claim/expected behavior:** Graceful shutdown must stop new requests, drain active HTTP/MCP work, close clients/pools, and enforce a maximum drain timeout.
- **actual code/config/evidence:** API has no signal handler or `enableShutdownHooks()`; `onModuleDestroy` closes only the queue. The worker never calls `prisma.$disconnect()` before `process.exit(0)`.
- **why it matters:** The documented shutdown contract is only partially implemented.
- **suggested fix:** Enable Nest shutdown hooks, add signal handlers with the stated 5 s drain, and disconnect Prisma in both API and worker.

### F05 — Major — FIXED (committed)

- **file:line:** `docs/designs/phase-5-hardening.md:425`, `:434`; `apps/agent-worker/src/processors/investigation.processor.ts:63`, `:177`; `apps/agent-worker/src/listeners/queue-events.listener.ts:56`
- **claim/expected behavior:** `rm_queue_jobs_total` has labels `pending|active|completed|failed|stalled`.
- **actual code/config/evidence:** Only `active`, `completed`, and `failed` are emitted. No `pending` or `stalled` producer exists; the design also says “four queue states” while listing five.
- **why it matters:** Pending/stalled dashboards receive no data and §13 is inaccurate.
- **suggested fix:** Add producers in the API enqueue path and sweeper stall branch, or narrow the documented label set.

### F06 — Major — FIXED (committed)

- **file:line:** `docs/designs/phase-5-hardening.md:5`; `docs/designs/SITEMAP.md:8`; `README.md:3`; `handoffs/handoff.md:129`, `:542`
- **claim/expected behavior:** The authoritative design should reflect implemented status.
- **actual code/config/evidence:** Design still says `Reviewed draft — ... ready for implementation`; sitemap/README/handoff say implemented and verified.
- **why it matters:** A reviewer sees a pre-implementation document contradicting close-out.
- **suggested fix:** Change status to `Implemented` and reference `a9339b8`.

### F07 — Major — FIXED (committed)

- **file:line:** `handoffs/handoff.md:5`, `:269`, `:276-295`, `:301-310`, `:327`, `:378-379`, `:543-547`, `:562`, `:567-570`, `:593-599`
- **claim/expected behavior:** Handoff should be a consistent, reproducible close-out record.
- **actual code/config/evidence:** Contradictions include 193/9/17 vs 237/12/21 test counts, 8 vs 9 packages, “partial” vs container-verified, force-seed restore vs none, unpinned final hash, branch `main` vs `master`, port `5434` vs `.env.example` `5432`, and “no runtime dependency changes” despite the workspace observability dependency.
- **why it matters:** Rerun expectations and metadata are unreliable.
- **suggested fix:** Make §4.2/§21 the single source of truth, scope historical numbers, pin the hash, correct branch/environment facts, and qualify dependency/lockfile claims.

### F08 — Major — FIXED (committed)

- **file:line:** `handoffs/handoff.md:547`; `docs/walkthrough/evidence/2026-11-29-container.md:5-7`
- **claim/expected behavior:** “The working tree is clean” and “final Step 3c working tree”.
- **actual code/config/evidence:** At review time `git status` showed untracked EGM review reports; at the time of writing it shows uncommitted fixes plus new review files. The final hash is not pinned in these documents.
- **why it matters:** The exact tree used for evidence cannot be reconstructed.
- **suggested fix:** Pin `a9339b8` and restate cleanliness with a timestamp and explicit list of later files.

### F09 — Major — FIXED (committed)

- **file:line:** `docs/walkthrough/evidence/2026-11-29-container.md:194-195`; `apps/agent-worker/src/eval/run-eval.ts:88-105`; `docs/walkthrough/portfolio-demo.md:165`
- **claim/expected behavior:** `pnpm eval` prints `{provider, caseCount, allPassed}`.
- **actual code/config/evidence:** The runner prints `generatedAt`, `provider`, `cases`, and `allPassed`; the shown shape comes from the runbook’s `jq` pipeline.
- **why it matters:** The recorded command/output pair is not reproducible.
- **suggested fix:** Paste the exact `jq` pipeline or the complete JSON report.

### F10 — Major — FIXED (committed)

- **file:line:** `docs/walkthrough/evidence/2026-11-29-container.md:69`, `:205`; `docs/walkthrough/portfolio-demo.md:27-29`; `docs/designs/phase-5-hardening.md:548`; `docs/reviews/phase-5/goldfish_review_report.md:15`
- **claim/expected behavior:** A “committed 210-row fixture” exists in the local dev DB.
- **actual code/config/evidence:** The committed dev seed is `data/seeds/synthetic_25k.csv` with 25,000 rows. Phase 5 review explicitly says no 210-row fixture is claimed.
- **why it matters:** It reverses a resolved review blocker and is unreproducible on a fresh clone.
- **suggested fix:** Say the pre-existing local DB had 210 rows so `db:seed` skipped; remove “committed fixture”.

### F11 — Major — FIXED (committed)

- **file:line:** `docs/walkthrough/portfolio-demo.md:52-56`; `services/ml-service/app/main.py:135-146`; `services/ml-service/app/schemas/predict.py:41-43`, `:67-74`
- **claim/expected behavior:** `/v1/models/active` exposes `active_version`.
- **actual code/config/evidence:** It exposes `version`; `active_version` is only on `/v1/models/info`.
- **why it matters:** The runbook prints `null` for the claimed version field.
- **suggested fix:** Use `jq '{version, is_stub}'`.

### F12 — Major — FIXED (committed)

- **file:line:** `docs/walkthrough/evidence/2026-11-29-container.md:86-108`; `apps/api/src/investigations/investigations.service.ts:230-241`; `docs/walkthrough/portfolio-demo.md:103-108`
- **claim/expected behavior:** Result assertions have top-level `totalSteps`, `specialists`, `evidence_tools`, and `verdicts`.
- **actual code/config/evidence:** GET returns those fields nested under `result.orchestration...`; no command in the evidence produces the shown object.
- **why it matters:** Six-step/three-verdict evidence cannot be verified as written.
- **suggested fix:** Add the exact `jq` projection and raw GET body, or relabel as a summary.

### F13 — Major — FIXED (committed)

- **file:line:** `README.md:107-109`, `:157-158`; `docker-compose.yml:57`, `:60`, `:78`, `:81`, `:101`, `:104`, `:124`, `:127`, `:147`, `:153`; `docs/designs/phase-5-hardening.md:585`
- **claim/expected behavior:** Host ports are configurable through `.env`.
- **actual code/config/evidence:** API and MCP host/container ports are hard-coded in Compose. Only Postgres, Redis, and ML host ports use interpolation.
- **why it matters:** Port-conflict advice in the README does not work for the container path.
- **suggested fix:** Interpolate API/MCP ports in Compose or scope README guidance to host-run mode.

### F14 — Major — FIXED (committed)

- **file:line:** `docker-compose.yml:165-204`; `docs/standards/spec-checklist.md:68`; `docs/walkthrough/evidence/2026-11-29-container.md:38`
- **claim/expected behavior:** Every demo service has a healthcheck.
- **actual code/config/evidence:** `agent-worker` has no healthcheck; evidence lists it only as `running`.
- **why it matters:** Compose cannot detect a dead worker.
- **suggested fix:** Add a worker healthcheck/heartbeat or mark §7.68 N/A and correct the walkthrough.

### F15 — Major — FIXED (committed)

- **file:line:** `README.md:180-181`; `docs/standards/spec-checklist.md:70`; `docker-compose.yml:46`, `:82`, `:105`, `:128`, `:150`, `:172`
- **claim/expected behavior:** Credentials and URLs are defined once.
- **actual code/config/evidence:** The container `DATABASE_URL` is repeated six times; Redis/MCP/ML URLs are also repeated.
- **why it matters:** Multiple sources of truth for topology make port/host changes error-prone.
- **suggested fix:** Define one container-form URL set in `.env`/`.env.example` and reference it everywhere.

### F16 — Major — FIXED (committed)

- **file:line:** `data/seeds/README.md:4-10`; `docs/designs/phase-0-foundation.md:52`, `:185`; `docs/reviews/phase-0/2026-11-26_DRIFT_REPORT.md:7`; `docs/designs/phase-5-hardening.md:26`, `:548`
- **claim/expected behavior:** `tlc_manhattan_sample_25k.csv` is a committed real-data seed.
- **actual code/config/evidence:** Only `synthetic_25k.csv` exists; the raw TLC file is a 263-byte AccessDenied XML response.
- **why it matters:** Following the documented `SEED_CSV` example fails on a fresh clone.
- **suggested fix:** Remove the instruction or mark it future-only with the download/extraction prerequisite.

### F17 — Major — FIXED (committed)

- **file:line:** `docs/designs/phase-5-hardening.md:318-334`, `:487-489`, `:575`; commit file lists for `929fd1d`, `be043bb`, `a9339b8`
- **claim/expected behavior:** Exact Phase 0–4 path lists are complete and Dockerfiles/compose unchanged except env.
- **actual code/config/evidence:** Missing from the lists: `memory-client.service.ts`, `apps/api/package.json`, `apps/mcp-servers/memory/src/server.ts`, `failure-handling.spec.ts`, `pnpm-lock.yaml`, and three Dockerfiles.
- **why it matters:** The one-commit-per-layer exception cannot be audited from the design; §13 contains a false statement.
- **suggested fix:** Add omitted files to §6/§10 with hook labels and amend §13.

### F18 — Major — FIXED (committed)

- **file:line:** `docs/designs/phase-4-fare-ml.md:116`; `services/ml-service/app/schemas/predict.py:102-110`
- **claim/expected behavior:** Anomaly trip fields are optional except the list itself.
- **actual code/config/evidence:** Only `trip_id` is optional; `fare_amount`, `trip_distance_miles`, and `pickup_datetime` are required.
- **why it matters:** A client built from the design receives `422`.
- **suggested fix:** Clarify the design or relax the schema.

### F19 — Major — FIXED (committed)

- **file:line:** `.env.example:39-45`, `:67-76`; `README.md:169`; `apps/agent-worker/src/services/memory-client.service.ts:71-80`; `docker-compose.yml:170-196`
- **claim/expected behavior:** All env vars are documented and the worker’s trusted memory scope is configurable.
- **actual code/config/evidence:** `MEMORY_SCOPE_TYPE` and `MEMORY_SCOPE_ID` are read by the worker but absent from `.env.example`, README, and Compose.
- **why it matters:** The trust-boundary configuration is not auditable or overrideable; a typo silently defaults to `global`/empty.
- **suggested fix:** Add both variables to `.env.example`, README, and Compose with safe defaults.

### F20 — Major — FIXED (committed)

- **file:line:** `apps/api/src/investigations/dto/create-investigation.dto.ts:8`; `packages/contracts/src/queue-contracts.ts:10`; `packages/contracts/src/mcp/common.ts:6`; `docs/designs/phase-5-hardening.md:249`
- **claim/expected behavior:** ISO 8601 values with numeric offsets are accepted and normalized.
- **actual code/config/evidence at review:** `z.string().datetime()` rejected offsets; installed Zod 3.25.76 accepts offsets only with `{ offset: true }`.
- **working-tree fix:** Both schemas now use `datetime({ offset: true }).transform(toISOString)`. New test: `apps/api/test/unit/create-investigation.dto.spec.ts`.
- **why it mattered:** Valid documented timestamps received `400`; recovered offset payloads would fail schema validation.
- **suggested verification:** Run the DTO and contracts unit tests, then commit with F21.

### F21 — Major — FIXED (committed)

- **file:line:** `apps/api/src/investigations/dto/create-investigation.dto.ts:9`; `packages/contracts/src/queue-contracts.ts:11`; `packages/contracts/src/mcp/fare.ts:16`; `apps/agent-worker/src/agents/specialists/pricing.agent.ts:58`; `apps/agent-worker/src/agents/adk-mcp-tool-adapter.ts:236-240`; `apps/agent-worker/src/agents/orchestrator/investigation.orchestrator.ts:80-97`, `:507-511`
- **claim/expected behavior:** Accepted `passenger_count` values are usable by the pipeline or rejected at the boundary.
- **actual code/config/evidence at review:** API/queue accepted `1..10` while fare MCP accepted `1..8`; `9`/`10` silently lost fare evidence and produced partial traces.
- **working-tree fix:** API and queue schemas now cap at 8. New tests: `apps/api/test/unit/passenger-count.spec.ts` and `passenger-count.controller.spec.ts`.
- **why it mattered:** Requests received `202` but could not produce a fare estimate.
- **suggested verification:** Run API unit/E2E and contracts tests, then commit with F20.

### F22 — Major — FIXED (committed)

- **file:line:** `apps/api/src/health/health.controller.ts:25-38`; `apps/api/package.json:24`
- **claim/expected behavior:** `/health` probe must not leak Redis clients under repeated failures.
- **actual code/config/evidence at review:** A fresh ioredis client was created per request; `quit()` ran only on success and ioredis defaults to a retry strategy.
- **working-tree fix:** Client is closed in `finally`, `disconnect()` is the fallback, and `retryStrategy: () => null` is configured. New test: `apps/api/test/unit/health.controller.spec.ts`.
- **why it mattered:** Failed probes could accumulate reconnecting sockets during Redis trouble.
- **suggested verification:** Run API unit tests and a live `/health` failure probe, then commit.

### F23 — Major — FIXED (committed)

- **file:line:** `apps/agent-worker/src/services/mcp-client.service.ts:145`, `:267-284`; `apps/agent-worker/src/services/memory-client.service.ts:95`, `:113-120`; `docs/designs/phase-2-adk-agents.md:238`; `docs/designs/phase-5-hardening.md:181`
- **claim/expected behavior:** MCP connection and call are bounded by `MCP_TIMEOUT_MS`.
- **actual code/config/evidence at review:** `client.connect(transport)` was awaited before the timeout race in both clients.
- **working-tree fix:** Handshake is now inside the timeout race; transports are exposed before connect and reset on timeout. New tests: `mcp-client-timeout.spec.ts` and `memory-client-timeout.spec.ts`.
- **why it mattered:** A hung handshake could consume the 15 s agent timeout and delay retries.
- **suggested verification:** Run worker unit tests, then commit.

### F24 — Nit — FIXED (committed)

- **file:line:** `docs/walkthrough/evidence/2026-11-29-container.md:79-81`, `:147-148`; `apps/api/src/investigations/investigations.controller.ts:22-23`
- **claim/expected behavior:** Evidence snippets should be reproducible.
- **actual code/config/evidence:** Poll/GET snippets omit `x-api-key`; controller requires it.
- **suggested fix:** Add the header or mark snippets as abbreviated.

### F25 — Nit — FIXED (committed)

- **file:line:** `docs/designs/phase-5-hardening.md:160-166`; `packages/contracts/src/queue-contracts.ts:28-34`
- **claim/expected behavior:** Retry bound labelled conservative.
- **actual code/config/evidence:** Backoffs add 3 s; attempt ceiling is 72 s, not 69 s.
- **suggested fix:** Include configured backoffs in the bound.

### F26 — Nit — FIXED (committed)

- **file:line:** `docs/walkthrough/portfolio-demo.md:46-47`
- **claim/expected behavior:** Metrics route explanation should identify the correct producer.
- **actual code/config/evidence:** Worker produces metrics but exposes no HTTP route; only API mounts `/api/v1/metrics`.
- **suggested fix:** Attribute the route to the API image only.

### F27 — Nit — FIXED (committed)

- **file:line:** `docs/reviews/phase-5/egm-review-2026-11-29/`; `git status --short`
- **claim/expected behavior:** Push scope and working-tree state should be explicit.
- **actual code/config/evidence:** Untracked review reports were present after `a9339b8`; the post-review fix commit added the remaining fixes and these review files.
- **fix applied:** Both review reports and the EGM review directory were included in the fix commit. No artifact was archived or removed; `git status --short` is clean before push.

## Checklist coverage

Every item in `docs/standards/spec-checklist.md` was checked. `docs/designs/phase-5-hardening.md:522-598` answers or marks each item N/A. The answers that were inaccurate in the reviewed baseline have been corrected in the fix commit as recorded by F01–F27.

- **§1 Failure & recovery:** Answered; N/A none. F01, F03, F04, and F23 are fixed; shutdown order, retry ownership, and terminal failure handling now match code and design.
- **§2 API contract:** Answered; pagination and deterministic pagination are N/A because there is no list endpoint. F03, F11, F12, F20, and F21 are fixed.
- **§3 Data & storage:** Answered; new spatial work is N/A. F16 is fixed. DB statement timeout exemptions for seed/test DB are intentional and not findings.
- **§4 Cross-service contracts:** Answered; stateful MCP lifecycle is N/A because MCP is stateless Streamable HTTP. F23 is fixed.
- **§5 Claims & accuracy:** Answered; N/A none. F02 and F06–F10 are fixed.
- **§6 Scope & consistency:** Answered; N/A none. Commit order is correct and Phase 0–4 decision logic remains intact; F16–F18 are fixed.
- **§7 Ops & testing:** Answered; N/A none. F03–F05, F13–F15, F19, F22, and F23 are fixed.
- **§8 Implementation plan:** Answered; no N/A. F17 is fixed.
- **Agents/ML additions:** Answered; no N/A beyond F21/F23, both fixed.

## Verdict

**all findings fixed and committed; no push performed**
