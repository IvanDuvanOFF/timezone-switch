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
import CityList from "../../src/components/CityList.vue";
const errors: Record < string, [string, string] > = {
    write: ["Windows denied the change. Check permissions.", "Windows отклонила смену пояса. Проверьте права."],
    mismatch: ["Windows reports a different zone", "Windows сохранила другой пояс"],
    region_read: ["Time zone set. Could not verify the Windows region. Select the city again.", "Пояс установлен. Не удалось проверить регион Windows. Выберите город ещё раз."],
    region_write: ["Time zone set. Windows declined the region change. Select the city again.", "Пояс установлен. Windows отклонила смену региона. Выберите город ещё раз."],
    region_mismatch: ["Time zone set. Windows reports a different region. Select the city again.", "Пояс установлен. В Windows остался другой регион. Выберите город ещё раз."],
    region_unsupported: ["Time zone set. Windows does not support this city’s region.", "Пояс установлен. Windows не поддерживает регион этого города."],
    unexpected: ["Cannot read Windows time", "Не удалось прочитать время Windows"],
};
import {
    cityFixtures,
    dataFixture,
    deferred,
    ipc,
    snapshotFixture
} from "./fixtures";
let wrapper: VueWrapper | undefined;
const calls = (command: string) => ipc.calls.filter(c => c.command === command);
// R4 captures immutable arguments at invocation, before a response can mutate state.
function settingsRun() {
    vi.useFakeTimers();
    const P = Object.freeze({ ...dataFixture().prefs });
    let committed = structuredClone(dataFixture());
    const history: { command: string; args?: Record<string, unknown> }[] = [];
    ipc.observe = () => history.push(structuredClone(ipc.calls.at(-1)!));
    ipc.handlers.set("load", () => structuredClone(committed));
    const writes = () => history.filter(c => c.command === "preferences").map(c => c.args);
    const save = (prefs: typeof P) => {
        committed = { ...committed, prefs: { ...prefs } };
        return structuredClone(committed);
    };
    const navigation = (count: number, snapshots = count) => {
        expect(history.filter(c => c.command === "load").map(c => c.args)).toStrictEqual(Array.from({ length: count }, () => undefined));
        expect(history.filter(c => c.command === "snapshot").map(c => c.args)).toStrictEqual(Array.from({ length: snapshots }, () => ({ query: "", page: 0 })));
        expect(history.filter(c => c.command === "present").map(c => c.args)).toStrictEqual(Array.from({ length: count }, () => ({ token: 41 })));
    };
    const idle = () => {
        expect(wrapper!.get("main").attributes("aria-busy")).toBe("false");
        expect(wrapper!.get("fieldset").attributes("disabled")).toBeUndefined();
    };
    const dispose = async (actionHides = 0) => {
        const beforeWrites = writes();
        const before = calls("hide").length;
        expect(before).toBe(actionHides);
        wrapper?.unmount();
        wrapper = undefined;
        await flushPromises();
        expect(calls("hide").map(c => c.args)).toStrictEqual(Array.from({ length: actionHides || 1 }, () => ({ token: 41 })));
        expect(calls("apply_city")).toHaveLength(0);
        expect(calls("favorite")).toHaveLength(0);
        expect(ipc.unexpected).toStrictEqual([]);
        expect(calls("ready").map(c => c.args)).toStrictEqual([undefined]);
        expect(ipc.stops).toHaveLength(2);
        ipc.stops.forEach(stop => expect(stop).toHaveBeenCalledTimes(1));
        expect([...ipc.listeners.values()].every(set => set.size === 0)).toBe(true);
        expect(writes()).toStrictEqual(beforeWrites);
        vi.useRealTimers();
    };
    return { P, writes, save, navigation, idle, dispose, committed: () => structuredClone(committed) };
}
function regionBox() {
    const label = wrapper!.findAll("label").find(label => label.text() === "Change the Windows region with the city");
    expect(label).toBeDefined();
    return label!.get('input[type="checkbox"]');
}
async function open(target = "search") {
    wrapper = mount(App, {
        attachTo: document.body
    });
    await flushPromises();
    ipc.open(target);
    await flushPromises();
}
async function search(q: string) {
    vi.useFakeTimers();
    await wrapper!.get("#search").setValue(q);
    await vi.advanceTimersByTimeAsync(65);
    vi.useRealTimers();
    await flushPromises();
}
async function key(key: string, isComposing = false) {
    wrapper!.get("#search").element.dispatchEvent(new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        isComposing
    }));
    await flushPromises();
}
beforeEach(() => {
    ipc.reset();
});
afterEach(() => {
    wrapper?.unmount();
    wrapper = undefined;
});
describe("B06 visible behavior", () => {
    it("b06_01 search, clear and localized labels", async () => {
        for (const language of ["en", "ru"] as
            const) {
            const data = dataFixture();
            data.prefs.language = language;
            ipc.reset();
            ipc.handlers.set("load", () => data);
            ipc.handlers.set("snapshot", args => {
                const s = snapshotFixture();
                if (args?.query) {
                    s.cities = [cityFixtures()[2] !];
                    s.total = 1;
                }
                return s;
            });
            await open();
            expect(wrapper!.get("#search").attributes("aria-label")).toBe(language === "en" ? "Search cities" : "Поиск города");
            expect(document.activeElement?.id).toBe("search");
            expect(wrapper!.get("h1").text()).toBe(language === "en" ? "Narva" : "Нарва");
            expect(wrapper!.text()).toContain("14:00");
            expect(wrapper!.findAll(".selected")).toHaveLength(0);
            await search("Vil");
            expect(wrapper!.findAll(".selected")).toHaveLength(1);
            expect(wrapper!.text()).toContain(language === "en" ? "Lithuania" : "Литва");
            expect(wrapper!.text()).toContain("Enter");
            vi.useFakeTimers();
            await wrapper!.get(`button[aria-label="${language === "en" ? "Clear" : "Очистить"}"]`).trigger("click");
            expect((wrapper!.get("#search").element as HTMLInputElement).value).toBe("");
            expect(document.activeElement?.id).toBe("search");
            await vi.advanceTimersByTimeAsync(65);
            vi.useRealTimers();
            await flushPromises();
            expect(calls("snapshot").at(-1)?.args).toEqual({
                query: "",
                page: 0
            });
            expect(calls("apply_city")).toHaveLength(0);
            wrapper!.unmount();
            wrapper = undefined;
        }
    });
    it("b06_02 keyboard wrap, enter, empty and IME", async () => {
        ipc.handlers.set("snapshot", args => {
            const s = snapshotFixture();
            s.cities = args?.query === "+25" ? [] : cityFixtures().slice(0, 2);
            s.total = s.cities.length;
            return s;
        });
        ipc.handlers.set("apply_city", () => undefined);
        await open();
        await search("na");
        expect(wrapper!.get(".selected").text()).toContain("Narva");
        expect(wrapper!.get('[aria-live="polite"]').text()).toContain("Narva 2026-01-15 14:00 UTC+02:00");
        await key("ArrowUp");
        expect(wrapper!.get(".selected").text()).toContain("Helsinki");
        expect(wrapper!.get('[aria-live="polite"]').text()).toContain("Helsinki 2026-01-15 14:00 UTC+02:00");
        await key("ArrowDown");
        expect(wrapper!.get(".selected").text()).toContain("Narva");
        expect(wrapper!.get('[aria-live="polite"]').text()).toContain("Narva 2026-01-15 14:00 UTC+02:00");
        await key("Enter", true);
        expect(calls("apply_city")).toHaveLength(0);
        await key("Enter");
        expect(calls("apply_city").map(c => c.args)).toEqual([{
            id: "gn:590031", token: 41
        }]);
        await search("+25");
        expect(wrapper!.find(".selected").exists()).toBe(false);
        await key("Enter");
        expect(calls("apply_city")).toHaveLength(1);
        expect(document.activeElement?.id).toBe("search");
    });
    it("b06_03 active, zone checks and fallback heading", async () => {
        let current = snapshotFixture();
        ipc.handlers.set("snapshot", () => current);
        await open();
        const rows = wrapper!.findAll(".row");
        expect(rows.filter(r => r.classes().includes("active"))).toHaveLength(1);
        expect(rows[0] !.find("svg.lucide-check").exists()).toBe(false);
        expect(rows[1] !.find("svg.lucide-check").exists()).toBe(true);
        expect(rows[2] !.find("svg.lucide-check").exists()).toBe(true);
        expect(rows[3] !.find("svg.lucide-check").exists()).toBe(false);
        await rows[1] !.find("button").trigger("focus");
        expect(rows[1] !.classes()).toContain("selected");
        expect(wrapper!.get("h1").text()).toBe("Narva");
        current = {
            ...snapshotFixture(),
            current: {
                ...snapshotFixture().current,
                zone: "GMT Standard Time"
            },
            last: null,
            system_name: "GMT fallback"
        };
        await search("London");
        expect(wrapper!.get("h1").text()).toBe("GMT fallback");
        expect(wrapper!.find(".active").exists()).toBe(false);
    });
    it("b06_04 favorite star does not apply", async () => {
        const data = dataFixture();
        ipc.handlers.set("favorite", () => ({
            ...data,
            favorites: data.favorites.slice(1)
        }));
        ipc.handlers.set("apply_city", () => undefined);
        await open();
        await wrapper!.get('button[aria-label="Favorite, Narva"]').trigger("click");
        await flushPromises();
        expect(calls("favorite").map(c => c.args)).toEqual([{
            id: "gn:590031"
        }]);
        expect(wrapper!.get('button[aria-label="Favorite, Narva"]').attributes("aria-pressed")).toBe("false");
        expect(calls("apply_city")).toHaveLength(0);
        expect(wrapper!.findAll(".row")).toHaveLength(4);
        await wrapper!.findAll(".row")[0] !.find("button").trigger("click");
        await flushPromises();
        expect(calls("apply_city").map(c => c.args)).toEqual([{
            id: "gn:590031", token: 41
        }]);
    });
    it("b06_05 pagination, namesakes and cross-date", async () => {
        const base = cityFixtures();
        const rows = Array.from({
            length: 50
        }, (_, i) => ({
            ...base[0] !,
            id: `row-${i}`,
            en: `City ${i}`
        }));
        const props = {
            cities: rows,
            page: 0,
            total: 101,
            loading: false,
            selectedId: "",
            searching: true,
            favorites: [],
            ru: false,
            pending: false,
            current: snapshotFixture().current
        };
        wrapper = mount(CityList, {
            props
        });
        expect(wrapper.text()).toContain("1 / 3");
        expect(wrapper.get("nav button:first-child").attributes("disabled")).toBeDefined();
        await wrapper.get("nav button:last-child").trigger("click");
        expect(wrapper.emitted("pageChange")?.[0]).toEqual([1]);
        await wrapper.setProps({
            page: 2,
            cities: [rows[0]]
        });
        expect(wrapper.text()).toContain("3 / 3");
        expect(wrapper.get("nav button:last-child").attributes("disabled")).toBeDefined();
        await wrapper.get("nav button:first-child").trigger("click");
        expect(wrapper.emitted("pageChange")?.[1]).toEqual([1]);
        for (const total of [50, 0]) {
            await wrapper.setProps({
                total
            });
            expect(wrapper.find("nav").exists()).toBe(false);
        }
        const uk = base[4] !;
        const canada = {
            ...uk,
            id: "gn:6058560",
            country: "Canada",
            country_ru: "Канада"
        };
        const delhi = {
            ...uk,
            id: "Delhi",
            en: "Delhi",
            country: "India",
            date: "2026-01-16",
            time: "05:00",
            offset: 330
        };
        await wrapper.setProps({
            cities: [uk, canada, delhi],
            total: 3
        });
        expect(wrapper.text()).toContain("United Kingdom");
        expect(wrapper.text()).toContain("Canada");
        expect(wrapper.text()).toContain("UTC+05:30");
        expect(wrapper.text()).toContain("16");
        expect(wrapper.findAll(".row")[0] !.find("span.text-right small").exists()).toBe(false);
        expect(wrapper.findAll(".row")[1] !.find("span.text-right small").exists()).toBe(false);
        expect(wrapper.findAll(".row")[2] !.find("span.text-right small").text()).toContain("16");
        await wrapper.findAll(".row")[0] !.find("button").trigger("click");
        await wrapper.findAll(".row")[1] !.find("button").trigger("click");
        expect(wrapper.emitted("apply")).toEqual([
            ["London"],
            ["gn:6058560"]
        ]);
    });
    it("b06_06 errors are localized and refresh actual state", async () => {
        for (const lang of ["en", "ru"] as
            const) {
            for (const code of ["write", "mismatch", "region_read", "region_write", "region_mismatch", "region_unsupported", "unexpected"]) {
                ipc.reset();
                const data = dataFixture();
                data.prefs.language = lang;
                ipc.handlers.set("load", () => data);
                let snapshots = 0;
                ipc.handlers.set("snapshot", () => {
                    const result = snapshotFixture();
                    if (snapshots++ > 0) {
                        result.current = {
                            ...result.current,
                            zone: "GMT Standard Time",
                            time: "12:00",
                            offset: 0
                        };
                        result.last = {
                            id: "London",
                            en: "London",
                            ru: "Лондон"
                        };
                    }
                    return result;
                });
                ipc.handlers.set("apply_city", () => Promise.reject(code));
                await open();
                await wrapper!.findAll(".row")[1] !.find("button").trigger("click");
                await flushPromises();
                expect(wrapper!.text()).toContain(errors[code] ![lang === "ru" ? 1 : 0]);
                expect(wrapper!.get("main").attributes("aria-busy")).toBe("false");
                expect(wrapper!.get("h1").text()).toBe(lang === "ru" ? "Лондон" : "London");
                expect(wrapper!.text()).toContain("12:00");
                expect(wrapper!.text()).toContain("UTC+00:00");
                const retry = wrapper!.findAll("button").filter(b => b.text() === (lang === "en" ? "Retry city selection" : "Повторить выбор города"));
                expect(retry).toHaveLength(1);
                expect(retry[0]!.attributes("disabled")).toBeUndefined();
                expect(calls("snapshot")).toHaveLength(2);
                expect(calls("hide")).toHaveLength(0);
                await search("clear error");
                expect(wrapper!.text()).not.toContain(errors[code] ![lang === "ru" ? 1 : 0]);
                wrapper!.unmount();
                wrapper = undefined;
            }
        }
    });
    it("b06_06 empty error does not render an alert", async () => {
        ipc.handlers.set("apply_city", () => Promise.reject(""));
        await open();
        await wrapper!.findAll(".row")[1] !.find("button").trigger("click");
        await flushPromises();
        expect(wrapper!.find('[role="alert"]').exists()).toBe(false);
        expect(wrapper!.get("main").attributes("aria-busy")).toBe("false");
    });
    it("b06_07 region preference pending, success and failure", async () => {
        const run = settingsRun();
        const F = { ...run.P, sync_region: false };
        const T = { ...run.P, sync_region: true };
        const pending = deferred<ReturnType<typeof dataFixture>>();
        const failed = deferred<ReturnType<typeof dataFixture>>();
        const recovery = deferred<ReturnType<typeof snapshotFixture>>();
        const retry = deferred<ReturnType<typeof dataFixture>>();
        // Cleanup may settle a barrier not reached after an assertion failure.
        for (const barrier of [pending, failed, recovery, retry]) void barrier.promise.catch(() => {});
        try {
            ipc.handlers.set("preferences", () => pending.promise);
            await open("settings");
            run.navigation(1);
            run.idle();
            expect(run.writes()).toStrictEqual([]);
            expect((regionBox().element as HTMLInputElement).checked).toBe(true);
            await regionBox().setValue(false);
            expect(run.writes()).toStrictEqual([{ prefs: F }]);
            expect(wrapper!.get("main").attributes("aria-busy")).toBe("true");
            expect(wrapper!.get("fieldset").attributes("disabled")).toBeDefined();
            const notifications = wrapper!.findAll('input[type="checkbox"]')[1]!;
            (notifications.element as HTMLInputElement).click();
            expect((notifications.element as HTMLInputElement).checked).toBe(true);
            // Deliberately bypass disabled native dispatch to reach run's busy guard.
            notifications.element.dispatchEvent(new Event("change", { bubbles: true }));
            await flushPromises();
            expect(run.writes()).toStrictEqual([{ prefs: F }]);
            pending.resolve(run.save(F));
            await flushPromises();
            run.idle();
            expect((regionBox().element as HTMLInputElement).checked).toBe(false);
            expect(wrapper!.find('[role="alert"]').exists()).toBe(false);
            expect(run.writes()).toStrictEqual([{ prefs: F }]);
            await wrapper!.get('button[aria-label="Back"]').trigger("click");
            await flushPromises();
            run.navigation(2);
            expect(document.activeElement?.id).toBe("search");
            expect(wrapper!.get("main").attributes("aria-busy")).toBe("false");
            expect(run.writes()).toStrictEqual([{ prefs: F }]);
            await wrapper!.get('button[aria-label="Settings"]').trigger("click");
            await flushPromises();
            run.navigation(3);
            run.idle();
            expect(run.writes()).toStrictEqual([{ prefs: F }]);
            expect((regionBox().element as HTMLInputElement).checked).toBe(false);
            ipc.handlers.set("preferences", () => failed.promise);
            ipc.handlers.set("snapshot", () => recovery.promise);
            await regionBox().setValue(true);
            expect(run.writes()).toStrictEqual([{ prefs: F }, { prefs: T }]);
            failed.reject("save");
            await flushPromises();
            run.navigation(3, 4);
            expect(wrapper!.get("main").attributes("aria-busy")).toBe("true");
            expect(wrapper!.get("fieldset").attributes("disabled")).toBeDefined();
            expect(run.writes()).toStrictEqual([{ prefs: F }, { prefs: T }]);
            expect(run.committed().prefs).toStrictEqual(F);
            recovery.resolve(snapshotFixture());
            for (let turn = 0; turn < 2; turn++) {
                await flushPromises();
                run.idle();
                expect((regionBox().element as HTMLInputElement).checked).toBe(false);
                expect(wrapper!.get('[role="alert"]').text()).toContain("Cannot save settings");
                expect(run.writes()).toStrictEqual([{ prefs: F }, { prefs: T }]);
                run.navigation(3, 4);
            }
            ipc.handlers.set("preferences", () => retry.promise);
            await regionBox().setValue(true);
            expect(run.writes()).toStrictEqual([{ prefs: F }, { prefs: T }, { prefs: T }]);
            expect(wrapper!.get("main").attributes("aria-busy")).toBe("true");
            retry.resolve(run.save(T));
            await flushPromises();
            run.idle();
            expect((regionBox().element as HTMLInputElement).checked).toBe(true);
            expect(wrapper!.find('[role="alert"]').exists()).toBe(false);
            run.navigation(3, 4);
            expect(run.writes()).toStrictEqual([{ prefs: F }, { prefs: T }, { prefs: T }]);
        } finally {
            // Also release barriers on an assertion failure before disposing the mount.
            pending.resolve({ ...dataFixture(), prefs: F });
            failed.reject("save");
            recovery.resolve(snapshotFixture());
            retry.resolve({ ...dataFixture(), prefs: T });
            await flushPromises();
            await run.dispose();
        }
    });
    it("b06_08 settings, shortcut, back, escape and exit", async () => {
        const run = settingsRun();
        const A = { ...run.P, language: "ru" as const };
        const B = { ...A, theme: "dark" as const };
        const C = { ...B, notifications: false };
        const D = { ...C, shortcut: "Ctrl+Alt+T" };
        const expected = [A, B, C, D].map(prefs => ({ prefs }));
        ipc.handlers.set("preferences", args => run.save(args!.prefs as typeof run.P));
        try {
            await open("settings");
            run.navigation(1);
            expect(run.writes()).toStrictEqual([]);
            await wrapper!.findAll("select")[1] !.setValue("ru");
            await flushPromises();
            expect(run.writes()).toStrictEqual(expected.slice(0, 1));
            expect(document.documentElement.lang).toBe("ru");
            await wrapper!.findAll("select")[0] !.setValue("dark");
            await flushPromises();
            expect(run.writes()).toStrictEqual(expected.slice(0, 2));
            expect(document.documentElement.dataset.theme).toBe("dark");
            await wrapper!.findAll('input[type="checkbox"]')[1] !.setValue(false);
            await flushPromises();
            expect(run.writes()).toStrictEqual(expected.slice(0, 3));
            run.idle();
            expect(wrapper!.find('[role="alert"]').exists()).toBe(false);
            await wrapper!.get("#shortcut").setValue("  Ctrl+Alt+T  ");
            expect(run.writes()).toStrictEqual(expected.slice(0, 3));
            await wrapper!.get("#shortcut").trigger("keydown", {
                key: "Enter"
            });
            expect(calls("apply_city")).toHaveLength(0);
            expect(calls("preferences")).toHaveLength(3);
            // Partial jsdom payload evidence only. Browser R4 verifies Enter causality.
            await wrapper!.get("form").trigger("submit");
            await flushPromises();
            expect(run.writes()).toStrictEqual(expected);
            run.idle();
            expect(wrapper!.find('[role="alert"]').exists()).toBe(false);
            expect(calls("apply_city")).toHaveLength(0);
            await wrapper!.get('button[aria-label="Назад"]').trigger("click");
            await flushPromises();
            run.navigation(2);
            expect(document.activeElement?.id).toBe("search");
            await wrapper!.get('button[aria-label="Настройки"]').trigger("click");
            await flushPromises();
            run.navigation(3);
            run.idle();
            expect(wrapper!.find('[role="alert"]').exists()).toBe(false);
            expect(document.documentElement.lang).toBe("ru");
            expect(document.documentElement.dataset.theme).toBe("dark");
            expect((wrapper!.get("#shortcut").element as HTMLInputElement).value).toBe(D.shortcut);
            expect(wrapper!.findAll('input[type="checkbox"]').map(box => (box.element as HTMLInputElement).checked)).toStrictEqual([false, false, true]);
            expect(wrapper!.findAll("select").map(select => (select.element as HTMLSelectElement).value)).toStrictEqual(["dark", "ru"]);
            expect(run.writes()).toStrictEqual(expected);
            await wrapper!.get('button[aria-label="Назад"]').trigger("click");
            await flushPromises();
            run.navigation(4);
            expect(document.activeElement?.id).toBe("search");
            await key("Escape");
            expect(calls("hide").map(c => c.args)).toEqual([{ token: 41 }]);
            await wrapper!.get('button[aria-label="Выход"]').trigger("click");
            expect(calls("exit")).toHaveLength(1);
            expect(run.writes()).toStrictEqual(expected);
        } finally {
            await run.dispose(calls("hide").length);
        }
    });
});
