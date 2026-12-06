import { eq } from "drizzle-orm";
import { scripts } from "../../../db/schema";

export default defineEventHandler(async (event) => {
  await requireUser(event);
  const script = await useDb().query.scripts.findFirst({ where: eq(scripts.scriptId, getRouterParam(event, "id")!) });
  if (!script) throw createError({ statusCode: 404, statusMessage: "script not downloaded from this UI yet" });
  const { scriptId, ...rest } = script;
  return { ScriptId: scriptId, ...rest };
});
