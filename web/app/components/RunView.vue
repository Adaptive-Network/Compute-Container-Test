<script setup lang="ts">
import type { Run } from "~/composables/useApi";

// Shows one run: status, Compute uptime (the billing figure), error, and live logs for
// base builds and multisolves. Polls every 5 s while the run is still going.
const props = defineProps<{ runId: string }>();
const { api } = useApi();
const run = ref<Run | null>(null);
const logs = ref("");
const showLogs = ref(false);
const loadingLogs = ref(false);
const loadError = ref("");
let timer: ReturnType<typeof setInterval> | undefined;

const stop = () => {
  clearInterval(timer);
  timer = undefined;
};

async function loadLogs() {
  loadingLogs.value = true;
  try {
    logs.value = await api<string>(`/runs/${props.runId}/logs?lines=300`, { text: true });
  } catch (e) {
    logs.value = (e as Error).message;
  } finally {
    loadingLogs.value = false;
  }
}

async function load() {
  try {
    run.value = await api<Run>(`/runs/${props.runId}`);
    loadError.value = "";
    if (showLogs.value) await loadLogs();
    if (run.value.status !== "running") stop();
  } catch (e) {
    loadError.value = (e as Error).message;
    stop();
  }
}

function toggleLogs() {
  showLogs.value = !showLogs.value;
  if (showLogs.value) loadLogs();
}

watch(
  () => props.runId,
  () => {
    stop();
    run.value = null;
    logs.value = "";
    load();
    timer = setInterval(load, 5000);
  },
  { immediate: true },
);
onUnmounted(stop);

const runtime = computed(() => (run.value?.runtimeMs == null ? "—" : `${(run.value.runtimeMs / 1000).toFixed(1)} s`));
const hasLogs = computed(() => run.value?.kind === "base" || run.value?.kind === "multisolve");
</script>

<template>
  <div class="space-y-3 rounded-lg border border-default p-3">
    <UAlert v-if="loadError" color="error" variant="subtle" :description="loadError" />
    <div class="flex flex-wrap items-center gap-2 text-sm">
      <UBadge :color="statusColor(run?.status ?? 'pending')" variant="subtle" class="capitalize">
        <UIcon v-if="run?.status === 'running'" name="i-lucide-loader-circle" class="size-3 animate-spin" />
        {{ run?.status ?? "loading" }}
      </UBadge>
      <span class="capitalize text-muted">{{ run?.kind }}</span>
      <code class="text-xs text-muted">{{ runId }}</code>
      <span class="ml-auto text-muted">
        Compute uptime <b class="text-default tabular-nums">{{ runtime }}</b>
        <template v-if="run"> on {{ run.vcpus }} vCPU</template>
      </span>
    </div>
    <UAlert v-if="run?.error" color="error" variant="subtle" icon="i-lucide-circle-x">
      <template #description><pre class="whitespace-pre-wrap text-xs">{{ run.error }}</pre></template>
    </UAlert>
    <div v-if="hasLogs">
      <UButton
        size="xs"
        variant="outline"
        color="neutral"
        :icon="showLogs ? 'i-lucide-chevron-up' : 'i-lucide-terminal'"
        :label="showLogs ? 'Hide logs' : 'Show logs'"
        :loading="loadingLogs"
        @click="toggleLogs"
      />
      <pre v-if="showLogs" class="mt-2 max-h-80 overflow-auto rounded-md bg-elevated p-3 text-xs">{{ logs || "No output yet." }}</pre>
    </div>
  </div>
</template>
