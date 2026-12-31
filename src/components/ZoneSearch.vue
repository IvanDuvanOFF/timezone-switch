<script setup lang="ts">
import { Search, X } from "@lucide/vue";
import { Input } from "./ui/input";
defineProps<{ modelValue: string; ru: boolean; pending: boolean }>();
defineEmits<{ "update:modelValue": [value: string] }>();
function focus() {
  document.getElementById("search")?.focus();
}
</script>
<template>
  <label class="relative mx-3 flex items-center">
    <Search class="absolute left-3 muted" :size="16" />
    <Input
      id="search"
      class="pl-9 pr-8 text-sm rounded-lg"
      autocomplete="off"
      spellcheck="false"
      :disabled="pending"
      :aria-label="ru ? 'Поиск города' : 'Search cities'"
      :placeholder="ru ? 'Город или UTC, например +3' : 'City or UTC, e.g. +3'"
      :model-value
      @update:model-value="!pending && $emit('update:modelValue', String($event))"
    />
    <button
      v-if="modelValue"
      :disabled="pending"
      :aria-label="ru ? 'Очистить' : 'Clear'"
      class="absolute right-2 p-1 muted"
      @click.prevent="
        $emit('update:modelValue', '');
        focus();
      "
    >
      <X :size="14" />
    </button>
  </label>
</template>
