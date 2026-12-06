export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const { data } = await computeApi<{ runId: string }>(user, "/images/base", { method: "POST" });
  await insertRun(user, data.runId, "base");
  return data;
});
