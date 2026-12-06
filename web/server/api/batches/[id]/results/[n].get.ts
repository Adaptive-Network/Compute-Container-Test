export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const batch = await ownedBatch(user.sub, getRouterParam(event, "id"));
  const [p] = await useDb()`select status, result, error, duration_ms as "durationMs", run_id as "runId" from batch_payloads
    where batch_id = ${batch.id} and n = ${Number(getRouterParam(event, "n")) || 0}`;
  if (!p) throw createError({ statusCode: 404, statusMessage: "payload not found" });
  return p;
});
