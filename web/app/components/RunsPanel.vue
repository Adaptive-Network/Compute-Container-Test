<script setup lang="ts">
// Recent runs (from the UI database) with their timings, plus waiting-for-Rhino vs solve analytics per template.
type RunRow = {
  runId: string; kind: string; status: string; imageKey: string | null; createdAt: string;
  rhinoStartupMs: number | null; solveMs: number | null; totalMs: number | null;
};
type Stat = {
  imageKey: string; solves: number; avgSandboxBootMs: number | null; avgRhinoStartupMs: number | null;
  avgSolveMs: number | null; p95SolveMs: number | null; avgTotalMs: number | null; computeSeconds: number | null;
};

const { api } = useApi();
const onError = useErrorToast();
const runs = ref<RunRow[]>([]);
const stats = ref<Stat[]>([]);
const lookup = ref("");
const current = ref("");

async function refresh() {
  try {
    [runs.value, stats.value] = await Promise.all([api<RunRow[]>("/runs"), api<Stat[]>("/analytics")]);
    if (!current.value && runs.value[0]) current.value = runs.value[0].runId;
  } catch (e) {
    onError(e);
  }
}
const open = () => {
  if (lookup.value.trim()) current.value = lookup.value.trim();
};
const share = (s: Stat) => {
  const wait = s.avgRhinoStartupMs ?? 0, solve = s.avgSolveMs ?? 0;
  return wait + solve ? Math.round((wait / (wait + solve)) * 100) : 0;
};
onMounted(refresh);
</script>

<template>
  <div class="space-y-4">
    <UCard>
      <template #header>
        <div class="flex items-center gap-2">
          <h2 class="font-semibold">Waiting for Rhino vs solving</h2>
          <span class="text-sm text-muted">averages over your successful solves</span>
          <UTooltip text="Reload the run list and the analytics">
            <UButton class="ml-auto" icon="i-lucide-refresh-cw" color="neutral" variant="ghost" aria-label="Refresh" @click="refresh" />
          </UTooltip>
        </div>
      </template>
      <div v-if="stats.length" class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="text-left text-muted">
            <tr>
              <th class="py-1 pr-3 font-medium"><UTooltip text="The template (imageKey) the solves booted from"><span>Template</span></UTooltip></th>
              <th class="py-1 pr-3 text-right font-medium"><UTooltip text="Successful solves counted"><span>Solves</span></UTooltip></th>
              <th class="py-1 pr-3 text-right font-medium"><UTooltip text="Average time to create the solve sandbox from the template"><span>Sandbox boot</span></UTooltip></th>
              <th class="py-1 pr-3 text-right font-medium"><UTooltip text="Average time from launching rhino.compute until its health check passed"><span>Rhino startup</span></UTooltip></th>
              <th class="py-1 pr-3 text-right font-medium"><UTooltip text="Average /grasshopper call time. On a fresh sandbox this includes Rhino loading in its compute.geometry child."><span>Solve</span></UTooltip></th>
              <th class="py-1 pr-3 text-right font-medium"><UTooltip text="95% of solves were at least this fast"><span>p95 solve</span></UTooltip></th>
              <th class="py-1 pr-3 text-right font-medium"><UTooltip text="Average time from starting the run to having the result"><span>Total</span></UTooltip></th>
              <th class="py-1 font-medium"><UTooltip text="Rhino startup as a share of Rhino startup + solve"><span>Time spent waiting</span></UTooltip></th>
            </tr>
          </thead>
          <tbody class="divide-y divide-default tabular-nums">
            <tr v-for="s in stats" :key="s.imageKey">
              <td class="max-w-56 py-1.5 pr-3 font-mono text-xs"><UTooltip :text="s.imageKey"><span class="block truncate">{{ s.imageKey }}</span></UTooltip></td>
              <td class="py-1.5 pr-3 text-right">{{ s.solves }}</td>
              <td class="py-1.5 pr-3 text-right">{{ ms(s.avgSandboxBootMs) }}</td>
              <td class="py-1.5 pr-3 text-right">{{ ms(s.avgRhinoStartupMs) }}</td>
              <td class="py-1.5 pr-3 text-right">{{ ms(s.avgSolveMs) }}</td>
              <td class="py-1.5 pr-3 text-right">{{ ms(s.p95SolveMs) }}</td>
              <td class="py-1.5 pr-3 text-right">{{ ms(s.avgTotalMs) }}</td>
              <td class="py-1.5">
                <UTooltip :text="`${share(s)}% of the Rhino startup + solve time was spent waiting for Rhino`">
                  <div class="flex items-center gap-2"><UProgress :model-value="share(s)" size="sm" color="neutral" class="w-32" /><span class="text-xs text-muted">{{ share(s) }}%</span></div>
                </UTooltip>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="text-sm text-muted">No successful solves yet.</p>
    </UCard>

    <div class="grid gap-4 lg:grid-cols-3">
      <UCard>
        <template #header><h2 class="font-semibold">Recent runs</h2></template>
        <div class="space-y-3">
          <div class="flex gap-2">
            <UTooltip text="Paste a run ID (wrun_…) to open it. Only your own runs can be opened.">
              <UInput v-model="lookup" placeholder="Run ID" class="flex-1 font-mono" @keydown.enter="open" />
            </UTooltip>
            <UTooltip text="Open this run">
              <UButton icon="i-lucide-search" color="neutral" aria-label="Open run" @click="open" />
            </UTooltip>
          </div>
          <ul class="space-y-1">
            <li v-for="r in runs" :key="r.runId">
              <button
                class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-elevated"
                :class="r.runId === current ? 'bg-elevated' : ''"
                @click="current = r.runId"
              >
                <UTooltip :text="`${r.kind} run: ${STATUS_HELP[r.status] ?? r.status}`">
                  <UBadge v-bind="statusBadge(r.status)" class="w-20 justify-center capitalize">{{ r.kind }}</UBadge>
                </UTooltip>
                <span class="flex-1 truncate font-mono text-xs text-muted">{{ r.runId }}</span>
                <span class="text-xs text-muted">{{ new Date(r.createdAt).toLocaleTimeString() }}</span>
              </button>
            </li>
            <li v-if="!runs.length" class="text-sm text-muted">Runs you start appear here.</li>
          </ul>
        </div>
      </UCard>
      <UCard class="lg:col-span-2">
        <template #header><h2 class="font-semibold">Run details</h2></template>
        <RunView v-if="current" :key="current" :run-id="current" @done="refresh" />
        <p v-else class="text-sm text-muted">Choose a run.</p>
      </UCard>
    </div>
  </div>
</template>
