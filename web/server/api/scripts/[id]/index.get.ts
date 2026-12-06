export default defineEventHandler(async (event) => {
  await requireUser(event);
  const [script] = await useDb()`select script_id as "ScriptId", bytes, sha256, plugins, created_at as "createdAt"
    from scripts where script_id = ${getRouterParam(event, "id")!}`;
  if (!script) throw createError({ statusCode: 404, statusMessage: "script not downloaded from this UI yet" });
  return script;
});
