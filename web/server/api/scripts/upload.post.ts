// Multipart upload, field `file` (.gh or .ghx). Stores it in Garage as {new ScriptId}.{ext}, records the file name
// (unique), and starts the API's upload pipeline: base (if missing) → script → template. Returns { ScriptId, fileName, runId }.
import { eq } from "drizzle-orm";
import { scriptFiles } from "../../db/schema";

export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const part = (await readMultipartFormData(event))?.find((p) => p.name === "file");
  if (!part) throw createError({ statusCode: 400, statusMessage: "send the definition as multipart field `file`" });
  const checked = checkUpload(part.filename, part.data.length);
  if ("error" in checked) throw createError({ statusCode: 400, statusMessage: checked.error });

  const db = useDb();
  const scriptId = crypto.randomUUID();
  try {
    await db.insert(scriptFiles).values({ scriptId, fileName: checked.fileName, sub: user.sub });
  } catch (e) {
    if ((e as { cause?: { code?: string } }).cause?.code === "23505" || (e as { code?: string }).code === "23505")
      throw createError({ statusCode: 409, statusMessage: `A script named "${checked.fileName}" already exists` });
    throw e;
  }

  const where = eq(scriptFiles.scriptId, scriptId);
  try {
    await putScript(`${scriptId}.${checked.ext}`, part.data);
  } catch (e) {
    await db.delete(scriptFiles).where(where); // nothing stored, so free the name again
    throw e;
  }

  try {
    const { data } = await computeApi<{ runId: string }>(user, `/scripts/${scriptId}/pipeline`, { method: "POST" });
    await insertRun(user, data.runId, "pipeline", { scriptId });
    await db.update(scriptFiles).set({ runId: data.runId }).where(where);
    return { ScriptId: scriptId, fileName: checked.fileName, runId: data.runId };
  } catch (e) {
    // The file is kept: the pipeline can be retried from the upload list.
    await db.update(scriptFiles).set({ status: "failed", error: (e as Error).message }).where(where);
    throw e;
  }
});
