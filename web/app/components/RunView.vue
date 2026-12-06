<script setup lang="ts">
import type { Run, RunEvent } from "~/composables/useApi";

// One run: live event timeline and logs (SSE), status, timings (waiting for Rhino vs solving), Compute uptime,
// and for solves the outputs once finished. Emits `done` with the stored row when the run finishes.
const props = defineProps<{ runId: string }>();
const emit = defineEmits<{ done: [run: Run] }>();
const { api } = useApi();
const run = ref<Run | null>(null);
const outputs = ref<{ name: string; items: string[] }[] | null>(null);
const loadError = ref("");
const showLogs = ref(false);
const { events, ended, connect, stop } = useRunEvents(() => props.runId);
let timer: ReturnType<typeof setTimeout> | undefined;

const milestones = computed(() => events.value.filter((e) => e.type !== "Log"));
const logs = computed(() => events.value.flatMap((e) => (e.type === "Log" ? [`[${e.source}] ${e.line}`] : [])));
const t0 = computed(() => events.value[0]?.timestamp ?? 0);

const LABELS: Record<RunEvent["type"], string> = {
  StageStarted: "Stage started", StageFinished: "Stage finished", SandboxReady: "Sandbox ready",
  RhinoStarting: "Rhino starting", RhinoReady: "Rhino ready", SolveStarted: "Script starting",
  SolveFinished: "Script finished", SolveFailed: "Script failed", Log: "Log", Failed: "Failed",
};
const detail = (e: RunEvent) =>
  e.type === "StageStarted" || e.type === "StageFinished" ? e.step
  : e.type === "SandboxReady" ? e.sandbox
  : e.type === "RhinoReady" ? `startup ${ms(e.startupMs)}`
  : e.type === "SolveFinished" ? `solve ${ms(e.durationMs)}`
  : e.type === "SolveFailed" || e.type === "Failed" ? e.error
  : "";
const EVENT_HELP: Record<RunEvent["type"], string> = {
  StageStarted: "A build stage started",
  StageFinished: "A build stage finished and its snapshot was saved",
  SandboxReady: "A sandbox was created (from the image or a snapshot) with its network policy set",
  RhinoStarting: "rhino.compute is being launched inside the sandbox",
  RhinoReady: "rhino.compute answers its health check. Rhino itself loads in a child process on the first solve request.",
  SolveStarted: "The payload was sent to Compute (/grasshopper)",
  SolveFinished: "Compute returned a result",
  SolveFailed: "Compute returned an error, or the solve script failed",
  Log: "A log line",
  Failed: "The run failed; the error is shown here",
};
const TIMING_HELP: Record<string, string> = {
  "Sandbox boot": "Run start until the solve sandbox was created from the template",
  "Waiting for Rhino": "rhino.compute launched until its health check passed",
  Solve: "The /grasshopper call, timed inside the sandbox. On a fresh sandbox this includes Rhino loading in its compute.geometry child (~10 s).",
  Total: "Run start until the result was collected",
};

const icon = (e: RunEvent) => (e.type === "SolveFailed" || e.type === "Failed" ? "i-lucide-circle-x" : e.type.endsWith("Finished") || e.type === "RhinoReady" ? "i-lucide-circle-check" : "i-lucide-circle-dot");

const uptime = computed(() => {
  const r = run.value;
  if (!r?.computeStartedAt) return null;
  return new Date(r.computeEndedAt ?? Date.now()).getTime() - new Date(r.computeStartedAt).getTime();
});

async function load() {
  clearTimeout(timer);
  try {
    run.value = await api<Run>(`/runs/${props.runId}`);
    loadError.value = "";
    if (run.value.status === "running") {
      timer = setTimeout(load, ended.value ? 1000 : 3000);
      return;
    }
    if (run.value.kind === "solve" && run.value.hasResult) {
      const r = await api<{ result: unknown }>(`/runs/${props.runId}/result`);
      outputs.value = readOutputs(r.result);
    }
    emit("done", run.value);
  } catch (e) {
    loadError.value = (e as Error).message;
  }
}

// The stream ending means the workflow returned: fetch the stored outcome right away.
watch(ended, (v) => v && load());
watch(
  () => props.runId,
  () => {
    run.value = null;
    outputs.value = null;
    load();
    connect();
  },
  { immediate: true },
);
onUnmounted(() => {
  clearTimeout(timer);
  stop();
});
</script>

<template>
  <div class="space-y-3 rounded-md border border-default p-3">
    <UAlert v-if="loadError" color="neutral" variant="outline" icon="i-lucide-circle-alert" :description="loadError" />
    <div class="flex flex-wrap items-center gap-2 text-sm">
      <UTooltip :text="STATUS_HELP[run?.status ?? 'running'] ?? ''">
        <UBadge v-bind="statusBadge(run?.status ?? 'running')" class="capitalize">{{ run?.status ?? "loading" }}</UBadge>
      </UTooltip>
      <span class="capitalize text-muted">{{ run?.kind }}</span>
      <UTooltip text="Workflow run ID. The API's GET /runs/{id} and /runs/{id}/events use it.">
        <code class="truncate text-xs text-muted">{{ runId }}</code>
      </UTooltip>
      <UTooltip v-if="uptime != null" text="How long Compute ran in the sandbox: the billing figure, recorded outside the VM">
        <span class="ml-auto text-muted">Compute uptime <b class="text-default tabular-nums">{{ ms(uptime) }}</b></span>
      </UTooltip>
    </div>

    <div v-if="run?.kind === 'solve' && run.totalMs != null" class="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
      <div v-for="t in [
        { label: 'Sandbox boot', v: run.sandboxBootMs },
        { label: 'Waiting for Rhino', v: run.rhinoStartupMs },
        { label: 'Solve', v: run.solveMs },
        { label: 'Total', v: run.totalMs },
      ]" :key="t.label">
        <UTooltip :text="TIMING_HELP[t.label]">
          <div class="rounded-md bg-muted px-3 py-2">
            <p class="text-xs text-muted">{{ t.label }}</p>
            <p class="font-medium tabular-nums">{{ ms(t.v) }}</p>
          </div>
        </UTooltip>
      </div>
    </div>

    <UAlert v-if="run?.error" color="neutral" variant="outline" icon="i-lucide-circle-x">
      <template #description><pre class="whitespace-pre-wrap text-xs">{{ run.error }}</pre></template>
    </UAlert>

    <div v-if="outputs" class="space-y-3">
      <div v-for="o in outputs" :key="o.name">
        <p class="text-sm font-medium">{{ o.name }}</p>
        <div class="mt-1 space-y-1">
          <p v-for="(item, i) in o.items" :key="i" class="rounded-md bg-muted px-3 py-2 font-mono">{{ item }}</p>
          <p v-if="!o.items.length" class="text-sm text-muted">Empty</p>
        </div>
      </div>
    </div>

    <ol v-if="milestones.length" class="space-y-1 text-sm">
      <li v-for="(e, i) in milestones" :key="i" class="flex items-start gap-2">
        <UIcon :name="icon(e)" class="mt-0.5 size-4 shrink-0" :class="e.type.includes('Fail') ? 'text-highlighted' : 'text-muted'" />
        <UTooltip text="Seconds since the run's first event">
          <span class="w-16 shrink-0 text-right font-mono text-xs text-muted tabular-nums">+{{ ((e.timestamp - t0) / 1000).toFixed(1) }}s</span>
        </UTooltip>
        <UTooltip :text="EVENT_HELP[e.type]">
          <span class="font-medium">{{ LABELS[e.type] }}</span>
        </UTooltip>
        <UTooltip :text="detail(e)" :disabled="!detail(e)">
          <span class="min-w-0 truncate text-muted">{{ detail(e) }}</span>
        </UTooltip>
      </li>
    </ol>

    <div v-if="logs.length">
      <UTooltip :text="showLogs ? 'Hide the log' : 'Install, Yak and Compute output streamed from the sandbox while the run goes'">
        <UButton
          size="xs"
          variant="outline"
          color="neutral"
          :icon="showLogs ? 'i-lucide-chevron-up' : 'i-lucide-terminal'"
          :label="showLogs ? 'Hide logs' : `Show logs (${logs.length})`"
          @click="showLogs = !showLogs"
        />
      </UTooltip>
      <pre v-if="showLogs" class="mt-2 max-h-80 overflow-auto rounded-md bg-muted p-3 text-xs">{{ logs.join("\n") }}</pre>
    </div>
  </div>
</template>
