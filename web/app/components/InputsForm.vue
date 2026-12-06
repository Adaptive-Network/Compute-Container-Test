<script setup lang="ts">
import type { Io } from "~/composables/useApi";

// One field per definition input, prefilled with the definition's defaults; one item per line.
// Used by the Solve tab and the batch payload editor.
const props = defineProps<{ io: Io; vary?: string }>();
const form = defineModel<Record<string, string>>({ required: true });

const range = (atLeast: number, atMost: number) =>
  atLeast === atMost ? `${atLeast}` : `${atLeast}–${atMost > 1e6 ? "∞" : atMost}`;

watch(
  () => props.io,
  (io) => {
    form.value = Object.fromEntries(io.Inputs.map((i) => [i.Name, form.value[i.Name] ?? defaultText(i)]));
  },
  { immediate: true },
);
</script>

<template>
  <div class="space-y-4">
    <UFormField
      v-for="input in io.Inputs"
      :key="input.Name"
      :label="input.Name"
      :required="input.AtLeast > 0"
      :hint="`${input.ParamType} · ${range(input.AtLeast, input.AtMost)} item(s)`"
      :help="vary === input.Name ? 'One payload per line.' : input.Description || 'One item per line.'"
    >
      <UTextarea
        v-model="form[input.Name]"
        :rows="vary === input.Name ? 4 : 2"
        autoresize
        class="w-full font-mono"
        :color="vary === input.Name ? 'primary' : undefined"
        :highlight="vary === input.Name"
      />
    </UFormField>
  </div>
</template>
