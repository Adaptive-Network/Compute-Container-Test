// Locks the batch and starts the first `concurrency` solves; polling GET /api/batches/:id starts the rest.
import { and, eq, exists } from "drizzle-orm";
import { batches, batchPayloads } from "../../../db/schema";

export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const batch = await ownedBatch(user.sub, getRouterParam(event, "id"));
  const db = useDb();
  const locked = await db.update(batches).set({ status: "running" })
    .where(and(
      eq(batches.id, batch.id),
      eq(batches.status, "open"),
      exists(db.select().from(batchPayloads).where(eq(batchPayloads.batchId, batch.id))),
    ))
    .returning({ id: batches.id });
  if (!locked.length) throw createError({ statusCode: 409, statusMessage: "batch is not open or has no payloads" });
  await pumpBatch(user, batch.id);
  setResponseStatus(event, 202);
  return { batchId: batch.id, status: "running" };
});
