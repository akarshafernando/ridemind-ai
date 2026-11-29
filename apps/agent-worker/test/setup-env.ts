/**
 * Deterministic test environment.
 *
 * Jest defaults NODE_ENV to 'test' only when it is unset. A developer shell or
 * a repo `.env` that exports NODE_ENV=development would otherwise push the
 * specialist model factory onto the live Gemini branch and fail the suite
 * without a GEMINI_API_KEY. Tests must never depend on ambient environment.
 *
 * Phase 5 shrinks every sweeper-related timeout so no test waits on the
 * production defaults. The processing threshold still satisfies
 * SWEEPER_PROCESSING_AFTER_MS >= 3 × (AGENT + MCP + ML) = 120ms.
 */
process.env.NODE_ENV = 'test';
process.env.LLM_PROVIDER = 'mock';
process.env.AGENT_TIMEOUT_MS = '20';
process.env.MCP_TIMEOUT_MS = '10';
process.env.ML_TIMEOUT_MS = '10';
process.env.SWEEPER_ENABLED = 'true';
process.env.SWEEPER_INTERVAL_MS = '50';
process.env.SWEEPER_PENDING_AFTER_MS = '0';
process.env.SWEEPER_PROCESSING_AFTER_MS = '200';
process.env.SWEEPER_SCAN_LIMIT = '10';
process.env.SWEEPER_MAX_RECOVERIES = '3';
process.env.SWEEPER_TICK_TIMEOUT_MS = '1000';
process.env.SWEEPER_QUEUE_OP_TIMEOUT_MS = '100';
process.env.SWEEPER_QUEUE_OP_RETRY_DELAY_MS = '10';
