<script setup lang="ts">
import type { Image, Package, Script } from "~/composables/useApi";

const { api } = useApi();
const { ws, rememberRun } = useWorkspace();
const { images, refresh } = useImages();
const onError = useErrorToast();
const toast = useToast();

// ---- Stage 1: base image
const baseRunId = useState("baseRunId", () => ws.value.runs.find((r) => r.kind === "base")?.runId ?? "");
const buildingBase = ref(false);
async function buildBase() {
  buildingBase.value = true;
  try {
    const { runId } = await api<{ runId: string }>("/images/base", { method: "POST" });
    baseRunId.value = runId;
    rememberRun(runId, "base");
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
    script.value = await api<Script>(`/scripts${force.value ? "?force=true" : ""}`, { body: { ScriptId: ws.value.scriptId.trim() } });
    ws.value.scriptId = script.value.ScriptId;
    packages.value = script.value.plugins.filter((p) => p.name).map((p) => ({ name: p.name!, version: p.version ?? "" }));
    await refresh();
  } catch (e) {
    onError(e);
  } finally {
    downloading.value = false;
  }
}

// ---- Stage 3: plugins + inputs
const packages = ref<Package[]>([]);
const building = ref(false);
async function buildImage() {
  building.value = true;
  try {
    const r = await api<Image>(`/scripts/${ws.value.scriptId}/plugins`, { body: { packages: packages.value.filter((p) => p.name.trim()) } });
    ws.value.imageKey = r.imageKey;
    await refresh();
    toast.add({ title: "Image ready", description: r.imageKey, color: "success", icon: "i-lucide-circle-check" });
  } catch (e) {
    onError(e);
  } finally {
    building.value = false;
  }
}

watch(() => ws.value.scriptId, () => refresh().catch(() => {}), { immediate: true });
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
      <RunView v-if="baseRunId" :run-id="baseRunId" />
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
        <div v-if="script" class="space-y-2 rounded-lg bg-elevated p-3 text-sm">
          <div class="flex flex-wrap gap-x-4 gap-y-1 text-muted">
            <span><code>{{ script.path }}</code></span>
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
          <h2 class="font-semibold">Plugins and inputs</h2>
        </div>
      </template>
      <div class="space-y-3">
        <p class="text-sm text-muted">Yak packages to install. Detected plugins are filled in after step 2; their Yak names may differ.</p>
        <div v-for="(p, i) in packages" :key="i" class="flex gap-2">
          <UInput v-model="p.name" placeholder="Package" class="flex-1" />
          <UInput v-model="p.version" placeholder="Version" class="w-32" />
          <UButton icon="i-lucide-x" color="neutral" variant="ghost" aria-label="Remove package" @click="packages.splice(i, 1)" />
        </div>
        <div class="flex flex-wrap gap-2">
          <UButton icon="i-lucide-plus" label="Add package" color="neutral" variant="outline" @click="packages.push({ name: '', version: '' })" />
          <UButton icon="i-lucide-package-check" label="Build image" :loading="building" :disabled="!ws.scriptId" @click="buildImage" />
        </div>
        <div v-if="images.length" class="space-y-2">
          <p class="text-sm font-medium">Images for this script</p>
          <div
            v-for="img in images"
            :key="img.imageKey"
            class="flex items-center gap-2 rounded-lg border p-2 text-sm"
            :class="img.imageKey === ws.imageKey ? 'border-primary bg-primary/5' : 'border-default'"
          >
            <div class="min-w-0 flex-1">
              <code class="block truncate text-xs">{{ img.imageKey }}</code>
              <span class="text-muted">
                {{ img.packages.length ? img.packages.map((p) => `${p.name}@${p.version}`).join(", ") : "no plugins" }}
                · inputs: {{ img.io.Inputs.map((i) => i.Name).join(", ") || "none" }}
              </span>
            </div>
            <UButton size="xs" :variant="img.imageKey === ws.imageKey ? 'solid' : 'outline'" :label="img.imageKey === ws.imageKey ? 'Selected' : 'Use'" @click="ws.imageKey = img.imageKey" />
          </div>
        </div>
      </div>
    </UCard>
  </div>
</template>
