import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi
} from "vitest";
import {
    flushPromises,
    mount,
    type VueWrapper
} from "@vue/test-utils";
import App from "../../src/App.vue";
import {
    dataFixture, installBrowserMocks, timerBaseline, pendingTimers,
    ipc, useFixtureClock
} from "./fixtures";
let wrapper: VueWrapper | undefined;
async function open() {
    wrapper = mount(App, {
        attachTo: document.body
    });
    await flushPromises();
    ipc.open();
    await flushPromises();
}
beforeEach(() => {
    ipc.reset();
});
afterEach(() => {
    wrapper?.unmount();
    wrapper = undefined;
});
describe("B05 harness", () => {
    it("b05_01 mounts actual app and opens search", async () => {
        await open();
        expect(ipc.calls.map(c => c.command)).toEqual(["ready", "load", "snapshot", "present"]);
        expect(document.activeElement?.id).toBe("search");
        expect(wrapper!.get("h1").text()).toBe("Narva");
        expect(wrapper!.findAll(".row")).toHaveLength(4);
        expect(wrapper!.text()).toContain("Helsinki");
    });
    it("b05_02 unknown IPC fails closed", async () => {
        await expect(ipc.invoke("unexpected")).rejects.toThrow("Unexpected IPC: unexpected");
        expect(ipc.unexpected.splice(0)).toEqual(["unexpected"]);
    });
    it("b05_03 unmount removes completed subscriptions and timers", async () => {
        useFixtureClock();
        for (let i = 0; i < 2; i++) {
            const baseline = timerBaseline();
            const poll = vi.spyOn(window, "setInterval");
            const debounce = vi.spyOn(window, "setTimeout");
            const clearPoll = vi.spyOn(window, "clearInterval");
            const clearDelay = vi.spyOn(window, "clearTimeout");
            await open();
            expect(ipc.stops).toHaveLength((i + 1) * 2);
            expect(poll.mock.calls.filter(c => c[1] === 10000)).toHaveLength(1);
            expect(pendingTimers()).toBe(1);
            await wrapper!.get("#search").setValue("pending query");
            expect(debounce.mock.calls.filter(c => c[1] === 65)).toHaveLength(1);
            expect(pendingTimers()).toBe(2);
            const pollId = poll.mock.results[poll.mock.calls.findIndex(c => c[1] === 10000)]!.value;
            const delayId = debounce.mock.results[debounce.mock.calls.findIndex(c => c[1] === 65)]!.value;
            wrapper!.unmount();
            wrapper = undefined;
            expect(clearPoll).toHaveBeenCalledWith(pollId);
            expect(clearDelay).toHaveBeenCalledWith(delayId);
            const afterUnmount = ipc.calls.length;
            baseline();
            vi.restoreAllMocks();
            vi.advanceTimersByTime(20000);
            expect(ipc.calls).toHaveLength(afterUnmount);
            baseline();
        }
        expect(ipc.stops.every(stop => stop.mock.calls.length === 1)).toBe(true);
        const before = ipc.calls.length;
        vi.advanceTimersByTime(20000);
        ipc.open();
        window.dispatchEvent(new KeyboardEvent("keydown", {
            key: "Escape"
        }));
        await Promise.resolve();
        expect(ipc.calls).toHaveLength(before);
    });
    it("TC-007-16 detects an inert interval even without IPC", () => {
        useFixtureClock();
        const baseline = timerBaseline();
        const id = window.setInterval(() => {}, 10000);
        try {
            vi.advanceTimersByTime(20000);
            expect(ipc.calls).toEqual([]);
            expect(baseline).toThrow("Timer count: expected 0, got 1");
        } finally {
            clearInterval(id);
        }
        baseline();
    });
    it.each([0, 1, 1000 / 60])("TC-007-16 detects a short surplus timeout at %s ms before rendering", async delay => {
        useFixtureClock();
        const baseline = timerBaseline();
        await open();
        wrapper!.unmount();
        wrapper = undefined;
        const callback = vi.fn();
        const id = window.setTimeout(callback, delay);
        try {
            expect(baseline).toThrow("Timer count: expected 0, got 1");
            expect(callback).not.toHaveBeenCalled();
        } finally {
            window.clearTimeout(id);
        }
        baseline();
    });
    it.each([false, true])("R5-02 restores own descriptors in both orders, reverse=%s", async reverse => {
        useFixtureClock();
        const baseline = timerBaseline();
        const outer = installBrowserMocks();
        const targets = [[Element.prototype, "scrollIntoView"], [window, "matchMedia"]] as const;
        const seen = new Set<unknown>();
        try {
            const order = ["en", "ru"] as const;
            for (const language of reverse ? [...order].reverse() : order) {
                for (const [obj, key] of targets) {
                    if (language === "en") Reflect.deleteProperty(obj, key);
                    else Object.defineProperty(obj, key, key === "matchMedia"
                        ? { configurable: true, enumerable: true, get: () => null, set: () => {} }
                        : { configurable: true, writable: false, value: () => {} });
                }
                const originals = targets.map(([obj, key]) => Object.getOwnPropertyDescriptor(obj, key));
                const restore = installBrowserMocks();
                try {
                    ipc.reset();
                    const d = dataFixture();
                    d.prefs.language = language;
                    d.prefs.theme = language === "en" ? "dark" : "system";
                    ipc.handlers.set("load", () => d);
                    for (const mock of [window.matchMedia, Element.prototype.scrollIntoView]) {
                        expect(seen.has(mock)).toBe(false);
                        expect(mock).not.toHaveBeenCalled();
                        seen.add(mock);
                    }
                    window.matchMedia("all");
                    document.body.scrollIntoView();
                    await open();
                    expect(wrapper!.get("h1").text()).toBe(language === "en" ? "Narva" : "Нарва");
                    expect(document.documentElement.lang).toBe(language);
                    expect(document.documentElement.dataset.theme).toBe(d.prefs.theme);
                    expect(ipc.calls.map(c => c.command)).toEqual(["ready", "load", "snapshot", "present"]);
                } finally {
                    wrapper?.unmount();
                    wrapper = undefined;
                    document.body.replaceChildren();
                    document.documentElement.removeAttribute("lang");
                    document.documentElement.removeAttribute("data-theme");
                    restore();
                }
                baseline();
                expect(document.querySelector("main")).toBeNull();
                expect([...ipc.listeners.values()].every(s => !s.size)).toBe(true);
                targets.forEach(([obj, key], i) => {
                    expect(Object.getOwnPropertyDescriptor(obj, key)).toStrictEqual(originals[i]);
                    expect(Object.prototype.hasOwnProperty.call(obj, key)).toBe(!!originals[i]);
                });
            }
        } finally { outer(); }
    });
    it("b05_04 fresh themes and languages do not leak", async () => {
        const dark = dataFixture();
        dark.prefs.theme = "dark";
        ipc.handlers.set("load", () => dark);
        await open();
        expect(document.documentElement.lang).toBe("en");
        expect(document.documentElement.dataset.theme).toBe("dark");
        wrapper!.unmount();
        wrapper = undefined;
        const ru = dataFixture();
        ru.prefs.language = "ru";
        ipc.reset();
        ipc.handlers.set("load", () => ru);
        await open();
        expect(document.documentElement.lang).toBe("ru");
        expect(document.documentElement.dataset.theme).toBe("system");
        expect(wrapper!.get("h1").text()).toBe("Нарва");
    });
});
