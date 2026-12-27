import {
  computed,
  shallowRef,
  onMounted,
  onUnmounted,
  nextTick,
  watch,
} from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { message, type Data, type Prefs, type Snapshot } from "@/model";

export function useTimeZoneSwitcher() {
  const data = shallowRef<Data>({
    prefs: {
      language: "ru",
      theme: "system",
      notifications: true,
      sync_region: true,
      autostart: false,
      shortcut: "Alt+Shift+T",
    },
    favorites: [],
    recent: [],
    warning: "",
  });
  const snapshot = shallowRef<Snapshot>();
  const query = shallowRef(""),
    selectedId = shallowRef(""),
    failure = shallowRef("");
  const pending = shallowRef(false),
    settings = shallowRef(false),
    visible = shallowRef(false);
  const prefs = computed(() => data.value.prefs);
  const ru = computed(() => prefs.value.language === "ru");
  const error = computed(() =>
    message(failure.value || data.value.warning, ru.value),
  );
  const searching = computed(() => !!query.value.trim());
  const page = shallowRef(0);
  const total = computed(() => snapshot.value?.total ?? 0);
  const loading = shallowRef(false);
  const cities = computed(() =>
    loading.value ? [] : (snapshot.value?.cities ?? []),
  );
  const selected = computed(() =>
    cities.value.find((c) => c.id === selectedId.value),
  );
  const current = computed(() => {
    const clock = snapshot.value?.current;
    const last = snapshot.value?.last;
    return (
      clock && {
        ...clock,
        label:
          last?.[prefs.value.language] ||
          snapshot.value?.system_name ||
          clock.zone,
      }
    );
  });
  let request = 0;
  let delayed: number | undefined;
  let enterOnArrival = false;
  function requestPage(index: number) {
    page.value = index;
    selectedId.value = "";
    failure.value = "";
    enterOnArrival = false;
    loading.value = true;
    ++request;
    clearTimeout(delayed);
    delayed = window.setTimeout(() => refresh(true), 65);
  }
  watch(query, () => requestPage(0), { flush: "sync" });
  watch(
    prefs,
    (p) => {
      document.documentElement.dataset.theme = p.theme;
      document.documentElement.lang = p.language;
    },
    { immediate: true },
  );
  async function refresh(reset = false) {
    const token = ++request;
    try {
      const result = await invoke<Snapshot>("snapshot", {
        query: query.value,
        page: page.value,
      });
      if (token !== request) return;
      snapshot.value = result;
      loading.value = false;
      if (reset || !selected.value)
        selectedId.value = searching.value ? (result.cities[0]?.id ?? "") : "";
      if (enterOnArrival && visible.value && selected.value)
        void apply(selected.value.id);
      enterOnArrival = false;
    } catch {
      if (token !== request) return;
      loading.value = false;
      enterOnArrival = false;
      snapshot.value = undefined;
      failure.value = "read";
    }
  }
  async function open(target: string) {
    visible.value = true;
    settings.value = target === "settings";
    query.value = "";
    selectedId.value = "";
    page.value = 0;
    enterOnArrival = false;
    ++request;
    clearTimeout(delayed);
    loading.value = true;
    failure.value = "";
    try {
      data.value = await invoke<Data>("load");
    } catch {
      failure.value = "save";
    }
    await nextTick();
    document.getElementById("search")?.focus();
    await refresh();
    if (target.startsWith("city:")) await apply(target.slice(5));
  }
  async function run(action: () => Promise<void>) {
    if (pending.value) return;
    pending.value = true;
    failure.value = "";
    try {
      await action();
    } catch (e) {
      failure.value = String(e);
      await refresh();
    } finally {
      pending.value = false;
    }
  }
  function apply(id: string) {
    if (!id) return;
    return run(async () => {
      await invoke("apply_city", { id });
    });
  }
  function update(prefs: Prefs) {
    return run(async () => {
      data.value = await invoke<Data>("preferences", { prefs });
    });
  }
  function toggle(id: string) {
    return run(async () => {
      data.value = await invoke<Data>("favorite", { id });
      await refresh();
    });
  }
  function key(event: KeyboardEvent) {
    if (pending.value || event.isComposing) return;
    if (event.key === "Escape") {
      void invoke("hide");
      return;
    }
    if (settings.value || !(event.target instanceof HTMLInputElement)) return;
    if (event.key === "Enter") {
      if (loading.value && searching.value) enterOnArrival = true;
      else if (selected.value) void apply(selected.value.id);
      return;
    }
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const list = cities.value,
      n = list.length,
      i = list.findIndex((c) => c.id === selectedId.value);
    if (n)
      selectedId.value =
        list[
          i < 0
            ? event.key === "ArrowDown"
              ? 0
              : n - 1
            : (i + (event.key === "ArrowDown" ? 1 : -1) + n) % n
        ]!.id;
  }
  const stops: UnlistenFn[] = [];
  let timer: number;
  onMounted(async () => {
    stops.push(
      await listen<string>("open", (event) => open(event.payload)),
      await listen("hidden", () => {
        visible.value = false;
        enterOnArrival = false;
        clearTimeout(delayed);
        ++request;
      }),
    );
    window.addEventListener("keydown", key);
    timer = window.setInterval(() => {
      if (visible.value && !pending.value && !loading.value && !settings.value)
        void refresh();
    }, 10000);
    await invoke("ready");
  });
  onUnmounted(() => {
    stops.forEach((stop) => stop());
    clearInterval(timer);
    clearTimeout(delayed);
    ++request;
    window.removeEventListener("keydown", key);
  });
  return {
    prefs,
    ru,
    settings,
    query,
    selectedId,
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
    favorites: computed(() => data.value.favorites),
    activeId: computed(() => snapshot.value?.last?.id),
    exit: () => invoke("exit"),
  };
}
