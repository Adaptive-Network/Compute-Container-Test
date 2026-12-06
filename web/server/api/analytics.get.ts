// Waiting for Rhino vs solving, per template, for the caller's successful solves.
import { and, count, desc, eq, sql } from "drizzle-orm";
import { runs } from "../db/schema";

const avgInt = (col: typeof runs.sandboxBootMs) => sql<number | null>`round(avg(${col}))::int`;

export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const solves = count();
  return useDb().select({
    imageKey: runs.imageKey,
    solves,
    avgSandboxBootMs: avgInt(runs.sandboxBootMs),
    avgRhinoStartupMs: avgInt(runs.rhinoStartupMs),
    avgSolveMs: avgInt(runs.solveMs),
    p95SolveMs: sql<number | null>`percentile_cont(0.95) within group (order by ${runs.solveMs})::int`,
    avgTotalMs: avgInt(runs.totalMs),
    computeSeconds: sql<number | null>`round(sum(extract(epoch from (${runs.computeEndedAt} - ${runs.computeStartedAt}))))::int`,
  }).from(runs)
    .where(and(eq(runs.sub, user.sub), eq(runs.kind, "solve"), eq(runs.status, "succeeded")))
    .groupBy(runs.imageKey)
    .orderBy(desc(solves));
});
