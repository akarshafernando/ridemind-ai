-- Phase 5 Step 3a — operational state for the worker-owned stale-row sweeper.

ALTER TABLE "investigations"
  ADD COLUMN IF NOT EXISTS "sweeper_recovery_count" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "investigations_status_created_at_idx"
  ON "investigations" ("status", "created_at");

CREATE INDEX IF NOT EXISTS "investigations_status_started_at_idx"
  ON "investigations" ("status", "started_at");
