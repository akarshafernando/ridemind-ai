# Spec Checklist

Read before drafting or reviewing any design. Every item must be answered in the spec or marked N/A with a reason.
When a review finds a new kind of gap, add one line here.

## 1. Failure & recovery
- For every step that can fail (DB, queue, network call): what happens, who records it, what does the caller see?
- Retries: count, backoff, which errors are retryable and which must fail immediately (bad input, 4xx responses).
- Retry systems: state whether failure events fire per attempt or only after the final one, and only mark a record FAILED on the final attempt. Also cover failures the queue raises outside normal attempts (e.g. a job stalled too many times): how do they reach FAILED so no row stays in progress forever?
- Rows left in a pending state by a crash between steps: sweep them or document the limitation.
- Timeout on every external call.
- Crash recovery: how is a job stuck "in progress" detected and recovered?
- Two-step writes (save, then enqueue/publish): what if step 2 fails? Close the gap (mark failed, sweeper, outbox).
- Every terminal failure state stores a reason.

## 2. API contract
- Per endpoint: method, path, request shape, response shape, status codes, error format.
- Cover auth failure, validation failure, not-found.
- Idempotency: what does a duplicate request do? Dedupe keys must come from the client (e.g. an Idempotency-Key header); a server-generated ID never dedupes requests. If there's no client key, say duplicates create separate records. With a key, also define: concurrent duplicates (unique-violation race), same key with a different payload, and replay of a record that already FAILED. Compare payloads with a stored hash of canonical JSON (jsonb reorders keys, so hashing the stored JSON is brittle), and pick one status code per replay case.
- Lists: pagination and limits.
- Health endpoint.

## 3. Data & storage
- Every table: keys, indexes, constraints.
- Does the ORM/library really support each type used (spatial, vector, JSON)? State the workaround.
- ORM-side defaults (e.g. Prisma `uuid()`, `@updatedAt`) don't exist in the database. Raw SQL inserts must supply them, or the schema must use DB defaults (`gen_random_uuid()`).
- Every metric and query must make sense on the real dataset (time ranges, nulls, volume).
- Define behavior on empty results (an average over zero rows is null, not 0).
- Name the exact dataset/source and confirm it actually has every field the schema needs (e.g. TLC data after mid-2016 has zone IDs, not lat/lon).
- Seed/import path: tool used, tested at the stated size.
- Seed data is reproducible: name the script that builds the sample, the sampling method, and the file size, and verify the source files still exist in the stated format. Put a gate step first that downloads and verifies large source data before anything builds on it. Seed/import jobs are idempotent: re-running one (including a restarted one-shot container) must not duplicate data.
- Extensions and migration order.
- Spatial functions: state the type, SRID, and units (geometry = degrees, geography = metres) and show the actual query. A cast without a matching index skips the index.

## 4. Cross-service contracts
- One source of truth per schema; state the generation direction and the command.
- Stub or fake outputs are labeled as such in the payload.
- Every inter-service endpoint shows its request and response shapes, and every input the callee needs actually exists in the caller's data (or says how it is computed).
- Version fields on anything that will change later.

## 5. Claims & accuracy
- Numbers (speed, size, accuracy) are labeled "target" until measured.
- Library versions, flags, and tool behavior marked "verify" and checked against current docs.
- Pin the major version of every core tool/ORM in the spec; config syntax changes between majors (e.g. Prisma 7 moved datasource config out of the schema file).
- Diagrams actually render (quote labels with special characters).
- Metadata (author, names, dates) comes from the user, never guessed.
- Names and descriptions match what is built: don't call a format a standard it doesn't follow (e.g. "RFC 7807-style" for NestJS's default errors), and don't say "median" when the code computes an average.
- Pick one method per task (e.g. COPY or batch INSERT) and name it the same way everywhere in the spec.
- Don't describe a library's internals (counters, which events fire when, "verified" behavior) unless checked against its docs. State the outcome the design needs instead, and mark the mechanism "verify".

## 6. Scope & consistency
- Non-goals respected; nothing from later phases leaks in.
- Phase names, numbers, and package names match across brief, spec, and repo.
- The phase list is defined once, in the order the user chose, and the agent never invents phase numbers or reorders them.
- No premature structure (columns, indexes, dependencies, services nothing uses yet).
- No second source of truth for the same fact. This includes JSON examples: show each payload once and link to it elsewhere.
- Revisions must not drop earlier content. After each revision, diff against the previous version and confirm no section, example, or edge case disappeared.

## 7. Ops & testing
- Health checks, startup config validation, trace/request IDs in logs.
- Test plan per requirement: unit, integration, and one failure-path test. Failure tests state how the failure is injected and show the full path from the test to the failing component (a header sent to the API doesn't reach a downstream service unless something forwards it). Test-only toggles are gated behind an env flag. Tests that wait on retries/backoff state their total duration (attempts × timeout + backoff) and make timeouts configurable for tests instead of relying on a long test timeout.
- Commands named in the goals (e.g. a compose profile) match the files the plan creates, including a Dockerfile for every service the command starts. Each such service also has container-network config (service hostnames, not localhost), a healthcheck, and an automatic way to run migrations and seed data, so a fresh clone works with one command.
- One-command local run that works on the target machine.
- Credentials and URLs are defined once (`.env`) and referenced by compose, not hard-coded in two places.
- A fresh clone works: the quickstart includes copying `.env.example`, which has working dev-only defaults, and both host-run and container-run configs (localhost vs service hostnames) are defined.
- `.env.example` committed; no secrets in the repo.

## 8. Implementation plan
- Ordered small steps, each independently testable and one commit. If a step touches many files or mixes layers (API + queue + worker), split it.
- Each step has a "done when" line that is a runnable check, and tests are written alongside each step, not only at the end. Unmeasured performance numbers appear as "target", never as a pass condition.
- Every artifact the final demo needs (Dockerfiles, compose files, env files) appears in some step.

## Add when the project has agents / LLMs
- Tools are narrow and typed; no free-form SQL or shell for agents.
- Model outputs are validated against a schema before use.
- Max steps, timeout, and cost/token budget per run.
- Every finding links to evidence (query, tool run, source row).
- A small eval set exists before changing prompts or models.
- Memory writes are validated and can be inspected or deleted.
- ML: training and serving use the same feature definitions. Note any known skew (e.g. real route distance in training vs straight-line distance at inference).

## Review prompt
> Review against docs/standards/spec-checklist.md. Focus on failure modes, API contract, and data correctness first.