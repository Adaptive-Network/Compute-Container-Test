// Body: { payload } or { payloads: [...] }. Only while the batch is open.
import { count, eq, max } from "drizzle-orm";
import { batchPayloads } from "../../../db/schema";

const MAX_PAYLOADS = 500;

export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const batch = await ownedBatch(user.sub, getRouterParam(event, "id"));
  if (batch.status !== "open") throw createError({ statusCode: 409, statusMessage: "batch already started" });
  const body = await readBody<{ payload?: unknown; payloads?: unknown[] }>(event);
  const list = (Array.isArray(body.payloads) ? body.payloads : [body.payload]).map(payloadOf);
  const db = useDb();
  const [stats] = await db.select({ total: count(), last: max(batchPayloads.n) }).from(batchPayloads).where(eq(batchPayloads.batchId, batch.id));
  if ((stats?.total ?? 0) + list.length > MAX_PAYLOADS) throw createError({ statusCode: 409, statusMessage: `a batch holds at most ${MAX_PAYLOADS} payloads` });
  const next = stats?.last == null ? 0 : stats.last + 1;
  await db.insert(batchPayloads).values(list.map((payload, i) => ({ batchId: batch.id, n: next + i, payload })));
  setResponseStatus(event, 201);
  return { payloadIds: list.map((_, i) => next + i) };
});
