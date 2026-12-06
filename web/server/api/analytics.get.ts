// Waiting for Rhino vs solving, per template, for the caller's successful solves.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  return useDb()`select image_key as "imageKey", count(*)::int as solves,
      round(avg(sandbox_boot_ms))::int as "avgSandboxBootMs",
      round(avg(rhino_startup_ms))::int as "avgRhinoStartupMs",
      round(avg(solve_ms))::int as "avgSolveMs",
      percentile_cont(0.95) within group (order by solve_ms)::int as "p95SolveMs",
      round(avg(total_ms))::int as "avgTotalMs",
      round(sum(extract(epoch from (compute_ended_at - compute_started_at))))::int as "computeSeconds"
    from runs where sub = ${user.sub} and kind = 'solve' and status = 'succeeded'
    group by image_key order by solves desc`;
});
