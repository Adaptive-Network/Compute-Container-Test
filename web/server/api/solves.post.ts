// Body: { imageKey, payload }. Starts one solve in a fresh sandbox and returns { runId } immediately.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const { imageKey, payload } = await readBody<{ imageKey?: string; payload?: unknown }>(event);
  if (!imageKey) throw createError({ statusCode: 400, statusMessage: "imageKey is required" });
  return { runId: await startSolve(user, imageKey, payloadOf(payload)) };
});
