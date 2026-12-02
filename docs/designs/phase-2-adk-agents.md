# Technical Design Document: RideMind AI Phase 2 — ADK Orchestrator & Specialist Agents

* **Author:** Akarsha Fernando
* **Date:** 2026-11-28
* **Status:** Implemented (reviewed; see the implementation notes in §5.1 and §7.6)

---

## 1. Project Phase Roadmap

To maintain strict alignment across all design and implementation artifacts, Phase 2 builds directly on the Phase 0 and Phase 1 foundations, adhering to the 6-phase roadmap established in [phase-0-foundation.md](file:///home/sandula-sanchana/Desktop/nest/ridemind-ai/docs/designs/phase-0-foundation.md) and [phase-1-mcp-tools.md](file:///home/sandula-sanchana/Desktop/nest/ridemind-ai/docs/designs/phase-1-mcp-tools.md):

| Phase | Blueprint Name | Focus | Key Deliverables | Status |
|---|---|---|---|---|
| **Phase 0** | **Repository and Local Foundation** | **API Foundation** | Monorepo layout, Docker Compose (Postgres + Redis), NestJS API, BullMQ worker, stub ML service, 25k seed (`synthetic_25k.csv`). | **Complete** |
| **Phase 1** | **Data & MCP Domain Tools** | **Data + Tools** | Typed, bounded MCP servers (`apps/mcp-servers/fare`, `analytics`, `mobility`), PostGIS & aggregate query tools, temporary worker MCP bridge. | **Complete** |
| **Phase 2** | **ADK Orchestrator & Specialist Agents** *(This Document)* | **Multi-Agent Engine** | Google ADK TypeScript runtime, investigation state machine, deterministic orchestrator, specialist agents (Mobility, Market/Analytics, Pricing). | **Implemented** |
| **Phase 3** | **Memory & Guardrails** | **Memory Layers** | Memory MCP server (`:3004`), long-term episodic/semantic memory, pgvector embeddings, procedural playbooks, injection defenses. | **Implemented** (see `phase-3-memory-guardrails.md`) |
| **Phase 4** | **Fare ML Vertical Slice** | **Real ML & Analytics** | Real feature preprocessing, scikit-learn model training, FastAPI inference replacing stub. | **Implemented** (see `phase-4-fare-ml.md`) |
| **Phase 5** | **Hardening & Portfolio Demonstration** | **Verification & Polish** | End-to-end integration suite, evaluation harness, stale-investigation sweeper cron, portfolio walk-through. | Planned |

---

## 2. The Problem

In Phase 1, `apps/agent-worker` refactored away its direct database and ML couplings by routing calls through three Model Context Protocol (MCP) servers (`fare`, `analytics`, `mobility`). However, `InvestigationProcessor` in `apps/agent-worker` still executes a rigid, hard-coded execution script (the "temporary Phase 1 bridge"):
1. Fetch trips within 500m via `get_trips_near_point`.
2. Compute straight-line Haversine distance.
3. Call `estimate_fare` via Fare MCP.
4. Hard-code stub hypothesis text (`is_stub: true`).

This procedural bridge exhibits critical limitations before Phase 3 and Phase 4 can succeed:
1. **No Autonomous Hypothesis Formulation:** The platform cannot formulate or test dynamic hypotheses about why a trip fare deviates, whether demand surges exist, or if pickup locations suffer from local spatial sparsity.
2. **Lack of Multi-Perspective Analysis:** Operational transportation investigations require cross-functional synthesis across distinct domains:
   - **Mobility / Geospatial:** Density clusters, localized pickup scarcity, catchment geometry.
   - **Market / Macro Trends:** Historical fare baselines, time-period distributions, cohort comparisons.
   - **Pricing / Model Valuation:** Feature sensitivity, peak-hour anomaly scoring, model confidence bounds.
3. **Absence of Evidence-Linked Tracing:** The current trace lacks evidentiary backing linking an analytical conclusion to specific tool execution records, bounding boxes, or statistical samples.

Phase 2 solves this by replacing the temporary Phase 1 bridge with a hierarchical multi-agent investigation engine powered by the **Google Agent Development Kit (ADK)**.

---

## 3. Architecture Overview

### 3.1 Target Architecture

Phase 2 implements the target system architecture defined in Blueprint §3:

$$\text{BullMQ Worker} \longrightarrow \text{ADK Orchestrator Agent} \longrightarrow \text{Specialist Agents} \longrightarrow \text{MCP Servers}$$

```mermaid
flowchart TB
    Queue["BullMQ Queue ('investigations')"] --> Worker["apps/agent-worker (InvestigationProcessor)"]
    
    subgraph MultiAgentEngine ["Google ADK Multi-Agent Engine (apps/agent-worker/src/agents)"]
        Orchestrator["Investigation Orchestrator Agent"]
        
        subgraph Specialists ["Specialist Domain Agents"]
            MobilityAgent["Mobility Specialist Agent"]
            AnalyticsAgent["Market / Analytics Specialist Agent"]
            PricingAgent["Pricing Specialist Agent"]
        end
        
        Orchestrator -->|"1. Delegate Geospatial Query"| MobilityAgent
        Orchestrator -->|"2. Delegate Market Baselines"| AnalyticsAgent
        Orchestrator -->|"3. Delegate Anomaly Evaluation"| PricingAgent
        
        MobilityAgent -->|"Return Findings & Evidence"| Orchestrator
        AnalyticsAgent -->|"Return Findings & Evidence"| Orchestrator
        PricingAgent -->|"Return Findings & Evidence"| Orchestrator
    end

    Worker -->|"Invoke Execution Run"| Orchestrator
    
    subgraph MCPLayer ["MCP Domain Tool Servers"]
        MobilityMCP["Mobility MCP (:3003)"]
        AnalyticsMCP["Analytics MCP (:3002)"]
        FareMCP["Fare MCP (:3001)"]
    end
    
    MobilityAgent -->|"MCP Streamable HTTP"| MobilityMCP
    AnalyticsAgent -->|"MCP Streamable HTTP"| AnalyticsMCP
    PricingAgent -->|"MCP Streamable HTTP"| FareMCP
    
    Orchestrator -->|"Synthesize DecisionSupportTrace"| Worker
    Worker -->|"Persist Investigation Record"| DB[("PostgreSQL 16")]
```

> **Implementation naming note:** the diagram's "Investigation Orchestrator Agent" is a
> **deterministic TypeScript state machine**, not an ADK `LlmAgent`. Only the three
> specialists are ADK `LlmAgent`s. `orchestration.agentModel` reports the *specialist*
> model (`mock-deterministic-v1` in offline runs, or the configured Gemini model), not
> the orchestrator. This wording is used consistently in the README and handoff.

### 3.2 Specialist Agents

1. **Mobility Specialist Agent:**
   - **Persona & Responsibility:** Spatial intelligence expert. Investigates geographic clustering, pickup density within radius thresholds, catchment areas, and route distances.
   - **Assigned Tools:** `get_trips_near_point`, `get_pickup_hotspots`, `compare_area_activity`, `calculate_trip_distance`.
   - **Evidence Produced:** Spatial cluster density metrics, distance ratio (straight-line vs historical), hotspot proximity.

2. **Market / Analytics Specialist Agent:**
   - **Persona & Responsibility:** Macro market trend analyst. Investigates historical fare distributions, time-of-day cohorts, and seasonal demand baselines.
   - **Assigned Tools:** `get_trip_summary`, `compare_time_periods`, `get_fare_distribution`, `get_top_pickup_areas`, `get_trip_cohort`.
   - **Evidence Produced:** Quantile comparisons, date-bounded cohort metrics, baseline fare medians.

3. **Pricing Specialist Agent:**
   - **Persona & Responsibility:** Valuation & anomaly auditor. Evaluates ML inference outputs, score anomaly indices, and explains feature attributions.
   - **Assigned Tools:** `estimate_fare`, `score_fare_anomaly`, `explain_fare_estimate`, `get_model_info`.
   - **Evidence Produced:** Model confidence scores, anomaly flags, feature attribution deltas.

4. **Investigation Orchestrator Agent:**
   - Coordinates the investigation lifecycle using a structured state machine.
   - Evaluates the initial trip request parameters.
   - Decomposes the evaluation into parallel or sequential specialist consultations.
   - Synthesizes specialist findings into a cohesive, non-stub `hypothesis` with evidence citations.
   - Emits the validated `DecisionSupportTrace`.

---

## 4. Goals and Non-Goals

### 4.1 In-Scope Goals
* **Google ADK Integration:** Incorporate `@google/adk` runtime in `apps/agent-worker` to coordinate multi-agent conversations, tool dispatch, and state handling.
* **Specialist Agent Personas:** Define modular, testable specialist agents with typed system instructions and bounded MCP tool access.
* **Deterministic & Mockable LLM Client:** Support pluggable LLM backends (Google Gemini API via ADK for live execution, alongside an offline deterministic Mock LLM runner for reproducible CI/CD unit & integration tests).
* **Evidence-Linked Decision Support Trace:** Expand `DecisionSupportTrace` to capture agent reasoning, specialist findings, and explicit tool evidence links while preserving backward compatibility for consumer fields.
* **Investigation State Machine:** Implement distinct agent investigation states (`PLANNING`, `GATHERING_EVIDENCE`, `SYNTHESIZING`, `COMPLETED`, `FAILED`).
* **Robust Failure & Budget Enforcement:** Enforce maximum agent step limits (max 8 steps per investigation), total token budgets, timeout budgets, and error mapping from specialist failures to BullMQ retry/terminal states.

### 4.2 Non-Goals
* **Long-Term / Semantic Memory (Phase 3):** No pgvector episodic recall or long-term playbook storage in Phase 2. Memory MCP (`:3004`) remains deferred to Phase 3.
* **Real ML Model Training (Phase 4):** Model serving continues using the stub ML service (`is_stub: true` flagged on model outputs).
* **Autonomous Code Execution / Free-form Tools:** Agents strictly invoke typed, bounded MCP tools. No Python REPL, shell execution, or arbitrary SQL access.
* **Real TLC CSV Pipeline (Phase 5):** Investigations continue to operate against the verified 25k synthetic baseline (`synthetic_25k.csv`).

---

## 5. Google ADK & MCP Technical Foundation

### 5.1 SDK Version & Toolset Interoperability Gate (Resolving Phase 1 Tracked Exception)

In Phase 1 §7.3, `@modelcontextprotocol/sdk` was pinned to `^1.32.2` as a tracked exception pending Phase 2 entry. 
In Phase 2, Google ADK TypeScript runtime provides native tool abstractions. To maintain rock-solid reliability across Node 22:
- ADK agents interact with MCP servers through an `AdkMcpToolAdapter` that wraps `McpClientService` / Streamable HTTP transports.
- Each MCP tool definition is converted directly into an ADK `FunctionDeclaration` / `CallableTool` using the tool's input schema from `@ridemind/contracts`.
- This decouples ADK's internal schema parsing from the MCP transport layer, resolving any Zod v3 vs v4 or MCP SDK v1 vs v2 package mismatches.
- **Entry-gate outcome:** ADK's `MCPToolset` is **not used**. Worker unit tests, the
  9-case API E2E suite and the live Docker demo all exercise the adapter path over
  Streamable HTTP, so the Phase 1 tracked exception is closed by choosing this adapter
  rather than by adding an `MCPToolset` test. The v1 SDK `^1.32.2` pin is accepted.

### 5.2 Agent Execution Lifecycle

```mermaid
sequenceDiagram
    participant Worker as BullMQ Worker
    participant Orch as Orchestrator Agent
    participant Specs as Specialist Agents
    participant MCP as MCP Servers

    Worker->>Orch: execute(investigationPayload)
    Note over Orch: State: PLANNING
    Orch->>Orch: Generate Investigation Plan
    
    Note over Orch: State: GATHERING_EVIDENCE
    par Parallel Specialist Delegation
        Orch->>Specs: Consult Mobility (coords, radius)
        Specs->>MCP: tools/call get_trips_near_point
        MCP-->>Specs: Tool Result
        Specs-->>Orch: Mobility Finding + Evidence
    and
        Orch->>Specs: Consult Pricing (estimate request)
        Specs->>MCP: tools/call estimate_fare
        MCP-->>Specs: Tool Result
        Specs-->>Orch: Pricing Finding + Evidence
    and
        Orch->>Specs: Consult Analytics (cohort/baseline)
        Specs->>MCP: tools/call get_trip_summary
        MCP-->>Specs: Tool Result
        Specs-->>Orch: Analytics Finding + Evidence
    end
    
    Note over Orch: State: SYNTHESIZING
    Orch->>Orch: Cross-examine findings & validate claims
    Orch-->>Worker: DecisionSupportTrace
    Note over Worker: Persist COMPLETED
```

---

## 6. Data Contracts & Schema Evolution

### 6.1 Expanded `DecisionSupportTrace`

The trace contract in `@ridemind/contracts` is expanded to support agent rationale and evidence citations, while retaining strict backward compatibility for all Phase 0 and Phase 1 fields:

```typescript
export interface EvidenceItem {
  sourceTool: string;
  sourceServer: 'fare' | 'analytics' | 'mobility';
  timestamp: string;
  querySummary: Record<string, unknown>;
  extractedMetrics: Record<string, unknown>;
}

export interface SpecialistFinding {
  specialist: 'mobility' | 'market_analytics' | 'pricing';
  verdict: 'NORMAL' | 'ANOMALOUS' | 'INCONCLUSIVE';
  confidence: number;
  summary: string;
  evidence: EvidenceItem[];
}

export interface DecisionSupportTraceV2 extends DecisionSupportTrace {
  orchestration?: {
    agentModel: string;
    totalSteps: number;
    totalTokensUsed?: number;
    specialistFindings: SpecialistFinding[];
  };
  hypothesis: {
    claim: string;
    reasoning: string;
    is_stub: boolean; // false in Phase 2 when generated by LLM/mock orchestrator
  };
}
```

---

## 7. Failure, Recovery & Checklist Compliance (§1–§7)

### 7.1 §1. Failure & Recovery
- **Max Step Budget:** Every agent execution run is bounded to **at most 8 steps**. If an agent exceeds 8 steps without reaching synthesis, the orchestrator terminates the loop and throws an `UnrecoverableError` (marking DB record `FAILED`).
- **Token & Cost Budget:** Default budget of 16,000 tokens per investigation run, configurable through `AGENT_MAX_TOKENS` up to a hard 64,000 ceiling. Live Gemini runs typically need more than the mock baseline.
- **Timeout Budget:** Overall agent execution timeout defaults to `15,000ms` and is configurable through `AGENT_TIMEOUT_MS` up to a hard 120,000ms ceiling. External MCP calls retain their Phase 1 timeouts (`MCP_TIMEOUT_MS=5000` in prod, `1000ms` in test).
- **Specialist Failure Handling:**
  - If a specialist fails due to a retryable MCP error (e.g. timeout, network flicker), the error propagates to BullMQ for standard backoff retry.
  - If a specialist receives an `UnrecoverableError` or schema mismatch, the orchestrator evaluates whether the investigation can complete with partial evidence (flagged as `INCONCLUSIVE`) or must fail terminally.
- **Graceful Shutdown:** During SIGTERM, active ADK agent runs are allowed a drain window of up to `5000ms` before transports and connections are closed.

### 7.2 §2. API Contract
- The public HTTP API (`apps/api`) remains completely stable:
  - `POST /api/v1/investigations` accepts the identical payload and returns `202 Accepted` with `Idempotency-Key` protection.
  - `GET /api/v1/investigations/:id` returns the investigation status and the enriched `DecisionSupportTraceV2`.
- Errors consistently map to standard RideMind HTTP status envelopes (`400`, `401`, `404`, `409`, `422`, `500`).

### 7.3 §3. Data & Storage
- Database schema in `packages/database/prisma/schema.prisma` stores the trace in the existing `result_summary` JSONB column. No breaking database migrations required.
- `steps`/`stateTransitions` returned by the orchestrator are **not** stored inside
  `result_summary`. Phase 3 persists them as durable rows in `investigation_events`
  (`STATE_TRANSITION`, `STEP_COMPLETED`, `ATTEMPT_STARTED`, `ATTEMPT_FAILED`), which is
  the implemented answer to blueprint §13.2/§17.
- Test suites run against safe database guards (`assertSafeTestDatabase`) on deterministic fixture rows.

### 7.4 §4. Cross-Service Contracts
- `@ridemind/contracts` is the sole source of truth for specialist input/output schemas and agent trace definitions.
- All tools invoked by specialists are registered in the Phase 1 MCP servers.

### 7.5 §5. Claims & Accuracy
- Pinned versions: `@google/adk` runtime, Node.js 22 LTS, Zod `^3.24.1`.
- Offline execution in CI does not require live external API keys; a deterministic test-mode Mock LLM provider reproduces tool calls and synthesis reliably.

### 7.6 §7. Ops & Testing
- **Configuration:** New environment variables added to `.env.example`:
  - `GEMINI_API_KEY`: Google Gemini API key (optional in test mode).
  - `LLM_PROVIDER`: `mock` (demo/CI default; deterministic and key-free) or `gemini`
    (live specialists; requires `GEMINI_API_KEY`).
  - `AGENT_MODEL`: Specialist model used with `gemini` (default: `gemini-3.5-flash-lite`).
  - `AGENT_MAX_STEPS`: Max steps per run (default: `8`).
  - `AGENT_MAX_TOKENS`: Token budget per run (default: `16000`, hard ceiling `64000`); read by the model factory/budgets.
  - `AGENT_TIMEOUT_MS`: Overall agent timeout (default: `15000`, hard ceiling `120000`).
- **Testing Requirements:**
  - Unit tests for each specialist prompt and tool adapter.
  - State machine tests covering normal and early-termination paths.
  - Mock LLM tests for multi-agent synthesis.
  - End-to-end BullMQ failure injection tests with live MCP servers and agents.

---

## 8. Step-by-Step Implementation Plan

Following the single-commit, verifiable step rule:

* **Step 1: ADK Dependencies & Shared Agent Contracts (`packages/contracts`)**
  - Add agent trace contracts (`SpecialistFinding`, `EvidenceItem`, `DecisionSupportTraceV2`).
  - Wire ADK dependencies into `apps/agent-worker`.
  - *Done when:* `@ridemind/contracts` builds and exports new schemas; package tests pass.

* **Step 2: MCP Tool Adapters & Mock LLM Test Runner (`apps/agent-worker`)**
  - Implement `AdkMcpToolAdapter` converting `@ridemind/contracts` MCP schemas into ADK tool functions.
  - Implement deterministic `MockLlmClient` for offline testing.
  - *Done when:* Unit tests verify MCP tools can be declared and executed via the adapter with 100% type safety.

* **Step 3: Specialist Agents (`apps/agent-worker/src/agents/specialists`)**
  - Implement `MobilityAgent`, `AnalyticsAgent`, and `PricingAgent`.
  - Configure domain-specific system instructions, tool bounds, and evidence formatting.
  - *Done when:* Unit tests verify each specialist invokes only its assigned MCP tools and returns validated `SpecialistFinding` schemas.

* **Step 4: Investigation Orchestrator & State Machine (`apps/agent-worker/src/agents/orchestrator`)**
  - Implement `InvestigationOrchestrator` managing the 5-state lifecycle (`PLANNING` $\to$ `GATHERING_EVIDENCE` $\to$ `SYNTHESIZING` $\to$ `COMPLETED`).
  - Enforce max 8-step budget and 15s timeout limit.
  - *Done when:* Integration tests verify full hypothesis generation and evidence synthesis across all three specialists.

* **Step 5: Wire Orchestrator into InvestigationProcessor (`apps/agent-worker`)**
  - Replace the temporary Phase 1 bridge in `InvestigationProcessor` with the new `InvestigationOrchestrator`.
  - Update `main.ts` initialization and graceful shutdown.
  - *Done when:* `pnpm --filter agent-worker test` passes with full multi-agent execution.

* **Step 6: End-to-End Verification & Docker Demo Profile (`apps/api/test/investigations.e2e-spec.ts`)**
  - Verify full E2E flow (`POST /api/v1/investigations` $\to$ BullMQ $\to$ Orchestrator $\to$ Specialists $\to$ MCP servers $\to$ DB COMPLETED).
  - Test failure injection paths (`SIMULATE_FAILURE="500"` and `"timeout"`).
  - *Done when:* `docker compose --profile demo up -d --build` runs healthy and `pnpm test && pnpm test:e2e` exits 0.

---

## 9. Spec Checklist Compliance & Traceability

| Checklist Section | Compliance Summary |
|---|---|
| **1. Failure & Recovery** | Bounded step budget ($\le 8$), timeout ($\le 15\text{s}$), retry classification propagated to BullMQ, 5000ms shutdown drain. |
| **2. API Contract** | REST API unchanged, `Idempotency-Key` preserved, enriched `DecisionSupportTraceV2` backwards-compatible. |
| **3. Data & Storage** | JSONB storage in `result_summary`, no schema breaking changes, tests guarded by `assertSafeTestDatabase`. |
| **4. Cross-Service Contracts** | MCP tools reused from Phase 1, shared contracts in `@ridemind/contracts`, stub flags explicitly tracked. |
| **5. Claims & Accuracy** | Pinned versions, deterministic `MockLlmClient` for test reproducibility, zero unverified runtime claims. |
| **6. Scope & Consistency** | Strict focus on ADK Orchestrator & Specialists; Memory MCP and real ML strictly deferred to Phase 3 & 4. |
| **7. Ops & Testing** | Environment configuration documented, offline mock provider for CI, full Docker demo and E2E verification plan. |
