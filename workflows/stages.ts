// Durable workflows for the long-running stages. Workflow bodies only orchestrate; all I/O happens in steps.
import { sleep } from "workflow";
import { sql } from "../src/db.ts";
import * as S from "../src/sandbox.ts";

type Done = { done: true; exitCode: number; stdout: string; stderr: string };

async function waitForCommand(name: string, cmdId: string): Promise<Done> {
  for (;;) {
    const s = await checkCommand(name, cmdId);
    if (s.done) return s;
    await sleep("15s");
  }
}

// ---- Stage 1 -------------------------------------------------------------------

export async function baseBuild(runId: string) {
  "use workflow";
  const { name, cmdId } = await startBaseStep(runId);
  const res = await waitForCommand(name, cmdId);
  await finishBaseStep(runId, name, res);
  return { ok: res.exitCode === 0 };
}

async function startBaseStep(runId: string) {
  "use step";
  const started = await S.startBase();
  await sql`update runs set sandbox = ${started.name}, cmd_id = ${started.cmdId} where id = ${runId}`;
  return started;
}

async function checkCommand(name: string, cmdId: string) {
  "use step";
  return S.commandStatus(name, cmdId);
}

async function finishBaseStep(runId: string, name: string, res: Done) {
  "use step";
  const ok = res.exitCode === 0;
  if (!ok) console.error(`[base ${runId}] install failed (exit ${res.exitCode}):
${res.stderr || res.stdout}`);
  await S.finishStage(name, ok);
  await sql`update runs set status = ${ok ? "completed" : "failed"}, error = ${ok ? null : res.stderr || res.stdout} where id = ${runId}`;
}

// ---- Stages 4 + 5: multisolve --------------------------------------------------------

export async function multisolve(runId: string, batchId: string) {
  "use workflow";
  const name = `batch-${batchId}`;
  try {
    const cmdId = await bootBatch(runId, batchId, name);
    await waitForCommand(name, cmdId);
    const summary = await collectStep(runId, batchId, name);
    await callbackStep(batchId, name, summary);
    await stopStep(name);
    return summary;
  } catch (e) {
    await failStep(runId, batchId, name, String(e));
    throw e;
  }
}

async function bootBatch(runId: string, batchId: string, name: string) {
  "use step";
  const [batch] = await sql`select b.image_key, s.path from batches b join images i on i.key = b.image_key
    join scripts s on s.script_id = i.script_id where b.id = ${batchId}`;
  const payloads = await sql`select n, payload from batch_payloads where batch_id = ${batchId} order by n`;
  await sql`update runs set compute_started_at = now() where id = ${runId}`;
  const cmdId = await S.startBatch(name, batch.image_key, batch.path, payloads.map((p) => ({ n: p.n, values: p.payload.values })));
  await sql`update runs set sandbox = ${name}, cmd_id = ${cmdId} where id = ${runId}`;
  return cmdId;
}

async function collectStep(runId: string, batchId: string, name: string) {
  "use step";
  const rows = await sql`select n from batch_payloads where batch_id = ${batchId} order by n`;
  const results = await S.collectBatch(name, rows.map((r) => r.n));
  for (const r of results) {
    await sql`update batch_payloads set status = ${r.ok ? "succeeded" : "failed"}, result = ${r.result === null ? null : sql.json(r.result as never)},
      error = ${r.error}, duration_ms = ${r.durationMs} where batch_id = ${batchId} and n = ${r.n}`;
  }
  const failed = results.filter((r) => !r.ok).length;
  const status = failed ? "completed_with_errors" : "completed";
  const [run] = await sql`update runs set compute_ended_at = now(), status = 'completed' where id = ${runId}
    returning extract(epoch from (compute_ended_at - compute_started_at)) * 1000 as ms`;
  const [b] = await sql`update batches set status = ${status} where id = ${batchId}
    returning (select script_id from images where key = batches.image_key) as script_id`;
  return {
    event: "batch.completed", batchId, ScriptId: b.script_id as string, status,
    total: results.length, succeeded: results.length - failed, failed, durationMs: Math.round(Number(run.ms)),
  };
}

async function callbackStep(batchId: string, name: string, summary: object) {
  "use step";
  if (!process.env.CALLBACK_URL) return;
  const delivery = await S.sendCallback(name, batchId, summary);
  await sql`update batches set callback = ${sql.json(delivery)} where id = ${batchId}`;
}

async function stopStep(name: string) {
  "use step";
  await (await S.getBox(name)).stop();
}

async function failStep(runId: string, batchId: string, name: string, error: string) {
  "use step";
  await sql`update runs set status = 'failed', error = ${error}, compute_ended_at = coalesce(compute_ended_at, now()) where id = ${runId}`;
  await sql`update batches set status = 'failed' where id = ${batchId}`;
  if (process.env.CALLBACK_URL) {
    const delivery = await S.sendCallback(name, batchId, { event: "batch.failed", batchId, status: "failed" }).catch(() => ({ status: "failed", lastStatusCode: null }));
    await sql`update batches set callback = ${sql.json(delivery)} where id = ${batchId}`;
  }
  await S.getBox(name).then((b) => b.stop()).catch(() => {});
}
