<script setup lang="ts">
import type { TabsItem } from "@nuxt/ui";

const { signedIn, login } = useAuth();
const tab = useState("tab", () => "pipeline");
const items: TabsItem[] = [
  { label: "Pipeline", icon: "i-lucide-workflow", value: "pipeline", slot: "pipeline" },
  { label: "Solve", icon: "i-lucide-play", value: "solve", slot: "solve" },
  { label: "Batches", icon: "i-lucide-layers", value: "batches", slot: "batches" },
  { label: "Runs", icon: "i-lucide-activity", value: "runs", slot: "runs" },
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
        <UButton block size="lg" icon="i-lucide-log-in" label="Sign in with Keycloak" @click="login" />
      </div>
    </UCard>
  </div>

  <UTabs v-else v-model="tab" :items="items" :unmount-on-hide="false" variant="link" class="w-full">
    <template #pipeline><PipelinePanel class="mt-4" /></template>
    <template #solve><SolvePanel class="mt-4" /></template>
    <template #batches><BatchPanel class="mt-4" /></template>
    <template #runs><RunsPanel class="mt-4" /></template>
  </UTabs>
</template>
