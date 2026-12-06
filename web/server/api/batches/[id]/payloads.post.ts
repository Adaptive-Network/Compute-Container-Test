// Body: { payload } or { payloads: [...] }. Only while the batch is open.
const MAX_PAYLOADS = 500;

export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const batch = await ownedBatch(user.sub, getRouterParam(event, "id"));
  if (batch.status !== "open") throw createError({ statusCode: 409, statusMessage: "batch already started" });
  const body = await readBody<{ payload?: unknown; payloads?: unknown[] }>(event);
  const list = (Array.isArray(body.payloads) ? body.payloads : [body.payload]).map(payloadOf);
  const sql = useDb();
  const [{ count }] = (await sql`select count(*)::int as count from batch_payloads where batch_id = ${batch.id}`) as unknown as [{ count: number }];
  if (count + list.length > MAX_PAYLOADS) throw createError({ statusCode: 409, statusMessage: `a batch holds at most ${MAX_PAYLOADS} payloads` });
  const [{ next }] = (await sql`select coalesce(max(n) + 1, 0)::int as next from batch_payloads where batch_id = ${batch.id}`) as unknown as [{ next: number }];
  await sql`insert into batch_payloads ${sql(list.map((payload, i) => ({ batch_id: batch.id, n: next + i, payload: sql.json(payload as never) })))}`;
  setResponseStatus(event, 201);
  return { payloadIds: list.map((_, i) => next + i) };
});
