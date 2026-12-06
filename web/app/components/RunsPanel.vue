<script setup lang="ts">
const { ws } = useWorkspace();
const lookup = ref("");
const current = ref(ws.value.runs[0]?.runId ?? "");
const open = () => {
  if (lookup.value.trim()) current.value = lookup.value.trim();
};
</script>

<template>
  <div class="grid gap-4 lg:grid-cols-3">
    <UCard>
      <template #header><h2 class="font-semibold">Recent runs</h2></template>
      <div class="space-y-3">
        <div class="flex gap-2">
          <UInput v-model="lookup" placeholder="Run ID" class="flex-1 font-mono" @keydown.enter="open" />
          <UButton icon="i-lucide-search" aria-label="Open run" @click="open" />
        </div>
        <ul class="space-y-1">
          <li v-for="r in ws.runs" :key="r.runId">
            <button
              class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-elevated"
              :class="r.runId === current ? 'bg-elevated' : ''"
              @click="current = r.runId"
            >
              <UBadge variant="soft" color="neutral" class="w-24 justify-center capitalize">{{ r.kind }}</UBadge>
              <span class="flex-1 truncate font-mono text-xs text-muted">{{ r.runId }}</span>
              <span class="text-xs text-muted">{{ new Date(r.at).toLocaleTimeString() }}</span>
            </button>
          </li>
          <li v-if="!ws.runs.length" class="text-sm text-muted">Runs started from this browser appear here.</li>
        </ul>
      </div>
    </UCard>
    <UCard class="lg:col-span-2">
      <template #header><h2 class="font-semibold">Run details</h2></template>
      <RunView v-if="current" :run-id="current" />
      <p v-else class="text-sm text-muted">Choose a run.</p>
    </UCard>
  </div>
</template>
