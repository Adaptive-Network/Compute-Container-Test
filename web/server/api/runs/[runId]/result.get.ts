export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const row = await syncRun(user, getRouterParam(event, "runId")!);
  if (row.status === "running") {
    setResponseStatus(event, 202);
    return { status: "running" };
  }
  return { status: row.status, result: row.result, error: row.error };
});
