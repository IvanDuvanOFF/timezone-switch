<script setup lang="ts">
import { Settings, Power } from "@lucide/vue";
import { Alert, AlertDescription } from "./ui/alert";
import { Button } from "./ui/button";
defineProps<{
  ru: boolean;
  pending: boolean;
  error: string;
  searching: boolean;
}>();
defineEmits<{ settings: []; exit: [] }>();
</script>
<template>
  <Alert variant="destructive" v-if="error" class="px-3 py-1"
    ><AlertDescription>{{ error }}</AlertDescription></Alert
  >
  <footer class="flex items-center justify-between px-2 py-1.5 border-t">
    <Button
      variant="ghost"
      size="sm"
      :disabled="pending"
      :aria-label="ru ? 'Настройки' : 'Settings'"
      @click="$emit('settings')"
      ><Settings /><span v-if="!searching">{{
        ru ? "Настройки" : "Settings"
      }}</span></Button
    >
    <span class="muted text-[11px]" v-if="pending">{{
      ru ? "Подождите…" : "Please wait…"
    }}</span>
    <span class="muted text-[11px]" v-else-if="searching">{{
      ru ? "↑↓ выбор · Enter применить · Esc" : "↑↓ select · Enter apply · Esc"
    }}</span>
    <Button
      variant="ghost"
      size="sm"
      :disabled="pending"
      :aria-label="ru ? 'Выход' : 'Exit'"
      @click="$emit('exit')"
      ><Power /><span v-if="!searching">{{
        ru ? "Выход" : "Exit"
      }}</span></Button
    >
  </footer>
</template>
