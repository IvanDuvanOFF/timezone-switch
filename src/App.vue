<script setup lang="ts">
import { useTimeZoneSwitcher } from "./composables/useTimeZoneSwitcher";
import ZonePreview from "./components/ZonePreview.vue";
import ZoneSearch from "./components/ZoneSearch.vue";
import CityList from "./components/CityList.vue";
import SwitcherFooter from "./components/SwitcherFooter.vue";
import PreferencesPanel from "./components/PreferencesPanel.vue";
const {
  prefs,
  ru,
  settings,
  query,
  selectedId,
  activeId,
  searching,
  cities,
  loading,
  page,
  total,
  requestPage,
  current,
  selected,
  pending,
  error,
  apply,
  toggle,
  update,
  open,
  favorites,
  exit,
} = useTimeZoneSwitcher();
</script>
<template>
  <main :aria-busy="pending">
    <PreferencesPanel
      v-if="settings"
      :prefs
      :pending
      :error
      @update="update"
      @back="open('search')"
    />
    <template v-else>
      <ZonePreview :current :selected :ru />
      <ZoneSearch v-model="query" :ru :pending />
      <CityList
        :cities
        :page
        :loading
        :total
        @page-change="requestPage"
        :selected-id
        :active-id
        :searching
        :favorites
        :ru
        :pending
        :current
        @apply="apply"
        @highlight="selectedId = $event"
        @toggle-favorite="toggle"
      />
      <SwitcherFooter
        :ru
        :pending
        :error
        :searching
        @settings="open('settings')"
        @exit="exit"
      />
    </template>
  </main>
</template>
