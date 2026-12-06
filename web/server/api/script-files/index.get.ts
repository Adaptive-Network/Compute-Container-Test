// Uploaded scripts by file name, newest first, each with its newest template (imageKey) once the pipeline built one.
// The pipeline runs on its own in the API; this stores the outcome of the caller's running uploads as it finds them.
import { and, desc, eq, inArray } from "drizzle-orm";
import { images, scriptFiles } from "../../db/schema";

export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const db = useDb();
  const running = await db.select({ runId: scriptFiles.runId }).from(scriptFiles)
    .where(and(eq(scriptFiles.sub, user.sub), eq(scriptFiles.status, "running")));
  await Promise.all(running.flatMap((r) => (r.runId ? [syncRun(user, r.runId).catch(() => {})] : [])));

  const files = await db.select().from(scriptFiles).orderBy(desc(scriptFiles.createdAt));
  const imgs = files.length
    ? await db.select({ scriptId: images.scriptId, key: images.key }).from(images)
      .where(inArray(images.scriptId, files.map((f) => f.scriptId))).orderBy(desc(images.createdAt))
    : [];
  return files.map(({ sub, ...f }) => ({ ...f, imageKey: imgs.find((i) => i.scriptId === f.scriptId)?.key ?? null }));
});
