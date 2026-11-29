# RideMind AI — Phase 5 Hardening & Portfolio Demo: Implementation Readiness Report (Stage 9)

* **Reviewer Lenses:** `egm-implementation-readiness`, `egm-codebase-details`, `egm-style`
* **Target:** DetailedRange (lines 240 to 360) of `docs/designs/phase-5-hardening.md`
* **Baseline checked:** repository files listed in the review request, including current `package.json`, `.env.example`, `docker-compose.yml`, Prisma schema, seed code/tests, API routes and agent-worker wiring.

## Prioritized Implementation Readiness Findings

### Finding R1: 3a Does Not List the Files That Create the Required Sweeper Indexes
* **Lens:** `egm-implementation-readiness`
* **Severity:** 🔴 Blocker
* **Affected Scope:** §10 Step 3a, line 247; §4 line 125; §13 rows "§3 Tables/keys/indexes/constraints" (line 307) and "§3 Extensions/migration order" (line 314)
* **Checklist Reference:** §3 (Data & storage — "Every table: keys, indexes, constraints" and "Extensions and migration order"); §8 (Implementation plan — ordered, independently testable steps); Implementation Readiness Standard (Target Scope & File Boundary)
* **Discrepancy Description:** §4 requires two new indexes on `investigations`: `(status, created_at)` and `(status, started_at)`. §13 says they are applied by a new migration using `CREATE INDEX IF NOT EXISTS` after the Phase 3 migrations. The 3a file list contains no Prisma schema file and no migration directory. Current `packages/database/prisma/schema.prisma` has no `@@index` on `Investigation`, and `packages/database/prisma/migrations/` contains only `0_init`, `1_memory` and `2_db_defaults`. An implementer following the write allowlist cannot deliver the declared indexes.
* **Recommendation:** Add the exact files to Step 3a: `packages/database/prisma/schema.prisma` (two `@@index` entries on the `Investigation` model) and a named migration directory, for example `packages/database/prisma/migrations/3_sweeper_indexes/migration.sql`, with the two `CREATE INDEX IF NOT EXISTS` statements. Include `pnpm db:migrate` in the step's done-when checks and state the expected index names.

### Finding R2: Test Database Preparation Command Is Not Executable as Written
* **Lens:** `egm-implementation-readiness`
* **Severity:** 🔴 Blocker
* **Affected Scope:** §10 preamble line 242 and Step 3a line 247; §3 line 115; §4 line 128; §13 rows "§3 Seed/import reproduction" (line 313) and "§7 Fresh clone quickstart" (line 347)
* **Checklist Reference:** §3 (Data & storage — "Seed/import path: tool used, tested at the stated size"; "Seed data is reproducible"; "Extensions and migration order"); §7 (Ops & testing — "A fresh clone works..." and "Credentials and URLs are defined once"); §8 (Implementation plan — actionable steps and done-when)
* **Discrepancy Description:** The done-when for 3a runs `pnpm db:test:prepare`, and Step 3a only says that root `package.json` gets a `db:test:prepare` script. The plan does not state the script command, how `ridemind_test` is created, which admin connection string creates it, which Prisma command applies migrations with `TEST_DATABASE_URL`, the exact marker-table DDL, the marker row value, or the re-run behaviour. Current `.env.example` has no `TEST_DATABASE_URL`, and current Postgres init creates only the `ridemind` database. The implementer must choose all of these details before writing the script.
* **Recommendation:** Specify the root and package scripts, the exact `TEST_DATABASE_URL` value to add to `.env.example` (host form, including the configured `POSTGRES_PORT`), the SQL used to create the database if absent (`CREATE DATABASE ridemind_test`), the connection used for that statement, the exact DDL for `ridemind_test_marker` and its single row, the migration command with `DATABASE_URL` temporarily set from `TEST_DATABASE_URL`, and the expected output on a repeat run. Put `pnpm db:test:prepare` before `pnpm -r test` in the done-when sequence.

### Finding R3: `pnpm eval` Is Named as a Check but No Script or Mock Provider Path Is Defined
* **Lens:** `egm-implementation-readiness`
* **Severity:** 🔴 Blocker
* **Affected Scope:** §10 Step 3b, line 248; §7 line 215; §13 rows "§7 Container start commands/root scripts" (line 338) and "Agents: eval set exists before prompt/model change" (line 358)
* **Checklist Reference:** §7 (Ops & testing — "Every container has a stated start command ... and root scripts cover the host-run workflow"; "Test plan per requirement"; "Tests that wait on retries/backoff..."); §8 (Implementation plan — done-when)
* **Discrepancy Description:** Step 3b makes `pnpm eval` a done-when check, but the current root `package.json` has no `eval` script and `apps/agent-worker/package.json` has no `eval` script. The 3b file list omits both package files and `pnpm-lock.yaml`. §7 says `LLM_PROVIDER=mock` is forced by the worker test setup; that setup is Jest-only (`apps/agent-worker/test/setup-env.ts`), and `apps/agent-worker/src/agents/specialists/model-factory.ts` line 24 selects `gemini` whenever `NODE_ENV` is not `test`. A direct CLI run without a set provider fails without `GEMINI_API_KEY`, so the stated check "with no API key set" is not guaranteed by the plan. The exact eval entry file, Jest wrapper path and output path are also left unnamed.
* **Recommendation:** Add the exact paths to 3b: `package.json` (root `eval` script), `apps/agent-worker/package.json` (worker script), `apps/agent-worker/src/eval/run-eval.ts`, the Jest wrapper path, `apps/agent-worker/test/fixtures/eval-cases.json`, and `pnpm-lock.yaml` if the lockfile importer changes. Define the eval script so it sets `LLM_PROVIDER=mock` and, if needed, `NODE_ENV=test` before starting the runner. Show the exact command and the expected eight-case stdout summary shape in the done-when line.

### Finding R4: Metrics Check Is Not Runnable and Health/Ready Paths Contradict the Code
* **Lens:** `egm-codebase-details`
* **Severity:** 🔴 Blocker
* **Affected Scope:** §10 Step 3b, line 248; §13 row "§2 Health endpoint" (line 305); §5 lines 142–144
* **Checklist Reference:** §2 (API contract — "Per endpoint: method, path, request shape, response shape, status codes" and "Health endpoint"); §7 (Ops & testing — "Health checks, startup config, trace/request IDs in logs"); §8 (Implementation plan — done-when)
* **Discrepancy Description:** The 3b done-when runs `curl -H 'x-api-key: ...' localhost:3000/api/v1/metrics`, but the §10 preamble only requires Postgres and Redis to be running, not the API, and the key is a placeholder. Step 3b lists "API middleware + `/metrics` route" without a repository-relative file path. The design's §5 table and §13 row state that `GET /api/v1/health` and `GET /api/v1/ready` are unchanged public routes; the code has `@Controller('health')` at `apps/api/src/health/health.controller.ts` (actual path `/health`), no `/ready` controller anywhere under `apps/api/src`, and `docker-compose.yml` line 160 healthchecks `/health`. A fresh implementer cannot tell whether 3b must add `/api/v1/health` and `/api/v1/ready` aliases or document the existing `/health` path.
* **Recommendation:** Decide and state one route convention. Either add exact file paths and controller changes for `/api/v1/health`, `/api/v1/ready` and `/api/v1/metrics`, including compose healthcheck updates, or correct §5/§13 to the current `/health` path, define `/ready` as new work in 3b, and use the same base path for metrics. In the 3b done-when, add the exact API start command (for example `pnpm --filter api start:dev` or `docker compose --profile demo up -d api`), the dev key value from `.env.example` (`rm_dev_test_key_12345`) or a named environment variable, and the expected metric line.

### Finding R5: §10 Still Publishes a Destructive Force-Seed Command After Declaring That No Restore Is Needed
* **Lens:** `egm-implementation-readiness`
* **Severity:** 🔴 Blocker
* **Affected Scope:** §10 lines 249 and 251–257 (legacy `--force` block)
* **Checklist Reference:** §7 (Ops & testing — "Tests that write or delete data refuse to run unless they confirm they are connected to the intended database (check the database name and a marker table)"); §8 (Implementation plan — done-when)
* **Discrepancy Description:** Line 249 says "no restore needed after isolated seed tests". Lines 251–257 then give a copy-ready block ending in `node packages/database/dist/seed.js --force`. Current `packages/database/src/seed.ts` lines 49–52 show that `--force` truncates `trips` before re-seeding, and the command uses `DATABASE_URL` from the exported `.env`, which in the dev workflow is the 25k demo database. The plan gives no database-name check around this command and does not say who should run it after 3a.
* **Recommendation:** Remove the force-seed block from §10 and leave the destructive recovery procedure only in `handoffs/handoff.md` §6 with an explicit pre-3a label. If it must stay, add a mandatory guard command that prints `current_database()` and requires the value `ridemind`, state that it overwrites the demo dataset, and keep it out of the normal 3a–3c done-when sequence.

### Finding R6: Test Database Guard and Pool Wiring Leave Signature and Failure Injection Undecided
* **Lens:** `egm-implementation-readiness`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §10 Step 3a, line 247; §3 line 115; §13 rows "§7 Infra tests fail loudly" (line 340) and "§7 Tests refuse wrong DB" (line 341)
* **Checklist Reference:** §7 (Ops & testing — "Tests that need infrastructure ... fail loudly"; "Tests that write or delete data refuse to run unless they confirm they are connected to the intended database"); §8 (Implementation plan — actionable steps)
* **Discrepancy Description:** The current `assertSafeTestDatabase(pool)` in `packages/database/src/index.ts` lines 49–71 takes one argument and hardcodes `current_database() === 'ridemind'` plus table existence. The plan says the updated guard requires both the expected database name and the marker but gives no new function signature, no expected database constant, no marker lookup SQL and no error text. `packages/database/test/seed.spec.ts` line 37 still calls `createPgPool()` (which uses `DATABASE_URL`); Step 3a only says "seed.spec.ts (test DB pool)" without the replacement call. The done-when phrase "a deliberate wrong-DB-name guard test" does not state the file, how the wrong name is injected, or the expected exit behaviour.
* **Recommendation:** Specify the new guard signature and exact validation SQL, for example `assertSafeTestDatabase(pool, { expectedDatabase: 'ridemind_test', markerTable: 'ridemind_test_marker' })`, including the check that the marker row has `label = 'ridemind_test'`. State that `seed.spec.ts` must call `createPgPool({ connectionString: process.env.TEST_DATABASE_URL })` and that missing config throws before `seedTrips`. Name the test file and the assertion for the wrong-name case (throw before any `TRUNCATE` or insert) in 3a.

### Finding R7: Step File Boundaries Use Globs and Descriptive Labels Instead of Exact Paths
* **Lens:** `egm-implementation-readiness`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §10 Step R line 246; Step 3a line 247; Step 3b line 248; Step 3c line 249
* **Checklist Reference:** §8 (Implementation plan — "Ordered small steps, each independently testable and one commit"); Implementation Readiness Standard (Target Scope & File Boundary — exact repository-relative paths, globs only for generated output)
* **Discrepancy Description:** The 3a/3b/3c lists contain `packages/observability/**`, `apps/agent-worker/src/eval/**`, "new sweeper unit + integration tests", "API middleware + `/metrics` route", "worker logging around job/agent/tool/ML calls", "eval Jest wrapper", "new API key-guard boundary tests" and "memory MCP scope-override tests". None of these are exact paths with a create/modify action. The Phase 5 write allowlist cannot be enforced from this text, and the implementer must decide where tests and production code live.
* **Recommendation:** Replace each glob or description with exact files marked `Create` or `Modify`, including test files next to their production step: sweeper unit/integration specs, eval runner and wrapper, observability logger/metrics/exports, API metrics controller or middleware, API key-guard spec, memory MCP scope spec, and documentation files. Keep directory globs only if a step generates variable-named output and say why.

### Finding R8: 3a and 3b Mix Layers Despite the One-Commit Step Rule
* **Lens:** `egm-implementation-readiness`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §10 lines 247–249; §13 row "§8 Ordered one-commit steps" (line 351); §1 line 26
* **Checklist Reference:** §8 (Implementation plan — "Ordered small steps, each independently testable and one commit. If a step touches many files or mixes layers (API + queue + worker), split it")
* **Discrepancy Description:** Step 3a is one commit spanning database schema/scripts, worker process wiring, processor logic, root scripts, env, compose and tests. Step 3b is one commit spanning a new workspace package, API middleware/route, worker logging, eval runner and tests. §13 line 351 claims §8 compliance, but the stated step boundaries do not match the rule. A failure in one layer blocks the whole commit and makes bisecting the work harder.
* **Recommendation:** Split 3a into at least one test-DB isolation step (schema/scripts/guard/seed test), one sweeper core step (class plus unit tests), and one worker wiring step (timer, processor conditional write, queue options, integration tests), each with its own done-when command. Split 3b into an eval step and an observability step, with the API/worker consumers of `@ridemind/observability` in the same step as the package or an explicitly ordered follow-up.

### Finding R9: Conditional Processor Write Requires Test Changes That Are Not Listed
* **Lens:** `egm-implementation-readiness`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §10 Step 3a, line 247; §2.4 line 89; existing `apps/agent-worker/test/unit/investigation.processor.spec.ts` lines 90–96, 115–131 and 170–176
* **Checklist Reference:** §7 (Ops & testing — "Test plan per requirement: unit, integration, and one failure-path test"); §8 (Implementation plan — "tests are written alongside each step, not only at the end")
* **Discrepancy Description:** §2.4 requires the processor's final status update to change from `prisma.investigation.update` to a conditional `updateMany({ where: { id, status: 'PROCESSING' } })` that checks the returned count. The current processor unit test mocks only `investigation.update` and asserts two `update` calls; changing production code will break that suite unless the mock and assertions are updated. The 3a file list does not name this test file or describe the new assertions.
* **Recommendation:** Add `apps/agent-worker/test/unit/investigation.processor.spec.ts` to 3a. State the new mock shape (`investigation.updateMany` returning `count: 0` and `count: 1`) and add failure-path tests proving that a late completion does not overwrite a sweeper-stamped `FAILED` row.

### Finding R10: Sweeper Environment, Compose Wiring and Queue Settings Are Incomplete
* **Lens:** `egm-implementation-readiness`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §10 Step 3a, line 247; §2.4 lines 64–91; §13 rows "§5 Versions/flags verified" (line 322), "§7 Container start commands/root scripts" (line 338) and "§7 Compose profile/Dockerfiles/network" (line 344)
* **Checklist Reference:** §5 (Claims & accuracy — "Library versions, flags, and tool behavior marked verify and checked against current docs"); §7 (Ops & testing — "Credentials and URLs are defined once"; "Commands named in the goals ... match the files the plan creates"); §8 (Implementation plan — actionable steps)
* **Discrepancy Description:** §2.4 names several `SWEEPER_*` settings but gives no default for `SWEEPER_INTERVAL_MS`, and §10 only says `.env.example` and `docker-compose.yml` get "sweeper/test-DB vars". Current `.env.example` has no sweeper variables, and `docker-compose.yml` lines 165–193 set no worker sweeper environment. §2.4 also says BullMQ `stalledInterval` and `maxStalledCount` "remain enabled", but `apps/agent-worker/src/main.ts` lines 49–53 constructs the Worker with only `{ connection }`, so the plan must choose explicit values or accept BullMQ defaults. Test-time overrides for thresholds and timeouts are mentioned in §2.4 but not listed with values or a config file.
* **Recommendation:** Enumerate each sweeper variable, default and host example in `.env.example` (including `SWEEPER_INTERVAL_MS` and `SWEEPER_QUEUE_OP_TIMEOUT_MS`), and give the exact `agent-worker` environment entries to add to `docker-compose.yml`. State the WorkerOptions values for `stalledInterval` and `maxStalledCount`, or say explicitly that BullMQ 5 defaults are used and name them. Add the exact test override values and where they are set, plus the total expected test duration from §2.4's bound.

### Finding R11: E2E Done-When Does Not Include the Seed Prerequisite After 3a
* **Lens:** `egm-implementation-readiness`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** §10 preamble line 242 and Steps 3a–3c, lines 247–249; existing `apps/api/test/investigations.e2e-spec.ts` lines 157–162
* **Checklist Reference:** §7 (Ops & testing — "One-command local run that works on the target machine" and "A fresh clone works"); §8 (Implementation plan — done-when)
* **Discrepancy Description:** The done-when checks include `pnpm --filter api test:e2e`, but the only commands named before them are `set -a; . ./.env; set +a`, `docker compose up -d postgres redis`, `pnpm db:test:prepare` and the Node test suites. The E2E suite aborts when `trips` is empty with `E2E requires seeded trips ... Run pnpm db:seed first.` After 3a, the destructive seed test no longer populates the dev database, so a fresh implementer can run every listed command and still fail the E2E check.
* **Recommendation:** Add `pnpm db:migrate && pnpm db:seed` against `DATABASE_URL` to the §10 preamble or to each done-when line that runs E2E. Keep the existing requirement to stop the demo worker and state how to confirm the dev database has the 25k rows before E2E.

### Finding R12: Step R Points to the Wrong Persona Location
* **Lens:** `egm-codebase-details`
* **Severity:** 🟢 Nit
* **Affected Scope:** §10 Step R, line 246
* **Checklist Reference:** §5 (Claims & accuracy — "Library versions, flags, and tool behavior marked verify and checked against current docs")
* **Discrepancy Description:** Step R says the EGM plugin personas are at `~/.agents/skills/egm-*`. That directory contains skill folders such as `egm-review/SKILL.md` but not the persona or standard files. The persona files used for this review are at `~/.gemini/config/plugins/egm/agents/*.md`, with the standard at `~/.gemini/config/plugins/egm/resources/document_standards/implementation-readiness-standard.md` and shared rules at `~/.gemini/config/plugins/egm/resources/execution_instructions.md`.
* **Recommendation:** Replace the path with the plugin-root paths above, or name the installed skill command (`egm-review`) that resolves those files internally.
