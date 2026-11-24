# RideMind AI — Phase 0 Foundation: Implementation Readiness Report (Stage 9)

* **Reviewer Lenses:** `egm-implementation-readiness`, `egm-codebase-details`, `egm-style`
* **Target:** DetailedRange (lines 603 to 755)

## Prioritized Implementation Readiness Findings

### Finding R1: Data Gate Source Download Command Missing
* **Lens:** `egm-implementation-readiness`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** Section 7 Step 0
* **Checklist Reference:** Section 3 (Data & storage — "Seed data is reproducible: name the script that builds the sample... Put a gate step first that downloads and verifies large source data before anything builds on it.")
* **Discrepancy Description:** Step 0 states that `scripts/extract-seed.py` streams raw 2015 TLC CSV from `data/raw/yellow_tripdata_2015-01.csv`, but provides no download command or source URL to fetch it.
* **Recommendation:** Include the exact curl/download command in Step 0, or document that the extracted sample `data/seeds/tlc_manhattan_sample_25k.csv` is pre-committed in the repository so new checkouts can immediately run Step 2 (`pnpm db:seed`) without external downloads.

### Finding R2: Missing Root `pnpm db:migrate` Script for Host DX
* **Lens:** `egm-implementation-readiness`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** Section 7 Step 1
* **Checklist Reference:** Section 7 (Ops & testing — "A fresh clone works... both host-run and container-run configs are defined.")
* **Discrepancy Description:** Root `package.json` scripts define `pnpm db:seed`, `pnpm dev`, etc., but omit `pnpm db:migrate`. While demo container mode runs migrations via `migrate-seed`, a host-run developer cannot execute migrations from root.
* **Recommendation:** Add `"db:migrate": "pnpm --filter @ridemind/database prisma migrate deploy"` to root `package.json` in Step 1.

### Finding R3: Explicit Entrypoint / CMD for `migrate-seed` Container
* **Lens:** `egm-implementation-readiness`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** Section 5.9 & Section 7 Step 4d
* **Checklist Reference:** Section 7 (Ops & testing — "Dockerfiles for every service the command starts... automatic way to run migrations and seed data.")
* **Discrepancy Description:** `docker-compose.yml` does not specify a `command:` for `migrate-seed`. Step 4d states that the Dockerfile packages migrations and seed runner, but does not explicitly document the container `CMD`.
* **Recommendation:** Document that `packages/database/Dockerfile` sets `CMD ["sh", "-c", "pnpm prisma migrate deploy && pnpm db:seed"]` (or specify `command:` in `docker-compose.yml`).

### Finding R4: UUID Column Type Inconsistency in Prisma Schema
* **Lens:** `egm-codebase-details`
* **Severity:** 🟢 Nit
* **Affected Scope:** Section 5.3
* **Checklist Reference:** Section 3 (Data & storage — "Every table: keys, indexes, constraints.")
* **Discrepancy Description:** In `schema.prisma`, `Trip.id` is typed as `@db.Uuid`, but `Investigation.id` is `String @id @default(uuid())` without `@db.Uuid` (which generates PostgreSQL `TEXT`).
* **Recommendation:** Change `Investigation.id` to `String @id @default(uuid()) @db.Uuid` for schema consistency and storage efficiency.
