import { desc, eq } from "drizzle-orm";
import { images } from "../../../db/schema";

export default defineEventHandler(async (event) => {
  await requireUser(event);
  return useDb()
    .select({ imageKey: images.key, packages: images.packages, createdAt: images.createdAt })
    .from(images)
    .where(eq(images.scriptId, getRouterParam(event, "id")!))
    .orderBy(desc(images.createdAt));
});
