<script setup lang="ts">
// One solve: pick a template, write the raw Compute payload, start. The API returns a runId straight away and
// the solve runs in its own sandbox; RunView streams Rhino starting → script starting → script finished.
const { api } = useApi();
const { ws } = useWorkspace();
const { images, refresh } = useImages();
const onError = useErrorToast();
const toast = useToast();

// Shared with the batch screen, which can add the same payload.
const text = useState("solvePayload", () => EXAMPLE_PAYLOAD);
const parsed = computed(() => parsePayload(text.value));
const solving = ref(false);
const runId = useState("solveRunId", () => "");

async function solve() {
  if (!ws.value.imageKey || "error" in parsed.value) return;
  solving.value = true;
  try {
    runId.value = (await api<{ runId: string }>("/solves", { body: { imageKey: ws.value.imageKey, payload: parsed.value.payload } })).runId;
  } catch (e) {
    onError(e);
  } finally {
    solving.value = false;
  }
}

const adding = ref(false);
async function addToBatch() {
  if (!ws.value.batchId || "error" in parsed.value) return;
  adding.value = true;
  try {
    const { payloadIds } = await api<{ payloadIds: number[] }>(`/batches/${ws.value.batchId}/payloads`, { body: { payload: parsed.value.payload } });
    toast.add({ title: `Added as payload ${payloadIds[0]}`, color: "success", icon: "i-lucide-circle-check" });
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
          <h2 class="font-semibold">Payload</h2>
          <UTooltip text="The template the solve boots from: the current script with its plugins installed">
            <USelect
              v-model="ws.imageKey"
              :items="images.map((i) => i.imageKey)"
              placeholder="Choose a template"
              class="ml-auto min-w-0 flex-1 sm:max-w-sm"
            />
          </UTooltip>
          <UTooltip text="Reload the templates built for the current script">
            <UButton icon="i-lucide-refresh-cw" color="neutral" variant="ghost" aria-label="Refresh templates" @click="refresh().catch(onError)" />
          </UTooltip>
        </div>
      </template>

      <div class="space-y-4">
        <p v-if="!ws.imageKey" class="text-sm text-muted">Build or choose a template on the Pipeline tab first.</p>
        <PayloadEditor v-model="text" />
        <div class="flex flex-wrap gap-2">
          <UTooltip :text="!ws.imageKey ? 'Choose a template first' : 'error' in parsed ? 'Fix the payload JSON first' : 'Boot a fresh sandbox from the template and solve this payload. Events and the result appear on the right.'">
            <span class="inline-flex">
              <UButton icon="i-lucide-play" label="Solve" :loading="solving" :disabled="!ws.imageKey || 'error' in parsed" @click="solve" />
            </span>
          </UTooltip>
          <UTooltip :text="!ws.batchId ? 'Create a batch on the Batches tab first' : 'error' in parsed ? 'Fix the payload JSON first' : 'Add this payload to the open batch instead of solving it now'">
            <span class="inline-flex">
              <UButton
                icon="i-lucide-list-plus"
                color="neutral"
                variant="outline"
                label="Add to batch"
                :disabled="!ws.batchId || 'error' in parsed"
                :loading="adding"
                @click="addToBatch"
              />
            </span>
          </UTooltip>
          <span v-if="!ws.batchId" class="self-center text-xs text-muted">Create a batch on the Batches tab to add payloads.</span>
        </div>
      </div>
    </UCard>

    <UCard class="lg:col-span-2">
      <template #header><h2 class="font-semibold">Run</h2></template>
      <RunView v-if="runId" :run-id="runId" />
      <p v-else class="text-sm text-muted">Events, timings and outputs appear here.</p>
    </UCard>
  </div>
</template>
