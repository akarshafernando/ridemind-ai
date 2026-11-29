-- Phase 3 — memory, durable investigation events and model registry.
-- pgvector is created in migration 0; vector dimensions are fixed at 32 for
-- the deterministic local embedding (see src/memory.ts).

CREATE TYPE "MemoryType" AS ENUM ('episodic', 'semantic', 'procedural');
CREATE TYPE "MemoryScopeType" AS ENUM ('global', 'tenant', 'user', 'project', 'agent');
CREATE TYPE "MemoryStatus" AS ENUM ('candidate', 'active', 'superseded', 'expired', 'deleted');
CREATE TYPE "ProcedureStatus" AS ENUM ('draft', 'approved', 'retired');

CREATE TABLE "memory_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "memory_type" "MemoryType" NOT NULL,
    "scope_type" "MemoryScopeType" NOT NULL DEFAULT 'global',
    "scope_id" TEXT NOT NULL DEFAULT '',
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "embedding" vector(32),
    "status" "MemoryStatus" NOT NULL DEFAULT 'candidate',
    "source_ref" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "valid_from" TIMESTAMPTZ,
    "valid_until" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "memory_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "memory_items_title_nonempty" CHECK (length(trim("title")) > 0),
    CONSTRAINT "memory_items_content_nonempty" CHECK (length(trim("content")) > 0),
    CONSTRAINT "memory_items_scope_id_format" CHECK ("scope_id" ~ '^[A-Za-z0-9_.:-]{0,128}$'),
    CONSTRAINT "memory_items_validity_order" CHECK ("valid_until" IS NULL OR "valid_from" IS NULL OR "valid_until" > "valid_from")
);

CREATE INDEX "memory_items_scope_idx" ON "memory_items"("scope_type", "scope_id", "memory_type", "status");
CREATE INDEX "memory_items_source_ref_idx" ON "memory_items"("source_ref");
CREATE INDEX "memory_items_status_created_idx" ON "memory_items"("status", "created_at" DESC);
-- HNSW is appropriate for a small, append-heavy table; IVFFlat would need
-- training rows and is not suitable for the initial corpus.
CREATE INDEX "memory_items_embedding_idx" ON "memory_items" USING hnsw ("embedding" vector_cosine_ops);

CREATE TABLE "memory_links" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "from_memory_id" UUID NOT NULL,
    "to_memory_id" UUID NOT NULL,
    "link_type" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "memory_links_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "memory_links_no_self" CHECK ("from_memory_id" <> "to_memory_id"),
    CONSTRAINT "memory_links_from_fkey" FOREIGN KEY ("from_memory_id") REFERENCES "memory_items"("id") ON DELETE CASCADE,
    CONSTRAINT "memory_links_to_fkey" FOREIGN KEY ("to_memory_id") REFERENCES "memory_items"("id") ON DELETE CASCADE
);

CREATE INDEX "memory_links_from_idx" ON "memory_links"("from_memory_id");
CREATE INDEX "memory_links_to_idx" ON "memory_links"("to_memory_id");

CREATE TABLE "procedures" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "procedure_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "ProcedureStatus" NOT NULL DEFAULT 'draft',
    "content" JSONB NOT NULL,
    "allowed_tools" TEXT[] NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approved_at" TIMESTAMPTZ,

    CONSTRAINT "procedures_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "procedures_id_version_key" UNIQUE ("procedure_id", "version"),
    CONSTRAINT "procedures_content_object" CHECK (jsonb_typeof("content") = 'object')
);

CREATE TABLE "investigation_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "investigation_id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "step_name" TEXT,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "details" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "investigation_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "investigation_events_investigation_fkey" FOREIGN KEY ("investigation_id") REFERENCES "investigations"("id") ON DELETE CASCADE
);

CREATE INDEX "investigation_events_investigation_idx" ON "investigation_events"("investigation_id", "created_at");
CREATE INDEX "investigation_events_state_idx" ON "investigation_events"("state", "created_at" DESC);

CREATE TABLE "model_versions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "model_name" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'candidate',
    "artifact_path" TEXT NOT NULL,
    "artifact_sha256" TEXT NOT NULL,
    "dataset_version" TEXT NOT NULL,
    "feature_schema_version" TEXT NOT NULL,
    "metrics" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activated_at" TIMESTAMPTZ,

    CONSTRAINT "model_versions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "model_versions_name_version_key" UNIQUE ("model_name", "version")
);

-- Exactly one active version per model name.
CREATE UNIQUE INDEX "model_versions_one_active_idx" ON "model_versions"("model_name") WHERE "status" = 'active';
