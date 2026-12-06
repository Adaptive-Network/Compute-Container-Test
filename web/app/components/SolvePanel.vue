<script setup lang="ts">
const { api } = useApi();
const { ws, rememberRun } = useWorkspace();
const { images, selected, refresh } = useImages();
const onError = useErrorToast();
const toast = useToast();

// Shared with the batch screen, which can add the same inputs as a payload.
const form = useState<Record<string, string>>("solveForm", () => ({}));
const solving = ref(false);
const result = ref<{ runId: string; durationMs: number; outputs: { name: string; items: string[] }[] } | null>(null);

async function solve() {
  if (!selected.value) return;
  solving.value = true;
  result.value = null;
  try {
    const r = await api<{ runId: string; durationMs: number; result: unknown }>("/solve", {
      body: { imageKey: selected.value.imageKey, payload: { values: toValues(selected.value.io, form.value) } },
    });
    rememberRun(r.runId, "solve");
    result.value = { runId: r.runId, durationMs: r.durationMs, outputs: readOutputs(r.result) };
  } catch (e) {
    onError(e);
  } finally {
    solving.value = false;
  }
}

const adding = ref(false);
async function addToBatch() {
  if (!selected.value || !ws.value.batchId) return;
  adding.value = true;
  try {
    const { payloadId } = await api<{ payloadId: number }>(`/batches/${ws.value.batchId}/payloads`, {
      body: { payload: { values: toValues(selected.value.io, form.value) } },
    });
    toast.add({ title: `Added as payload ${payloadId}`, color: "success", icon: "i-lucide-circle-check" });
  } catch (e) {
    onError(e);
  } finally {
    adding.value = false;
  }
}

onMounted(() => refresh().catch(() => {}));
</script>

<template>
  <div class="grid gap-4 lg:grid-cols-5">
    <UCard class="lg:col-span-3">
      <template #header>
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="font-semibold">Inputs</h2>
          <USelect
            v-model="ws.imageKey"
            :items="images.map((i) => i.imageKey)"
            placeholder="Choose an image"
            class="ml-auto min-w-0 flex-1 sm:max-w-sm"
          />
          <UButton icon="i-lucide-refresh-cw" color="neutral" variant="ghost" aria-label="Refresh images" @click="refresh().catch(onError)" />
        </div>
      </template>

      <p v-if="!selected" class="text-sm text-muted">Build or choose an image on the Pipeline tab first.</p>
      <div v-else class="space-y-4">
        <InputsForm v-model="form" :io="selected.io" />
        <div class="flex flex-wrap gap-2">
          <UButton icon="i-lucide-play" label="Solve" :loading="solving" @click="solve" />
          <UButton
            icon="i-lucide-list-plus"
            color="neutral"
            variant="outline"
            label="Add to batch"
            :disabled="!ws.batchId"
            :loading="adding"
            @click="addToBatch"
          />
          <span v-if="!ws.batchId" class="self-center text-xs text-muted">Create a batch on the Batches tab to add payloads.</span>
        </div>
      </div>
    </UCard>

    <UCard class="lg:col-span-2">
      <template #header><h2 class="font-semibold">Outputs</h2></template>
      <div v-if="solving" class="flex items-center gap-2 text-sm text-muted">
        <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" /> Booting a sandbox and solving…
      </div>
      <div v-else-if="result" class="space-y-4">
        <div v-for="o in result.outputs" :key="o.name">
          <p class="text-sm font-medium">{{ o.name }}</p>
          <div class="mt-1 space-y-1">
            <p v-for="(item, i) in o.items" :key="i" class="rounded-md bg-elevated px-3 py-2 font-mono text-lg">{{ item }}</p>
            <p v-if="!o.items.length" class="text-sm text-muted">Empty</p>
          </div>
        </div>
        <p class="text-sm text-muted">Grasshopper solve took <b class="text-default tabular-nums">{{ result.durationMs }} ms</b>.</p>
        <RunView :run-id="result.runId" />
      </div>
      <p v-else class="text-sm text-muted">Results appear here.</p>
    </UCard>
  </div>
</template>
