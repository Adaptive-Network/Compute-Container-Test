<script setup lang="ts">
import type { Run, ScriptFile } from "~/composables/useApi";

// Drag-and-drop upload. Each file is stored in Garage under a new ScriptId and starts one pipeline run in the API:
// base (only if missing) → copy the script into a snapshot → install its Yak plugins → template.
const { api } = useApi();
const { files, refresh, use } = useScriptFiles();
const { ws } = useWorkspace();
const onError = useErrorToast();
const toast = useToast();

const picked = ref<File[] | null>(null);
const uploading = ref(false);
const openRun = ref("");
let timer: ReturnType<typeof setInterval> | undefined;

async function upload(list: File[] | null | undefined) {
  if (!list?.length) return;
  uploading.value = true;
  try {
    for (const file of list) {
      const form = new FormData();
      form.append("file", file);
      try {
        const r = await api<{ ScriptId: string; fileName: string; runId: string }>("/scripts/upload", { body: form });
        openRun.value = r.runId;
        toast.add({ title: `Uploaded ${r.fileName}`, description: "Building its template", color: "success", icon: "i-lucide-upload" });
      } catch (e) {
        onError(e);
      }
    }
  } finally {
    picked.value = null;
    uploading.value = false;
    await refresh().catch(onError);
  }
}
watch(picked, upload);

async function retry(f: ScriptFile) {
  try {
    openRun.value = (await api<{ runId: string }>(`/script-files/${f.scriptId}/retry`, { method: "POST" })).runId;
    await refresh();
  } catch (e) {
    onError(e);
  }
}

async function runDone(run: Run) {
  await refresh().catch(() => {});
  const f = files.value.find((x) => x.runId === run.runId);
  if (f?.status === "ready") {
    use(f);
    toast.add({ title: `${f.fileName} is ready`, description: "Selected for solves and batches", color: "success", icon: "i-lucide-circle-check" });
  }
}

// Keep statuses fresh while any pipeline runs (each refresh also stores finished outcomes).
watch(
  () => files.value.some((f) => f.status === "running"),
  (running) => {
    clearInterval(timer);
    timer = running ? setInterval(() => refresh().catch(() => {}), 5000) : undefined;
  },
);
onMounted(() => refresh().catch(onError));
onBeforeUnmount(() => clearInterval(timer));

const STATUS = {
  running: { color: "neutral", icon: "i-lucide-loader-circle", help: "The pipeline is building the base (if needed), the script snapshot and its template" },
  ready: { color: "success", icon: "i-lucide-circle-check", help: "Template built: pick it by name on the Solve and Batches tabs" },
  failed: { color: "error", icon: "i-lucide-circle-x", help: "The pipeline failed; open the run for its log, then retry" },
} as const;
</script>

<template>
  <UCard>
    <template #header>
      <div class="flex items-center gap-2">
        <h2 class="font-semibold">Upload scripts</h2>
        <span class="text-sm text-muted">Each upload builds its own template: base (if missing) → script → Yak plugins.</span>
      </div>
    </template>
    <div class="space-y-3">
      <UFileUpload
        v-model="picked"
        multiple
        accept=".gh,.ghx"
        :preview="false"
        :disabled="uploading"
        icon="i-lucide-file-up"
        label="Drop Grasshopper definitions here"
        description=".gh or .ghx, up to 100 MB. File names must be unique."
        class="min-h-32 w-full"
      />
      <div v-if="files.length" class="space-y-2">
        <div
          v-for="f in files"
          :key="f.scriptId"
          class="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm"
          :class="f.scriptId === ws.scriptId ? 'border-inverted bg-muted' : 'border-default'"
        >
          <UTooltip :text="STATUS[f.status].help">
            <UBadge :color="STATUS[f.status].color" variant="soft" :icon="STATUS[f.status].icon" :label="f.status" />
          </UTooltip>
          <div class="min-w-0 flex-1">
            <UTooltip :text="`ScriptId ${f.scriptId}`"><span class="block truncate font-medium">{{ f.fileName }}</span></UTooltip>
            <span v-if="f.error" class="block truncate text-xs text-error">{{ f.error }}</span>
          </div>
          <UTooltip v-if="f.runId" text="Show or hide this upload's pipeline run: events and logs">
            <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-activity" :label="openRun === f.runId ? 'Hide run' : 'Run'" @click="openRun = openRun === f.runId ? '' : f.runId" />
          </UTooltip>
          <UTooltip v-if="f.status !== 'running'" :text="f.status === 'failed' ? 'Start the pipeline again for this file (it is still stored)' : 'Rebuild the script snapshot and template, e.g. after bumping BASE_VERSION (the base is built too if it is missing)'">
            <UButton size="xs" color="neutral" variant="outline" icon="i-lucide-rotate-ccw" :label="f.status === 'failed' ? 'Retry' : 'Rebuild'" @click="retry(f)" />
          </UTooltip>
          <UTooltip v-if="f.status === 'ready'" :text="f.scriptId === ws.scriptId ? 'Solves and batches use this script' : 'Use this script for solves and batches'">
            <UButton
              size="xs"
              color="neutral"
              :variant="f.scriptId === ws.scriptId ? 'solid' : 'outline'"
              :label="f.scriptId === ws.scriptId ? 'Selected' : 'Use'"
              @click="use(f)"
            />
          </UTooltip>
        </div>
      </div>
      <RunView v-if="openRun" :key="openRun" :run-id="openRun" @done="runDone" />
    </div>
  </UCard>
</template>
