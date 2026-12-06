// Body: { imageKey, concurrency? }. A batch is a list of payloads solved as separate solves, `concurrency` at a time.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const { imageKey, concurrency = 4 } = await readBody<{ imageKey?: string; concurrency?: number }>(event);
  if (!imageKey) throw createError({ statusCode: 400, statusMessage: "imageKey is required" });
  const c = Math.max(1, Math.min(Math.floor(Number(concurrency)) || 4, 20));
  const [batch] = await useDb()`insert into batches (sub, image_key, concurrency) values (${user.sub}, ${imageKey}, ${c}) returning id`;
  setResponseStatus(event, 201);
  return { batchId: batch!.id };
});
