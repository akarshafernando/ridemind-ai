# RideMind AI Phase 0 Foundation — Review Resolution Report

* **Target Document:** `docs/designs/phase-0-foundation.md`
* **Status:** Resolved & Applied
* **Date:** 2026-11-24

All 10 findings from `consolidated_review_report.md` have been evaluated and directly applied to `docs/designs/phase-0-foundation.md`:

| Item | Finding | Action Applied | Status |
|---|---|---|---|
| **1** | **[C1] Missing Response Shapes for `GET /api/v1/investigations/:id` in `FAILED`, `PENDING`, and `PROCESSING`** | Added explicit JSON examples in Section 5.5 for `COMPLETED` (State 1), `PENDING`/`PROCESSING` (State 2, with `result: null`, `error: null`), and `FAILED` (State 3, with `result: null`, `error: "..."`). | **FIXED** |
| **2** | **[C2] Duplicate Specification of `DecisionSupportTrace` Schema** | Retained canonical JSON example in Section 5.5 and replaced Section 5.6 with the exported TypeScript `interface DecisionSupportTrace`. | **FIXED** |
| **3** | **[C3] Premature `ModelRegistry` Model in Schema** | Removed `ModelRegistry` model from Phase 0 `schema.prisma` and Section 4.2 Non-Goals; deferred to Phase 4 (Fare ML Vertical Slice). | **FIXED** |
| **4** | **[C4] PostgreSQL Query Statement Timeout Missing** | Added explicit connection-level `statement_timeout: 3000` (3000ms) configuration to database pool and spatial service in Section 5.8 and 5.3. | **FIXED** |
| **5** | **[R1] Data Gate Source Download / Pre-committed Seed CSV** | Clarified in Section 5.3 and Section 7 Step 0 that `data/seeds/tlc_manhattan_sample_25k.csv` is committed to git, and provided the exact source URL / mirror in Step 0. | **FIXED** |
| **6** | **[R2] Missing Root `pnpm db:migrate` Script for Host DX** | Added `"db:migrate": "pnpm --filter @ridemind/database prisma migrate deploy"` to root scripts in Section 7 Step 1. | **FIXED** |
| **7** | **[R3] Explicit CMD for `migrate-seed` Container** | Added `CMD ["sh", "-c", "pnpm prisma migrate deploy && pnpm db:seed"]` to `packages/database/Dockerfile` in Section 7 Step 4d. | **FIXED** |
| **8** | **[C5] Missing N/A Note for List Endpoints** | Added an explicit alert in Section 5.5 stating list queries and pagination are N/A for Phase 0 (introduced in Phase 1). | **FIXED** |
| **9** | **[C6] Parameter Annotations in `ST_MakePoint`** | Added parameter comments `$6, $8 = lon; $7, $9 = lat` and `$1 = lon, $2 = lat` in Section 5.3. | **FIXED** |
| **10** | **[R4] Standardize `Investigation.id` to `@db.Uuid`** | Updated `Investigation.id` to `String @id @default(uuid()) @db.Uuid` in `schema.prisma`. | **FIXED** |
