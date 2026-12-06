// The caller's recent runs, with timings (no results: fetch those per run).
import { desc, eq, getTableColumns } from "drizzle-orm";
import { runs } from "../../db/schema";

export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const { result, sub, ...columns } = getTableColumns(runs);
  return useDb().select(columns).from(runs).where(eq(runs.sub, user.sub)).orderBy(desc(runs.createdAt)).limit(50);
});
