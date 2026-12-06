<script setup lang="ts">
import type { TabsItem } from "@nuxt/ui";

const { signedIn, login } = useAuth();
const tab = useState("tab", () => "pipeline");
const items: (TabsItem & { tooltip: string })[] = [
  { label: "Pipeline", icon: "i-lucide-workflow", value: "pipeline", slot: "pipeline", tooltip: "Build the base image, download a script and build templates" },
  { label: "Solve", icon: "i-lucide-play", value: "solve", slot: "solve", tooltip: "Run one payload in a fresh sandbox and watch it live" },
  { label: "Batches", icon: "i-lucide-layers", value: "batches", slot: "batches", tooltip: "Solve many payloads, each in its own sandbox, a few at a time" },
  { label: "Runs", icon: "i-lucide-activity", value: "runs", slot: "runs", tooltip: "Past runs, their timings, and Rhino startup vs solve analytics" },
];
</script>

<template>
  <div v-if="!signedIn" class="mx-auto mt-16 max-w-md">
    <UCard>
      <div class="space-y-4">
        <div>
          <h2 class="text-lg font-semibold">Sign in</h2>
          <p class="mt-1 text-sm text-muted">
            Uses the local Keycloak (realm <code>rhino</code>). The test user's credentials are in
            <code>keycloak/realm.json</code>.
          </p>
        </div>
        <UTooltip text="Opens the Keycloak sign-in page, then brings you back here">
          <UButton block size="lg" icon="i-lucide-log-in" label="Sign in with Keycloak" @click="login" />
        </UTooltip>
      </div>
    </UCard>
  </div>

  <UTabs v-else v-model="tab" :items="items" :unmount-on-hide="false" variant="link" color="neutral" class="w-full">
    <template #default="{ item }">
      <UTooltip :text="item.tooltip" :content="{ side: 'bottom' }"><span>{{ item.label }}</span></UTooltip>
    </template>
    <template #pipeline><PipelinePanel class="mt-4" /></template>
    <template #solve><SolvePanel class="mt-4" /></template>
    <template #batches><BatchPanel class="mt-4" /></template>
    <template #runs><RunsPanel class="mt-4" /></template>
  </UTabs>
</template>
