// Stage 3 (the template). Body: { packages: [{ name, version }], force? }. Returns { imageKey, runId } or { imageKey, cached }.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const scriptId = getRouterParam(event, "id")!;
  const { packages = [], force } = await readBody<{ packages?: { name: string; version: string }[]; force?: boolean }>(event);
  const { data } = await computeApi<{ imageKey: string; runId?: string; cached?: boolean }>(user, `/scripts/${scriptId}/plugins${force ? "?force=true" : ""}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ packages }),
  });
  if (data.runId) {
    await insertRun(user, data.runId, "image", { scriptId, imageKey: data.imageKey });
  } else {
    await useDb()`insert into images (key, script_id, packages) values (${data.imageKey}, ${scriptId}, ${useDb().json(packages as never)})
      on conflict (key) do nothing`;
  }
  return data;
});
