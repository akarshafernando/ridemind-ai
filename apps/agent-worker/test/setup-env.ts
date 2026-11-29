/**
 * Deterministic test environment.
 *
 * Jest defaults NODE_ENV to 'test' only when it is unset. A developer shell or
 * a repo `.env` that exports NODE_ENV=development would otherwise push the
 * specialist model factory onto the live Gemini branch and fail the suite
 * without a GEMINI_API_KEY. Tests must never depend on ambient environment.
 */
process.env.NODE_ENV = 'test';
process.env.LLM_PROVIDER = 'mock';
