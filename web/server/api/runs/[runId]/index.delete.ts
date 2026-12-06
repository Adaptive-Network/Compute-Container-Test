export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const runId = getRouterParam(event, "runId")!;
  await ownedRun(user, runId);
  const { data } = await computeApi(user, `/runs/${runId}`, { method: "DELETE" });
  return data;
});
