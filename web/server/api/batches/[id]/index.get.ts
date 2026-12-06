// Batch status. Polling this also moves the batch along: finished solves are stored and the next payloads start.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  let batch = await ownedBatch(user.sub, getRouterParam(event, "id"));
  const sql = useDb();
  if (batch.status === "running") {
    const running = await sql`select run_id from batch_payloads where batch_id = ${batch.id} and status = 'running' and run_id is not null`;
    for (const r of running) await syncRun(user, r.run_id).catch(() => {});
    await pumpBatch(user, batch.id);
    batch = await ownedBatch(user.sub, batch.id);
  }
  // preview: "Param: item, item · Param: item", each param's items cut to 80 chars, so large payloads stay cheap.
  const payloads = await sql`select n as "payloadId", status, run_id as "runId", error, duration_ms as "durationMs",
      (select string_agg((v->>'ParamName') || ': ' || left(coalesce((
          select string_agg(item->>'data', ', ') from jsonb_each(v->'InnerTree') b, jsonb_array_elements(b.value) item), ''), 80), ' · ')
        from jsonb_array_elements(case when jsonb_typeof(payload->'values') = 'array' then payload->'values' else '[]'::jsonb end) v) as preview
    from batch_payloads where batch_id = ${batch.id} order by n`;
  return { batchId: batch.id, imageKey: batch.image_key, status: batch.status, concurrency: batch.concurrency, payloads };
});
