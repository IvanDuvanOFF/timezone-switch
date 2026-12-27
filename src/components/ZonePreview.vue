<script setup lang="ts">
import { Globe2 } from "@lucide/vue";
import { date, offset, type Clock, type City } from "@/model";
defineProps<{
  current?: Clock & { label: string };
  selected?: City;
  ru: boolean;
}>();
</script>
<template>
  <header class="flex items-center gap-2.5 px-4 py-3.5">
    <div class="globe"><Globe2 :size="21" /></div>
    <div class="min-w-0 flex-1">
      <h1 class="truncate text-sm font-semibold" :title="current?.label">
        {{ current?.label || "Windows" }}
      </h1>
      <p class="muted text-xs" v-if="current">
        {{ offset(current.offset) }} ·
        {{ date(current.date, ru ? "ru" : "en") }}
      </p>
    </div>
    <strong class="text-2xl tracking-tight font-semibold">{{
      current?.time || "–:–"
    }}</strong>
    <span class="sr-only" aria-live="polite" v-if="selected"
      >{{ selected[ru ? "ru" : "en"] }} {{ selected.date }} {{ selected.time }}
      {{ offset(selected.offset) }}</span
    >
  </header>
</template>
