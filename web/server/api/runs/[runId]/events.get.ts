// Proxies the API's SSE stream (events + logs) for one of the caller's runs. The browser reads it with fetch,
// since EventSource can't send the Authorization header.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const runId = getRouterParam(event, "runId")!;
  await ownedRun(user, runId);
  const lastEventId = getHeader(event, "last-event-id");
  const upstream = await computeApiRaw(user, `/runs/${runId}/events`, { headers: lastEventId ? { "last-event-id": lastEventId } : {} });
  if (!upstream.ok || !upstream.body) throw createError({ statusCode: upstream.status, statusMessage: "event stream unavailable" });
  setHeaders(event, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  return sendStream(event, upstream.body);
});
