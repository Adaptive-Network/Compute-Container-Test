<script setup lang="ts">
const route = useRoute();
const { handleCallback } = useAuth();
const error = ref("");

onMounted(async () => {
  try {
    if (route.query.error) throw new Error(String(route.query.error_description ?? route.query.error));
    await handleCallback(String(route.query.code ?? ""), String(route.query.state ?? ""));
    await navigateTo("/", { replace: true });
  } catch (e) {
    error.value = (e as Error).message;
  }
});
</script>

<template>
  <div class="mx-auto mt-16 max-w-md space-y-4">
    <template v-if="error">
      <UAlert color="neutral" variant="outline" icon="i-lucide-circle-alert" title="Sign-in failed" :description="error" />
      <UButton to="/" label="Back" variant="outline" color="neutral" />
    </template>
    <p v-else class="text-muted">Signing in…</p>
  </div>
</template>
