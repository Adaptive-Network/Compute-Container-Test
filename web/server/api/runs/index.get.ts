// The caller's recent runs, with timings (no results: fetch those per run).
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  return useDb()`select run_id as "runId", kind, script_id as "scriptId", image_key as "imageKey", batch_id as "batchId", n,
      status, error, sandbox_boot_ms as "sandboxBootMs", rhino_startup_ms as "rhinoStartupMs", solve_ms as "solveMs",
      total_ms as "totalMs", compute_started_at as "computeStartedAt", compute_ended_at as "computeEndedAt",
      created_at as "createdAt", finished_at as "finishedAt"
    from runs where sub = ${user.sub} order by created_at desc limit 50`;
});
