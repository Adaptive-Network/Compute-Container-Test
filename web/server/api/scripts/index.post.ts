// Stage 2. Body: { ScriptId, force? }. Returns { runId } while downloading, or the stored script if cached.
import { eq } from "drizzle-orm";
import { scripts } from "../../db/schema";

export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const { ScriptId, force } = await readBody<{ ScriptId?: string; force?: boolean }>(event);
  const { data } = await computeApi<{ ScriptId: string; runId?: string; cached?: boolean }>(user, `/scripts${force ? "?force=true" : ""}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ScriptId }),
  });
  if (data.runId) {
    await insertRun(user, data.runId, "script", { scriptId: data.ScriptId });
    return { ScriptId: data.ScriptId, runId: data.runId };
  }
  const script = await useDb().query.scripts.findFirst({ where: eq(scripts.scriptId, data.ScriptId) });
  return { ScriptId: data.ScriptId, cached: true, script: script ?? null };
});
