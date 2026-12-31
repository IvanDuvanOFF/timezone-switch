import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import App from "../../src/App.vue";
import { useTimeZoneSwitcher } from "../../src/composables/useTimeZoneSwitcher";
import type { Data, Language, Snapshot } from "../../src/model";
import { cityFixtures, dataFixture, deferred, ipc, snapshotFixture, timerBaseline, pendingTimers, useFixtureClock } from "./fixtures";

const n1 = "gn:590031", n2 = "gn:593116", city = "city:" + n1;
const ready = ["ready"], load = ["load"], read = ["snapshot", { query: "", page: 0 }];
const cityLoad = (cityToken: number) => ["load", { cityToken }];
const show = (token: number) => ["present", { token }];
const write = (token: number, id = n1) => ["apply_city", { id, token }];
const hide = (token: number) => ["hide", { token }];
const history = () => ipc.calls.map(({ command, args }) => args ? [command, args] : [command]);
const data = (language: Language = "en"): Data => {
  const d = dataFixture();
  d.recent = ["London"];
  d.favorites = [n1];
  d.prefs.language = language;
  d.prefs.theme = language === "ru" ? "dark" : "system";
  return d;
};
function view(...indices: number[]): Snapshot {
  const cities = cityFixtures();
  return { ...snapshotFixture(), current: cities[4]!, last: cities[4]!,
    cities: indices.map(i => cities[i]!), total: indices.length };
}
let app: VueWrapper | undefined;
let trace: string[];
let focusErrors: unknown[];
let baseline: () => void;
const root = document.documentElement;
const focusDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "focus")!;
const nativeFocus = HTMLElement.prototype.focus;
const nativeLayout = Object.getOwnPropertyDescriptor(root, "getBoundingClientRect");

type Switcher = ReturnType<typeof useTimeZoneSwitcher>;
type FailurePrefix = "write" | "load" | "snapshot" | "empty" | "rejected";
const unrelated = [
  ["01", "write"], ["01", "load"],
  ["02", "write"], ["02", "load"],
  ["03", "write"], ["03", "load"], ["03", "snapshot"],
  ["04", "write"], ["04", "rejected"],
  ["05", "rejected"], ["05", "empty"], ["05", "snapshot"],
] as const;

async function failedCity(host: boolean, source: FailurePrefix, expected: unknown[]) {
  const mounted: { api?: Switcher } = {};
  if (host) {
    app = mount({
      setup() {
        mounted.api = useTimeZoneSwitcher();
        return () => null;
      },
    }, { attachTo: document.body });
    await flushPromises();
  } else await start();
  expect(history()).toEqual(expected);
  const api = mounted.api;
  const preparation = source === "load" || source === "snapshot";
  const ru = source === "load";
  if (ru) ipc.handlers.set("load", () => Promise.reject("save"));
  if (source === "snapshot") ipc.handlers.set("snapshot", () => Promise.reject("read"));
  const apply = preparation ? undefined : hold<void>("apply_city");
  await open(city, 41);
  expected.push(cityLoad(41), read);
  if (apply) {
    expected.push(write(41));
    expect(history()).toEqual(expected);
    const q = hold<Snapshot>("snapshot");
    apply.reject("write");
    await flushPromises();
    expected.push(read);
    expect(history()).toEqual(expected);
    if (source === "rejected") q.reject("read");
    else q.resolve(source === "empty" ? view() : view(0, 2));
    await flushPromises();
  }
  expected.push(show(41));
  expect(history()).toEqual(expected);
  const initial = ru ? copy.save[1]! : source === "snapshot" ? copy.read[0]! : copy.write[0]!;
  const rows = source === "write" || ru ? 2 : 0;
  if (api) {
    expect(api.error.value).toBe(initial);
    expect(api.pending.value).toBe(false);
    expect(api.canRetry.value).toBe(true);
    expect(api.cities.value).toHaveLength(rows);
  } else {
    expect(host).toBe(false);
    busy(false);
    expect(alerts()).toEqual([initial]);
    retryControl(true, ru);
    expect(app!.findAll(".row")).toHaveLength(rows);
    expect(document.activeElement?.id).toBe("search");
  }
  defaults();
  return api;
}

for (const host of [false, true]) {
  for (const [id, variant] of unrelated) {
    it(`TC-007-R3-${id} ${host ? "composable" : "DOM"} ${variant}`, async () => {
      const expected: unknown[] = [ready];
      const settings = id === "04";
      const source = settings ? "write" : variant;
      const api = await failedCity(host, source, expected);
      const captured = api?.retry;
      const check = (pending: boolean, error = "") => {
        expect(history()).toEqual(expected);
        if (api) {
          expect(api.pending.value).toBe(pending);
          expect(api.canRetry.value).toBe(false);
          expect(api.error.value).toBe(error);
        } else {
          busy(pending);
          retryControl(false);
          expect(alerts()).toEqual(error ? [error] : []);
        }
      };
      if (id === "05") {
        ipc.handlers.set("snapshot", () => view(2));
        const applying = hold<void>("apply_city");
        if (captured) void captured();
        else await retry()!.trigger("click");
        await flushPromises();
        expected.push(load, read, write(41));
        check(true);
        applying.resolve();
        await flushPromises();
        check(false);
        await endScenario(expected, 41);
        return;
      }

      const ru = source === "load";
      const saveError = copy.save[ru ? 1 : 0]!;
      if (id === "03") {
        const poll = hold<Snapshot>("snapshot");
        await vi.advanceTimersByTimeAsync(9999);
        expect(history()).toEqual(expected);
        await vi.advanceTimersByTimeAsync(1);
        expected.push(read);
        expect(history()).toEqual(expected);
        if (api) {
          expect(api.pending.value).toBe(false);
          expect(api.canRetry.value).toBe(true);
        } else {
          busy(false);
          retryControl(true, ru);
        }
        poll.reject("read");
        await flushPromises();
        check(false, copy.read[ru ? 1 : 0]!);
        if (api) expect(api.cities.value).toHaveLength(0);
        else expect(app!.findAll(".row")).toHaveLength(0);
      } else {
        const preferences = { ...data().prefs, notifications: false };
        const notification = () => app!.findAll<HTMLInputElement>('fieldset input[type="checkbox"]')[1]!;
        const favorite = () => app!.findAll(".row button[aria-pressed]")[1]!;
        if (settings) {
          if (api) await api.open("settings");
          else await app!.get('footer button[aria-label="Settings"]').trigger("click");
          await flushPromises();
          expected.push(load, read, show(41));
          check(false);
          if (api) expect(api.settings.value).toBe(true);
          else expect(notification().element.checked).toBe(true);
        } else if (api) expect(api.favorites.value).not.toContain(n2);
        else expect(favorite().attributes("aria-pressed")).toBe("false");

        const action = hold<Data>(settings ? "preferences" : "favorite");
        const q = hold<Snapshot>("snapshot");
        if (settings) {
          if (api) void api.update({ ...preferences });
          else await notification().setValue(false);
          expected.push(["preferences", { prefs: preferences }]);
        } else {
          if (api) void api.toggle(n2);
          else await favorite().trigger("click");
          expected.push(["favorite", { id: n2 }]);
        }
        await flushPromises();
        check(true);
        if (id === "01") {
          const saved = data();
          saved.favorites.push(n2);
          action.resolve(saved);
        } else action.reject("save");
        await flushPromises();
        expected.push(read);
        check(true, id === "01" ? "" : saveError);
        if (settings && variant === "rejected") q.reject("read");
        else q.resolve(view(0, 2));
        await flushPromises();
        check(false, id === "01" ? "" : saveError);
        if (settings) {
          if (api) expect(api.prefs.value).toEqual(data().prefs);
          else expect(notification().element.checked).toBe(true);
        } else if (api) expect(api.favorites.value.includes(n2)).toBe(id === "01");
        else expect(favorite().attributes("aria-pressed")).toBe(String(id === "01"));
      }
      if (captured) {
        void captured();
        await flushPromises();
        expect(history()).toEqual(expected);
        expect(api!.canRetry.value).toBe(false);
      }
      if (settings) {
        defaults();
        if (api) await api.open("search");
        else await app!.get('button[aria-label="Back"]').trigger("click");
        await flushPromises();
        expected.push(load, read, show(41));
        check(false);
        if (api) expect(api.settings.value).toBe(false);
        else expect(app!.find("#search").exists()).toBe(true);
      }
      await endScenario(expected, 41);
    });
  }
}

const alerts = () => Array.from(document.querySelectorAll('[role="alert"]'), a => a.textContent!.trim());
const retry = () => app!.findAll("button").find(b => /Retry city selection|Повторить выбор города/.test(b.text()));
const busy = (value: boolean) => expect(app!.get("main").attributes("aria-busy")).toBe(String(value));
const focusCount = () => trace.filter(t => t === "focus").length;

function retryControl(enabled: boolean, ru = false) {
  const buttons = app!.findAll("button").filter(b =>
    ["Retry city selection", "Повторить выбор города"].includes(b.text()));
  expect(buttons).toHaveLength(enabled ? 1 : 0);
  if (enabled) {
    expect(buttons[0]!.text()).toBe(ru ? "Повторить выбор города" : "Retry city selection");
    expect(buttons[0]!.attributes("disabled")).toBeUndefined();
  }
}

async function endScenario(expected: unknown[], token: number) {
  expect(history()).toEqual(expected);
  dispose();
  await flushPromises();
  expect(history()).toEqual([...expected, hide(token)]);
  expect(ipc.stops.map(stop => stop.mock.calls.length)).toEqual([1, 1]);
}

for (const visible of [false, true]) {
  for (const recovery of ["rows", "rejected"]) {
    for (const ending of ["retry", "fresh"]) {
      it(`TC-007-R1-01 ${visible ? "visible" : "hidden"} ${recovery} ${ending}`, async () => {
        const expected: unknown[] = [ready];
        const initialFocus = Number(visible);
        const apply = hold<void>("apply_city");
        await start();
        expect(history()).toEqual(expected);
        if (visible) {
          await open("search", 40);
          expected.push(load, read, show(40));
          expect(history()).toEqual(expected);
          expect(document.activeElement?.id).toBe("search");
        }
        await open(city, 41);
        expected.push(cityLoad(41), read, write(41));
        const blocked = () => {
          expect(history()).toEqual(expected);
          busy(true);
          retryControl(false);
          expect(app!.get("#search").attributes("disabled")).toBeDefined();
          expect(focusCount()).toBe(initialFocus);
        };
        blocked();
        const q = hold<Snapshot>("snapshot");
        apply.reject("write");
        await flushPromises();
        expected.push(read);
        blocked();
        await open("city:" + n2, 42);
        blocked();
        const presented: unknown[] = [];
        const p = deferred<boolean>();
        if (!visible) ipc.handlers.set("present", () => {
          presented.push([alerts(), app!.get("main").attributes("aria-busy")]);
          return p.promise;
        });
        if (recovery === "rows") q.resolve(view(0, 2));
        else q.reject("read");
        await flushPromises();
        if (!visible) expected.push(show(41));
        const settled = (focus: number) => {
          expect(history()).toEqual(expected);
          expect(alerts()).toEqual([copy.write[0]]);
          expect(app!.findAll(".row")).toHaveLength(recovery === "rows" ? 2 : 0);
          busy(false);
          retryControl(true);
          expect(app!.get("#search").attributes("disabled")).toBeUndefined();
          expect(focusCount()).toBe(focus);
        };
        settled(initialFocus);
        if (!visible) {
          expect(presented).toEqual([[[copy.write[0]], "false"]]);
          await open("city:" + n2, 43);
          settled(0);
        }
        p.resolve(true);
        await flushPromises();
        settled(1);
        expect(document.activeElement?.id).toBe("search");
        defaults();
        const next = hold<void>("apply_city");
        if (ending === "retry") {
          ipc.handlers.set("snapshot", () => view(2));
          await retry()!.trigger("click");
          await flushPromises();
          expected.push(load, read, write(41));
        } else {
          await open("city:" + n2, 44);
          expected.push(cityLoad(44), read, write(44, n2));
        }
        expect(history()).toEqual(expected);
        busy(true);
        retryControl(false);
        expect(alerts()).toEqual([]);
        next.resolve();
        await flushPromises();
        busy(false);
        expect(alerts()).toEqual([]);
        retryControl(false);
        expect(focusCount()).toBe(1);
        await endScenario(expected, ending === "retry" ? 41 : 44);
      });
    }
  }
}

const key = (key: string) => (document.querySelector("#search") ?? window)
  .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
async function start() {
  app = mount(App, { attachTo: document.body });
  await flushPromises();
}
async function open(target: string, token: number) {
  trace.push("open");
  ipc.open(target, token);
  await flushPromises();
}
function hold<T>(command: string) {
  const d = deferred<T>();
  ipc.handlers.set(command, () => d.promise);
  return d;
}
function defaults(language: Language = "en") {
  ipc.handlers.set("load", () => data(language));
  ipc.handlers.set("snapshot", () => view(0, 2));
  ipc.handlers.set("present", () => true);
}
beforeEach(() => {
  useFixtureClock();
  baseline = timerBaseline();
  ipc.reset();
  defaults();
  trace = [];
  focusErrors = [];
  ipc.observe = command => trace.push(command);
  Object.defineProperty(HTMLElement.prototype, "focus", {
    ...focusDescriptor,
    value(this: HTMLElement, options?: FocusOptions) {
      trace.push("focus");
      try {
        nativeFocus.call(this, options);
      } catch (error) {
        focusErrors.push(error);
        throw error;
      }
    },
  });
});
function dispose() {
  app?.unmount();
  app = undefined;
}
afterEach(() => {
  try {
    dispose();
    expect(focusErrors).toEqual([]);
    baseline();
    expect(ipc.stops.map(s => s.mock.calls.length)).toEqual(ipc.stops.map(() => 1));
    expect([...ipc.listeners.values()].every(s => !s.size)).toBe(true);
  } finally {
    Object.defineProperty(HTMLElement.prototype, "focus", focusDescriptor);
    if (nativeLayout) Object.defineProperty(root, "getBoundingClientRect", nativeLayout);
    else Reflect.deleteProperty(root, "getBoundingClientRect");
  }
});

async function compete() {
  busy(true);
  for (const selector of [".row:last-of-type button", ".row button[aria-pressed]", "footer button"]) {
    for (const button of app!.findAll(selector)) {
      expect(button.attributes("disabled")).toBeDefined();
      await button.trigger("click");
    }
  }
  expect(app!.get("#search").attributes("disabled")).toBeDefined();
  key("Enter"); key("Enter"); key("Escape");
  ipc.open("city:" + n2, 99);
  await vi.advanceTimersByTimeAsync(10000);
  await flushPromises();
}

for (const token of [41, 42]) {
  const hidden = token === 41;
  it(`TC-007-01/03 R3-01 single Narva dispatch and exclusion ${token}`, async () => {
    const loading = hold<Data>("load"), reading = hold<Snapshot>("snapshot");
    const present = hold<boolean>("present"), apply = hold<void>("apply_city");
    await start();
    expect(history()).toEqual([ready]);
    await open(hidden ? city : "search", token);
    const initialLoad = hidden ? cityLoad(token) : load;
    expect(history()).toEqual([ready, initialLoad]);
    busy(true);
    key("Enter"); key("Enter");
    loading.resolve(data()); await flushPromises();
    expect(history()).toEqual([ready, initialLoad, read]);
    expect(trace).toEqual(["ready", "open", "load", "snapshot"]);
    busy(true);
    reading.resolve(view(0, 2)); await flushPromises();
    const prefix: unknown[] = [ready, initialLoad, read];
    const expected = ["ready", "open", "load", "snapshot"];
    if (!hidden) {
      prefix.push(show(token));
      expected.push("present");
      expect(history()).toEqual(prefix);
      expect(trace).toEqual(expected);
      present.resolve(true); await flushPromises();
      expected.push("focus");
      expect(trace).toEqual(expected);
      expect(history()).toEqual(prefix);
      expect(document.activeElement?.id).toBe("search");
      trace.push("click"); expected.push("click");
      await app!.get(".row button").trigger("click");
    }
    prefix.push(write(token)); expected.push("apply_city");
    expect(history()).toEqual(prefix);
    expect(trace).toEqual(expected);
    expect(app!.findAll(".row")).toHaveLength(2);
    await compete();
    expect(history()).toEqual(prefix);
    expect(trace).toEqual(expected);
    apply.resolve(); await flushPromises();
    busy(false);
    ipc.emit("hidden"); await flushPromises();
    expect(history()).toEqual(prefix);
    expect(trace).toEqual(expected);
    defaults();
    ipc.handlers.set("apply_city", () => undefined);
    await open(city, 43);
    expect(history()).toEqual([...prefix, cityLoad(43), read, write(43)]);
    busy(false);
  });
}

const copy = {
  write: ["Windows denied the change. Check permissions.", "Windows отклонила смену пояса. Проверьте права."],
  region_read: ["Time zone set. Could not verify the Windows region. Select the city again.", "Пояс установлен. Не удалось проверить регион Windows. Выберите город ещё раз."],
  region_write: ["Time zone set. Windows declined the region change. Select the city again.", "Пояс установлен. Windows отклонила смену региона. Выберите город ещё раз."],
  region_mismatch: ["Time zone set. Windows reports a different region. Select the city again.", "Пояс установлен. В Windows остался другой регион. Выберите город ещё раз."],
  region_unsupported: ["Time zone set. Windows does not support this city’s region.", "Пояс установлен. Windows не поддерживает регион этого города."],
  save: ["Cannot save settings", "Не удалось сохранить настройки"],
  read: ["Cannot read Windows time", "Не удалось прочитать время Windows"],
};
async function retryCity(language: Language, token: number, prefix: unknown[]) {
  const button = retry()!;
  expect(button.text()).toBe(language === "en" ? "Retry city selection" : "Повторить выбор города");
  expect(button.attributes("disabled")).toBeUndefined();
  const loading = hold<Data>("load"), reading = hold<Snapshot>("snapshot"), applying = hold<void>("apply_city");
  await button.trigger("click");
  expect(history()).toEqual([...prefix, load]);
  loading.resolve(data(language)); await flushPromises();
  expect(history()).toEqual([...prefix, load, read]);
  reading.resolve(view(2)); await flushPromises();
  expect(history()).toEqual([...prefix, load, read, write(token)]);
  busy(true);
  expect(retry()).toBeUndefined();
  applying.resolve(); await flushPromises();
  busy(false);
  expect(alerts()).toEqual([]);
  ipc.emit("hidden"); await flushPromises();
  expect(history()).toEqual([...prefix, load, read, write(token)]);
  expect(focusCount()).toBe(1);
}
for (const language of ["en", "ru"] as const) {
  for (const token of [41, 42]) {
    const hidden = token === 41;
    for (const code of ["write", "region_write", "region_read", "region_mismatch", "region_unsupported", "save"] as const) {
      it.each(["verified", "empty", "reject"])(`TC-007-04/05 ${token} ${language} ${code} recovery %s`, async recovery => {
        const d = data(language); d.warning = "shortcut";
        ipc.handlers.set("load", () => d);
        const shown: string[][] = [];
        ipc.handlers.set("present", () => { shown.push(alerts()); return true; });
        const apply = hold<void>("apply_city");
        await start(); await open(hidden ? city : "search", token);
        if (!hidden) await app!.get(".row button").trigger("click");
        const prefix: unknown[] = [ready, hidden ? cityLoad(token) : load, read, ...(hidden ? [] : [show(token)]), write(token)];
        expect(history()).toEqual(prefix);
        const refresh = hold<Snapshot>("snapshot");
        await compete();
        expect(history()).toEqual(prefix);
        apply.reject(code); await flushPromises();
        prefix.push(read);
        expect(history()).toEqual(prefix);
        busy(true);
        expect(focusCount()).toBe(hidden ? 0 : 1);
        if (recovery === "reject") refresh.reject("read");
        else {
          const s = recovery === "empty" ? view() : view(0, 2);
          if (code !== "write") {
            s.current = snapshotFixture().current;
            s.last = snapshotFixture().last;
          }
          refresh.resolve(s);
        }
        await flushPromises();
        if (hidden) prefix.push(show(token));
        const message = copy[code][language === "en" ? 0 : 1]!;
        expect(history()).toEqual(prefix);
        expect(alerts()).toEqual([message]);
        expect(shown).toEqual(hidden ? [[message]] : [[language === "en" ? "Shortcut unavailable or invalid" : "Сочетание занято или некорректно"]]);
        expect(focusCount()).toBe(1);
        expect(trace).toEqual(hidden
          ? ["ready", "open", "load", "snapshot", "apply_city", "snapshot", "present", "focus"]
          : ["ready", "open", "load", "snapshot", "present", "focus", "apply_city", "snapshot"]);
        if (hidden) expect(document.activeElement?.id).toBe("search");
        expect(app!.findAll(".row")).toHaveLength(recovery === "verified" ? 2 : 0);
        if (recovery === "verified") expect(app!.get("h1").text()).toBe(
          code === "write" ? (language === "en" ? "London" : "Лондон") : (language === "en" ? "Narva" : "Нарва"));
        busy(false);
        await retryCity(language, token, prefix);
      });
    }
  }
}
for (const target of [city, "search"]) {
  it.each(["load", "snapshot", "both"])(`TC-007-06 ${target} preparation fails at %s`, async stage => {
    const shown: string[][] = [];
    ipc.handlers.set("present", () => { shown.push(alerts()); return true; });
    const loading = hold<Data>("load"), reading = hold<Snapshot>("snapshot");
    await start(); await open(target, 41);
    if (stage === "snapshot") loading.resolve(data()); else loading.reject("save");
    await flushPromises();
    const initialLoad = target === city ? cityLoad(41) : load;
    expect(history()).toEqual([ready, initialLoad, read]);
    if (stage === "load") reading.resolve(view(0, 2)); else reading.reject("read");
    await flushPromises();
    const prefix = [ready, initialLoad, read, show(41)];
    expect(history()).toEqual(prefix);
    expect(shown).toEqual([[stage === "snapshot" ? copy.read[0] : copy.save[1]]]);
    expect(alerts()).toEqual(shown[0]);
    expect(trace).toEqual(["ready", "open", "load", "snapshot", "present", "focus"]);
    expect(document.activeElement?.id).toBe("search");
    busy(false);
    if (stage !== "load") expect(app!.findAll(".row")).toHaveLength(0);
    if (target === city) await retryCity(stage === "snapshot" ? "en" : "ru", 41, prefix);
    else expect(retry()).toBeUndefined();
  });
}

function state() {
  return {
    theme: root.dataset.theme, lang: root.lang, settings: !!document.querySelector("fieldset"),
    query: document.querySelector<HTMLInputElement>("#search")?.value,
    rows: Array.from(document.querySelectorAll(".row [title]"), el => el.getAttribute("title")),
    selected: document.querySelectorAll(".selected").length,
    page: document.querySelector("nav span")?.textContent?.trim(), alerts: alerts(),
  };
}
for (const source of ["settings", "search"]) {
  it.each(["true", "false", "reject"])(`TC-007-07/13 committed layout from ${source} result %s`, async result => {
    ipc.handlers.set("snapshot", () => ({ ...view(0), total: 101 }));
    await start(); await open(source, 41);
    if (source === "search") {
      await app!.get("#search").setValue("Narva");
      await vi.advanceTimersByTimeAsync(65);
      await app!.get("nav button:last-child").trigger("click");
      await vi.advanceTimersByTimeAsync(65);
      expect(state().page).toBe("2 / 3");
      expect(state().selected).toBe(1);
      (document.activeElement as HTMLElement).blur();
    } else expect(state().settings).toBe(true);
    ipc.emit("hidden");
    const before = history();
    trace.length = 0;
    const captured: ReturnType<typeof state>[] = [];
    Object.defineProperty(root, "getBoundingClientRect", {
      configurable: true,
      value() { trace.push("layout"); captured.push(state()); return new DOMRect(); },
    });
    const loading = hold<Data>("load"), reading = hold<Snapshot>("snapshot"), presented = deferred<boolean>();
    ipc.handlers.set("present", () => { captured.push(state()); return presented.promise; });
    await open("search", 42);
    expect(trace).toEqual(["open", "load"]);
    loading.resolve(data("ru")); await flushPromises();
    expect(trace).toEqual(["open", "load", "snapshot"]);
    reading.resolve({ ...view(2), total: 101 }); await flushPromises();
    const expected = { theme: "dark", lang: "ru", settings: false, query: "", selected: 0,
      rows: ["Вильнюс · Литва"], page: "1 / 3", alerts: [] };
    expect(captured).toEqual([expected, expected]);
    expect(trace).toEqual(["open", "load", "snapshot", "layout", "present"]);
    expect(document.activeElement?.id).not.toBe("search");
    if (result === "reject") presented.reject("read"); else presented.resolve(result === "true");
    await flushPromises();
    expect(focusCount()).toBe(result === "true" ? 1 : 0);
    expect(document.activeElement?.id === "search").toBe(result === "true");
    expect(alerts()).toEqual(result === "reject" ? [copy.read[1]] : []);
    expect(history()).toEqual([...before, load, read, show(42)]);
  });
}
it("TC-007-13 rejected feedback presentation preserves operation error", async () => {
  ipc.handlers.set("apply_city", () => Promise.reject("write"));
  const shown = hold<boolean>("present");
  await start(); await open(city, 41);
  expect(alerts()).toEqual([copy.write[0]]);
  shown.reject("read"); await flushPromises();
  expect(alerts()).toEqual([copy.write[0]]);
  expect(focusCount()).toBe(0);
  expect(history()).toEqual([ready, cityLoad(41), read, write(41), read, show(41)]);
});

type Barrier = "load" | "snapshot" | "present" | "recovery" | "apply_city" | "shown";
async function pause(barrier: Barrier, target: string) {
  const prior = history();
  const expected: unknown[] = [target === city ? cityLoad(41) : load];
  const old = deferred<unknown>();
  const command = barrier === "recovery" ? "snapshot" : barrier;
  if (barrier === "recovery") {
    let calls = 0;
    ipc.handlers.set("snapshot", () => ++calls === 1 ? view(0, 2) : old.promise);
    ipc.handlers.set("apply_city", () => Promise.reject("write"));
  } else if (barrier !== "shown") ipc.handlers.set(command, () => old.promise);
  if (barrier !== "load") expected.push(read);
  if (barrier === "recovery") expected.push(write(41), read);
  if (barrier === "apply_city") expected.push(write(41));
  if (barrier === "present" || barrier === "shown") expected.push(show(41));
  await open(target, 41);
  expect(history()).toEqual([...prior, ...expected]);
  if (barrier !== "shown" && barrier !== "present") busy(true);
  return async (reject: boolean) => {
    if (barrier === "shown") return;
    if (reject) old.reject(barrier === "apply_city" ? "write" : "read");
    else old.resolve(barrier === "load" ? data() : command === "snapshot" ? view(0) : true);
    await flushPromises();
  };
}
const barriers = ["load", "snapshot", "present", "recovery", "shown"] as const;
for (const barrier of barriers) {
  const targets = barrier === "recovery" ? [city] : barrier === "present" || barrier === "shown" ? ["search"] : [city, "search"];
  for (const target of targets) {
    for (const cancel of ["hidden", "Escape", "search", "settings"]) {
      if (cancel === "Escape" && barrier === "recovery") continue; // write still owns pending
      const replacing = cancel === "search" || cancel === "settings";
      for (const oldFirst of replacing && barrier !== "shown" ? [false, true] : [false]) {
        it.each(barrier === "shown" ? [false] : [true, false])(
          `TC-007-11/13/14 ${target} ${barrier} → ${cancel} oldFirst=${oldFirst} reject=%s`, async reject => {
            await start();
            const settle = await pause(barrier, target);
            const expected = history();
            const priorFocus = focusCount();
            defaults("ru");
            const fresh = data("ru"); fresh.warning = "shortcut";
            ipc.handlers.set("load", () => fresh);
            const latest = hold<Snapshot>("snapshot");
            if (replacing) {
              await open(cancel, 42);
              expected.push(load, read);
              busy(true);
            } else if (cancel === "Escape") {
              key("Escape"); expected.push(hide(41));
            } else ipc.emit("hidden");
            await flushPromises();
            expect(history()).toEqual(expected);
            const completeB = async () => {
              latest.resolve({ ...view(2), total: 101 }); await flushPromises();
              expected.push(show(42));
              expect(history()).toEqual(expected);
              expect(root.lang).toBe("ru");
              expect(root.dataset.theme).toBe("dark");
              expect(state().settings).toBe(cancel === "settings");
              expect(alerts()).toEqual(["Сочетание занято или некорректно"]);
              if (cancel === "search") {
                expect(state().rows).toEqual(["Вильнюс · Литва"]);
                expect(state().page).toBe("1 / 3");
              }
              busy(barrier === "recovery" && !oldFirst);
            };
            if (replacing && !oldFirst) await completeB();
            const before = state();
            const focuses = focusCount();
            await settle(reject);
            expect(history()).toEqual(expected);
            expect(focusCount()).toBe(focuses);
            expect(state()).toEqual(before);
            if (replacing && oldFirst) {
              busy(true);
              await completeB();
            }
            expect(focusCount()).toBe(priorFocus + Number(cancel === "search"));
            busy(false);
            defaults();
            const current = hold<void>("apply_city");
            await open(city, 43);
            expected.push(cityLoad(43), read, write(43));
            await compete();
            expect(history()).toEqual(expected);
            current.resolve(); await flushPromises();
            busy(false);
            expect(history()).toEqual(expected);
          });
      }
    }
  }
}

it.each([false, true])("TC-007-11 Escape during held recovery reject=%s", async reject => {
  await start();
  const settle = await pause("recovery", city);
  const expected = history();
  key("Escape");
  await flushPromises();
  expect(history()).toEqual(expected);
  busy(true);
  expect(focusCount()).toBe(0);
  await settle(reject);
  expect(history()).toEqual([...expected, show(41)]);
  expect(alerts()).toEqual([copy.write[0]]);
  expect(focusCount()).toBe(1);
  busy(false);
  key("Escape");
  await flushPromises();
  expect(history()).toEqual([...expected, show(41), hide(41)]);
});

for (const mode of ["debounce", "queued Enter"]) {
  it.each(["hidden", "Escape", "replacement"])(`TC-007-11/14 cancel ${mode} via %s`, async cancel => {
    await start(); await open("search", 41);
    const old = hold<Snapshot>("snapshot");
    await app!.get("#search").setValue("Narva");
    if (mode === "queued Enter") await vi.advanceTimersByTimeAsync(65);
    key("Enter"); key("Enter");
    const expected = history();
    expect(expected).toEqual([ready, load, read, show(41), ...(mode === "queued Enter" ? [["snapshot", { query: "Narva", page: 0 }]] : [])]);
    if (cancel === "hidden") ipc.emit("hidden");
    if (cancel === "Escape") { key("Escape"); expected.push(hide(41)); }
    defaults("ru");
    await open("search", 42);
    expected.push(load, read, show(42));
    const current = hold<void>("apply_city");
    await app!.get(".row button").trigger("click");
    expected.push(write(42));
    old.resolve(view(0)); await flushPromises();
    await compete();
    expect(history()).toEqual(expected);
    expect(root.lang).toBe("ru");
    current.resolve(); await flushPromises();
    busy(false);
  });
}

for (const barrier of ["load", "snapshot", "present", "recovery"] as const) {
  it.each([false, true])(`TC-007-14/15 C remains exclusive across stale ${barrier} reject=%s`, async reject => {
    await start();
    const settle = await pause(barrier, barrier === "present" ? "search" : city);
    const expected = history();
    defaults("ru");
    await open("search", 42);
    expected.push(load, read, show(42));
    if (barrier === "recovery") {
      // The accepted write retains ownership through recovery. C cannot
      // start until that read settles, even if B has already presented.
      busy(true);
      const before = state();
      await compete();
      expect(history()).toEqual(expected);
      await settle(reject);
      expect(state()).toEqual(before);
      expect(history()).toEqual(expected);
      busy(false);
    }
    const current = hold<void>("apply_city");
    await open(city, 43);
    expected.push(cityLoad(43), read, write(43));
    expect(history()).toEqual(expected);
    busy(true);
    const before = state();
    if (barrier !== "recovery") await settle(reject);
    expect(state()).toEqual(before);
    expect(focusCount()).toBe(1);
    await compete();
    expect(history()).toEqual(expected);
    current.resolve();
    await flushPromises();
    busy(false);
    expect(history()).toEqual(expected);
  });
}

const star = 'button[aria-label="Favorite, Helsinki"]';
const region = () => app!.findAll('input[type="checkbox"]')[2]!;
type Action = "favorite" | "preferences" | "apply_city";
async function action(kind: Action) {
  if (kind === "favorite") await app!.get(star).trigger("click");
  else if (kind === "preferences") await region().setValue(false);
  else await app!.get(".row button").trigger("click");
  await flushPromises();
}
function actionArgs(kind: Action, token: number, d: Data) {
  if (kind === "apply_city") return write(token);
  return kind === "favorite" ? [kind, { id: "Helsinki" }] : [kind, { prefs: { ...d.prefs, sync_region: false } }];
}
for (const kind of ["favorite", "preferences", "apply_city"] as const) {
  const initial = kind === "preferences" ? "settings" : "search";
  const transitions = kind === "apply_city" ? ["reopen", "replace", "unmount"] : ["reopen", "Back", "hidden", "unmount"];
  for (const transition of transitions) {
    for (const late of ["hidden", "unmount"].includes(transition) ? [false] : [false, true]) {
      it.each([true, false])(`TC-007-15 R1-01 ${kind} ${transition} newer snapshot pending=${late} reject=%s`, async reject => {
        ipc.handlers.set("snapshot", () => view(0, 1));
        await start(); await open(initial, 41);
        const old = hold<unknown>(kind);
        await action(kind);
        const expected: unknown[] = [ready, load, read, show(41), actionArgs(kind, 41, data())];
        expect(history()).toEqual(expected);
        busy(true);
        if (kind === "preferences") expect(app!.get("fieldset").attributes("disabled")).toBeDefined();
        else expect(app!.get(star).attributes("disabled")).toBeDefined();
        const fresh = data(); fresh.prefs.theme = "dark"; fresh.favorites.push("Helsinki");
        ipc.handlers.set("load", () => fresh);
        const newer = { ...view(1, 2), current: { ...view().current, time: "16:33" } };
        if (transition === "Back" && kind === "favorite") {
          await open("settings", 42);
          expected.push(load, read, show(42));
        }
        const token = transition === "Back" && kind === "preferences" ? 41 : 42;
        const reading = hold<Snapshot>("snapshot");
        if (transition === "unmount") { dispose(); expected.push(hide(41)); }
        else if (transition !== "replace" && transition !== "Back") ipc.emit("hidden");
        const prepareB = async () => {
          if (transition === "Back") {
            await app!.get('button[aria-label="Back"]').trigger("click"); await flushPromises();
          } else await open("search", token);
          expected.push(load, read);
          expect(history()).toEqual(expected);
          busy(true);
        };
        const finishB = async () => {
          reading.resolve(newer); await flushPromises();
          expected.push(show(token));
          expect(history()).toEqual(expected);
        };
        const delayedOpen = transition === "hidden" || transition === "unmount";
        if (!delayedOpen) {
          await prepareB();
          if (!late) {
            await finishB();
            await compete();
          } else {
            expect(app!.get("#search").attributes("disabled")).toBeDefined();
            key("Enter"); ipc.open("city:" + n2, 98);
          }
        }
        expect(history()).toEqual(expected);
        const before = state();
        const stale = data("ru"); stale.prefs.theme = "light";
        if (reject) old.reject("save"); else old.resolve(stale);
        await flushPromises();
        expect(history()).toEqual(expected);
        expect(state()).toEqual(before);
        if (transition === "unmount") {
          baseline();
          expect(ipc.stops.map(s => s.mock.calls.length)).toEqual([1, 1]);
          await start(); expected.push(ready);
        }
        if (delayedOpen) await prepareB();
        if (late || delayedOpen) await finishB();
        busy(false);
        expect(root.lang).toBe("en"); expect(root.dataset.theme).toBe("dark");
        expect(app!.get(star).attributes("aria-pressed")).toBe("true");
        expect(app!.text()).toContain("16:33");
        expect(alerts()).toEqual([]);
        ipc.handlers.set("snapshot", () => newer);
        if (kind === "preferences") {
          await app!.get('button[aria-label="Settings"]').trigger("click"); await flushPromises();
          expected.push(load, read, show(token));
        }
        const current = hold<Data>(kind);
        await action(kind);
        expected.push(kind === "apply_city" ? write(token, "Helsinki") : actionArgs(kind, token, fresh));
        expect(history()).toEqual(expected);
        busy(true);
        if (kind !== "preferences") await compete();
        else await region().trigger("change");
        expect(history()).toEqual(expected);
        current.resolve({ ...fresh, favorites: [n1], prefs: { ...fresh.prefs, sync_region: false } });
        await flushPromises();
        if (kind === "favorite") {
          expected.push(read);
          expect(app!.get(star).attributes("aria-pressed")).toBe("false");
        }
        if (kind === "preferences") expect((region().element as HTMLInputElement).checked).toBe(false);
        busy(false);
        expect(history()).toEqual(expected);
      });
    }
  }
  if (kind !== "apply_city") it(`R1-01 current ${kind} error and explicit retry`, async () => {
    ipc.handlers.set("snapshot", () => view(0, 1));
    ipc.handlers.set(kind, () => Promise.reject("save"));
    await start(); await open(initial, 41); await action(kind);
    const args = actionArgs(kind, 41, data());
    const prefix = [ready, load, read, show(41), args, read];
    expect(history()).toEqual(prefix);
    expect(alerts()).toEqual([copy.save[0]]);
    busy(false);
    const saved = data(); saved.prefs.sync_region = false; saved.favorites.push("Helsinki");
    ipc.handlers.set(kind, () => saved);
    await action(kind);
    expect(history()).toEqual([...prefix, args, ...(kind === "favorite" ? [read] : [])]);
    expect(alerts()).toEqual([]);
    busy(false);
  });
}

for (const stage of ["open", "hidden", "idle", "load", "snapshot", "present", "recovery", "apply_city", "debounce"] as const) {
  const registration = stage === "open" || stage === "hidden";
  for (const hidden of registration || stage === "idle" ? [false] : [true, false]) {
    it(`TC-007-16 teardown during ${stage} hidden=${hidden}`, async () => {
      const added = vi.spyOn(window, "addEventListener");
      const removed = vi.spyOn(window, "removeEventListener");
      const polls = vi.spyOn(window, "setInterval");
      const delays = vi.spyOn(window, "setTimeout");
      const stopPoll = vi.spyOn(window, "clearInterval");
      const stopDelay = vi.spyOn(window, "clearTimeout");
      const gate = deferred<void>();
      if (registration) ipc.registrations.set(stage, gate.promise);
      expect(history()).toEqual([]);
      baseline();
      await start();
      let settle: ((reject: boolean) => Promise<void>) | undefined;
      if (stage === "debounce") {
        await open("search", 41);
        await app!.get("#search").setValue("Narva");
        expect(pendingTimers()).toBe(2);
      } else if (stage !== "open" && stage !== "hidden" && stage !== "idle") {
        settle = await pause(stage, stage === "present" ? "search" : city);
      }
      if (hidden) ipc.emit("hidden");
      const expected = history();
      if (registration) expect(expected).toEqual([]);
      else expect(expected[0]).toEqual(ready);
      if (!registration && stage !== "idle" && !hidden) expected.push(hide(41));
      const focus = focusCount();
      dispose();
      const check = (late: boolean) => {
        const pollIds = polls.mock.calls.flatMap((args, i) =>
          args[1] === 10000 ? [polls.mock.results[i]!.value] : []);
        const delayIds = delays.mock.calls.flatMap((args, i) =>
          args[1] === 65 ? [delays.mock.results[i]!.value] : []);
        expect(pollIds).toHaveLength(registration ? 0 : 1);
        expect(delayIds).toHaveLength(stage === "debounce" ? 1 : 0);
        for (const id of pollIds) expect(stopPoll).toHaveBeenCalledWith(id);
        for (const id of delayIds) expect(stopDelay).toHaveBeenCalledWith(id);
        expect(history()).toEqual(expected);
        expect(focusCount()).toBe(focus);
        const keys = added.mock.calls.filter(([name]) => name === "keydown");
        expect(keys).toHaveLength(registration ? 0 : 1);
        for (const [, fn] of keys) {
          expect(removed.mock.calls.filter(([name, cb]) => name === "keydown" && cb === fn)).toHaveLength(1);
        }
        const acquired = registration ? Number(stage === "hidden") + Number(late) : 2;
        expect(ipc.stops.map(stop => stop.mock.calls.length)).toEqual(Array(acquired).fill(1));
        expect([...ipc.listeners.values()].every(s => !s.size)).toBe(true);
        baseline();
        expect(history()).toEqual(expected);
        expect(focusCount()).toBe(focus);
      };
      check(false);
      gate.resolve(); await settle?.(false); await flushPromises();
      check(true);
      ipc.open(city, 43); ipc.emit("hidden"); key("Escape"); key("Enter");
      await vi.advanceTimersByTimeAsync(20066); await flushPromises();
      check(true);
    });
  }
}
