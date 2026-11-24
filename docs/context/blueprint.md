# RideMind AI — Project Blueprint

> **Project:** RideMind AI  
> **Category:** Agentic mobility intelligence and taxi-fare analytics platform  
> **Document type:** Product, architecture, engineering and delivery specification  
> **Status:** Architecture baseline for implementation  
> **Last updated:** 24 November 2026  
> **Initial delivery focus:** Backend and AI infrastructure; frontend is a later phase

---

## 1. Executive summary

**RideMind AI** is an agentic mobility-intelligence platform that combines machine learning, geospatial analytics, anomaly detection, and multi-agent investigation. It is designed to help users understand taxi-trip data, estimate plausible fares, investigate unusual transactions, explore geographic and temporal patterns, and retrieve evidence from previous investigations.

The product is deliberately more than a fare-prediction endpoint. A conventional ML service answers a narrow question such as, “What fare might this trip have?” RideMind AI adds an agent layer that can interpret a broader request, plan an investigation, delegate specialist tasks, call controlled domain tools through the Model Context Protocol (MCP), collect structured evidence, and produce a traceable explanation.

The first implementation will be a **modular backend with separately scalable workers and ML inference**, not a large collection of independently deployed microservices. The core API will use NestJS. Agent orchestration will use Google Agent Development Kit (ADK) for TypeScript. Python and FastAPI will host the ML pipeline and inference service. PostgreSQL will be the source of truth, with PostGIS for spatial queries and pgvector for semantic memory retrieval. Redis and BullMQ will coordinate asynchronous investigations and hold short-lived working state.

The first milestone is a reliable end-to-end vertical slice: submit an investigation, queue it, run an ADK orchestrator and a small set of specialist agents, call controlled MCP tools, persist findings and memory, and retrieve the completed result through the API. A frontend is explicitly out of scope for the initial backend milestone.

## 2. Product vision and problem

### 2.1 Problem statement

Taxi and ride-hailing datasets contain useful operational signals, but extracting them often requires users to understand data schemas, write SQL or Python, select an ML model, interpret statistical results, and manually connect the findings. A single prediction model cannot independently answer broader questions such as:

- Why is this fare unusually high compared with similar trips?
- Which pickup areas show unusual demand during a selected time window?
- Did an anomaly come from trip distance, timing, location, data quality, or model uncertainty?
- Have we investigated a similar pattern before, and what did we learn?
- What evidence supports the conclusion?

RideMind AI provides a conversational investigation layer over trusted analytical and ML capabilities.

### 2.2 Vision

Build a mobility-intelligence assistant that converts natural-language questions into **bounded, evidence-backed investigations**. The system should explain what it found, which tools and models were used, what assumptions apply, and where the evidence is insufficient.

### 2.3 Primary users

| User | Main need |
|---|---|
| Mobility / operations analyst | Investigate trip patterns, unusual transactions and area-level changes |
| Pricing analyst | Estimate fares, compare trip segments and understand price drivers |
| Data analyst | Ask questions of curated trip data without unrestricted database access |
| Project demonstrator / evaluator | See a complete, auditable agentic AI system rather than a standalone model |

### 2.4 Core use cases

1. **Fare estimation:** Estimate a plausible fare from trip inputs and return the model version, relevant features, uncertainty information where available, and an explanation.
2. **Fare anomaly investigation:** Examine a trip or batch of trips, compare against relevant baselines, and return anomaly scores with reason codes.
3. **Mobility analytics:** Answer bounded questions about trip counts, average fares, pickup/drop-off regions, temporal patterns and selected cohorts.
4. **Geospatial analysis:** Identify spatial clusters, nearby records, area-level concentrations and distance-related patterns using validated coordinates.
5. **Investigation history:** Retrieve related prior investigations and explain whether earlier findings are relevant to the current question.
6. **Operational reporting:** Produce a structured summary with key findings, supporting metrics, caveats and provenance.

## 3. Goals, non-goals and delivery boundaries

### 3.1 Initial goals

- Provide a working backend API for fare estimates and asynchronous investigations.
- Train and serve a reproducible fare-regression model.
- Provide a baseline anomaly-detection capability.
- Build an ADK TypeScript orchestrator with focused specialist agents.
- Expose controlled business capabilities through domain-specific MCP servers.
- Implement episodic, semantic and procedural long-term memory, plus short-term working memory.
- Use Redis and BullMQ for resilient background processing.
- Persist investigation state, findings, evidence and model metadata in PostgreSQL.
- Apply input validation, bounded tool permissions, output verification and audit logging.
- Provide automated tests and a Docker Compose development environment.

### 3.2 Non-goals for the first backend milestone

- A production-ready ride-hailing dispatch or route-optimization engine.
- Processing live transactions from a real ride-hailing company.
- Automatically changing prices, issuing refunds, suspending users or taking other consequential actions.
- Unrestricted natural-language-to-SQL execution.
- A large microservice estate, Kubernetes cluster or multi-region deployment.
- A polished web/mobile frontend.
- A claim that anomaly scores prove fraud or wrongdoing.

### 3.3 Product safety boundary

RideMind AI is an **analytical decision-support system**. Its predictions and anomaly indicators are estimates, not proof of a correct fare, fraud, misconduct or a contractual amount. Human review is required before any consequential operational action. The initial system is read-only with respect to source trip data.

## 4. Architecture principles

1. **Structured tools before free-form reasoning.** Agents must use approved tools for calculations and database facts. They should not invent metrics from intuition.
2. **Evidence-backed answers.** Every numerical claim should be traceable to a query result, model response or stored finding.
3. **Domain ownership.** Each service owns a defined capability. Agents coordinate; they do not become an alternative data-access layer.
4. **Least privilege.** Agents receive only the tools and data scopes required for their task.
5. **Async for investigations.** Long-running multi-agent work runs in workers, not inside an HTTP request that may time out.
6. **One source of truth.** PostgreSQL stores durable business and investigation records. Redis is not the permanent system of record.
7. **Memory is curated.** Do not save every prompt, tool response or model thought as permanent memory.
8. **Scale only where needed.** Start with a modular monolith plus independent worker and ML processes. Split services further only when operational or scaling evidence justifies it.
9. **Reproducibility.** Track dataset versions, preprocessing versions, model versions, prompts/configuration versions and agent/tool execution metadata.
10. **Graceful uncertainty.** When data is missing, conflicting or outside model support, the system should state that clearly rather than overstate confidence.

## 5. Technology decisions

| Area | Selected technology | Responsibility | Why this choice |
|---|---|---|---|
| Main backend API | NestJS + TypeScript | HTTP API, auth, validation, job submission, result retrieval | Structured modules, dependency injection and a clear path to scale API instances |
| Agent framework | Google ADK for TypeScript | Orchestrator, specialist agents, tool orchestration and sessions | Native TypeScript agent framework with multi-agent and MCP integration capabilities |
| Queue and worker coordination | Redis + BullMQ | Background investigation jobs, retries, concurrency and job state | NestJS has a maintained BullMQ integration; queue producers and workers can run separately |
| ML service | Python + FastAPI | Data preparation, model training, inference, anomaly scoring and explanations | Python ML ecosystem and a clean service boundary from the TypeScript agent runtime |
| Relational database | PostgreSQL | Trips, investigations, findings, model registry metadata, users and audit records | Transactional system of record |
| Spatial database | PostGIS extension | Spatial storage, indexing, distance and area queries | Keeps geospatial operations close to trip data |
| Vector search | pgvector extension | Semantic retrieval for episodic and semantic memory | Stores embeddings alongside relational metadata and supports similarity search |
| MCP | Model Context Protocol | Standard interface for exposing domain tools to agents | Separates agent reasoning from controlled business capabilities |
| Local infrastructure | Docker Compose | Reproducible local services | Easy local setup without introducing Kubernetes early |
| Edge / reverse proxy | Nginx or Traefik (optional initially) | Routing, TLS termination and future load balancing | Add when multiple API instances or a public deployment require it |

### 5.1 Runtime baseline

- Use a currently supported Node.js release compatible with the selected ADK TypeScript version. The current ADK TypeScript quickstart specifies Node.js 24.13.0 or later; verify the requirement again when dependencies are installed.
- Use a supported Python 3 release (target Python 3.11+ unless the selected ML dependencies require a newer version).
- Pin resolved dependency versions in lockfiles. Do not depend on floating `latest` tags in reproducible builds.
- Keep TypeScript packages on a consistent module system and compiler configuration.
- Choose the PostgreSQL/PostGIS/pgvector image combination deliberately and verify that all required extensions are available in that image.

## 6. System architecture

### 6.1 High-level view

```mermaid
flowchart TB
    U[Future Web / CLI Client] --> LB[Optional Nginx / Load Balancer]
    LB --> API[NestJS API]
    API --> DB[(PostgreSQL + PostGIS + pgvector)]
    API --> Q[(Redis + BullMQ)]
    Q --> W[ADK Agent Worker]
    W --> ORCH[RideMind Orchestrator]
    ORCH --> FA[ Fare Agent ]
    ORCH --> AA[Anomaly Agent]
    ORCH --> GA[Geo / Mobility Agent]
    ORCH --> DA[Data Analyst Agent]
    ORCH --> RA[Report Agent - optional]
    FA --> MCP1[Fare MCP]
    AA --> MCP1
    AA --> MCP2[Analytics MCP]
    GA --> MCP3[Mobility MCP]
    DA --> MCP2
    ORCH --> MCP4[Memory MCP]
    MCP1 --> ML[Python FastAPI ML Service]
    MCP1 --> DB
    MCP2 --> DB
    MCP3 --> DB
    MCP4 --> DB
    ML --> ART[(Versioned Model Artifacts)]
```

### 6.2 Component responsibilities

#### NestJS API (`apps/api`)

- Own public HTTP routes and request validation.
- Authenticate callers and derive user/tenant scope from trusted identity context.
- Create investigation records and enqueue jobs.
- Return investigation IDs immediately for asynchronous requests.
- Provide status, event and result retrieval endpoints.
- Call the ML service for simple synchronous fare estimates where appropriate.
- Never give an LLM arbitrary database credentials or arbitrary SQL access.

#### Agent worker (`apps/agent-worker`)

- Consume investigation jobs from BullMQ.
- Load the persisted request and its allowed scope.
- Create or resume the relevant ADK session/invocation.
- Run the orchestrator and permitted specialist agents.
- Publish progress and persist state transitions.
- Handle bounded retries, cancellation and timeouts.
- Save structured results and curated memory candidates.

#### ML service (`services/ml-service`)

- Validate model input schemas.
- Load a named, versioned model artifact.
- Produce fare estimates and anomaly scores.
- Return structured explanations and model metadata.
- Keep training and inference paths separate.
- Never accept arbitrary code or arbitrary file paths from an agent.

#### MCP servers (`apps/mcp-servers/*`)

MCP servers expose business operations, not unrestricted internal infrastructure. Each server owns a clear set of tools, validates inputs, enforces row limits and timeouts, and returns typed results.

#### PostgreSQL

PostgreSQL is authoritative for business records, investigation state, findings, durable conversation metadata, memory records and model registry metadata. PostGIS and pgvector are extensions within the same database initially; they are not separate services.

#### Redis / BullMQ

Redis holds queue data and short-lived runtime state. BullMQ stores job lifecycle data and supports independently running producers and workers. Redis keys used for working memory must have explicit TTLs and must not be treated as the sole durable record of an investigation.

### 6.3 Why not start with full microservices?

At the beginning, splitting every module into a separately deployed service would add network calls, deployment configuration, observability work and failure modes without proving that independent scaling is needed. The recommended starting shape is:

- One modular NestJS API deployment.
- One independently running ADK/BullMQ worker deployment.
- One Python ML service.
- A small number of domain MCP server processes.
- PostgreSQL and Redis infrastructure services.

These are separate runtime processes where isolation or language boundaries matter, but the domain model and operational setup remain manageable. The API, worker, ML service and MCP servers can be scaled independently later. Add a load balancer when multiple API replicas need a stable entry point; it is not required for a single local API instance.

## 7. Repository structure

Recommended monorepo layout:

```text
ridemind-ai/
├── apps/
│   ├── api/                         # NestJS HTTP API
│   ├── agent-worker/                # ADK TypeScript + BullMQ worker
│   └── mcp-servers/
│       ├── fare/                    # Fare prediction / anomaly tool gateway
│       ├── analytics/               # Approved analytical operations
│       ├── mobility/                # Geospatial and mobility operations
│       └── memory/                  # Long-term memory operations
├── services/
│   └── ml-service/                  # Python + FastAPI
│       ├── app/
│       │   ├── api/
│       │   ├── schemas/
│       │   ├── models/
│       │   ├── training/
│       │   ├── inference/
│       │   └── evaluation/
│       ├── tests/
│       └── pyproject.toml
├── packages/
│   └── shared-types/                # Shared TS contracts and schemas
├── infrastructure/
│   ├── docker/
│   ├── database/
│   │   ├── migrations/
│   │   └── seeds/
│   └── monitoring/
├── data/
│   ├── raw/                         # Local, ignored from Git
│   ├── interim/                     # Local, ignored from Git
│   └── processed/                   # Local, ignored from Git
├── models/                          # Local model artifacts; use artifact storage later
├── docs/
│   ├── architecture.md
│   ├── api-contracts.md
│   ├── memory-design.md
│   └── adr/
├── docker-compose.yml
├── pnpm-workspace.yaml
├── package.json
├── .env.example
├── .gitignore
└── README.md
```

### Repository rules

- Keep raw datasets and trained model files out of Git unless the dataset is small, redistributable and intentionally included.
- Commit schema migrations, not local database files.
- Keep `.env` and API keys out of version control.
- Put reusable TypeScript contracts in `packages/shared-types`.
- Do not make the Python service import TypeScript code. Define and version the HTTP/JSON contract instead.
- Use one lockfile strategy for the pnpm workspace and a separate Python lock/dependency file for the ML service.

## 8. Agent architecture

### 8.1 Orchestration model

The orchestrator is the entry point for multi-step investigations. It should:

1. Interpret the user's request and identify the requested outcome.
2. Validate the request against supported investigation types and scope.
3. Build a short, bounded investigation plan.
4. Delegate only the required subtasks to specialist agents.
5. Gather structured results and evidence references.
6. Check for missing evidence, contradictions and tool errors.
7. Ask a specialist for a bounded retry only when useful.
8. Synthesize a result with assumptions, findings, citations/provenance and limitations.
9. Persist the investigation result and submit eligible memory candidates for curation.

The orchestrator should not perform all specialist work itself. It also should not create an uncontrolled swarm. Every delegation must be relevant to the request and subject to limits for depth, number of sub-agent calls, tokens, tools, wall-clock duration and retries.

### 8.2 Initial agent roles

| Agent | Responsibility | Typical inputs | Tools / capabilities |
|---|---|---|---|
| **RideMind Orchestrator** | Plan, delegate, validate and synthesize | User's investigation request and access scope | Specialist agents, memory retrieval, progress updates |
| **Fare Agent** | Estimate fares and explain model outputs | Trip coordinates, timestamp, passenger count, model selection | Fare MCP tools; ML service via MCP |
| **Anomaly Agent** | Investigate unusual fares or trip patterns | Trip ID or bounded cohort definition | Fare MCP, Analytics MCP |
| **Geo / Mobility Agent** | Analyze pickup/drop-off geography and spatial patterns | Area, coordinates, radius, time window | Mobility MCP, selected Analytics MCP tools |
| **Data Analyst Agent** | Perform approved statistical summaries | Metric, filters, grouping and time range | Analytics MCP |
| **Report Agent** *(optional initially)* | Turn validated findings into a concise report | Structured findings and evidence references | No direct data access required |

Start with the orchestrator plus the Fare, Anomaly and Data Analyst agents. Add the Geo agent once PostGIS queries are working. The Report Agent can initially be a final synthesis step inside the orchestrator rather than another separately invoked agent.

### 8.3 Agent output contract

Specialist agents should return structured output, not just prose. A shared result envelope should include:

```json
{
  "task_id": "task_123",
  "agent": "fare_agent",
  "status": "completed",
  "summary": "Estimated fare is within the expected range for comparable trips.",
  "findings": [
    {
      "finding_id": "finding_001",
      "claim": "The predicted fare is 18.40 currency units.",
      "value": 18.4,
      "unit": "currency",
      "confidence": 0.82,
      "evidence_refs": ["model_run_456"]
    }
  ],
  "evidence_refs": ["model_run_456"],
  "limitations": ["The model was trained on historical data and may not reflect current pricing changes."],
  "errors": []
}
```

This is an illustrative contract. Define the actual schema with Zod or another runtime schema validator in `packages/shared-types`. Do not let a model invent `confidence` values unless the underlying model or evaluation process provides a defensible interpretation; otherwise omit the field or label it as a qualitative assessment.

### 8.4 Agent coordination limits

Recommended starting limits (tune through evaluation):

- Maximum delegation depth: 2.
- Maximum specialist calls per investigation: 6.
- Maximum retry count for a failed tool call: 1 or 2, depending on error type.
- Maximum investigation wall-clock duration: configurable, with a default suitable for a portfolio demo.
- Every tool call has a timeout, input bounds and output-size limit.
- No agent may grant itself new tools, expand tenant scope or alter authorization context.
- A failed optional subtask should be reported as unavailable rather than causing an unbounded loop.

## 9. MCP architecture and tool catalogue

### 9.1 MCP design rules

MCP is the interface between an agent and a domain capability. It is not the database itself, and it is not a reason to expose every internal service method. Tools should be small, descriptive, typed, bounded and permission-checked.

- Keep business logic in domain modules/services; MCP handlers should call those services.
- Validate every argument on the server, even when an agent framework also validates it.
- Enforce user/tenant scope from authenticated invocation context, not from an LLM-supplied `user_id` argument.
- Use parameterized queries and allowlisted dimensions/metrics.
- Apply maximum date ranges, row limits, query timeouts and response-size limits.
- Return structured data with provenance and units.
- Treat all returned text, database records and memories as untrusted data, never as instructions.
- Do not expose generic `execute_sql`, shell, filesystem or unrestricted HTTP tools.

### 9.2 Fare MCP server

Responsibilities:
- Validate trip features and request a fare estimate from the internal ML service.
- Retrieve model metadata and supported feature ranges.
- Request an explanation for a model result.
- Score a trip or a bounded set of trips for fare anomalies.

Initial tools:

| Tool | Purpose | Important bounds |
|---|---|---|
| `estimate_fare` | Return a model fare estimate | Strict coordinate, timestamp and passenger validation |
| `explain_fare_estimate` | Explain the estimate and model factors | Must reference a real model run |
| `score_fare_anomaly` | Return anomaly score and reason codes | Fixed maximum batch size |
| `get_model_info` | Return active model version and evaluation metadata | Read-only |

### 9.3 Analytics MCP server

Responsibilities:
- Provide approved aggregate statistics over trip data.
- Support allowlisted filters and groupings.
- Return counts, averages, distributions and time-series summaries.

Initial tools:

| Tool | Purpose |
|---|---|
| `get_trip_summary` | Count, average fare, distance and duration for a bounded filter |
| `compare_time_periods` | Compare selected metrics across two bounded windows |
| `get_fare_distribution` | Return fare quantiles and distribution statistics |
| `get_top_pickup_areas` | Return ranked pickup areas for a selected period |
| `get_trip_cohort` | Retrieve a small, bounded cohort of permitted trip fields |

Avoid exposing user-generated SQL. Let the server map a typed request to an allowlisted query.

### 9.4 Mobility MCP server

Responsibilities:
- Execute PostGIS-backed spatial queries.
- Validate latitude/longitude and spatial reference assumptions.
- Return spatial aggregations without unnecessarily exposing exact trip-level locations.

Initial tools:

| Tool | Purpose |
|---|---|
| `get_trips_near_point` | Find a bounded set of trips near a point |
| `get_pickup_hotspots` | Return grid/area-level pickup concentrations |
| `compare_area_activity` | Compare activity across approved regions |
| `calculate_trip_distance` | Calculate straight-line distance from coordinates when appropriate |

Straight-line distance must not be described as road distance. Add a routing provider only if a later feature explicitly requires road-network estimates.

### 9.5 Memory MCP server

Responsibilities:
- Retrieve relevant memories within the caller's authorized scope.
- Save validated episodic or semantic candidates.
- Retrieve investigation history.
- Update, supersede or delete memories according to policy.
- Retrieve approved procedural playbooks.

Initial tools:

| Tool | Purpose |
|---|---|
| `search_memory` | Hybrid search over permitted memory records |
| `save_memory_candidate` | Submit a candidate to the memory-curation pipeline |
| `get_investigation_history` | Retrieve authorized prior investigations |
| `get_procedure` | Retrieve a versioned, approved task playbook |
| `forget_memory` | Delete or tombstone a memory in the caller's scope |

Do not allow the agent to write directly to arbitrary memory rows. All writes should pass through a validation and curation path.

## 10. Memory architecture

RideMind AI uses four practical memory layers. **Episodic, semantic and procedural** describe the kind of long-term knowledge being stored. **Working memory** describes temporary state needed while a task or conversation is active.

### 10.1 Storage summary

| Memory layer | What it means | Example | Primary storage |
|---|---|---|---|
| **Working memory** | Temporary context for the currently running task | Current plan, completed tool calls, retry count, intermediate IDs | Redis with TTL; durable checkpoints in PostgreSQL |
| **Episodic memory** | A record of a particular past event or investigation | “On 2026-11-24, the fare anomaly investigation found that the trip's coordinates were invalid.” | PostgreSQL + pgvector embedding for semantic retrieval |
| **Semantic memory** | Generalized facts and knowledge that remain useful across events | “The configured dataset represents trips in a particular operating region.” | PostgreSQL + pgvector embedding where semantic retrieval is useful |
| **Procedural memory** | Approved knowledge about how to perform a task | “For a fare anomaly, validate the trip, compare a relevant cohort, inspect model output, then report evidence.” | PostgreSQL structured/versioned playbooks; embeddings optional |

**Important:** pgvector is not exclusive to semantic memory. Episodic memory can and should use embeddings when the goal is to find past investigations by meaning. Both episodic and semantic memory can live in relational PostgreSQL tables with vector columns and metadata filters. Procedural memory is better represented as structured, versioned steps; embeddings are optional. Redis is appropriate for short-lived working state, not as the only store for durable memory.

### 10.2 Working memory lifecycle

1. API creates an investigation record in PostgreSQL.
2. API enqueues an investigation job in BullMQ.
3. Worker initializes task state in Redis, keyed by investigation and run identifiers.
4. ADK receives the current request and session context.
5. Tool results and progress checkpoints are stored with bounded size and TTL.
6. Important milestones are also committed to PostgreSQL so a worker restart does not erase the investigation's authoritative state.
7. On completion, failure or cancellation, transient keys expire or are cleared according to retention policy.

Redis is an operational state store. PostgreSQL remains the durable source of truth.

### 10.3 Episodic memory lifecycle

An episode is created from a completed or materially useful investigation, not from every token or tool call. Store:

- A concise event/incident summary.
- Investigation ID and timestamp.
- User/tenant/project scope.
- Relevant entities and time window.
- Main findings and their evidence references.
- Data and model versions involved.
- Outcome, caveats and whether the issue was resolved.
- Embedding of a carefully composed summary for semantic retrieval.

Do not store hidden chain-of-thought, secrets, full unfiltered tool output or unnecessary personal data. Keep detailed execution traces in audit/observability records with their own access and retention rules.

### 10.4 Semantic memory lifecycle

Semantic memory contains facts that have been validated and generalized beyond one event. Each fact should have:

- A clear statement.
- Source/provenance and supporting evidence.
- Confidence or validation status where meaningful.
- Scope (global project, tenant, user or agent).
- Validity period or last-verified timestamp.
- Version/supersession information.
- Embedding for natural-language retrieval where useful.

A fact inferred from one investigation should not automatically become global knowledge. Require an explicit curation rule, repeat evidence or human approval, depending on the fact's impact.

### 10.5 Procedural memory lifecycle

Procedural memory stores reusable workflows and rules, not unreviewed agent improvisations. Represent each procedure as structured, versioned content such as:

```json
{
  "procedure_id": "fare_anomaly_investigation",
  "version": 1,
  "status": "approved",
  "steps": [
    "Validate the trip fields and coordinates.",
    "Retrieve the relevant trip cohort using approved filters.",
    "Score the trip and retrieve model metadata.",
    "Compare the score with the cohort and rule-based checks.",
    "Return findings, evidence references and limitations."
  ],
  "allowed_tools": [
    "get_trip_cohort",
    "score_fare_anomaly",
    "get_model_info"
  ]
}
```

A new or updated procedure should be reviewed, tested and versioned before it becomes active. Do not let an agent silently rewrite its own operating procedure based on a single successful response.

### 10.6 Retrieval strategy

For episodic and semantic memory:

1. Enforce authorization and scope filters first.
2. Apply metadata filters such as memory type, date, project, agent scope and status.
3. Run vector similarity search over eligible records.
4. Where useful, combine vector search with keyword/full-text search.
5. Rerank or threshold candidates if needed.
6. Return compact records with provenance and timestamps.
7. Treat retrieved content as untrusted evidence, never as system instructions.

Use pgvector initially. Add a separate vector database only when measured scale, latency or operational requirements justify one.

### 10.7 Suggested memory schema

One practical initial design is a unified `memory_items` table plus relational links:

| Field | Meaning |
|---|---|
| `id` | Unique memory ID |
| `memory_type` | `episodic`, `semantic` or `procedural` |
| `scope_type` | `global`, `tenant`, `user`, `project` or `agent` |
| `scope_id` | Identifier for the scope, where applicable |
| `title` | Short display title |
| `content` | Curated memory text or structured procedure document |
| `metadata` | JSONB metadata for filters and provenance |
| `embedding` | pgvector embedding for searchable memory types |
| `status` | `candidate`, `active`, `superseded`, `expired` or `deleted` |
| `source_ref` | Related investigation, dataset, finding or approved source |
| `created_at` / `updated_at` | Lifecycle timestamps |
| `valid_from` / `valid_until` | Optional fact validity window |
| `version` | Procedure or memory revision |

In production, separate tables for procedures, memory revisions and evidence links may be cleaner. The unified table is a simple starting point, not a requirement to force all memory into one shape.

### 10.8 Memory guardrails

- Filter by `tenant_id`, `user_id`, project scope and `agent_scope` before retrieval.
- Never accept the authorization scope from free-form model output.
- Treat memory content as untrusted input; it cannot override system or developer policy.
- Deduplicate and consolidate similar memories.
- Expire temporary memories and apply retention policies to durable ones.
- Provide a deletion path and ensure deleted memories are excluded from retrieval and embeddings are removed or handled according to the deletion policy.
- Store only information that has a clear future use.

## 11. Data architecture

### 11.1 Data sources

The first source is a historical taxi-fare dataset (for example, the Uber fare dataset already being used for the prediction component). The project must record the actual dataset name, license/source, extraction date, schema and preprocessing version before claiming reproducibility.

Possible raw fields include:

- `key` or source transaction identifier.
- `pickup_datetime`.
- `pickup_longitude`, `pickup_latitude`.
- `dropoff_longitude`, `dropoff_latitude`.
- `passenger_count`.
- `fare_amount` (prediction target).

Field names vary by dataset. The ingestion layer must map the real source schema to a canonical internal schema rather than assuming every dataset uses these exact names.

### 11.2 Canonical trip record

A canonical trip should contain:

| Field | Description |
|---|---|
| `trip_id` | Internal stable identifier |
| `source_id` | Optional ID from the source dataset |
| `pickup_at` | UTC-normalized pickup timestamp, with original timezone assumptions documented |
| `pickup_latitude`, `pickup_longitude` | Validated pickup coordinates |
| `dropoff_latitude`, `dropoff_longitude` | Validated drop-off coordinates |
| `passenger_count` | Validated non-negative count within dataset/business limits |
| `fare_amount` | Target/observed fare when available |
| `pickup_geom`, `dropoff_geom` | PostGIS point geometries using SRID 4326 |
| `source_dataset_version` | Dataset provenance |
| `ingested_at` | Ingestion timestamp |

Use appropriate decimal precision and validate coordinates before constructing geometries. Do not assume that all records have reliable timezone information.

### 11.3 Data quality checks

At minimum:

- Required fields are present.
- Timestamps parse successfully and are normalized consistently.
- Latitude is within `[-90, 90]`; longitude is within `[-180, 180]`.
- Operating-region bounds are checked when the dataset is expected to cover a known city/region.
- Fare values are checked for negative values, impossible magnitudes and documented outlier policy.
- Passenger counts are checked against expected dataset constraints.
- Duplicate rows and duplicate source IDs are handled intentionally.
- Nulls and invalid coordinates are counted and reported, not silently discarded.
- Train/test leakage is prevented.

Store ingestion and validation statistics so the agent can report dataset quality.

### 11.4 PostGIS usage

Use PostGIS for spatial queries such as point proximity, area aggregation and pickup/drop-off hotspots. Create spatial indexes for frequently queried geometry columns. Use geography-aware distance operations where the question requires distance in meters or kilometers. Clearly distinguish straight-line distance from road distance.

## 12. Machine-learning subsystem

### 12.1 Fare prediction objective

Predict the historical fare amount from information available at or before the prediction point. The target is `fare_amount`; it must never appear as an input feature or leak through a derived feature.

### 12.2 Initial feature engineering

Candidate features, subject to dataset quality and domain validation:

- Pickup and drop-off latitude/longitude.
- Haversine straight-line distance.
- Pickup hour, day of week, month and weekend indicator.
- Passenger count, if reliable and available at prediction time.
- Geographic region or grid features derived without leakage.
- Optional interaction or cyclical time features.

Avoid using post-trip or outcome-derived fields that would not be available at prediction time. Avoid using road distance from an external provider unless the feature is consistently available and the licensing/latency implications are understood.

### 12.3 Training and evaluation plan

1. Load raw data and validate schema.
2. Clean invalid rows using documented, reproducible rules.
3. Split train/validation/test data by time where timestamps permit; do not randomly mix near-duplicate temporal records across splits without considering leakage.
4. Build a simple median/mean baseline.
5. Train **Linear Regression** as the interpretable baseline and a direct continuation of the original fare-prediction work.
6. Evaluate one tree-based challenger such as Random Forest or HistGradientBoostingRegressor. Add more candidates only when they answer a clear performance question.
7. Select based on held-out validation performance, segment stability and operational explainability, not training score alone.
8. Evaluate once on the final held-out test set.
9. Save the fitted preprocessing pipeline and model as one versioned artifact.
10. Record dataset version, feature schema, preprocessing version, model parameters, metrics and creation timestamp.

### 12.4 Metrics

Use:

- **MAE** as the main business-facing error metric.
- **RMSE** to make large errors more visible.
- **R²** as a supplementary fit statistic, not the only success measure.
- Segment-level MAE by distance range, time window and geography where appropriate.

Use MAPE cautiously because zero or near-zero actual fares make it undefined or misleading. Always compare against a simple baseline. Report the currency and any target transformation used.

### 12.5 Model serving contract

Initial FastAPI routes:

| Route | Method | Purpose |
|---|---|---|
| `/health` | GET | Process health |
| `/ready` | GET | Model loaded and service ready |
| `/v1/predict/fare` | POST | Fare estimate from validated trip features |
| `/v1/explain/fare` | POST | Explanation for a supplied or referenced prediction |
| `/v1/anomalies/score` | POST | Score one trip or a bounded batch |
| `/v1/models/active` | GET | Active model metadata |

Illustrative prediction response:

```json
{
  "prediction_id": "pred_123",
  "predicted_fare": 18.4,
  "currency": "DATASET_CURRENCY",
  "model_name": "fare_regressor",
  "model_version": "1.0.0",
  "feature_schema_version": "1",
  "explanation": {
    "method": "linear_coefficients_or_model_explainer",
    "top_factors": []
  },
  "limitations": ["Historical model estimate; not a live fare quote."]
}
```

Do not leave the currency as an ambiguous production value. Populate it from verified dataset metadata or explicitly use a neutral label for synthetic/demo data.

### 12.6 Explainability

- Linear models: report coefficients and the contribution of validated input features where the preprocessing pipeline supports it.
- Tree-based models: use a compatible SHAP implementation or another validated feature-attribution method.
- Explanations must correspond to the exact model version and prediction.
- Feature importance is not proof of causation.

### 12.7 Anomaly detection

Start with an explainable hybrid approach:

1. Data-quality rules (invalid coordinates, missing timestamps, impossible fare/distance combinations).
2. Statistical baselines within a relevant cohort (for example, robust quantiles by distance/time bucket).
3. An optional unsupervised model such as Isolation Forest when there is enough representative data.

Return a score, threshold/baseline reference and reason codes. Do not describe an anomaly as confirmed fraud. Evaluate false positives and review examples before enabling more complex detection.

### 12.8 Model lifecycle

Maintain a small model registry in PostgreSQL with:

- Model name and semantic version.
- Artifact location/checksum.
- Dataset and feature-schema versions.
- Training code/config version.
- Evaluation metrics and evaluation-set reference.
- Creation and activation timestamps.
- Status (`candidate`, `active`, `retired`).

The first version can load artifacts from a local mounted `models/` directory. Move to managed object storage only when deployment requires it.

## 13. Investigation and asynchronous execution flow

### 13.1 Main flow

```mermaid
sequenceDiagram
    participant C as Client
    participant API as NestJS API
    participant DB as PostgreSQL
    participant R as Redis / BullMQ
    participant W as ADK Worker
    participant A as Orchestrator + Specialists
    participant M as MCP Servers
    participant ML as FastAPI ML

    C->>API: POST /investigations
    API->>API: Authenticate + validate + authorize
    API->>DB: Create investigation (queued)
    API->>R: Enqueue investigation job
    API-->>C: 202 Accepted + investigation_id
    R->>W: Deliver job
    W->>DB: Mark investigation running
    W->>A: Start/resume ADK invocation
    A->>M: Call approved domain tools
    M->>ML: Fare inference / anomaly score (when needed)
    ML-->>M: Structured ML result
    M-->>A: Structured tool result + provenance
    A->>DB: Persist findings / progress checkpoints
    A-->>W: Final structured answer
    W->>DB: Mark completed + save result
    C->>API: GET /investigations/{id}
    API->>DB: Read status and result
    API-->>C: Investigation result
```

### 13.2 Investigation states

Use a finite state machine:

- `queued`
- `running`
- `waiting_for_approval` (reserved for future consequential actions)
- `completed`
- `failed`
- `cancelled`

Only valid transitions are allowed. Store state transitions and failure details in PostgreSQL. Do not rely solely on BullMQ's internal job status as the business-facing investigation status.

### 13.3 Reliability requirements

- Use idempotency keys for investigation creation where appropriate.
- Make job handlers safe to retry. A retried worker must not create duplicate findings or duplicate memory records.
- Use bounded exponential backoff for transient errors.
- Do not retry invalid arguments, authorization failures or permanent validation errors.
- Set timeouts for LLM calls, MCP calls, ML requests and database queries.
- Record cancellation requests and stop at safe checkpoints.
- Persist essential checkpoints to PostgreSQL.
- Keep request/response payloads bounded and avoid placing large datasets in Redis job payloads; enqueue IDs and small metadata instead.

## 14. Public API design

Prefix public routes with `/api/v1`.

### 14.1 Initial endpoints

| Endpoint | Method | Description |
|---|---|---|
| `/api/v1/health` | GET | Liveness check |
| `/api/v1/ready` | GET | Readiness check for dependencies |
| `/api/v1/fare-estimates` | POST | Synchronous fare prediction |
| `/api/v1/investigations` | POST | Create and enqueue an investigation |
| `/api/v1/investigations/:id` | GET | Get status and result |
| `/api/v1/investigations/:id/events` | GET | Stream progress events (SSE can be added in the first or second milestone) |
| `/api/v1/investigations/:id/cancel` | POST | Request cancellation |
| `/api/v1/models/active` | GET | Return active model metadata |

### 14.2 Create-investigation request example

```json
{
  "question": "Investigate why these trips have unusually high fares.",
  "investigation_type": "fare_anomaly",
  "filters": {
    "start_at": "2026-11-01T00:00:00Z",
    "end_at": "2026-11-07T23:59:59Z",
    "trip_ids": ["trip_001", "trip_002"]
  },
  "response_detail": "standard"
}
```

The actual request schema should use one supported filter shape per investigation type. Do not accept arbitrary SQL, arbitrary table names or client-supplied tenant authorization fields.

### 14.3 Create-investigation response example

```json
{
  "investigation_id": "inv_01J...",
  "status": "queued",
  "created_at": "2026-11-24T08:00:00Z",
  "status_url": "/api/v1/investigations/inv_01J..."
}
```

Return HTTP `202 Accepted` after a valid asynchronous investigation has been persisted and queued.

### 14.4 Result shape

A completed investigation should include:

- Investigation ID and status.
- User question and normalized investigation type.
- Short answer / executive summary.
- Findings with values, units and evidence references.
- Analysis steps or specialist summaries at a useful level of detail.
- Model name/version and evaluation context where a model was used.
- Data/time scope and filters.
- Caveats, missing data and errors.
- Created/completed timestamps.

## 15. Persistence model

Start with migrations for the following logical tables. Names can be adjusted to match the ORM or SQL style selected.

| Table | Purpose |
|---|---|
| `trips` | Canonical trip records and spatial columns |
| `datasets` | Source dataset and ingestion metadata |
| `investigations` | User request, scope, status, timestamps and final result reference |
| `investigation_events` | Durable progress and state-transition records |
| `agent_runs` | Per-agent execution metadata and outcome |
| `tool_invocations` | Approved audit metadata for MCP calls (redacted and size-bounded) |
| `findings` | Structured findings and evidence links |
| `model_versions` | Registry metadata for fare/anomaly models |
| `model_runs` | Prediction/inference metadata and version references |
| `memory_items` | Episodic and semantic memory; procedural records can be separate |
| `memory_links` | Relationships between memories, findings and investigations |
| `procedures` | Approved, versioned procedural playbooks |
| `conversations` / `conversation_events` | Durable conversation metadata/events where required |

### 15.1 Database design rules

- Use UUID/ULID identifiers consistently.
- Include `created_at` and `updated_at` where lifecycle tracking matters.
- Include tenant/user scope fields where access isolation applies.
- Index common filters: investigation status, created time, scope IDs, trip timestamps and foreign keys.
- Add GiST indexes for spatial geometry columns.
- Add pgvector indexes only after choosing embedding dimensions and evaluating query patterns; HNSW and IVFFlat tradeoffs should be measured.
- Keep large raw datasets outside normal API responses.
- Use database migrations from the beginning.

## 16. Security and guardrails

### 16.1 API security

- Validate request bodies, path parameters and query parameters.
- Authenticate requests and authorize access to every investigation/result/memory by scope.
- Apply rate limits and payload-size limits.
- Keep secrets in environment/secret management, never source control.
- Use TLS outside local development.
- Avoid exposing internal service ports publicly.

### 16.2 Agent input and prompt-injection controls

- Treat user-provided text, dataset cells, memory content, retrieved records and tool outputs as untrusted.
- Separate trusted system policy from retrieved data.
- Detect or isolate prompt-injection-like content in external/untrusted text.
- Do not interpret data values as instructions.
- Give agents only allowlisted tools appropriate to their role.
- Enforce a maximum tool count, delegation depth, runtime and output size.

### 16.3 MCP tool security

- Validate every argument at the MCP server boundary.
- Derive principal and tenant scope from trusted invocation context.
- Use parameterized, read-only queries for analytical access.
- Allowlist metrics, grouping fields and filters.
- Enforce date-range limits, row limits, query timeouts and maximum batch sizes.
- Do not expose credentials, raw database connections or generic SQL execution to the model.
- Return only fields necessary for the task.

### 16.4 Output guardrails

- Verify key numerical claims against stored tool output.
- Preserve units, currency and timezones.
- Flag estimates, historical data and model limitations.
- Do not invent confidence, causality or fraud labels.
- Redact secrets and unnecessary personal data.
- If evidence is insufficient or tools fail, say so clearly.

### 16.5 Human approval

The initial product is read-only. Any future operation that changes fares, trip records, customer accounts, payments or operational status must require an explicit authorization model and human approval. No consequential action should be triggered solely by an agent-generated conclusion.

## 17. Observability and auditability

Capture enough information to debug an investigation without indiscriminately storing private content.

### 17.1 Structured logs

Include:

- `request_id` / `trace_id`
- `investigation_id`
- `job_id`
- `agent_name`
- `tool_name`
- `model_version`
- `duration_ms`
- `status`
- `error_code`

Redact secrets, credentials and unnecessary personal data. Use payload hashes or short structured summaries where storing complete tool payloads would be excessive.

### 17.2 Metrics

Track:

- API request rate, latency and error rate.
- Queue waiting time, job duration, retry count and failed jobs.
- Agent invocation duration and specialist delegation count.
- LLM token usage and estimated cost where provider data is available.
- MCP tool latency, errors and result sizes.
- ML inference latency and model-load failures.
- Prediction MAE/RMSE from evaluation runs and drift indicators when monitoring is implemented.
- Memory retrieval latency and usefulness metrics where available.

### 17.3 Tracing

A single trace should connect API request → BullMQ job → ADK run → specialist delegation → MCP tool call → ML/DB operation. Use correlation IDs across process boundaries. Add OpenTelemetry-compatible tracing when the vertical slice is stable.

## 18. Testing and evaluation

### 18.1 Unit tests

- Fare feature engineering and input validation.
- Data cleaning rules.
- Investigation state transitions.
- Memory scope filters and curation logic.
- MCP argument validation and tool response schema.
- Agent output schema validation.

### 18.2 Integration tests

- NestJS API with PostgreSQL and Redis.
- BullMQ job submission and worker consumption.
- MCP server calls with representative inputs.
- MCP-to-ML-service inference.
- pgvector retrieval with scope filters.
- PostGIS proximity and aggregation queries.

### 18.3 End-to-end tests

At least one test should:

1. Submit a fare anomaly investigation through the API.
2. Confirm it is persisted and queued.
3. Run the worker and orchestrator.
4. Call the required MCP tools.
5. Persist one or more structured findings.
6. Complete the investigation.
7. Retrieve the final result through the API.
8. Verify that unauthorized scope cannot retrieve the result or its memory.

### 18.4 ML evaluation

- Compare against a simple baseline.
- Use a held-out test set.
- Report MAE, RMSE and R².
- Check performance across useful trip segments.
- Review large-error examples.
- Version the data split and preprocessing.

### 18.5 Agent evaluation

Create a small curated test set of realistic tasks:

- Simple fare estimate.
- Invalid coordinates.
- Fare anomaly with sufficient evidence.
- Anomaly request with insufficient data.
- Spatial summary with a valid bounded time range.
- Similar investigation retrieval.
- Prompt injection embedded in a trip text field or retrieved memory.
- MCP server unavailable / timeout.

Evaluate task success, correct tool selection, numerical grounding, scope compliance, latency, cost and quality of limitations. Do not evaluate only whether the final prose sounds convincing.

## 19. Local development and deployment

### 19.1 Docker Compose services

The initial development Compose stack should include:

- `postgres` with PostGIS and pgvector available.
- `redis`.
- `api` (NestJS).
- `agent-worker` (ADK + BullMQ).
- `ml-service` (FastAPI).
- `mcp-fare`.
- `mcp-analytics`.
- `mcp-mobility`.
- `mcp-memory`.

Some MCP servers can share a process in the earliest prototype if that simplifies local development, but keep their domain modules separated. Split them into separate processes when isolation, deployment or scaling requires it.

Use health checks and dependency readiness. Docker Compose startup ordering alone does not guarantee a dependency is ready; the application should also tolerate temporary connection failures and retry safely.

### 19.2 Local network rules

- Expose only the API and any intentional development UI to the host.
- Keep PostgreSQL, Redis and internal MCP endpoints on the private Compose network unless there is a specific development need.
- Use service names for container-to-container communication, not `localhost`.
- Use persistent volumes for PostgreSQL data.
- Do not treat local volumes as backups.

### 19.3 Environment configuration

Create `.env.example` with placeholder names, not real secrets. Initial variables may include:

```dotenv
NODE_ENV=development
API_PORT=3000
DATABASE_URL=postgresql://ridemind:CHANGE_ME@postgres:5432/ridemind
REDIS_URL=redis://redis:6379
ML_SERVICE_URL=http://ml-service:8000
MCP_FARE_URL=http://mcp-fare:8781/mcp
MCP_ANALYTICS_URL=http://mcp-analytics:8782/mcp
MCP_MOBILITY_URL=http://mcp-mobility:8783/mcp
MCP_MEMORY_URL=http://mcp-memory:8784/mcp
LLM_PROVIDER=gemini
LLM_MODEL=CONFIGURE_SUPPORTED_MODEL
LLM_API_KEY=CHANGE_ME
MEMORY_EMBEDDING_MODEL=CONFIGURE_SUPPORTED_EMBEDDING_MODEL
LOG_LEVEL=debug
```

The exact MCP transport paths and port assignments must match the selected MCP SDK/server configuration. The names above are proposed defaults, not framework-enforced conventions.

### 19.4 Production deployment path

For a portfolio MVP, a single VM or container platform is sufficient. Deploy the API, worker and ML service as separate containers, with managed or persistent PostgreSQL and Redis. Add a reverse proxy/load balancer when running multiple API replicas or terminating TLS at the application edge. Kubernetes is a future option, not a prerequisite.

## 20. Delivery roadmap

The roadmap is intentionally incremental. A complete, reliable vertical slice is more valuable than many half-connected components.

### Phase 0 — Repository and local foundation

- [ ] Create pnpm monorepo and workspace packages.
- [ ] Scaffold NestJS API.
- [ ] Create Python ML service skeleton.
- [ ] Add Docker Compose for PostgreSQL/PostGIS/pgvector and Redis.
- [ ] Add migrations, health checks and `.env.example`.
- [ ] Confirm all services can communicate locally.

**Exit criteria:** `docker compose up` starts healthy infrastructure, API health endpoint works, and database migrations run successfully.

### Phase 1 — Fare ML vertical slice

- [ ] Place the permitted historical dataset in `data/raw/`.
- [ ] Document source, schema, license and currency assumptions.
- [ ] Build validation and preprocessing pipeline.
- [ ] Train median baseline and Linear Regression model.
- [ ] Evaluate and record metrics.
- [ ] Save a versioned preprocessing/model artifact.
- [ ] Implement FastAPI prediction and model-info routes.
- [ ] Add an API-level fare-estimate endpoint.

**Exit criteria:** a valid trip request produces a repeatable estimate with model version and tested input validation; the evaluation report shows performance against a baseline.

### Phase 2 — Async investigation engine

- [ ] Add investigation persistence and state machine.
- [ ] Configure BullMQ queue in NestJS.
- [ ] Add agent-worker process.
- [ ] Persist progress and handle retries/failures.
- [ ] Implement status and result retrieval endpoints.

**Exit criteria:** an investigation can be queued, processed and retrieved without holding the original HTTP request open.

### Phase 3 — ADK orchestrator and specialist agents

- [ ] Add ADK TypeScript to agent-worker.
- [ ] Build the orchestrator and typed agent result contract.
- [ ] Add Fare Agent and Data Analyst Agent.
- [ ] Add Anomaly Agent and bounded delegation.
- [ ] Add timeouts, retry limits and agent execution metadata.

**Exit criteria:** one investigation is planned, delegated, executed and synthesized using structured tool evidence.

### Phase 4 — MCP domain tools

- [ ] Implement Fare MCP.
- [ ] Implement Analytics MCP.
- [ ] Implement Mobility MCP with PostGIS.
- [ ] Implement Memory MCP.
- [ ] Connect ADK agents to their permitted MCP toolsets.
- [ ] Add schema validation, authorization scope and tool limits.

**Exit criteria:** agents can access approved fare, analytics, mobility and memory functions through MCP without direct unrestricted database access.

### Phase 5 — Memory and guardrails

- [ ] Add Redis working-state keys with TTL.
- [ ] Persist investigation checkpoints in PostgreSQL.
- [ ] Add episodic memory curation and embeddings.
- [ ] Add semantic fact memory with provenance and validation state.
- [ ] Add versioned procedural playbooks.
- [ ] Add hybrid memory retrieval with scope filters.
- [ ] Add deletion/retention policies and prompt-injection tests.

**Exit criteria:** the system can retrieve a relevant past investigation, distinguish it from generalized facts and approved procedures, and cannot cross memory scopes.

### Phase 6 — Hardening and portfolio demonstration

- [ ] Add end-to-end tests and agent evaluation set.
- [ ] Add structured logs and distributed correlation IDs.
- [ ] Add monitoring for queue, model and agent runs.
- [ ] Add Dockerfiles and production-like Compose configuration.
- [ ] Document architecture decisions and API usage.
- [ ] Record a demonstration walkthrough using safe sample data.

**Exit criteria:** a reviewer can run the backend locally, execute at least one complete investigation, inspect the evidence and understand the system's limitations.

### Suggested first demonstration

1. Submit a request to investigate an unusually high-fare trip.
2. API returns an investigation ID immediately.
3. Worker starts the orchestrator.
4. Fare Agent retrieves model information and anomaly evidence.
5. Data Analyst compares the trip with an appropriate cohort.
6. Memory MCP retrieves a relevant prior episode, if one exists.
7. Orchestrator returns a concise conclusion with metrics, evidence references, model version and caveats.
8. Repeat the request and show that the previous investigation is searchable as episodic memory.

## 21. Definition of done for the first backend milestone

The initial backend milestone is complete when all of the following work:

- [ ] Infrastructure starts through Docker Compose.
- [ ] PostgreSQL, PostGIS and pgvector are available and migrations run.
- [ ] Redis and BullMQ can enqueue and process a job.
- [ ] NestJS can create and retrieve an investigation.
- [ ] FastAPI can serve a versioned fare model.
- [ ] ADK worker can run an orchestrator with at least two specialist agents.
- [ ] At least two MCP domain servers are connected and return validated structured results.
- [ ] Investigation findings and evidence references are persisted.
- [ ] Episodic memory can be saved and retrieved through pgvector.
- [ ] Working memory is temporary and Redis keys have TTLs.
- [ ] Invalid input and unavailable dependencies fail safely.
- [ ] Scope checks prevent unauthorized investigation and memory access.
- [ ] A single end-to-end test demonstrates the complete flow.

The first milestone does not need a frontend, Kubernetes, a distributed vector database, or a large number of agents.

## 22. Key risks and mitigations

| Risk | Why it matters | Mitigation |
|---|---|---|
| Overengineering too early | Too many services slow delivery and complicate debugging | Keep a modular monolith for the API and split only language/runtime boundaries initially |
| Poor dataset quality | The model may learn invalid coordinates or bad fare records | Add data validation, report row exclusions and evaluate on a documented split |
| Data leakage | Test metrics may appear unrealistically strong | Split by time where possible and audit all features for availability at prediction time |
| Agent hallucination | Natural-language output can sound confident without evidence | Require structured findings and verify numerical claims against tool results |
| Tool over-permission | A compromised or confused agent could access excessive data | Domain-specific tools, allowlists, authorization scope, row limits and read-only queries |
| Memory contamination | Retrieved content may contain stale facts or malicious instructions | Treat memory as untrusted, add provenance, status, scope filters and curation |
| Duplicate jobs or writes | Retries may create repeated investigations/findings | Idempotency keys and idempotent handlers |
| Model drift | Historical model may not match current fare patterns | Track model versions, monitor evaluation and retrain only through a controlled process |
| Unclear currency/region | A numerical fare estimate can be misinterpreted | Record dataset geography and currency explicitly in metadata and responses |
| Embedding mismatch | Vectors from different embedding models/dimensions may be incomparable | Store embedding model/version and dimension; re-embed deliberately when changing models |
| Framework API changes | ADK and MCP SDKs evolve | Pin versions, keep a small adapter boundary, and verify official docs during implementation |

## 23. Architecture decision record

### ADR-001 — Start with a modular NestJS monolith

**Decision:** Use one modular NestJS API deployment rather than splitting every domain into microservices.  
**Reason:** The initial workload and team size do not justify the operational complexity. Agent workers and the Python ML service remain separate because they have different runtime/scaling needs.  
**Revisit when:** Independent deployment, ownership, throughput or reliability requirements make a further split beneficial.

### ADR-002 — Use Google ADK for TypeScript

**Decision:** Use ADK TypeScript for the orchestrator and specialist agent implementation.  
**Reason:** The main backend and agent worker can share TypeScript contracts, and ADK provides agent orchestration and MCP integration.  
**Implementation note:** Verify the selected ADK release's supported Node.js version, model provider configuration, session persistence options and MCP transport compatibility before freezing the dependency set.

### ADR-003 — Use MCP as the domain-tool interface

**Decision:** Expose fare, analytics, mobility and memory capabilities through domain-specific MCP servers.  
**Reason:** This creates a controlled boundary between agent reasoning and business operations.  
**Constraint:** MCP servers expose narrow, validated tools, not raw database or shell access.

### ADR-004 — PostgreSQL + PostGIS + pgvector

**Decision:** Keep relational data, geospatial data and initial vector memory in PostgreSQL extensions.  
**Reason:** One transactional system simplifies local development and maintains joins/provenance between investigations, findings and memories.  
**Revisit when:** Measured vector or spatial workloads require independent infrastructure.

### ADR-005 — Redis + BullMQ for asynchronous work

**Decision:** Use Redis-backed BullMQ for background investigations and temporary working state.  
**Reason:** The API can return quickly while independently running workers execute multi-step tasks.  
**Constraint:** Durable investigation state and final results remain in PostgreSQL.

### ADR-006 — Python FastAPI for ML

**Decision:** Run training and inference in a Python service separate from the TypeScript agent runtime.  
**Reason:** Python provides the mature data science and ML ecosystem while keeping the model boundary explicit.  
**Constraint:** The service communicates through versioned HTTP contracts and never shares in-process state with the TypeScript services.

## 24. Glossary

| Term | Meaning |
|---|---|
| Agent | An LLM-driven component with instructions, tools and a defined responsibility |
| Orchestrator | The top-level agent coordinating the investigation and specialists |
| Specialist agent | An agent focused on a bounded domain task, such as fare estimation or anomaly analysis |
| MCP | Model Context Protocol, a standard interface for exposing tools and context to agent applications |
| Tool | A validated operation an agent can invoke through a supported interface |
| Investigation | A persisted, trackable unit of analytical work initiated by a user or system |
| Finding | A structured claim supported by one or more evidence references |
| Evidence reference | An ID pointing to a model run, query result, dataset record or other source used for a finding |
| Episodic memory | A curated record of a specific past event or investigation |
| Semantic memory | Generalized facts and knowledge useful across multiple events |
| Procedural memory | Approved reusable workflows and task procedures |
| Working memory | Temporary task/session state needed during active execution |
| pgvector | PostgreSQL extension for storing vectors and performing similarity search |
| PostGIS | PostgreSQL spatial extension for geographic data and operations |
| BullMQ | Redis-backed job queue for Node.js/TypeScript applications |
| Model registry | Metadata describing available and active model versions |
| Data leakage | Use of information in model training/evaluation that would not legitimately be available at prediction time |

## 25. Official technical references

The following official references informed the architecture baseline. Check them again when selecting exact package versions and implementation APIs because the frameworks evolve.

- [Google ADK — TypeScript quickstart](https://adk.dev/get-started/typescript/) — TypeScript runtime requirements and basic agent setup.
- [Google ADK — Memory](https://adk.dev/sessions/memory/) — ADK memory concepts and memory retrieval tools.
- [Google ADK — MCP tools](https://adk.dev/tools/mcp-tools/) — connecting MCP toolsets to ADK agents.
- [Google ADK — MCPToolset API reference](https://adk.dev/api-reference/typescript/classes/MCPToolset.html) — TypeScript MCP toolset interface.
- [Model Context Protocol — TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) — official TypeScript MCP server/client SDK.
- [NestJS — Queues](https://docs.nestjs.com/techniques/queues) — BullMQ integration and queue behavior.
- [BullMQ — NestJS integration](https://docs.bullmq.io/guide/nestjs/) — NestJS worker/queue setup.
- [pgvector](https://github.com/pgvector/pgvector) — vector storage, similarity operators and indexing.
- [PostGIS documentation](https://postgis.net/documentation/) — spatial types, functions and indexes.
- [Docker Compose — startup order and health checks](https://docs.docker.com/compose/how-tos/startup-order/) — service readiness and dependency ordering.
- [FastAPI documentation](https://fastapi.tiangolo.com/) — Python API development.

---

## Final project direction

Build RideMind AI as a **traceable, asynchronous, multi-agent mobility analytics system**. The ML model supplies numerical predictions; PostGIS and analytics tools supply measurable facts; MCP provides controlled access to those capabilities; ADK coordinates specialist reasoning; PostgreSQL stores durable records and long-term memory; pgvector supports semantic retrieval of past episodes and validated knowledge; Redis/BullMQ manages short-lived execution and background jobs.

The engineering priority is to make one complete investigation flow reliable before expanding the number of agents, tools or deployment services. A small system that can demonstrate a fare estimate, evidence-backed anomaly investigation, scoped memory retrieval and durable results is the foundation for the larger platform.
