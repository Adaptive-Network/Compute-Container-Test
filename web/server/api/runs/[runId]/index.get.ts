// Status of one run; stores the outcome the first time the API reports it finished.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const { result, sub, ...row } = await syncRun(user, getRouterParam(event, "runId")!);
  return { ...row, hasResult: result != null };
});
