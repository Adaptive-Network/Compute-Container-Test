<script setup lang="ts">
import type { Batch } from "~/composables/useApi";

const { api } = useApi();
const { ws, rememberRun } = useWorkspace();
const { images, refresh: refreshImages } = useImages();
const onError = useErrorToast();
const toast = useToast();

const batch = ref<Batch | null>(null);
const busy = ref("");
const results = ref<Record<number, { outputs: { name: string; items: string[] }[]; error: string | null }>>({});
let timer: ReturnType<typeof setInterval> | undefined;

// ---- payload form (its own values, separate from the Solve tab)
const form = useState<Record<string, string>>("batchForm", () => ({}));
const vary = ref<string>("none");
const image = computed(() => images.value.find((i) => i.imageKey === (batch.value?.imageKey ?? ws.value.imageKey)) ?? null);
const varyItems = computed(() => [{ label: "Nothing (one payload)", value: "none" }, ...(image.value?.io.Inputs ?? []).map((i) => ({ label: i.Name, value: i.Name }))]);
const varyLines = computed(() => (vary.value === "none" ? [] : (form.value[vary.value] ?? "").split("\n").filter((l) => l.trim() !== "")));
const addCount = computed(() => (vary.value === "none" ? 1 : varyLines.value.length));
const progress = ref(0);

async function load() {
  if (!ws.value.batchId) return;
  try {
    batch.value = await api<Batch>(`/batches/${ws.value.batchId}`);
    if (batch.value.status !== "running") stopPolling();
  } catch (e) {
    onError(e);
    stopPolling();
  }
}
const stopPolling = () => {
  clearInterval(timer);
  timer = undefined;
};
const startPolling = () => {
  stopPolling();
  timer = setInterval(load, 4000);
};

async function act(name: string, fn: () => Promise<void>) {
  busy.value = name;
  try {
    await fn();
  } catch (e) {
    onError(e);
  } finally {
    busy.value = "";
  }
}

const create = () =>
  act("create", async () => {
    const { batchId } = await api<{ batchId: string }>("/batches", { body: { imageKey: ws.value.imageKey } });
    ws.value.batchId = batchId;
    results.value = {};
    await load();
  });

/** Adds one payload, or one per line of the "vary" input with the other inputs unchanged. */
const addPayloads = () =>
  act("add", async () => {
    const io = image.value!.io;
    const forms = vary.value === "none" ? [form.value] : varyLines.value.map((line) => ({ ...form.value, [vary.value]: line }));
    progress.value = 0;
    try {
      for (const f of forms) {
        await api(`/batches/${ws.value.batchId}/payloads`, { body: { payload: { values: toValues(io, f) } } });
        progress.value++;
      }
      toast.add({ title: `Added ${forms.length} payload${forms.length === 1 ? "" : "s"}`, color: "success", icon: "i-lucide-circle-check" });
    } finally {
      await load();
    }
  });

const remove = (n: number) =>
  act(`remove-${n}`, async () => {
    await api(`/batches/${ws.value.batchId}/payloads/${n}`, { method: "DELETE" });
    await load();
  });

const start = () =>
  act("start", async () => {
    const { runId } = await api<{ runId: string }>(`/batches/${ws.value.batchId}/multisolve`, { method: "POST" });
    rememberRun(runId, "multisolve");
    await load();
    startPolling();
  });

const showResult = (n: number) =>
  act(`result-${n}`, async () => {
    const r = await api<{ result: unknown; error: string | null }>(`/batches/${ws.value.batchId}/results/${n}`);
    results.value[n] = { outputs: readOutputs(r.result), error: r.error };
  });

const showAllResults = () =>
  act("results", async () => {
    for (const p of batch.value?.payloads ?? []) {
      if (p.status === "pending" || results.value[p.payloadId]) continue;
      const r = await api<{ result: unknown; error: string | null }>(`/batches/${ws.value.batchId}/results/${p.payloadId}`);
      results.value[p.payloadId] = { outputs: readOutputs(r.result), error: r.error };
    }
  });

function newBatch() {
  ws.value.batchId = "";
  batch.value = null;
  results.value = {};
}

watch(
  () => ws.value.batchId,
  async (id) => {
    if (!id) return;
    await load();
    if (batch.value?.status === "running") startPolling();
  },
  { immediate: true },
);
watch(image, (img) => {
  if (img && vary.value !== "none" && !img.io.Inputs.some((i) => i.Name === vary.value)) vary.value = "none";
});
onMounted(() => refreshImages().catch(() => {}));
onUnmounted(stopPolling);

const counts = computed(() => {
  const p = batch.value?.payloads ?? [];
  return { total: p.length, ok: p.filter((x) => x.status === "succeeded").length, failed: p.filter((x) => x.status === "failed").length };
});
const isOpen = computed(() => batch.value?.status === "open");
</script>

<template>
  <div class="space-y-4">
    <UCard v-if="!ws.batchId">
      <div class="flex flex-wrap items-center gap-3">
        <div class="min-w-0 flex-1">
          <h2 class="font-semibold">New batch</h2>
          <p class="text-sm text-muted">
            Collect payloads, then solve them all in one sandbox. Uses the selected image
            <code v-if="ws.imageKey" class="text-xs">{{ ws.imageKey }}</code><span v-else>(choose one on the Pipeline tab)</span>.
          </p>
        </div>
        <UButton icon="i-lucide-plus" label="Create batch" :disabled="!ws.imageKey" :loading="busy === 'create'" @click="create" />
      </div>
    </UCard>

    <div v-else class="grid gap-4 lg:grid-cols-5">
      <!-- Payload editor -->
      <UCard class="lg:col-span-2">
        <template #header>
          <div class="flex items-center gap-2">
            <h2 class="font-semibold">Add payloads</h2>
            <UBadge v-if="!isOpen && batch" color="neutral" variant="soft" icon="i-lucide-lock" class="ml-auto">Locked</UBadge>
          </div>
        </template>
        <p v-if="!image" class="text-sm text-muted">
          This batch's image isn't in the current script's image list. Select its script on the Pipeline tab to edit payloads.
        </p>
        <fieldset v-else :disabled="!isOpen" class="space-y-4" :class="isOpen ? '' : 'opacity-60'">
          <InputsForm v-model="form" :io="image.io" :vary="vary === 'none' ? undefined : vary" />
          <UFormField label="Vary" help="Pick an input to add one payload per line of it; the other inputs stay the same.">
            <USelect v-model="vary" :items="varyItems" class="w-full" />
          </UFormField>
          <UButton
            block
            icon="i-lucide-list-plus"
            :label="busy === 'add' ? `Adding ${progress + 1} of ${addCount}…` : addCount === 1 ? 'Add payload' : `Add ${addCount} payloads`"
            :disabled="!isOpen || addCount === 0"
            :loading="busy === 'add'"
            @click="addPayloads"
          />
        </fieldset>
      </UCard>

      <!-- Batch status and payloads -->
      <UCard class="lg:col-span-3">
        <template #header>
          <div class="flex flex-wrap items-center gap-2">
            <h2 class="font-semibold">Batch</h2>
            <UBadge v-if="batch" :color="statusColor(batch.status)" variant="subtle" class="capitalize">{{ batch.status.replaceAll("_", " ") }}</UBadge>
            <code class="truncate text-xs text-muted">{{ ws.batchId }}</code>
            <div class="ml-auto flex gap-1">
              <UButton icon="i-lucide-refresh-cw" color="neutral" variant="ghost" aria-label="Refresh" @click="load" />
              <UButton icon="i-lucide-plus" color="neutral" variant="outline" label="New batch" @click="newBatch" />
            </div>
          </div>
        </template>

        <div v-if="batch" class="space-y-4">
          <div class="flex flex-wrap items-center gap-2">
            <UButton icon="i-lucide-rocket" label="Run multisolve" :disabled="!isOpen || !counts.total" :loading="busy === 'start'" @click="start" />
            <UButton
              v-if="counts.ok + counts.failed > 0"
              icon="i-lucide-eye"
              color="neutral"
              variant="outline"
              label="Show all results"
              :loading="busy === 'results'"
              @click="showAllResults"
            />
            <span class="text-sm text-muted tabular-nums">{{ counts.total }} payload(s) · {{ counts.ok }} ok · {{ counts.failed }} failed</span>
            <UBadge v-if="batch.callback" class="ml-auto" :color="statusColor(batch.callback.status)" variant="subtle" icon="i-lucide-webhook">
              callback {{ batch.callback.status }} ({{ batch.callback.lastStatusCode ?? "no response" }})
            </UBadge>
          </div>

          <div class="overflow-x-auto rounded-lg border border-default">
            <table class="w-full text-sm">
              <thead class="bg-elevated text-left text-muted">
                <tr>
                  <th class="w-10 px-3 py-2 font-medium">#</th>
                  <th class="px-3 py-2 font-medium">Inputs</th>
                  <th class="px-3 py-2 font-medium">Status</th>
                  <th class="px-3 py-2 text-right font-medium">Time</th>
                  <th class="px-3 py-2 font-medium">Result</th>
                  <th v-if="isOpen" class="w-10" />
                </tr>
              </thead>
              <tbody class="divide-y divide-default">
                <tr v-for="p in batch.payloads" :key="p.payloadId">
                  <td class="px-3 py-2 tabular-nums text-muted">{{ p.payloadId }}</td>
                  <td class="max-w-56 truncate px-3 py-2 font-mono text-xs" :title="p.preview ?? ''">{{ p.preview || "—" }}</td>
                  <td class="px-3 py-2"><UBadge :color="statusColor(p.status)" variant="subtle" class="capitalize">{{ p.status }}</UBadge></td>
                  <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums">{{ p.durationMs == null ? "—" : `${p.durationMs} ms` }}</td>
                  <td class="px-3 py-2">
                    <template v-if="results[p.payloadId]">
                      <span v-if="results[p.payloadId]!.error" class="text-error">{{ results[p.payloadId]!.error }}</span>
                      <span v-for="o in results[p.payloadId]!.outputs" :key="o.name" class="mr-3">
                        <span class="text-muted">{{ o.name }}:</span> <code>{{ o.items.join(", ") }}</code>
                      </span>
                    </template>
                    <UButton v-else-if="p.status !== 'pending'" size="xs" variant="link" label="Show" :loading="busy === `result-${p.payloadId}`" @click="showResult(p.payloadId)" />
                    <span v-else class="text-muted">—</span>
                  </td>
                  <td v-if="isOpen" class="px-1">
                    <UButton
                      size="xs"
                      icon="i-lucide-trash-2"
                      color="neutral"
                      variant="ghost"
                      :aria-label="`Remove payload ${p.payloadId}`"
                      :loading="busy === `remove-${p.payloadId}`"
                      @click="remove(p.payloadId)"
                    />
                  </td>
                </tr>
                <tr v-if="!batch.payloads.length">
                  <td :colspan="isOpen ? 6 : 5" class="px-3 py-6 text-center text-muted">No payloads yet. Use the form to add some.</td>
                </tr>
              </tbody>
            </table>
          </div>

          <RunView v-if="batch.runId" :run-id="batch.runId" />
        </div>
      </UCard>
    </div>
  </div>
</template>
