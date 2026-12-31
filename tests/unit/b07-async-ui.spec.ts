import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import App from "../../src/App.vue";
import type { Snapshot } from "../../src/model";
import { cityFixtures, dataFixture, deferred, ipc, snapshotFixture, timerBaseline, useFixtureClock } from "./fixtures";

vi.mock("@tauri-apps/api/event", async () => {
  const { ipc: bridge } = await import("./fixtures");
  return { listen: (...args: Parameters<typeof bridge.listen>) => bridge.listen(...args) };
});

// App composes the IPC-owning composable, search v-model, list events and footer
// actions. Exercise those public boundaries rather than exposing composable refs.
let wrapper: VueWrapper | undefined;
const calls = (command: string) => ipc.calls.filter(c => c.command === command);
const rowNames = () => wrapper!.findAll(".row").map(r => r.text());
const result = (index: number): Snapshot => ({ ...snapshotFixture(), total: 1, cities: [cityFixtures()[index]!] });
const empty = (): Snapshot => ({ ...snapshotFixture(), total: 0, cities: [] });
async function key(key: string) {
  wrapper!.get("#search").element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  await flushPromises();
}
async function mountApp() { wrapper = mount(App, { attachTo: document.body }); await flushPromises(); }
async function open(target = "search") { ipc.open(target); await flushPromises(); }
async function start() { await mountApp(); await open(); }
async function edit(query: string) { await wrapper!.get("#search").setValue(query); }
async function tick(ms = 65) { await vi.advanceTimersByTimeAsync(ms); await flushPromises(); }
function snapshots() {
  const pending: ReturnType<typeof deferred<Snapshot>>[] = [];
  ipc.handlers.set("snapshot", () => { const d = deferred<Snapshot>(); pending.push(d); return d.promise; });
  return pending;
}
let baseline: () => void;
beforeEach(() => {
  ipc.reset(); useFixtureClock();
  expect(vi.getTimerCount()).toBe(0);
  baseline = timerBaseline();
});
afterEach(() => { wrapper?.unmount(); wrapper = undefined; baseline(); });

describe("B07 controlled async schedules", () => {
  it("TC-006-B07-01 debounces from the final edit and removes unavailable selection", async () => {
    await start(); const pending = snapshots();
    await edit("L"); expect(rowNames()).toEqual([]); expect(wrapper!.find(".selected").exists()).toBe(false);
    await tick(32); await edit("Lo"); await tick(32); await edit("London");
    await tick(64); expect(pending).toHaveLength(0);
    await tick(1); expect(pending).toHaveLength(1);
    expect(calls("snapshot").at(-1)?.args).toEqual({ query: "London", page: 0 });
    pending[0]!.resolve(result(4)); await flushPromises();
    expect(wrapper!.get(".selected").text()).toContain("London"); expect(calls("apply_city")).toHaveLength(0);
  });

  it.each(["resolve", "reject"])("TC-006-B07-02 ignores a stale London %s", async outcome => {
    await start(); const pending = snapshots();
    await edit("London"); await tick(); await edit("Vilnius"); await tick();
    expect(calls("snapshot").slice(-2).map(c => c.args)).toEqual([{ query: "London", page: 0 }, { query: "Vilnius", page: 0 }]);
    pending[1]!.resolve(result(2)); await flushPromises();
    if (outcome === "resolve") pending[0]!.resolve(result(4)); else pending[0]!.reject("read");
    await flushPromises(); expect(rowNames()).toHaveLength(1); expect(wrapper!.get(".selected").text()).toContain("Vilnius");
    expect(wrapper!.text()).not.toContain("Cannot read Windows time"); expect(calls("apply_city")).toHaveLength(0);
  });

  it.each(["city", "empty", "reject"])("TC-006-B07-03 early repeated Enter applies only latest %s", async outcome => {
    ipc.handlers.set("apply_city", () => undefined); await start(); const pending = snapshots();
    await edit("London"); await tick(); await edit("Vilnius"); await key("Enter"); await key("Enter"); await tick();
    pending[0]!.resolve(result(4)); await flushPromises(); expect(calls("apply_city")).toHaveLength(0);
    if (outcome === "reject") pending[1]!.reject("read"); else pending[1]!.resolve(outcome === "city" ? result(2) : empty());
    await flushPromises();
    expect(calls("apply_city").map(c => c.args)).toEqual(outcome === "city" ? [{ id: "gn:593116", token: 41 }] : []);
    if (outcome !== "city") {
      expect(wrapper!.text()).toContain(outcome === "empty" ? "No cities found" : "Cannot read Windows time");
      await edit("London"); await tick(); pending[2]!.resolve(result(4)); await flushPromises();
      expect(calls("apply_city")).toHaveLength(0);
    }
  });

  it.each(["hidden", "unmount"])("TC-006-B07-04 cancels Enter intent on %s", async lifecycle => {
    await start(); const pending = snapshots(); await edit("Vilnius"); await tick(); await key("Enter");
    if (lifecycle === "hidden") ipc.emit("hidden"); else { wrapper!.unmount(); wrapper = undefined; }
    const frozen = ipc.calls.length;
    expect(calls("hide").map(c => c.args)).toEqual(lifecycle === "hidden" ? [] : [{ token: 41 }]);
    pending[0]!.resolve(result(2)); await flushPromises(); expect(ipc.calls).toHaveLength(frozen); expect(calls("apply_city")).toHaveLength(0);
    if (lifecycle === "hidden") {
      await open(); pending[1]!.resolve(snapshotFixture()); await flushPromises(); await key("Enter");
      expect(wrapper!.find(".selected").exists()).toBe(false); expect(calls("apply_city")).toHaveLength(0);
    } else { const count = ipc.calls.length; await tick(20000); expect(ipc.calls).toHaveLength(count); }
  });

  it.each(["resolve", "reject"])("TC-006-B07-05 guards pending writes and allows retry after %s", async outcome => {
    const apply = deferred<void>(); ipc.handlers.set("apply_city", () => apply.promise);
    await start(); await edit("Vilnius"); await tick(); await key("Enter");
    expect(wrapper!.get("main").attributes("aria-busy")).toBe("true"); expect(wrapper!.text()).toContain("Please wait");
    const snapshotCount = calls("snapshot").length;
    for (const selector of [".row button", 'button[aria-label^="Favorite,"]', 'button[aria-label="Settings"]', 'button[aria-label="Exit"]']) {
      expect(wrapper!.get(selector).attributes("disabled")).toBeDefined(); await wrapper!.get(selector).trigger("click");
    }
    expect(wrapper!.get("#search").attributes("disabled")).toBeDefined();
    // Native disabled input cannot be typed into; dispatch keyboard events to verify the independent key guard.
    await key("Enter"); await key("Enter"); await key("Escape"); await tick(10000);
    expect(calls("snapshot")).toHaveLength(snapshotCount); expect(calls("apply_city")).toHaveLength(1);
    expect(calls("favorite")).toHaveLength(0); expect(calls("exit")).toHaveLength(0); expect(calls("hide")).toHaveLength(0);
    if (outcome === "resolve") apply.resolve(); else apply.reject("write");
    await flushPromises(); expect(wrapper!.get("main").attributes("aria-busy")).toBe("false");
    ipc.handlers.set("apply_city", () => undefined); await key("Enter"); expect(calls("apply_city")).toHaveLength(2);
  });

  it("TC-006-B07-05 reachable clear and pager retain the strict pending guard requirement", async () => {
    const many = { ...snapshotFixture(), total: 101, cities: Array.from({ length: 50 }, (_, i) => ({ ...cityFixtures()[0]!, id: `row:${i}`, en: `City ${i}` })) };
    ipc.handlers.set("snapshot", () => many); const apply = deferred<void>(); ipc.handlers.set("apply_city", () => apply.promise);
    await start(); await edit("broad"); await tick(); await key("Enter");
    const count = calls("snapshot").length;
    await wrapper!.get('button[aria-label="Clear"]').trigger("click"); await tick();
    const queryAfterClear = (wrapper!.get("#search").element as HTMLInputElement).value;
    await wrapper!.get("nav button:last-child").trigger("click"); await tick();
    const argsAfterPager = calls("snapshot").at(-1)?.args;
    apply.resolve(); await flushPromises();
    expect.soft(queryAfterClear, "pending Clear must not mutate query").toBe("broad");
    expect.soft(calls("snapshot").length, "pending Clear/Next must not request snapshots").toBe(count);
    expect.soft(argsAfterPager).toEqual({ query: "broad", page: 0 });
  });

  it("TC-006-B07-06 page/query tokens defeat reachable background-refresh races", async () => {
    const many = (page: number): Snapshot => ({ ...snapshotFixture(), total: 101, cities: Array.from({ length: 50 }, (_, i) => ({ ...cityFixtures()[0]!, id: `p${page}:${i}`, en: `Page${page} City${i}` })) });
    await start(); const pending = snapshots(); await edit("broad"); await tick(); pending[0]!.resolve(many(0)); await flushPromises();
    await tick(9935); expect(pending).toHaveLength(2); // interval is measured from mount
    await wrapper!.get("nav button:last-child").trigger("click"); await tick();
    expect(calls("snapshot").at(-1)?.args).toEqual({ query: "broad", page: 1 });
    pending[2]!.resolve(many(1)); await flushPromises(); pending[1]!.resolve(many(0)); await flushPromises();
    expect(wrapper!.text()).toContain("2 / 3"); expect(rowNames().every(r => r.includes("Page1"))).toBe(true);
    await tick(9935); await edit("Vilnius"); await tick();
    expect(calls("snapshot").at(-1)?.args).toEqual({ query: "Vilnius", page: 0 });
    pending[4]!.resolve(result(2)); await flushPromises(); pending[3]!.resolve(many(1)); await flushPromises();
    expect(rowNames()).toHaveLength(1); expect(wrapper!.get(".selected").text()).toContain("Vilnius");
    await edit("empty"); await tick(); pending[5]!.resolve(empty()); await flushPromises(); await key("Enter");
    expect(wrapper!.find(".selected").exists()).toBe(false); expect(calls("apply_city")).toHaveLength(0);
  });

  it("TC-006-B07-07 polls at 10s, preserves/recalculates selection, and stops on unmount", async () => {
    await start(); const pending = snapshots(); await tick(9999); expect(pending).toHaveLength(0);
    await tick(1); expect(pending).toHaveLength(1); pending[0]!.resolve(snapshotFixture()); await flushPromises();
    await edit("cities"); await tick(); pending[1]!.resolve(snapshotFixture()); await flushPromises(); await key("ArrowDown");
    expect(wrapper!.get(".selected").text()).toContain("Helsinki");
    await tick(9935); pending[2]!.resolve(snapshotFixture()); await flushPromises(); expect(wrapper!.get(".selected").text()).toContain("Helsinki");
    await tick(10000); pending[3]!.resolve(result(2)); await flushPromises(); expect(wrapper!.get(".selected").text()).toContain("Vilnius");
    wrapper!.unmount(); wrapper = undefined; const count = ipc.calls.length; await tick(20000);
    expect(ipc.calls).toHaveLength(count); expect(calls("apply_city")).toHaveLength(0);
  });

  it.each(["hidden", "settings", "loading", "pending"])("TC-006-B07-07 suppresses polling while %s", async state => {
    await start(); const pending = snapshots(); let applying: ReturnType<typeof deferred<void>> | undefined;
    if (state === "hidden") ipc.emit("hidden");
    if (state === "settings") { await open("settings"); pending[0]!.resolve(snapshotFixture()); await flushPromises(); }
    if (state === "loading") { await edit("Vilnius"); await tick(); }
    if (state === "pending") { applying = deferred<void>(); ipc.handlers.set("apply_city", () => applying!.promise); await wrapper!.get(".row button").trigger("click"); }
    const count = calls("snapshot").length; await tick(10000); expect(calls("snapshot")).toHaveLength(count);
    pending.forEach(d => d.resolve(snapshotFixture())); applying?.resolve(); await flushPromises();
  });

  it("TC-006-B07-08 latest read failure defeats stale success and partial apply error survives verified refresh", async () => {
    await start(); const pending = snapshots(); await edit("London"); await tick(); await edit("Vilnius"); await tick();
    pending[1]!.reject("read"); await flushPromises(); pending[0]!.resolve(result(4)); await flushPromises();
    expect(rowNames()).toEqual([]); expect(wrapper!.text()).toContain("Cannot read Windows time");
    await edit("Helsinki"); await tick(); pending[2]!.resolve(result(1)); await flushPromises();
    ipc.handlers.set("apply_city", () => Promise.reject("region_write")); await key("Enter");
    pending[3]!.resolve({ ...result(1), last: { id: "Helsinki", en: "Helsinki", ru: "Хельсинки" } }); await flushPromises();
    expect(wrapper!.get("h1").text()).toBe("Helsinki"); expect(wrapper!.text()).toContain("Time zone set. Windows declined the region change. Select the city again.");
    ipc.handlers.set("apply_city", () => undefined); await key("Enter"); expect(calls("apply_city")).toHaveLength(2);
    await edit("London"); await tick(); pending[4]!.resolve(result(4)); await flushPromises(); expect(wrapper!.text()).not.toContain("Windows declined");
  });

  it("TC-006-B07-09 A older open load cannot overwrite newer settings theme", async () => {
    await mountApp(); const a = deferred<ReturnType<typeof dataFixture>>(), b = deferred<ReturnType<typeof dataFixture>>();
    let loads = 0; ipc.handlers.set("load", () => (++loads === 1 ? a : b).promise);
    await open("search"); await open("settings"); const latest = dataFixture(); latest.prefs.theme = "dark";
    b.resolve(latest); await flushPromises(); a.resolve(dataFixture()); await flushPromises();
    expect(wrapper!.get("h1").text()).toBe("Settings"); expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("TC-006-B07-09 B hidden session cannot apply city from delayed load", async () => {
    await mountApp(); const load = deferred<ReturnType<typeof dataFixture>>(); ipc.handlers.set("load", () => load.promise); ipc.handlers.set("apply_city", () => undefined);
    await open("city:Helsinki"); ipc.emit("hidden"); load.resolve(dataFixture()); await flushPromises();
    expect(calls("apply_city")).toHaveLength(0);
  });

  it("TC-006-B07-09 C unmount during listen registration leaves no listener/key/timer/ready", async () => {
    const added = vi.spyOn(window, "addEventListener");
    const original = ipc.listen.bind(ipc); const registrations: ReturnType<typeof deferred<void>>[] = [];
    vi.spyOn(ipc, "listen").mockImplementation(async (name, callback) => {
      const d = deferred<void>(); registrations.push(d); await d.promise; return original(name, callback);
    });
    await mountApp(); wrapper!.unmount(); wrapper = undefined;
    registrations[0]!.resolve(); await flushPromises(); registrations[1]?.resolve(); await flushPromises();
    const count = ipc.calls.length;
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); await tick(20000);
    expect.soft([...ipc.listeners.values()].reduce((n, set) => n + set.size, 0)).toBe(0);
    expect.soft(calls("ready")).toHaveLength(0); expect.soft(calls("hide")).toHaveLength(0); expect.soft(ipc.calls.length).toBe(count);
    // Test cleanup after collecting the failing contract, without hiding the defect.
    expect(ipc.stops.map(stop => stop.mock.calls.length)).toEqual([1]);
    for (const [name, handler, options] of added.mock.calls) if (name === "keydown") window.removeEventListener(name, handler, options);
  });
});
