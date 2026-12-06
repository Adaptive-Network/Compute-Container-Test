<script setup lang="ts">
// Raw Compute payload editor. The JSON is sent to the API as-is and forwarded to Compute untouched.
const props = defineProps<{ batch?: boolean }>();
const text = defineModel<string>({ required: true });
const error = computed(() => {
  if (!text.value.trim()) return "";
  const r = props.batch ? parsePayloads(text.value) : parsePayload(text.value);
  return "error" in r ? r.error : "";
});
const format = () => {
  try {
    text.value = JSON.stringify(JSON.parse(text.value), null, 2);
  } catch { /* leave as is; the error shows */ }
};
</script>

<template>
  <UFormField
    :label="batch ? 'Payloads (JSON)' : 'Payload (JSON)'"
    :help="batch ? 'One payload object, or an array of them. Each becomes its own solve.' : 'Compute\'s { values: [{ ParamName, InnerTree }] } format. Sent to Compute unchanged.'"
    :error="error || undefined"
  >
    <UTooltip :text="batch ? 'JSON sent as-is: one payload object, or an array of them' : 'JSON sent to Compute unchanged; only the definition (algo) is added in the sandbox'" :content="{ side: 'top', align: 'start' }">
      <UTextarea v-model="text" :rows="10" autoresize :maxrows="24" class="w-full font-mono text-xs" spellcheck="false" />
    </UTooltip>
    <template #hint>
      <UTooltip text="Re-indent the JSON">
        <UButton size="xs" variant="link" color="neutral" label="Format" @click="format" />
      </UTooltip>
      <UTooltip text="Replace with an example for the test definition (one text input, Name)">
        <UButton size="xs" variant="link" color="neutral" label="Example" @click="text = batch ? `[${EXAMPLE_PAYLOAD}]` : EXAMPLE_PAYLOAD" />
      </UTooltip>
    </template>
  </UFormField>
</template>
