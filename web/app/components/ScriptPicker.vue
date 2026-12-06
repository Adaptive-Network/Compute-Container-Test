<script setup lang="ts">
// Chooses an uploaded script by file name. Picking one selects its newest template for solves and batches.
const { ws } = useWorkspace();
const { ready, refresh, use } = useScriptFiles();
const onError = useErrorToast();

const items = computed(() => ready.value.map((f) => ({ label: f.fileName, value: f.scriptId })));
const selected = computed({
  get: () => (ready.value.some((f) => f.scriptId === ws.value.scriptId) ? ws.value.scriptId : undefined),
  set: (id) => {
    const f = ready.value.find((x) => x.scriptId === id);
    if (f) use(f);
  },
});

onMounted(() => refresh().catch(onError));
</script>

<template>
  <div class="flex min-w-0 flex-1 items-center gap-1">
    <UTooltip text="Uploaded scripts whose template is built. Solves and batches use the chosen script's newest template.">
      <USelect v-model="selected" :items="items" placeholder="Choose a script" icon="i-lucide-file-code" class="min-w-0 flex-1" />
    </UTooltip>
    <UTooltip text="Reload the list of uploaded scripts">
      <UButton icon="i-lucide-refresh-cw" color="neutral" variant="ghost" aria-label="Refresh scripts" @click="refresh().catch(onError)" />
    </UTooltip>
  </div>
</template>
