// Status of one run; stores the outcome the first time the API reports it finished.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const row = await syncRun(user, getRouterParam(event, "runId")!);
  const { result, sub, ...rest } = row;
  return { ...rest, hasResult: result != null };
});
