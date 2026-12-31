// Strict, in-memory Tauri replacement. This module has no host/plugin imports.
export const clone = value => structuredClone(value);
export const P = Object.freeze({
  language: "en", theme: "system", notifications: true,
  sync_region: true, autostart: false, shortcut: "Alt+Shift+T",
});
const initial = () => ({
  prefs: clone(P), favorites: ["gn:590031", "Helsinki", "gn:593116", "Athens"],
  recent: ["gn:590031"], warning: "",
});
const city = (id, en, ru, country, country_ru, zone = "FLE Standard Time") => ({
  id, en, ru, country, country_ru, zone, time: "14:00", offset: 120, date: "2026-01-15",
});
const snapshot = () => ({
  current: { zone: "FLE Standard Time", time: "14:00", date: "2026-01-15", offset: 120 },
  system_name: "Eastern European Standard Time",
  last: { id: "gn:590031", en: "Narva", ru: "Нарва" }, total: 4,
  cities: [city("gn:590031", "Narva", "Нарва", "Estonia", "Эстония"),
    city("Helsinki", "Helsinki", "Хельсинки", "Finland", "Финляндия"),
    city("gn:593116", "Vilnius", "Вильнюс", "Lithuania", "Литва"),
    city("Athens", "Athens", "Афины", "Greece", "Греция", "GTB Standard Time")],
});

export const ipc = {
  calls: [], unexpected: [], listeners: new Map(), stops: [], committed: initial(),
  trace: undefined, held: undefined, holdNext: false,
  writes() { return this.calls.filter(c => c.command === "preferences").map(c => clone(c.args)); },
  emit(name, payload) {
    for (const callback of this.listeners.get(name) ?? []) callback({ payload: clone(payload) });
  },
  release() {
    if (!this.held) throw new Error("No held preferences response");
    const { prefs, resolve } = this.held;
    this.held = undefined;
    this.committed = { ...this.committed, prefs: clone(prefs) };
    resolve(clone(this.committed));
  },
};
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function bad(message) {
  ipc.unexpected.push(message);
  throw new Error(message);
}
export async function invoke(command, args) {
  ipc.calls.push({ command, ...(args === undefined ? {} : { args: clone(args) }) });
  if (["ready", "load"].includes(command)) {
    if (args !== undefined) return bad(`${command}: unexpected arguments`);
    return command === "load" ? clone(ipc.committed) : undefined;
  }
  if (command === "snapshot") {
    if (!equal(args, { query: "", page: 0 })) return bad("Unexpected snapshot arguments");
    return snapshot();
  }
  if (command === "present" || command === "hide") {
    if (!equal(args, { token: 41 })) return bad(`${command}: unexpected token`);
    return command === "present" ? true : undefined;
  }
  if (command !== "preferences") return bad(`Unexpected IPC: ${command}`);
  if (!args || !equal(Object.keys(args), ["prefs"]) || !args.prefs ||
      !equal(Object.keys(args.prefs).sort(), Object.keys(P).sort())) return bad("Invalid full preferences shape");
  const prefs = clone(args.prefs);
  ipc.trace?.({ type: "preferences", args: clone(args) });
  if (ipc.holdNext) {
    if (ipc.held) return bad("Duplicate outstanding preferences write");
    ipc.holdNext = false;
    return new Promise(resolve => { ipc.held = { prefs, resolve }; });
  }
  ipc.committed = { ...ipc.committed, prefs };
  return clone(ipc.committed);
}
export async function listen(name, callback) {
  if (!["open", "hidden"].includes(name)) return bad(`Unexpected subscription: ${name}`);
  const callbacks = ipc.listeners.get(name) ?? new Set();
  if (callbacks.size) return bad(`Duplicate subscription: ${name}`);
  callbacks.add(callback);
  ipc.listeners.set(name, callbacks);
  const record = { name, calls: 0 };
  ipc.stops.push(record);
  return () => {
    record.calls++;
    if (record.calls !== 1) return bad(`Repeated disposal: ${name}`);
    callbacks.delete(callback);
  };
}
