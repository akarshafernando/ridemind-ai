# 2026-11-29 Drift Report — `docs/designs/`

## Scope

Reviewed every file in `docs/designs/` against the live repo, `docs/standards/spec-checklist.md`, and the Phase 5 close-out records.

Files reviewed:

- `docs/designs/SITEMAP.md`
- `docs/designs/phase-0-foundation.md`
- `docs/designs/phase-1-mcp-tools.md`
- `docs/designs/phase-2-adk-agents.md`
- `docs/designs/phase-3-memory-guardrails.md`
- `docs/designs/phase-4-fare-ml.md`
- `docs/designs/phase-5-hardening.md`

Detailed finding IDs refer to `docs/reviews/phase-5/2026-11-29_FULL_REVIEW_FINDINGS.md`.

## Current fix status

The drift below was found against baseline `a9339b8`. The design-side drift for `SITEMAP.md`, `phase-0-foundation.md`, `phase-4-fare-ml.md`, and `phase-5-hardening.md` was corrected in the post-review fix commit; see `2026-11-29_FULL_REVIEW_FINDINGS.md` for the F-ID status and verification output. `phase-1`, `phase-2`, and `phase-3` had no design-side drift; their implementation/config gaps were fixed outside `docs/designs/` in the same commit.

## Summary

| File | Drift | Finding IDs |
|---|---|---|
| `SITEMAP.md` | No internal drift; correctly marks Phase 5 implemented. The linked Phase 5 design still says “draft”, so the index is ahead of the target document. | F06 |
| `phase-0-foundation.md` | Committed TLC sample is described as present, but only `synthetic_25k.csv` exists. The raw TLC file is an AccessDenied XML placeholder. | F16 |
| `phase-1-mcp-tools.md` | No new drift found. Status/tracked exception notes remain consistent. | — |
| `phase-2-adk-agents.md` | No new drift found. `MCP_TIMEOUT_MS` contract is correct; implementation gap is in code, not the design. | F23 |
| `phase-3-memory-guardrails.md` | No new drift found. `MEMORY_SCOPE_*` variables are omitted from env/README/Compose rather than being undocumented in this design. | F19 |
| `phase-4-fare-ml.md` | Anomaly endpoint contract overstates optionality: only `trip_id` is optional in `AnomalyTrip`. | F18 |
| `phase-5-hardening.md` | Multiple drifts: draft status, terminal-failure predicate, shutdown claim, metric label set, exact path lists, Dockerfile claim, host-port claim, no-210-fixture contradiction, retry-time formula, and stale “no dependency change” wording. | F01, F03–F06, F10, F13, F17, F20, F25 |

## Detailed drift

### `SITEMAP.md`

- `:8` marks Phase 5 **Implemented**, while `phase-5-hardening.md:5` says `Reviewed draft — ... ready for implementation`. This is a direct status mismatch. See F06.
- No other sitemap entries drift from the repo.

### `phase-0-foundation.md`

- `:52` and `:185` describe `data/seeds/tlc_manhattan_sample_25k.csv` as committed. It is not present. The only committed seed is `data/seeds/synthetic_25k.csv`; `data/raw/yellow_tripdata_2015-01.csv` is a 263-byte AccessDenied XML response.
- `docs/reviews/phase-0/2026-11-26_DRIFT_REPORT.md:7` already recorded this drift; Phase 5 `:26`/`:548` defers TLC data and says no download is needed, which leaves the old Phase 0 wording stale. See F16.

### `phase-1-mcp-tools.md`

- No new drift found. The documented SDK pin and tracked `MCPToolset` exception remain consistent with the code and handoff.

### `phase-2-adk-agents.md`

- `:238` correctly states the `MCP_TIMEOUT_MS` contract. The implementation gap is that `client.connect(transport)` sits outside the timeout race in both MCP clients. See F23.
- No design-side correction is needed for F23.

### `phase-3-memory-guardrails.md`

- No new drift found. The trusted-header boundary is documented correctly.
- The implementation gap is that `MEMORY_SCOPE_TYPE`/`MEMORY_SCOPE_ID` are absent from `.env.example`, README, and Compose. See F19.

### `phase-4-fare-ml.md`

- `:116` says anomaly `trips[1..20]` have optional `trip_id`, `fare_amount`, `trip_distance_miles`, and `pickup_datetime`.
- `services/ml-service/app/schemas/predict.py:102-110` makes only `trip_id` optional. See F18.

### `phase-5-hardening.md`

- `:5` — status says draft/ready for implementation while the repo/handoff say implemented. See F06.
- `:100-103` — terminal-failure predicate checks `failedReason.startsWith('UnrecoverableError')`; BullMQ stores error messages, so this does not detect project unrecoverable failures. See F01.
- `:183`, `:315`, `:534` — graceful shutdown order is documented but not fully implemented in the API or worker. See F04.
- `:249` — API contract says ISO 8601 offsets are accepted; the pre-fix DTO/queue schemas rejected them. Working-tree fix F20 now aligns code with the design.
- `:318-334`, `:487-489` — exact Phase 0–4 path lists omit files added in the three implementation commits. See F17.
- `:425`, `:434` — metric label set includes `pending`/`stalled`, but no producer emits those states. See F05.
- `:548` — correctly says no 210-row fixture is claimed; the walkthrough/evidence still claim one. See F10.
- `:575` — says Dockerfiles/compose unchanged except env, but three Dockerfiles were modified for the observability package. See F17.
- `:585` — says host ports are env-driven, but API/MCP Compose ports are hard-coded. See F13.
- `:587` — auth implementation row claims production startup refuses empty credentials; API only warns when `API_KEY_HASH` is missing. See F03.
- `:593-599` equivalent — “no dependency version changed” should be qualified as “no external version bump; internal workspace links added”. See F07.
- `:160-166` — retry bound understates worst case by 3 s of BullMQ backoff. See F25.

## Checklist status

Every item in `docs/standards/spec-checklist.md` is answered or marked N/A in `phase-5-hardening.md:522-598`. The coverage is complete; the drift above concerned accuracy, not missing answers, and the inaccurate answers were corrected in the post-review fix commit.

## Related non-design drift

These are outside `docs/designs/` but are part of the same close-out review:

- `docs/walkthrough/evidence/2026-11-29-container.md` — impossible chronology (F02), eval output shape (F09), 210-row fixture (F10), result assertions shape (F12), missing API-key headers in snippets (F24).
- `docs/walkthrough/portfolio-demo.md` — `active_version` field (F11), 210-row fixture (F10), hardcoded wrong-DB guard port, metrics route explanation (F26).
- `handoffs/handoff.md` — contradictory counts/status/branch/port/hash/dependency claims (F07, F08).
- `README.md` / `.env.example` / `docker-compose.yml` — port configurability (F13), URL single-sourcing (F15), undocumented memory-scope env vars (F19), nonexistent TLC sample in `data/seeds/README.md` (F16).

## Verdict

**all identified drift fixed and committed; no push performed**
