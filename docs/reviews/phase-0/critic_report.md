# RideMind AI — Phase 0 Foundation: Critic Review (Stage 7)

* **Reviewer Lenses:** `egm-design`, `egm-structural`, `egm-style`
* **Target:** FeatureRange (lines 1 to 602)

## Prioritized Critic Findings

### Finding C1: Missing Response Shapes for `GET /api/v1/investigations/:id` in `FAILED`, `PENDING`, and `PROCESSING` States
* **Lens:** `egm-design`
* **Severity:** 🔴 Blocker
* **Affected Scope:** Section 5.5
* **Checklist Reference:** Section 2 (API contract)
* **Discrepancy Description:** The spec provides a full JSON example for `status: "COMPLETED"`, but does not define what fields are returned when an investigation is still `PENDING`, `PROCESSING`, or has `FAILED`. Specifically, it does not state whether `result` is `null` and how `error` is formatted on failure.
* **Recommendation:** Explicitly document the response payload contracts for `PENDING`, `PROCESSING`, and `FAILED` in Section 5.5.

### Finding C2: Duplicate Specification of `DecisionSupportTrace` Schema
* **Lens:** `egm-structural`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** Section 5.5 & Section 5.6
* **Checklist Reference:** Section 6 (Scope & consistency — "No second source of truth for the same fact. This includes JSON examples: show each payload once and link to it elsewhere.")
* **Discrepancy Description:** The exact 25-line JSON representation of `DecisionSupportTrace` is printed twice verbatim: in Section 5.5 under `GET /api/v1/investigations/:id`, and again in Section 5.6.
* **Recommendation:** Keep the canonical example in Section 5.5 and replace Section 5.6's repeated JSON with the TypeScript interface definition or a cross-reference link.

### Finding C3: Premature `ModelRegistry` Model in Database Schema
* **Lens:** `egm-design`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** Section 5.3
* **Checklist Reference:** Section 6 (Scope & consistency — "No premature structure (columns, indexes, dependencies, services nothing uses yet).")
* **Discrepancy Description:** `ModelRegistry` is defined in `schema.prisma` and created in migration 0_init, yet Phase 0 explicitly scopes out model training and registration. No Phase 0 code queries or updates this table.
* **Recommendation:** Remove `ModelRegistry` from Phase 0 Prisma schema and migration, deferring it to Phase 4 (Fare ML Vertical Slice).

### Finding C4: Database Query Statement Timeout Missing
* **Lens:** `egm-design`
* **Severity:** 🟡 Should-Fix
* **Affected Scope:** Section 5.8 & Section 5.3
* **Checklist Reference:** Section 1 (Failure & recovery — "Timeout on every external call.")
* **Discrepancy Description:** `ML_TIMEOUT_MS` protects the HTTP call to the ML stub, but the PostGIS spatial query has no defined statement timeout. In PostgreSQL, default statement timeout is 0 (unlimited), which can block worker threads during lock contention or table bloat.
* **Recommendation:** Specify a default database query timeout (e.g. `statement_timeout = 3000ms`) in database connection pool configuration.

### Finding C5: Missing Explicit N/A Note for List Endpoints
* **Lens:** `egm-structural`
* **Severity:** 🟢 Nit
* **Affected Scope:** Section 5.5
* **Checklist Reference:** Section 2 (API contract — "Lists: pagination and limits.")
* **Discrepancy Description:** Spec checklist requires defining pagination and limits for lists, or marking N/A with a reason. Phase 0 only retrieves individual investigations by ID (`GET /api/v1/investigations/:id`).
* **Recommendation:** Add a brief sentence in Section 5.5 stating that list endpoints and pagination are N/A for Phase 0.

### Finding C6: Coordinate Parameter Ordering in `ST_MakePoint`
* **Lens:** `egm-style`
* **Severity:** 🟢 Nit
* **Affected Scope:** Section 5.3
* **Checklist Reference:** Section 3 (Data & storage — "Spatial functions: state the type, SRID, and units... and show the actual query.")
* **Discrepancy Description:** In PostGIS, `ST_MakePoint(x, y)` requires `(longitude, latitude)`. The SQL snippets use `$1, $2` without explicit commentary stating which parameter is longitude.
* **Recommendation:** Add an explicit comment or parameter annotation (`$1: longitude, $2: latitude`) to eliminate implementation risk.
