<script setup lang="ts">
const { signedIn, user, logout } = useAuth();
useHead({ title: "Rhino Compute" });
</script>

<template>
  <UApp>
    <div class="min-h-screen bg-default">
      <header class="border-b border-default">
        <div class="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3">
          <UIcon name="i-lucide-box" class="size-5 text-highlighted" />
          <div>
            <h1 class="font-semibold leading-tight">Rhino Compute</h1>
            <p class="text-xs text-muted">Grasshopper on Vercel Sandbox</p>
          </div>
          <div class="ml-auto flex items-center gap-2">
            <template v-if="signedIn">
              <UTooltip text="Signed in through Keycloak. Your runs and batches are stored under this account.">
                <UBadge variant="subtle" color="neutral" icon="i-lucide-user">{{ user }}</UBadge>
              </UTooltip>
              <UTooltip text="Sign out of Keycloak and clear this tab's session">
                <UButton size="sm" variant="ghost" color="neutral" icon="i-lucide-log-out" label="Sign out" @click="logout" />
              </UTooltip>
            </template>
            <UTooltip text="Switch between light and dark mode">
              <UColorModeButton />
            </UTooltip>
          </div>
        </div>
      </header>
      <main class="mx-auto max-w-6xl px-4 py-6">
        <NuxtPage />
      </main>
    </div>
  </UApp>
</template>
