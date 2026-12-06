import { and, eq } from "drizzle-orm";
import { batchPayloads } from "../../../../db/schema";

export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const batch = await ownedBatch(user.sub, getRouterParam(event, "id"));
  if (batch.status !== "open") throw createError({ statusCode: 409, statusMessage: "batch already started" });
  const gone = await useDb().delete(batchPayloads)
    .where(and(eq(batchPayloads.batchId, batch.id), eq(batchPayloads.n, Number(getRouterParam(event, "n")))))
    .returning({ n: batchPayloads.n });
  if (!gone.length) throw createError({ statusCode: 404, statusMessage: "payload not found" });
  setResponseStatus(event, 204);
  return null;
});
