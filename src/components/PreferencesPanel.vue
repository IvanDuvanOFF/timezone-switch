<script setup lang="ts">
import unicodeLicense from "@/Unicode-LICENSE.txt?raw";
import { computed, shallowRef } from "vue";
import { ArrowLeft, Check } from "@lucide/vue";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Alert, AlertDescription } from "./ui/alert";
import type { Prefs } from "@/model";
const props = defineProps<{ prefs: Prefs; pending: boolean; error: string }>();
const emit = defineEmits<{ back: []; update: [p: Prefs] }>();
const ru = computed(() => props.prefs.language === "ru");
const shortcut = shallowRef(props.prefs.shortcut);
function change(key: keyof Prefs, event: Event) {
  const field = event.target as HTMLInputElement;
  emit("update", {
    ...props.prefs,
    [key]: field.type === "checkbox" ? field.checked : field.value,
  });
  if (field.type === "checkbox") field.checked = Boolean(props.prefs[key]);
}
</script>
<template>
  <div class="p-4 overflow-auto">
    <div class="flex items-center gap-2 mb-3">
      <Button
        size="icon"
        variant="ghost"
        :aria-label="ru ? 'Назад' : 'Back'"
        @click="$emit('back')"
        ><ArrowLeft
      /></Button>
      <h1 class="font-semibold text-base">
        {{ ru ? "Настройки" : "Settings" }}
      </h1>
    </div>
    <fieldset :disabled="pending">
      <label class="option"
        >{{ ru ? "Запускать с Windows" : "Start with Windows"
        }}<input
          type="checkbox"
          :checked="prefs.autostart"
          @change="change('autostart', $event)"
      /></label>
      <label class="option"
        >{{ ru ? "Уведомления" : "Notifications"
        }}<input
          type="checkbox"
          :checked="prefs.notifications"
          @change="change('notifications', $event)"
      /></label>
      <label class="option gap-3">
        <span>{{
          ru
            ? "Менять регион Windows вместе с городом"
            : "Change the Windows region with the city"
        }}</span>
        <input
          type="checkbox"
          class="shrink-0"
          :checked="prefs.sync_region"
          @change="change('sync_region', $event)"
        />
      </label>
      <label class="option"
        >{{ ru ? "Тема" : "Theme"
        }}<select :value="prefs.theme" @change="change('theme', $event)">
          <option value="system">{{ ru ? "Системная" : "System" }}</option>
          <option value="light">{{ ru ? "Светлая" : "Light" }}</option>
          <option value="dark">{{ ru ? "Тёмная" : "Dark" }}</option>
        </select></label
      >
      <label class="option"
        >{{ ru ? "Язык" : "Language"
        }}<select :value="prefs.language" @change="change('language', $event)">
          <option value="ru">Русский</option>
          <option value="en">English</option>
        </select></label
      >
      <form
        class="pt-3"
        @submit.prevent="
          $emit('update', { ...prefs, shortcut: shortcut.trim() })
        "
      >
        <label for="shortcut">{{
          ru ? "Сочетание клавиш" : "Global shortcut"
        }}</label>
        <div class="flex gap-2 mt-2">
          <Input id="shortcut" v-model="shortcut" class="text-sm" /><Button
            size="icon"
            :aria-label="ru ? 'Сохранить' : 'Save'"
            ><Check
          /></Button>
        </div>
      </form>
    </fieldset>
    <details class="mt-4 text-xs muted select-text break-words">
      <summary class="cursor-pointer">
        {{ ru ? "Источники и лицензии" : "Data sources and licenses" }}
      </summary>
      <p class="my-2">
        GeoNames · cities5000, alternateNamesV2, countryInfo ·
        https://download.geonames.org/export/dump/ · CC BY 4.0 ·
        https://creativecommons.org/licenses/by/4.0/
      </p>
      <p>
        Unicode CLDR · windowsZones.xml, timezone.xml ·
        https://github.com/unicode-org/cldr
      </p>
      <p class="my-2">
        {{
          ru
            ? "Названия и варианты объединены, сопоставлены с зонами Windows, отсортированы по населению и сжаты."
            : "Names and aliases merged, mapped to Windows zones, sorted by population and compressed."
        }}
      </p>
      <pre class="whitespace-pre-wrap">{{ unicodeLicense }}</pre>
    </details>
    <Alert class="mt-2 py-1" variant="destructive" v-if="error"
      ><AlertDescription>{{ error }}</AlertDescription></Alert
    >
  </div>
</template>
