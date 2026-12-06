// Drizzle schema: the source of truth for the UI's Postgres. Change it, then `pnpm db:generate` writes a
// migration into server/db/migrations and `pnpm db:migrate` applies it. The API has no database.
import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { Pkg, Plugin } from "../../../src/events";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

/** Stage 2 outcomes. Snapshots are shared, so rows aren't per user; the API checks every caller with the provider. */
export const scripts = pgTable("scripts", {
  scriptId: uuid("script_id").primaryKey(),
  bytes: integer("bytes").notNull(),
  sha256: text("sha256").notNull(),
  plugins: jsonb("plugins").$type<Plugin[]>().notNull(),
  createdAt: createdAt(),
});

export type ScriptFileStatus = "running" | "ready" | "failed";

/** Uploaded scripts. The file is stored in Garage as {scriptId}.gh|.ghx; the name is unique so the UI can show
 *  names instead of IDs. `runId` is the upload pipeline run (base if missing → script → template). */
export const scriptFiles = pgTable(
  "script_files",
  {
    scriptId: uuid("script_id").primaryKey(),
    fileName: text("file_name").notNull(),
    sub: text("sub").notNull(),
    status: text("status").$type<ScriptFileStatus>().notNull().default("running"),
    runId: text("run_id"),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("script_files_file_name").on(t.fileName)],
);

/** Stage 3 outcomes: templates a solve can boot from. `key` is the API's imageKey. */
export const images = pgTable("images", {
  key: text("key").primaryKey(),
  scriptId: uuid("script_id").notNull(),
  packages: jsonb("packages").$type<Pkg[]>().notNull(),
  createdAt: createdAt(),
});

export type BatchStatus = "open" | "running" | "completed" | "completed_with_errors" | "failed";

export const batches = pgTable("batches", {
  id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  sub: text("sub").notNull(),
  imageKey: text("image_key").notNull(),
  concurrency: integer("concurrency").notNull(), // max solve sandboxes running at once
  status: text("status").$type<BatchStatus>().notNull().default("open"),
  createdAt: createdAt(),
});

export type PayloadStatus = "pending" | "running" | "succeeded" | "failed";

export const batchPayloads = pgTable(
  "batch_payloads",
  {
    batchId: uuid("batch_id").notNull().references(() => batches.id, { onDelete: "cascade" }),
    n: integer("n").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: text("status").$type<PayloadStatus>().notNull().default("pending"),
    runId: text("run_id"),
    result: jsonb("result"),
    error: text("error"),
    durationMs: integer("duration_ms"),
  },
  (t) => [primaryKey({ columns: [t.batchId, t.n] })],
);

export type RunKind = "base" | "script" | "image" | "solve" | "pipeline";
export type RunStatus = "running" | "succeeded" | "failed";

/** One row per API workflow run started from the UI: outcome, plus the timings for analytics and billing. */
export const runs = pgTable(
  "runs",
  {
    runId: text("run_id").primaryKey(), // the API's workflow runId
    sub: text("sub").notNull(),
    kind: text("kind").$type<RunKind>().notNull(),
    scriptId: uuid("script_id"),
    imageKey: text("image_key"),
    batchId: uuid("batch_id").references(() => batches.id, { onDelete: "set null" }),
    n: integer("n"),
    status: text("status").$type<RunStatus>().notNull().default("running"),
    error: text("error"),
    result: jsonb("result"),
    sandboxBootMs: integer("sandbox_boot_ms"),
    rhinoStartupMs: integer("rhino_startup_ms"),
    solveMs: integer("solve_ms"),
    totalMs: integer("total_ms"),
    computeStartedAt: timestamp("compute_started_at", { withTimezone: true }),
    computeEndedAt: timestamp("compute_ended_at", { withTimezone: true }),
    createdAt: createdAt(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("runs_sub_created").on(t.sub, t.createdAt.desc())],
);

export type Run = typeof runs.$inferSelect;
export type Batch = typeof batches.$inferSelect;
