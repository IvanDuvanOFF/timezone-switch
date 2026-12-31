import { createApp, nextTick } from "vue";
import App from "../../src/App.vue";
import { ipc, P, clone } from "./r4-ipc.js";

const A = { ...P, language: "ru" };
const B = { ...A, theme: "dark" };
const C = { ...B, notifications: false };
const D = { ...C, shortcut: "Ctrl+Alt+T" };
const expected = [A, B, C, D].map(prefs => ({ prefs }));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
// Object key order is irrelevant to strict structural equality; array order is not.
const canonical = value => Array.isArray(value) ? value.map(canonical) :
  value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value;
const equal = (actual, wanted, label) => assert(JSON.stringify(canonical(actual)) === JSON.stringify(canonical(wanted)),
  `${label}: ${JSON.stringify(actual)} != ${JSON.stringify(wanted)}`);
const get = selector => {
  const node = document.querySelector(selector);
  assert(node, `Missing ${selector}`);
  return node;
};
const turns = async () => { await nextTick(); await Promise.resolve(); await nextTick(); };
const frames = async () => { await turns(); await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); await turns(); };
let app, blocked, doc, url, identity, entered = false, disposed = false;
let form, shortcut, observeKey, observeSubmit, preventEnter;
const trace = [];
const errors = [];
const expectedCalls = [];
function windowError(event) { errors.push(String(event.error ?? event.message ?? event.reason)); }
function eventTrace(type, event) {
  trace.push({ type, event, target: event.target.id || event.target.tagName,
    key: event.key ?? null, repeat: event.repeat ?? null, trusted: event.isTrusted });
}
const publicTrace = () => trace.map(({ event, ...entry }) => ({ ...clone(entry),
  ...(event ? { defaultPrevented: event.defaultPrevented } : {}) }));
function stable() {
  assert(document === doc && location.href === url && window.__r4Identity === identity, "Document or URL changed");
  equal(errors, [], "Page errors");
  equal(ipc.unexpected, [], "Unexpected IPC");
  equal(ipc.calls, expectedCalls, "Complete ordered IPC history");
  assert(!ipc.calls.some(c => c.command === "apply_city" || c.command === "favorite"), "Unexpected city/favorite write");
}
function idle() {
  assert(get("main").getAttribute("aria-busy") === "false", "Main is busy");
  assert(!get("fieldset").disabled, "Fieldset is disabled");
  assert(!document.querySelector('[role="alert"]'), "Visible settings alert");
}
function state(prefs, value = prefs.shortcut) {
  equal([...document.querySelectorAll("select")].map(n => n.value), [prefs.theme, prefs.language], "Selects");
  equal([...document.querySelectorAll('input[type="checkbox"]')].map(n => n.checked),
    [prefs.autostart, prefs.notifications, prefs.sync_region], "Checkboxes");
  equal(document.documentElement.lang, prefs.language, "Root language");
  equal(document.documentElement.dataset.theme, prefs.theme, "Root theme");
  equal(get("#shortcut").value, value, "Shortcut");
  equal(ipc.committed.prefs, prefs, "Committed preferences");
}
function navigation() {
  expectedCalls.push({ command: "load" }, { command: "snapshot", args: { query: "", page: 0 } },
    { command: "present", args: { token: 41 } });
}
function writes(length) {
  equal(ipc.writes(), expected.slice(0, length), "Full ordered preferences arguments");
}
async function change(selector, index, value, count) {
  const node = document.querySelectorAll(selector)[index];
  assert(node && !node.matches(":disabled"), `Unavailable ${selector} ${index}`);
  if (node.type === "checkbox") node.checked = value;
  else node.value = value;
  expectedCalls.push({ command: "preferences", args: clone(expected[count - 1]) });
  node.dispatchEvent(new Event("change", { bubbles: true }));
  await turns();
  idle(); writes(count); stable();
}
// The same assertion must reject the blocked variant specifically for no submit.
function positiveCausality(events) {
  const keys = events.filter(e => e.type === "keydown");
  const submits = events.filter(e => e.type === "submit");
  assert(keys.length === 1 && keys[0].trusted && keys[0].key === "Enter" &&
    keys[0].repeat === false && keys[0].target === "shortcut", "Invalid trusted Enter evidence");
  if (submits.length !== 1) throw new Error("R4_MISSING_SUBMIT: expected exactly one implicit submit");
  assert(!keys[0].defaultPrevented, "Enter was cancelled");
  assert(submits[0].trusted && submits[0].target === "FORM" && submits[0].defaultPrevented,
    "Submit must be trusted and cancelled by Vue");
  equal(events.map(e => e.type), ["keydown", "submit", "preferences"], "Causal event order");
  equal(events[2].args, expected[3], "Causal preference payload");
}

window.__r4 = {
  async start(isBlocked) {
    assert(!app, "Variant already started");
    blocked = isBlocked; doc = document; url = location.href;
    identity = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
    window.__r4Identity = identity;
    window.addEventListener("error", windowError);
    window.addEventListener("unhandledrejection", windowError);
    document.body.innerHTML = '<div id="r4-mount"></div>';
    app = createApp(App);
    app.config.errorHandler = error => errors.push(String(error));
    app.mount(get("#r4-mount"));
    await turns();
    equal([...ipc.listeners.keys()].sort(), ["hidden", "open"], "Registered listeners");
    assert([...ipc.listeners.values()].every(s => s.size === 1), "Missing listener");
    expectedCalls.push({ command: "ready" });
    stable();
    navigation(); ipc.emit("open", { target: "settings", token: 41 });
    await turns(); await turns();
    idle(); state(P); writes(0); stable();
    await change("select", 1, "ru", 1);
    equal(document.documentElement.lang, "ru", "Language save");
    await change("select", 0, "dark", 2);
    equal(document.documentElement.dataset.theme, "dark", "Theme save");
    await change('input[type="checkbox"]', 1, false, 3);
    state(C); stable();
    shortcut = get("#shortcut"); form = shortcut.closest("form");
    assert(form, "Shortcut is outside a form");
    observeKey = event => { if (event.target === shortcut && event.key === "Enter") eventTrace("keydown", event); };
    observeSubmit = event => { if (event.target === form) eventTrace("submit", event); };
    preventEnter = event => {
      if (event.target === shortcut && event.key === "Enter") {
        event.preventDefault();
        document.removeEventListener("keydown", preventEnter, true);
      }
    };
    document.addEventListener("keydown", observeKey, true);
    document.addEventListener("submit", observeSubmit, true);
    if (blocked) document.addEventListener("keydown", preventEnter, true);
    ipc.trace = entry => trace.push(entry);
    shortcut.focus(); shortcut.select();
    return { blocked, identity, url, calls: clone(ipc.calls), writes: ipc.writes() };
  },
  async typed() {
    await turns();
    assert(document.activeElement === shortcut, "Shortcut lost focus");
    equal(shortcut.value, "  Ctrl+Alt+T  ", "Untrimmed typed input");
    equal(publicTrace(), [], "Typing added causal events");
    writes(3); stable();
    ipc.holdNext = true;
    entered = true;
  },
  async afterEnter() {
    assert(entered, "Typing precondition not inspected");
    await frames();
    const events = publicTrace();
    if (blocked) {
      equal(events.length, 1, "Blocked event count");
      assert(events[0].type === "keydown" && events[0].trusted && events[0].defaultPrevented &&
        events[0].key === "Enter" && events[0].repeat === false && events[0].target === "shortcut", "Invalid blocked Enter");
      let rejection;
      try { positiveCausality(events); } catch (error) { rejection = error.message; }
      equal(rejection, "R4_MISSING_SUBMIT: expected exactly one implicit submit", "Negative control diagnosis");
      assert(!ipc.held, "Blocked Enter dispatched a write");
      idle(); state(C, "  Ctrl+Alt+T  "); writes(3); stable();
      return { variant: "blocked", outcome: "verified-negative-control", rejection, events, identity, url, writes: ipc.writes(), calls: clone(ipc.calls) };
    }
    positiveCausality(events);
    expectedCalls.push({ command: "preferences", args: clone(expected[3]) });
    assert(ipc.held, "Fourth response was not held");
    assert(get("main").getAttribute("aria-busy") === "true" && get("fieldset").disabled, "Fourth save is not busy");
    writes(4); stable(); equal(ipc.committed.prefs, C, "Held write must not commit");
    ipc.release(); await turns(); await turns();
    idle(); state(D, "  Ctrl+Alt+T  "); writes(4); stable();
    // Both navigation transitions complete within this bounded action, without a poll deadline.
    navigation(); get('button[aria-label="Назад"]').click();
    await turns(); await turns();
    assert(get("main").getAttribute("aria-busy") === "false" && document.activeElement?.id === "search", "Back focus/idle");
    writes(4); stable();
    navigation(); get('button[aria-label="Настройки"]').click();
    await turns(); await turns();
    idle(); state(D); writes(4); stable();
    assert(!ipc.calls.some(c => c.command === "hide"), "Enter or navigation hid the panel");
    return { variant: "normal", outcome: "pass", events, identity, url, writes: ipc.writes(), calls: clone(ipc.calls) };
  },
  async dispose() {
    if (disposed) return;
    disposed = true;
    document.removeEventListener("keydown", observeKey, true);
    document.removeEventListener("keydown", preventEnter, true);
    document.removeEventListener("submit", observeSubmit, true);
    ipc.trace = undefined;
    // Release a pending response even if a preceding assertion failed.
    if (ipc.held) ipc.release();
    app?.unmount();
    await turns();
    window.removeEventListener("error", windowError);
    window.removeEventListener("unhandledrejection", windowError);
    expectedCalls.push({ command: "hide", args: { token: 41 } });
    equal(ipc.stops.map(s => ({ name: s.name, calls: s.calls })),
      [{ name: "open", calls: 1 }, { name: "hidden", calls: 1 }], "Listener disposal");
    assert([...ipc.listeners.values()].every(s => !s.size), "Listeners remain");
    stable(); writes(blocked ? 3 : 4);
    return { disposed: true, calls: clone(ipc.calls), events: publicTrace() };
  },
};
