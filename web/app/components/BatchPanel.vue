<script setup lang="ts">
import type { Batch } from "~/composables/useApi";

// A batch is a list of payloads, each solved in its own sandbox, `concurrency` at a time. The UI's server stores
// payloads and results; polling GET /api/batches/:id stores finished solves and starts the next ones.
const { api } = useApi();
const { ws } = useWorkspace();
const { images, refresh: refreshImages } = useImages();
const onError = useErrorToast();
const toast = useToast();

const batch = ref<Batch | null>(null);
const busy = ref("");
const concurrency = ref(4);
const results = ref<Record<number, { outputs: { name: string; items: string[] }[]; error: string | null }>>({});
const openRun = ref("");
let timer: ReturnType<typeof setInterval> | undefined;

const text = useState("batchPayloads", () => `[${EXAMPLE_PAYLOAD}]`);
const parsed = computed(() => parsePayloads(text.value));
const addCount = computed(() => ("payloads" in parsed.value ? parsed.value.payloads.length : 0));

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
    const { batchId } = await api<{ batchId: string }>("/batches", { body: { imageKey: ws.value.imageKey, concurrency: concurrency.value } });
    ws.value.batchId = batchId;
    results.value = {};
    await load();
  });

const addPayloads = () =>
  act("add", async () => {
    if (!("payloads" in parsed.value)) return;
    const { payloadIds } = await api<{ payloadIds: number[] }>(`/batches/${ws.value.batchId}/payloads`, { body: { payloads: parsed.value.payloads } });
    toast.add({ title: `Added ${payloadIds.length} payload${payloadIds.length === 1 ? "" : "s"}`, color: "success", icon: "i-lucide-circle-check" });
    await load();
  });

const remove = (n: number) =>
  act(`remove-${n}`, async () => {
    await api(`/batches/${ws.value.batchId}/payloads/${n}`, { method: "DELETE" });
    await load();
  });

const start = () =>
  act("start", async () => {
    await api(`/batches/${ws.value.batchId}/start`, { method: "POST" });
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
      if (p.status === "pending" || p.status === "running" || results.value[p.payloadId]) continue;
      const r = await api<{ result: unknown; error: string | null }>(`/batches/${ws.value.batchId}/results/${p.payloadId}`);
      results.value[p.payloadId] = { outputs: readOutputs(r.result), error: r.error };
    }
  });

function newBatch() {
  ws.value.batchId = "";
  batch.value = null;
  results.value = {};
  openRun.value = "";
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
onMounted(() => refreshImages().catch(() => {}));
onUnmounted(stopPolling);

const counts = computed(() => {
  const p = batch.value?.payloads ?? [];
  return {
    total: p.length,
    running: p.filter((x) => x.status === "running").length,
    ok: p.filter((x) => x.status === "succeeded").length,
    failed: p.filter((x) => x.status === "failed").length,
  };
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
            Collect payloads, then solve each one in its own sandbox, a few at a time. Uses the selected template
            <code v-if="ws.imageKey" class="text-xs">{{ ws.imageKey }}</code><span v-else>(choose one on the Pipeline tab)</span>.
          </p>
        </div>
        <UFormField label="Concurrency" class="w-28"><UInputNumber v-model="concurrency" :min="1" :max="20" /></UFormField>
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
        <fieldset :disabled="!isOpen" class="space-y-4" :class="isOpen ? '' : 'opacity-60'">
          <PayloadEditor v-model="text" batch />
          <UButton
            block
            icon="i-lucide-list-plus"
            :label="addCount === 1 ? 'Add payload' : `Add ${addCount} payloads`"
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
            <UButton icon="i-lucide-rocket" label="Start batch" :disabled="!isOpen || !counts.total" :loading="busy === 'start'" @click="start" />
            <UButton
              v-if="counts.ok + counts.failed > 0"
              icon="i-lucide-eye"
              color="neutral"
              variant="outline"
              label="Show all results"
              :loading="busy === 'results'"
              @click="showAllResults"
            />
            <span class="text-sm text-muted tabular-nums">
              {{ counts.total }} payload(s) · {{ counts.running }} running (max {{ batch.concurrency }}) · {{ counts.ok }} ok · {{ counts.failed }} failed
            </span>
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
                  <td class="px-3 py-2">
                    <UBadge :color="statusColor(p.status)" variant="subtle" class="capitalize">{{ p.status }}</UBadge>
                    <UButton v-if="p.runId" size="xs" variant="link" color="neutral" label="events" @click="openRun = p.runId" />
                  </td>
                  <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums">{{ p.durationMs == null ? "—" : `${p.durationMs} ms` }}</td>
                  <td class="px-3 py-2">
                    <template v-if="results[p.payloadId]">
                      <span v-if="results[p.payloadId]!.error" class="text-error">{{ results[p.payloadId]!.error }}</span>
                      <span v-for="o in results[p.payloadId]!.outputs" :key="o.name" class="mr-3">
                        <span class="text-muted">{{ o.name }}:</span> <code>{{ o.items.join(", ") }}</code>
                      </span>
                    </template>
                    <UButton v-else-if="p.status === 'succeeded' || p.status === 'failed'" size="xs" variant="link" label="Show" :loading="busy === `result-${p.payloadId}`" @click="showResult(p.payloadId)" />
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

          <RunView v-if="openRun" :run-id="openRun" />
        </div>
      </UCard>
    </div>
  </div>
</template>
