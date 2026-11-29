# Design Documents Sitemap

* [Phase 0 Foundation: Technical Design Document](./phase-0-foundation.md) — **Complete.** Baseline API foundation, PostgreSQL (PostGIS/pgvector), BullMQ worker, FastAPI stub ML service, and Docker Compose topology.
* [Phase 1 Data & MCP Domain Tools: Technical Design Document](./phase-1-mcp-tools.md) — **Complete.** Streamable HTTP MCP servers (`fare`, `analytics`, `mobility`), typed/bounded domain tools, and `agent-worker` MCP refactoring. The `MCPToolset` entry-gate exception is closed in §7.3/§11.2 by Phase 2's `AdkMcpToolAdapter`.
* [Phase 2 ADK Orchestrator & Specialist Agents: Technical Design Document](./phase-2-adk-agents.md) — **Implemented.** Google ADK specialist agents, deterministic TypeScript orchestrator/state machine, and investigation evidence trace.
* [Phase 3 Memory & Guardrails: Technical Design Document](./phase-3-memory-guardrails.md) — **Implemented.** Memory MCP server (`:3004`), pgvector episodic/semantic memory with scope-bound headers, Redis working memory with TTL, and durable investigation events.
* [Phase 4 Fare ML Vertical Slice: Technical Design Document](./phase-4-fare-ml.md) — **Implemented.** Shared feature definitions, versioned scikit-learn artifact trained on the committed synthetic 25k seed, versioned FastAPI inference/explain/anomaly routes, and OpenAPI-driven TypeScript contracts.
* Phase 5 Hardening & Portfolio Demo — **Planned**; no design document yet.
