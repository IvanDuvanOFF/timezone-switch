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

interface OpenRequest {
  token: number;
  target: string;
}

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
    failure = shallowRef<{ code: string; city?: string }>();
  const pending = shallowRef(false),
    preparing = shallowRef(false),
    settings = shallowRef(false),
    visible = shallowRef(false);
  const prefs = computed(() => data.value.prefs);
  const ru = computed(() => prefs.value.language === "ru");
  const error = computed(() =>
    message(failure.value?.code || data.value.warning, ru.value),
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
  let session = 0;
  let disposed = false;
  let delayed: number | undefined;
  let enterOnArrival = false;
  let panelToken: number | undefined;
  let presentingFailure: number | undefined;
  function requestPage(index: number) {
    if (pending.value || preparing.value) return;
    page.value = index;
    selectedId.value = "";
    failure.value = undefined;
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
  async function refresh(reset = false, preserveFailure = false, city?: string) {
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
      if (!preserveFailure || !failure.value)
        failure.value = { code: "read", city };
    }
  }
  async function present(active: number) {
    await nextTick();
    if (active !== session || disposed || panelToken === undefined) return;
    // Flush theme and layout while the native window is still hidden. A hidden
    // webview may suspend animation frames, so presentation never waits on one.
    document.documentElement.getBoundingClientRect();
    try {
      const shown = await invoke<boolean>("present", { token: panelToken });
      if (active !== session || disposed || !shown) return;
      visible.value = true;
      document.getElementById("search")?.focus();
    } catch {
      if (active === session) failure.value ??= { code: "read" };
    }
  }
  async function open(target: string) {
    if (panelToken === undefined) return;
    await prepare(target, panelToken);
  }
  async function prepare(target: string, token: number, offered = false) {
    if (disposed) return;
    if (
      target.startsWith("city:") &&
      (pending.value || (offered && presentingFailure === session))
    )
      return;
    const active = ++session;
    preparing.value = true;
    panelToken = token;
    const city = target.startsWith("city:") ? target.slice(5) : "";
    // Keep an already visible view stable until its replacement is ready.
    // Native open requests never show/focus the window themselves.
    enterOnArrival = false;
    ++request;
    clearTimeout(delayed);
    failure.value = undefined;
    let loaded: Data | undefined;
    try {
      // Only a new tray city needs admission. Explicit retry keeps its owner.
      loaded = await invoke<Data>(
        "load",
        offered && city ? { cityToken: token } : undefined,
      );
      if (active !== session) return;
    } catch (e) {
      if (active !== session) return;
      if (e === "cancelled") {
        invalidateSession();
        return;
      }
      failure.value = { code: "save", city };
    }
    if (loaded) data.value = loaded;
    settings.value = target === "settings";
    query.value = "";
    selectedId.value = "";
    page.value = 0;
    enterOnArrival = false;
    ++request;
    clearTimeout(delayed);
    loading.value = true;
    snapshot.value = undefined;
    await refresh(false, true, city);
    if (active !== session) return;
    preparing.value = false;
    if (city && !failure.value) {
      await apply(city);
    } else {
      await present(active);
    }
  }
  async function run(action: (active: number) => Promise<void>, city?: string) {
    if (pending.value || preparing.value || disposed || panelToken === undefined)
      return;
    const active = session;
    pending.value = true;
    failure.value = undefined;
    let failed = false;
    try {
      await action(active);
    } catch (e) {
      if (active !== session) return;
      if (city && e === "cancelled") return;
      failed = true;
      failure.value = { code: String(e), city };
      await refresh(false, true);
    } finally {
      // An IPC write already sent stays exclusive until it settles, even across opens.
      pending.value = false;
    }
    if (failed && active === session && !visible.value) {
      // Enable search before focus, but keep competing offers out until shown.
      presentingFailure = active;
      try {
        await present(active);
      } finally {
        if (presentingFailure === active) presentingFailure = undefined;
      }
    }
  }
  function apply(id: string) {
    if (!id) return;
    return run(async () => {
      await invoke("apply_city", { id, token: panelToken });
    }, id);
  }
  function update(prefs: Prefs) {
    return run(async (active) => {
      const saved = await invoke<Data>("preferences", { prefs });
      if (active === session) data.value = saved;
    });
  }
  function toggle(id: string) {
    return run(async (active) => {
      const saved = await invoke<Data>("favorite", { id });
      if (active !== session) return;
      data.value = saved;
      await refresh();
    });
  }
  function key(event: KeyboardEvent) {
    if (pending.value || event.isComposing) return;
    if (event.key === "Escape") {
      const token = panelToken;
      invalidateSession();
      void invoke("hide", { token });
      return;
    }
    if (preparing.value) return;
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
  function invalidateSession() {
    ++session;
    ++request;
    visible.value = false;
    preparing.value = false;
    panelToken = undefined;
    enterOnArrival = false;
    clearTimeout(delayed);
  }
  onMounted(async () => {
    const stopOpen = await listen<OpenRequest>("open", (event) =>
      prepare(event.payload.target, event.payload.token, true),
    );
    if (disposed) return stopOpen();
    stops.push(stopOpen);
    const stopHidden = await listen("hidden", invalidateSession);
    if (disposed) return stopHidden();
    stops.push(stopHidden);
    window.addEventListener("keydown", key);
    timer = window.setInterval(() => {
      if (
        visible.value &&
        !preparing.value &&
        !pending.value &&
        !loading.value &&
        !settings.value
      )
        void refresh();
    }, 10000);
    await invoke("ready");
  });
  onUnmounted(() => {
    const token = panelToken;
    disposed = true;
    invalidateSession();
    if (token !== undefined) void invoke("hide", { token });
    stops.forEach((stop) => stop());
    clearInterval(timer);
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
    pending: computed(() => pending.value || preparing.value),
    error,
    canRetry: computed(() =>
      !!failure.value?.city && !pending.value && !preparing.value,
    ),
    retry: () => {
      const city = failure.value?.city;
      if (city && !pending.value && !preparing.value) return open(`city:${city}`);
    },
    apply,
    toggle,
    update,
    open,
    favorites: computed(() => data.value.favorites),
    activeId: computed(() => snapshot.value?.last?.id),
    exit: () => invoke("exit"),
  };
}
