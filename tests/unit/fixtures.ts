import { vi } from "vitest";
import type { City, Data, Snapshot } from "../../src/model";

export const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
export const dataFixture = (): Data => ({ prefs: { language: "en", theme: "system", notifications: true, sync_region: true, autostart: false, shortcut: "Alt+Shift+T" }, favorites: ["gn:590031", "Helsinki", "gn:593116", "Athens"], recent: ["gn:590031"], warning: "" });
const city = (id: string, en: string, ru: string, country: string, country_ru: string, zone = "FLE Standard Time", time = "14:00", offset = 120): City => ({ id, en, ru, country, country_ru, zone, time, offset, date: "2026-01-15" });
export const cityFixtures = () => [city("gn:590031", "Narva", "Нарва", "Estonia", "Эстония"), city("Helsinki", "Helsinki", "Хельсинки", "Finland", "Финляндия"), city("gn:593116", "Vilnius", "Вильнюс", "Lithuania", "Литва"), city("Athens", "Athens", "Афины", "Greece", "Греция", "GTB Standard Time"), city("London", "London", "Лондон", "United Kingdom", "Великобритания", "GMT Standard Time", "12:00", 0), city("New York", "New York", "Нью-Йорк", "United States", "США", "Eastern Standard Time", "07:00", -300)];
export const snapshotFixture = (): Snapshot => ({ current: { zone: "FLE Standard Time", time: "14:00", date: "2026-01-15", offset: 120 }, system_name: "Eastern European Standard Time", last: { id: "gn:590031", en: "Narva", ru: "Нарва" }, total: 4, cities: cityFixtures().slice(0, 4) });
type Handler = (payload: unknown) => void;
type CommandHandler = (args?: Record<string, unknown>) => unknown;
const makeStop = (set: Set<Handler>, handler: Handler) => vi.fn(() => set.delete(handler));
export const ipc = {
  observe: undefined as ((command: string) => void) | undefined,
  token: 40,
  open(target = "search", requested?: number): void {
    const token = requested ?? ipc.token + 1;
    ipc.token = token;
    ipc.emit("open", { token, target });
  },
  registrations: new Map<string, Promise<void>>(),
  unexpected: [] as string[],
  calls: [] as { command: string; args?: Record<string, unknown> }[],
  listeners: new Map<string, Set<Handler>>(),
  stops: [] as ReturnType<typeof makeStop>[],
  handlers: new Map<string, CommandHandler>(),
  reset() { this.observe = undefined; this.token = 40; this.registrations.clear(); this.unexpected = []; this.calls = []; this.listeners = new Map(); this.stops = []; this.handlers = new Map<string, CommandHandler>([["load", () => dataFixture()], ["snapshot", () => snapshotFixture()], ["present", () => true], ["ready", () => undefined], ["hide", () => undefined], ["exit", () => undefined]]); },
  async invoke(command: string, args?: Record<string, unknown>): Promise<unknown> { ipc.calls.push({ command, args }); ipc.observe?.(command); const handler = ipc.handlers.get(command); if (!handler) { ipc.unexpected.push(command); throw new Error(`Unexpected IPC: ${command}`); } return handler(args); },
  async listen(name: string, callback: (event: { payload: unknown }) => void): Promise<ReturnType<typeof makeStop>> {
    await ipc.registrations.get(name);
    const handler: Handler = payload => callback({ payload });
    const set = ipc.listeners.get(name) ?? new Set<Handler>();
    set.add(handler);
    ipc.listeners.set(name, set);
    const stop = makeStop(set, handler);
    ipc.stops.push(stop);
    return stop;
  },
  emit(name: string, payload?: unknown): void { for (const handler of ipc.listeners.get(name) ?? []) handler(payload); },
};
ipc.reset();

export function installBrowserMocks() {
  const scroll = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
  const media = Object.getOwnPropertyDescriptor(window, "matchMedia");
  const restore = (target: object, key: string, original?: PropertyDescriptor) => {
    if (original) Object.defineProperty(target, key, original);
    else Reflect.deleteProperty(target, key);
  };
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true, writable: true, value: vi.fn(),
  });
  Object.defineProperty(window, "matchMedia", {
    configurable: true, writable: true,
    value: vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })),
  });
  return () => {
    restore(Element.prototype, "scrollIntoView", scroll);
    restore(window, "matchMedia", media);
  };
}

// Vitest's bundled fake clock exposes the live handles used in TIMERS v1.
// Record only jsdom's own registrations. A matching delay proves nothing.
type Clock = {
  timers?: Map<number, { callAt: number }>;
  now: number;
  setTimeout: (...args: unknown[]) => unknown;
  setImmediate: (...args: unknown[]) => unknown;
};
let rendering: { clock: Clock; ids: Set<number>; restore: () => void } | undefined;

export function useFixtureClock() {
  vi.useFakeTimers();
  const clock = (globalThis.setTimeout as unknown as { clock: Clock }).clock;
  const ids = new Set<number>();
  const { setTimeout, setImmediate } = clock;
  function observe(method: Clock["setTimeout"], origin: RegExp) {
    return new Proxy(method, {
      apply(target, receiver, args) {
        const handle = Reflect.apply(target, receiver, args);
        const stack = new Error().stack?.replaceAll("\\", "/") ?? "";
        if (origin.test(stack)) ids.add(Number(handle));
        return handle;
      },
    });
  }
  clock.setTimeout = observe(setTimeout, /RenderingScheduler\.#schedule .*\/jsdom\/lib\/jsdom\/browser\/RenderingScheduler\.js:/);
  clock.setImmediate = observe(setImmediate, /SelectionImpl\._associateRange .*\/jsdom\/lib\/jsdom\/living\/selection\/Selection-impl\.js:/);
  rendering = { clock, ids, restore() { clock.setTimeout = setTimeout; clock.setImmediate = setImmediate; } };
}

function domTimers() {
  if (!rendering) return [];
  const { clock, ids } = rendering;
  return [...ids].flatMap(id => {
    const timer = clock.timers?.get(id);
    return timer ? [timer.callAt - clock.now] : [];
  });
}

// Live observations must not move the clock across an application deadline.
export function pendingTimers() {
  return vi.getTimerCount() - domTimers().length;
}

function settleRendering() {
  for (let turn = 0; turn < 10; turn++) {
    const due = domTimers();
    if (!due.length) return;
    vi.advanceTimersByTime(Math.min(...due));
  }
  if (domTimers().length) throw new Error("jsdom rendering did not settle");
}

export function finishFixtureClock() {
  try {
    settleRendering();
  } finally {
    rendering?.restore();
    rendering = undefined;
  }
}

export function timerBaseline() {
  const before = pendingTimers();
  return () => {
    const current = pendingTimers();
    if (current !== before) throw new Error(`Timer count: expected ${before}, got ${current}`);
    settleRendering();
    const settled = vi.getTimerCount();
    if (settled !== before) throw new Error(`Timer count: expected ${before}, got ${settled}`);
  };
}
