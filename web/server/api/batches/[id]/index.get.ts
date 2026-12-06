// Batch status. Polling this also moves the batch along: finished solves are stored and the next payloads start.
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { batchPayloads } from "../../../db/schema";

// "Param: item, item · Param: item", each param's items cut to 80 chars, so large payloads stay cheap to list.
const preview = sql<string | null>`(select string_agg((v->>'ParamName') || ': ' || left(coalesce((
    select string_agg(item->>'data', ', ') from jsonb_each(v->'InnerTree') b, jsonb_array_elements(b.value) item), ''), 80), ' · ')
  from jsonb_array_elements(case when jsonb_typeof(${batchPayloads.payload}->'values') = 'array'
    then ${batchPayloads.payload}->'values' else '[]'::jsonb end) v)`;

export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const db = useDb();
  let batch = await ownedBatch(user.sub, getRouterParam(event, "id"));
  if (batch.status === "running") {
    const running = await db.select({ runId: batchPayloads.runId }).from(batchPayloads)
      .where(and(eq(batchPayloads.batchId, batch.id), eq(batchPayloads.status, "running"), isNotNull(batchPayloads.runId)));
    for (const r of running) await syncRun(user, r.runId!).catch(() => {});
    await pumpBatch(user, batch.id);
    batch = await ownedBatch(user.sub, batch.id);
  }
  const payloads = await db.select({
    payloadId: batchPayloads.n,
    status: batchPayloads.status,
    runId: batchPayloads.runId,
    error: batchPayloads.error,
    durationMs: batchPayloads.durationMs,
    preview,
  }).from(batchPayloads).where(eq(batchPayloads.batchId, batch.id)).orderBy(asc(batchPayloads.n));
  return { batchId: batch.id, imageKey: batch.imageKey, status: batch.status, concurrency: batch.concurrency, payloads };
});
