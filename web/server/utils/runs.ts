// Run lifecycle on the UI side. The API only knows workflow runs; this file turns their outcomes into rows:
// scripts, images (templates), solve timings and batch payload results. Batches are N solves, each in its own
// sandbox, started by pumpBatch with at most `concurrency` running at once.
import type { ImageOutcome, ScriptOutcome, SolveOutcome } from "../../../src/events";
import type { User } from "./auth";

type ApiRun = { runId: string; status: string; outcome?: unknown };
type Outcome = { status: "succeeded" | "failed"; error?: string };

export async function insertRun(user: User, runId: string, kind: string, extra: { scriptId?: string; imageKey?: string; batchId?: string; n?: number } = {}) {
  await useDb()`insert into runs (run_id, sub, kind, script_id, image_key, batch_id, n)
    values (${runId}, ${user.sub}, ${kind}, ${extra.scriptId ?? null}, ${extra.imageKey ?? null}, ${extra.batchId ?? null}, ${extra.n ?? null})`;
}

export async function ownedRun(user: User, runId: string) {
  const [row] = await useDb()`select * from runs where run_id = ${runId} and sub = ${user.sub}`;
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
  await insertRun(user, data.runId, "solve", { imageKey, batchId: batch?.batchId, n: batch?.n });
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
  if (row.batch_id) await pumpBatch(user, row.batch_id);
  return ownedRun(user, runId);
}

async function applyOutcome(row: Record<string, any>, outcome: Outcome) {
  const sql = useDb();
  await sql.begin(async (tx) => {
    // Only the first sync that sees the outcome applies it.
    const [claimed] = await tx`update runs set status = ${outcome.status}, error = ${outcome.error ?? null}, finished_at = now()
      where run_id = ${row.run_id} and status = 'running' returning run_id`;
    if (!claimed) return;

    if (row.kind === "script" && outcome.status === "succeeded") {
      const o = outcome as Extract<ScriptOutcome, { status: "succeeded" }>;
      await tx`insert into scripts (script_id, bytes, sha256, plugins) values (${o.ScriptId}, ${o.bytes}, ${o.sha256}, ${tx.json(o.plugins as never)})
        on conflict (script_id) do update set bytes = excluded.bytes, sha256 = excluded.sha256, plugins = excluded.plugins, created_at = now()`;
    }
    if (row.kind === "image" && outcome.status === "succeeded") {
      const o = outcome as Extract<ImageOutcome, { status: "succeeded" }>;
      await tx`insert into images (key, script_id, packages) values (${o.imageKey}, ${row.script_id}, ${tx.json(o.packages as never)})
        on conflict (key) do update set packages = excluded.packages, created_at = now()`;
    }
    if (row.kind === "solve") {
      const o = outcome as SolveOutcome;
      const t = o.timings ?? {};
      const result = o.status === "succeeded" ? tx.json(o.result as never) : null;
      await tx`update runs set result = ${result},
          sandbox_boot_ms = ${t.sandboxBootMs ?? null}, rhino_startup_ms = ${t.rhinoStartupMs ?? null},
          solve_ms = ${t.solveMs ?? null}, total_ms = ${t.totalMs ?? null},
          compute_started_at = ${o.computeStartedAt ?? null}, compute_ended_at = ${o.computeEndedAt ?? null}
        where run_id = ${row.run_id}`;
      if (row.batch_id) {
        await tx`update batch_payloads set status = ${o.status}, result = ${result}, error = ${o.status === "failed" ? o.error : null},
            duration_ms = ${t.solveMs ?? null}
          where batch_id = ${row.batch_id} and n = ${row.n}`;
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
  const sql = useDb();
  const [batch] = await sql`select * from batches where id = ${batchId} and sub = ${user.sub}`;
  if (!batch || batch.status !== "running") return;

  const toStart = await sql.begin(async (tx) => {
    const [{ running }] = (await tx`select count(*)::int as running from batch_payloads
      where batch_id = ${batchId} and status = 'running'`) as unknown as [{ running: number }];
    const slots = batch.concurrency - running;
    if (slots <= 0) return [];
    return tx`update batch_payloads set status = 'running'
      where (batch_id, n) in (select batch_id, n from batch_payloads where batch_id = ${batchId} and status = 'pending'
        order by n limit ${slots} for update skip locked)
      returning n, payload`;
  });

  for (const p of toStart) {
    try {
      const runId = await startSolve(user, batch.image_key, p.payload, { batchId, n: p.n });
      await sql`update batch_payloads set run_id = ${runId} where batch_id = ${batchId} and n = ${p.n}`;
    } catch (e) {
      await sql`update batch_payloads set status = 'failed', error = ${(e as Error).message} where batch_id = ${batchId} and n = ${p.n}`;
    }
  }

  const [left] = await sql`select count(*) filter (where status in ('pending', 'running'))::int as open,
      count(*) filter (where status = 'failed')::int as failed from batch_payloads where batch_id = ${batchId}`;
  if (left && left.open === 0) {
    await sql`update batches set status = ${left.failed ? "completed_with_errors" : "completed"} where id = ${batchId} and status = 'running'`;
  }
}
