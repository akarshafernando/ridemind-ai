-- Create extensions
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS vector;

-- CreateEnum
CREATE TYPE "InvestigationStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "trips" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "pickup_datetime" TIMESTAMP(3) NOT NULL,
    "dropoff_datetime" TIMESTAMP(3) NOT NULL,
    "passenger_count" INTEGER NOT NULL,
    "trip_distance" DECIMAL(10,2) NOT NULL,
    "fare_amount" DECIMAL(10,2) NOT NULL,
    "pickup_location" geography(Point, 4326) NOT NULL,
    "dropoff_location" geography(Point, 4326) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trips_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "investigations" (
    "id" UUID NOT NULL,
    "idempotency_key" TEXT,
    "request_hash" TEXT,
    "status" "InvestigationStatus" NOT NULL DEFAULT 'PENDING',
    "request_payload" JSONB NOT NULL,
    "result_summary" JSONB,
    "error_message" TEXT,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "investigations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "investigations_idempotency_key_key" ON "investigations"("idempotency_key");

-- Create Spatial Index
CREATE INDEX IF NOT EXISTS "trips_pickup_location_idx" ON "trips" USING GIST ("pickup_location");
