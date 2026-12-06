CREATE TABLE "batch_payloads" (
	"batch_id" uuid NOT NULL,
	"n" integer NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"run_id" text,
	"result" jsonb,
	"error" text,
	"duration_ms" integer,
	CONSTRAINT "batch_payloads_batch_id_n_pk" PRIMARY KEY("batch_id","n")
);
--> statement-breakpoint
CREATE TABLE "batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sub" text NOT NULL,
	"image_key" text NOT NULL,
	"concurrency" integer NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "images" (
	"key" text PRIMARY KEY NOT NULL,
	"script_id" uuid NOT NULL,
	"packages" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"run_id" text PRIMARY KEY NOT NULL,
	"sub" text NOT NULL,
	"kind" text NOT NULL,
	"script_id" uuid,
	"image_key" text,
	"batch_id" uuid,
	"n" integer,
	"status" text DEFAULT 'running' NOT NULL,
	"error" text,
	"result" jsonb,
	"sandbox_boot_ms" integer,
	"rhino_startup_ms" integer,
	"solve_ms" integer,
	"total_ms" integer,
	"compute_started_at" timestamp with time zone,
	"compute_ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "scripts" (
	"script_id" uuid PRIMARY KEY NOT NULL,
	"bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"plugins" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "batch_payloads" ADD CONSTRAINT "batch_payloads_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_batch_id_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "runs_sub_created" ON "runs" USING btree ("sub","created_at" DESC NULLS LAST);