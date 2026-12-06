<script setup lang="ts">
// A solve's result exactly as Compute returned it, pretty-printed, with a copy button. Geometry items stay as
// Compute encodes them (a JSON string wrapping a base64 3dm archive); long strings wrap instead of scrolling sideways.
const props = defineProps<{ value: unknown }>();
const text = computed(() => JSON.stringify(props.value, null, 2) ?? "null");
const copied = ref(false);

async function copy() {
  await navigator.clipboard.writeText(text.value);
  copied.value = true;
  setTimeout(() => (copied.value = false), 1500);
}
</script>

<template>
  <div class="relative">
    <UTooltip text="Copy the raw JSON">
      <UButton
        class="absolute right-1 top-1"
        size="xs"
        color="neutral"
        variant="ghost"
        :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
        aria-label="Copy the raw JSON"
        @click="copy"
      />
    </UTooltip>
    <pre class="max-h-96 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3 pr-10 font-mono text-xs">{{ text }}</pre>
  </div>
</template>
