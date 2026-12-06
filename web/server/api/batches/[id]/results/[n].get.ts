import { and, eq } from "drizzle-orm";
import { batchPayloads } from "../../../../db/schema";

export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const batch = await ownedBatch(user.sub, getRouterParam(event, "id"));
  const [p] = await useDb().select({
    status: batchPayloads.status, result: batchPayloads.result, error: batchPayloads.error,
    durationMs: batchPayloads.durationMs, runId: batchPayloads.runId,
  }).from(batchPayloads).where(and(eq(batchPayloads.batchId, batch.id), eq(batchPayloads.n, Number(getRouterParam(event, "n")) || 0)));
  if (!p) throw createError({ statusCode: 404, statusMessage: "payload not found" });
  return p;
});
