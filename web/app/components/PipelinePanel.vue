<script setup lang="ts">
import type { Image, Package, Run, Script } from "~/composables/useApi";

// The three template stages. Each one starts a workflow on the API and returns a runId; RunView streams its
// events and logs, and emits `done` once the outcome is stored in the UI database.
const { api } = useApi();
const { ws } = useWorkspace();
const { images, refresh } = useImages();
const onError = useErrorToast();
const toast = useToast();

// ---- Stage 1: base image
const buildingBase = ref(false);
async function buildBase() {
  buildingBase.value = true;
  try {
    ws.value.baseRunId = (await api<{ runId: string }>("/images/base", { method: "POST" })).runId;
  } catch (e) {
    onError(e);
  } finally {
    buildingBase.value = false;
  }
}

// ---- Stage 2: download script
const script = ref<Script | null>(null);
const force = ref(false);
const downloading = ref(false);
async function download() {
  downloading.value = true;
  try {
    const r = await api<{ ScriptId: string; runId?: string; cached?: boolean; script?: Script | null }>("/scripts", {
      body: { ScriptId: ws.value.scriptId.trim(), force: force.value },
    });
    ws.value.scriptId = r.ScriptId;
    if (r.runId) ws.value.scriptRunId = r.runId;
    else await loadScript(true);
  } catch (e) {
    onError(e);
  } finally {
    downloading.value = false;
  }
}

async function loadScript(cached = false) {
  try {
    script.value = await api<Script>(`/scripts/${ws.value.scriptId}`);
    packages.value = script.value.plugins.filter((p) => p.name).map((p) => ({ name: p.name!, version: p.version ?? "" }));
  } catch {
    script.value = null;
    if (cached) toast.add({ title: "Already downloaded", description: "Its snapshot exists, but this UI has no record of it. Tick \"Force re-download\" to read its plugins again.", color: "warning" });
  }
  await refresh().catch(() => {});
}

function scriptDone(run: Run) {
  if (run.status === "succeeded") loadScript();
}

// ---- Stage 3: plugins → template
const packages = ref<Package[]>([]);
const forceImage = ref(false);
const building = ref(false);
async function buildImage() {
  building.value = true;
  try {
    const r = await api<{ imageKey: string; runId?: string; cached?: boolean }>(`/scripts/${ws.value.scriptId}/plugins`, {
      body: { packages: packages.value.filter((p) => p.name.trim()), force: forceImage.value },
    });
    if (r.runId) ws.value.imageRunId = r.runId;
    else {
      ws.value.imageKey = r.imageKey;
      await refresh();
      toast.add({ title: "Template already built", description: r.imageKey, color: "success", icon: "i-lucide-circle-check" });
    }
  } catch (e) {
    onError(e);
  } finally {
    building.value = false;
  }
}

async function imageDone(run: Run) {
  await refresh();
  if (run.status === "succeeded" && run.imageKey) {
    ws.value.imageKey = run.imageKey;
    toast.add({ title: "Template ready", description: run.imageKey, color: "success", icon: "i-lucide-circle-check" });
  }
}

const describe = (img: Image) => (img.packages.length ? img.packages.map((p) => `${p.name}@${p.version}`).join(", ") : "no plugins");

watch(() => ws.value.scriptId, () => loadScript(), { immediate: true });
</script>

<template>
  <div class="grid gap-4 lg:grid-cols-2">
    <UCard class="lg:col-span-2">
      <template #header>
        <div class="flex items-center gap-2">
          <UBadge label="1" variant="soft" />
          <h2 class="font-semibold">Base image</h2>
          <span class="text-sm text-muted">rhino-compute, Yak, scripts, plugin parser. Built once, then snapshotted.</span>
          <UButton class="ml-auto" icon="i-lucide-hammer" label="Build base" :loading="buildingBase" @click="buildBase" />
        </div>
      </template>
      <RunView v-if="ws.baseRunId" :run-id="ws.baseRunId" />
      <p v-else class="text-sm text-muted">No base build started from this browser yet. If the base already exists, skip to step 2.</p>
    </UCard>

    <UCard>
      <template #header>
        <div class="flex items-center gap-2">
          <UBadge label="2" variant="soft" />
          <h2 class="font-semibold">Download script</h2>
        </div>
      </template>
      <div class="space-y-3">
        <UFormField label="ScriptId" help="GUID the script provider knows. The test definition is preselected.">
          <UInput v-model="ws.scriptId" class="w-full font-mono" placeholder="00000000-0000-0000-0000-000000000000" />
        </UFormField>
        <div class="flex items-center gap-3">
          <UButton icon="i-lucide-download" label="Download" :loading="downloading" @click="download" />
          <UCheckbox v-model="force" label="Force re-download" />
        </div>
        <RunView v-if="ws.scriptRunId" :run-id="ws.scriptRunId" @done="scriptDone" />
        <div v-if="script" class="space-y-2 rounded-lg bg-elevated p-3 text-sm">
          <div class="flex flex-wrap gap-x-4 gap-y-1 text-muted">
            <span class="tabular-nums">{{ script.bytes.toLocaleString() }} bytes</span>
            <span>sha256 <code>{{ script.sha256.slice(0, 12) }}…</code></span>
          </div>
          <div v-if="script.plugins.length">
            <p class="font-medium">Plugins found</p>
            <ul class="mt-1 space-y-0.5">
              <li v-for="p in script.plugins" :key="p.id ?? p.name ?? ''">{{ p.name }} <span class="text-muted">{{ p.version }} · {{ p.author }}</span></li>
            </ul>
          </div>
          <p v-else class="text-muted">No third-party plugins.</p>
        </div>
      </div>
    </UCard>

    <UCard>
      <template #header>
        <div class="flex items-center gap-2">
          <UBadge label="3" variant="soft" />
          <h2 class="font-semibold">Plugins → template</h2>
        </div>
      </template>
      <div class="space-y-3">
        <p class="text-sm text-muted">Yak packages to install, then snapshot as a template. Detected plugins are filled in after step 2; their Yak names may differ.</p>
        <div v-for="(p, i) in packages" :key="i" class="flex gap-2">
          <UInput v-model="p.name" placeholder="Package" class="flex-1" />
          <UInput v-model="p.version" placeholder="Version" class="w-32" />
          <UButton icon="i-lucide-x" color="neutral" variant="ghost" aria-label="Remove package" @click="packages.splice(i, 1)" />
        </div>
        <div class="flex flex-wrap gap-2">
          <UButton icon="i-lucide-plus" label="Add package" color="neutral" variant="outline" @click="packages.push({ name: '', version: '' })" />
          <UButton icon="i-lucide-package-check" label="Build template" :loading="building" :disabled="!ws.scriptId" @click="buildImage" />
          <UCheckbox v-model="forceImage" label="Force rebuild" class="self-center" />
        </div>
        <p class="text-xs text-muted">Templates are per base version, so a new base gets new templates automatically. Force rebuild is only for rebuilding on the same base.</p>
        <RunView v-if="ws.imageRunId" :run-id="ws.imageRunId" @done="imageDone" />
        <div v-if="images.length" class="space-y-2">
          <p class="text-sm font-medium">Templates for this script</p>
          <div
            v-for="img in images"
            :key="img.imageKey"
            class="flex items-center gap-2 rounded-lg border p-2 text-sm"
            :class="img.imageKey === ws.imageKey ? 'border-primary bg-primary/5' : 'border-default'"
          >
            <div class="min-w-0 flex-1">
              <code class="block truncate text-xs">{{ img.imageKey }}</code>
              <span class="text-muted">{{ describe(img) }}</span>
            </div>
            <UButton size="xs" :variant="img.imageKey === ws.imageKey ? 'solid' : 'outline'" :label="img.imageKey === ws.imageKey ? 'Selected' : 'Use'" @click="ws.imageKey = img.imageKey" />
          </div>
        </div>
      </div>
    </UCard>
  </div>
</template>
