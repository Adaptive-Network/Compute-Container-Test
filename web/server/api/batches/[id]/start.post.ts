// Locks the batch and starts the first `concurrency` solves; polling GET /api/batches/:id starts the rest.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const batch = await ownedBatch(user.sub, getRouterParam(event, "id"));
  const [locked] = await useDb()`update batches set status = 'running' where id = ${batch.id} and status = 'open'
    and exists (select 1 from batch_payloads where batch_id = ${batch.id}) returning id`;
  if (!locked) throw createError({ statusCode: 409, statusMessage: "batch is not open or has no payloads" });
  await pumpBatch(user, batch.id);
  setResponseStatus(event, 202);
  return { batchId: batch.id, status: "running" };
});
