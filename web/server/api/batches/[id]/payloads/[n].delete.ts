export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const batch = await ownedBatch(user.sub, getRouterParam(event, "id"));
  if (batch.status !== "open") throw createError({ statusCode: 409, statusMessage: "batch already started" });
  const [gone] = await useDb()`delete from batch_payloads where batch_id = ${batch.id} and n = ${Number(getRouterParam(event, "n"))} returning n`;
  if (!gone) throw createError({ statusCode: 404, statusMessage: "payload not found" });
  setResponseStatus(event, 204);
  return null;
});
