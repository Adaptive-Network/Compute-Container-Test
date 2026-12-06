// Run lifecycle on the UI side. The API only knows workflow runs; this file turns their outcomes into rows:
// scripts, images (templates), upload pipelines, solve timings and batch payload results. Batches are N solves, each in its own
// sandbox, started by pumpBatch with at most `concurrency` running at once.
import { and, asc, count, eq, inArray, sql } from "drizzle-orm";
import type { ImageOutcome, PipelineOutcome, ScriptOutcome, SolveOutcome } from "../../../src/events";
import { batches, batchPayloads, images, runs, scriptFiles, scripts, type Run, type RunKind } from "../db/schema";
import type { User } from "./auth";

type ApiRun = { runId: string; status: string; outcome?: unknown };
type Outcome = { status: "succeeded" | "failed"; error?: string };

export async function insertRun(user: User, runId: string, kind: RunKind, extra: { scriptId?: string; imageKey?: string; batchId?: string; n?: number } = {}) {
  await useDb().insert(runs).values({ runId, sub: user.sub, kind, ...extra });
}

export async function ownedRun(user: User, runId: string) {
  const row = await useDb().query.runs.findFirst({ where: and(eq(runs.runId, runId), eq(runs.sub, user.sub)) });
  if (!row) throw createError({ statusCode: 404, statusMessage: "run not found" });
  return row;
}

/** Starts one solve. `payload` is sent to the API as raw JSON text; the API forwards it to Compute untouched. */
export async function startSolve(user: User, imageKey: string, payload: unknown, batch?: { batchId: string; n: number }) {
  const { data } = await computeApi<{ runId: string }>(user, `/solves?imageKey=${encodeURIComponent(imageKey)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  await insertRun(user, data.runId, "solve", { imageKey, ...batch });
  return data.runId;
}

/** Checks a running run with the API and, once it has finished, stores its outcome. Returns the current row. */
export async function syncRun(user: User, runId: string) {
  const row = await ownedRun(user, runId);
  if (row.status !== "running") return row;

  const { data } = await computeApi<ApiRun>(user, `/runs/${runId}`);
  if (data.status !== "completed" && data.status !== "failed" && data.status !== "cancelled") return row;
  const outcome = (data.status === "completed" ? data.outcome : { status: "failed", error: `workflow ${data.status}` }) as Outcome;
  await applyOutcome(row, outcome);
  if (row.batchId) await pumpBatch(user, row.batchId);
  return ownedRun(user, runId);
}

async function applyOutcome(row: Run, outcome: Outcome) {
  await useDb().transaction(async (tx) => {
    // Only the first sync that sees the outcome applies it.
    const claimed = await tx
      .update(runs)
      .set({ status: outcome.status, error: outcome.error ?? null, finishedAt: new Date() })
      .where(and(eq(runs.runId, row.runId), eq(runs.status, "running")))
      .returning({ runId: runs.runId });
    if (!claimed.length) return;

    if (row.kind === "script" && outcome.status === "succeeded") {
      const o = outcome as Extract<ScriptOutcome, { status: "succeeded" }>;
      const values = { bytes: o.bytes, sha256: o.sha256, plugins: o.plugins };
      await tx.insert(scripts).values({ scriptId: o.ScriptId, ...values })
        .onConflictDoUpdate({ target: scripts.scriptId, set: { ...values, createdAt: new Date() } });
    }
    if (row.kind === "image" && outcome.status === "succeeded") {
      const o = outcome as Extract<ImageOutcome, { status: "succeeded" }>;
      await tx.insert(images).values({ key: o.imageKey, scriptId: row.scriptId!, packages: o.packages })
        .onConflictDoUpdate({ target: images.key, set: { packages: o.packages, createdAt: new Date() } });
    }
    if (row.kind === "pipeline") {
      if (outcome.status === "succeeded") {
        const o = outcome as Extract<PipelineOutcome, { status: "succeeded" }>;
        const values = { bytes: o.bytes, sha256: o.sha256, plugins: o.plugins };
        await tx.insert(scripts).values({ scriptId: o.ScriptId, ...values })
          .onConflictDoUpdate({ target: scripts.scriptId, set: { ...values, createdAt: new Date() } });
        await tx.insert(images).values({ key: o.imageKey, scriptId: o.ScriptId, packages: o.packages })
          .onConflictDoUpdate({ target: images.key, set: { packages: o.packages, createdAt: new Date() } });
      }
      await tx.update(scriptFiles)
        .set({ status: outcome.status === "succeeded" ? "ready" : "failed", error: outcome.error ?? null })
        .where(eq(scriptFiles.runId, row.runId));
    }
    if (row.kind === "solve") {
      const o = outcome as SolveOutcome;
      const t = o.timings ?? {};
      const result = o.status === "succeeded" ? o.result : null;
      await tx.update(runs).set({
        result,
        sandboxBootMs: t.sandboxBootMs ?? null,
        rhinoStartupMs: t.rhinoStartupMs ?? null,
        solveMs: t.solveMs ?? null,
        totalMs: t.totalMs ?? null,
        computeStartedAt: o.computeStartedAt ? new Date(o.computeStartedAt) : null,
        computeEndedAt: o.computeEndedAt ? new Date(o.computeEndedAt) : null,
      }).where(eq(runs.runId, row.runId));
      if (row.batchId && row.n != null) {
        await tx.update(batchPayloads)
          .set({ status: o.status, result, error: o.status === "failed" ? o.error : null, durationMs: t.solveMs ?? null })
          .where(and(eq(batchPayloads.batchId, row.batchId), eq(batchPayloads.n, row.n)));
      }
    }
  });
}

/**
 * Starts pending payloads until `concurrency` solves are running, and closes the batch when nothing is left.
 * Runs whenever a batch is started or polled, so progress needs someone polling (the Batches tab does, every 4 s).
 * SKIP LOCKED keeps two concurrent pumps from starting the same payload.
 */
export async function pumpBatch(user: User, batchId: string) {
  const db = useDb();
  const batch = await db.query.batches.findFirst({ where: and(eq(batches.id, batchId), eq(batches.sub, user.sub)) });
  if (!batch || batch.status !== "running") return;

  const toStart = await db.transaction(async (tx) => {
    const [{ running }] = await tx.select({ running: count() }).from(batchPayloads)
      .where(and(eq(batchPayloads.batchId, batchId), eq(batchPayloads.status, "running"))) as [{ running: number }];
    const slots = batch.concurrency - running;
    if (slots <= 0) return [];
    const next = await tx.select({ n: batchPayloads.n }).from(batchPayloads)
      .where(and(eq(batchPayloads.batchId, batchId), eq(batchPayloads.status, "pending")))
      .orderBy(asc(batchPayloads.n)).limit(slots)
      .for("update", { skipLocked: true });
    if (!next.length) return [];
    return tx.update(batchPayloads).set({ status: "running" })
      .where(and(eq(batchPayloads.batchId, batchId), inArray(batchPayloads.n, next.map((p) => p.n))))
      .returning({ n: batchPayloads.n, payload: batchPayloads.payload });
  });

  for (const p of toStart) {
    const where = and(eq(batchPayloads.batchId, batchId), eq(batchPayloads.n, p.n));
    try {
      const runId = await startSolve(user, batch.imageKey, p.payload, { batchId, n: p.n });
      await db.update(batchPayloads).set({ runId }).where(where);
    } catch (e) {
      await db.update(batchPayloads).set({ status: "failed", error: (e as Error).message }).where(where);
    }
  }

  const [left] = await db.select({
    open: sql<number>`count(*) filter (where ${batchPayloads.status} in ('pending', 'running'))`.mapWith(Number),
    failed: sql<number>`count(*) filter (where ${batchPayloads.status} = 'failed')`.mapWith(Number),
  }).from(batchPayloads).where(eq(batchPayloads.batchId, batchId));
  if (left && left.open === 0) {
    await db.update(batches).set({ status: left.failed ? "completed_with_errors" : "completed" })
      .where(and(eq(batches.id, batchId), eq(batches.status, "running")));
  }
}
