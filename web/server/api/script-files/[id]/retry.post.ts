// Starts the upload pipeline again for a stored script (the file is still in Garage): Retry after a failure, or
// Rebuild a ready one, e.g. on a new BASE_VERSION. Both stages are rebuilt; the base only if it's missing.
import { and, eq } from "drizzle-orm";
import { scriptFiles } from "../../../db/schema";

export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const scriptId = getRouterParam(event, "id")!;
  const where = and(eq(scriptFiles.scriptId, scriptId), eq(scriptFiles.sub, user.sub));
  const file = await useDb().query.scriptFiles.findFirst({ where });
  if (!file) throw createError({ statusCode: 404, statusMessage: "upload not found" });
  if (file.status === "running") throw createError({ statusCode: 409, statusMessage: "its pipeline is still running" });
  const { data } = await computeApi<{ runId: string }>(user, `/scripts/${scriptId}/pipeline`, { method: "POST" });
  await insertRun(user, data.runId, "pipeline", { scriptId });
  await useDb().update(scriptFiles).set({ runId: data.runId, status: "running", error: null }).where(where);
  return { ScriptId: scriptId, runId: data.runId };
});
