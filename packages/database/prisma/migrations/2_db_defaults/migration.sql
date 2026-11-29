-- spec-checklist §3: ORM-side defaults are not database defaults. Raw SQL
-- inserts must work without Prisma supplying id/updated_at.
ALTER TABLE "investigations" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
ALTER TABLE "investigations" ALTER COLUMN "updated_at" SET DEFAULT CURRENT_TIMESTAMP;
