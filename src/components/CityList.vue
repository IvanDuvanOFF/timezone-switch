<script setup lang="ts">
import { Star, Check, SearchX } from "@lucide/vue";
import { watch } from "vue";
import { date, offset, type Clock, type City } from "@/model";
const props = defineProps<{
  cities: City[];
  page: number;
  total: number;
  loading: boolean;
  selectedId: string;
  activeId?: string;
  searching: boolean;
  favorites: string[];
  ru: boolean;
  pending: boolean;
  current?: Clock;
}>();
defineEmits<{
  apply: [id: string];
  pageChange: [index: number];
  highlight: [id: string];
  toggleFavorite: [id: string];
}>();
watch(
  () => props.selectedId,
  () =>
    document.querySelector(".selected")?.scrollIntoView({ block: "nearest" }),
  { flush: "post" },
);
function title(i: number) {
  if (props.searching)
    return i === 0 ? (props.ru ? "Результаты" : "Results") : "";
  const fav = (n: number) =>
    props.favorites.includes(props.cities[n]?.id ?? "");
  if (i && fav(i) === fav(i - 1)) return "";
  return fav(i)
    ? props.ru
      ? "Избранное"
      : "Favorites"
    : props.ru
      ? "Недавние"
      : "Recent";
}
</script>
<template>
  <section class="flex-1 min-h-0 overflow-auto px-2 py-1.5">
    <template v-for="(city, i) in cities" :key="city.id">
      <h2 class="caption" v-if="title(i)">{{ title(i) }}</h2>
      <div
        class="row"
        :class="{
          selected: city.id === selectedId,
          active: activeId === city.id,
        }"
      >
        <button
          :disabled="pending"
          class="flex items-center flex-1 min-w-0 gap-1.5 text-left py-2.5 pl-2"
          @focus="$emit('highlight', city.id)"
          @click="$emit('apply', city.id)"
        >
          <span
            class="min-w-0 truncate font-medium"
            :title="
              city[ru ? 'ru' : 'en'] +
              ' · ' +
              city[ru ? 'country_ru' : 'country']
            "
            >{{ city[ru ? "ru" : "en"]
            }}<small
              class="block truncate muted text-[11px] font-normal"
              v-if="
                searching ||
                cities.some(
                  (other) =>
                    other.id !== city.id &&
                    other[ru ? 'ru' : 'en'] === city[ru ? 'ru' : 'en'],
                )
              "
              >{{ city[ru ? "country_ru" : "country"] }}</small
            ></span
          >
          <Check
            v-if="current?.zone === city.zone && activeId !== city.id"
            :size="14"
            class="shrink-0"
          />
          <span class="ml-auto muted text-[11px]">{{
            offset(city.offset)
          }}</span>
          <span class="text-right font-semibold w-11"
            >{{ city.time
            }}<small
              class="block text-[10px] muted leading-none"
              v-if="current?.date !== city.date"
              >{{ date(city.date, ru ? "ru" : "en") }}</small
            ></span
          >
        </button>
        <button
          class="p-2.5"
          :disabled="pending"
          :aria-pressed="favorites.includes(city.id)"
          :aria-label="
            (ru ? 'Избранное, ' : 'Favorite, ') + city[ru ? 'ru' : 'en']
          "
          @click.stop="$emit('toggleFavorite', city.id)"
        >
          <Star :size="15" class="star" />
        </button>
      </div>
    </template>
    <div
      v-if="!cities.length && !loading"
      class="h-full flex flex-col gap-2 items-center justify-center muted text-sm"
    >
      <SearchX :size="23" />{{
        searching
          ? ru
            ? "Город не найден"
            : "No cities found"
          : ru
            ? "Найдите город или введите UTC"
            : "Search by city or UTC"
      }}
    </div>
    <nav
      v-if="total > 50 && !loading"
      class="flex justify-around items-center py-2 text-xs"
    >
      <button
        class="p-2"
        :disabled="pending || page === 0"
        @click="$emit('pageChange', page - 1)"
      >
        ← {{ ru ? "Назад" : "Previous" }}
      </button>
      <span>{{ page + 1 }} / {{ Math.ceil(total / 50) }}</span>
      <button
        class="p-2"
        :disabled="pending || (page + 1) * 50 >= total"
        @click="$emit('pageChange', page + 1)"
      >
        {{ ru ? "Далее" : "Next" }} →
      </button>
    </nav>
  </section>
</template>
