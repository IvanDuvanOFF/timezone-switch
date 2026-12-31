import { finishFixtureClock, installBrowserMocks, ipc } from "./fixtures";
import { beforeEach, expect, vi } from "vitest";

vi.mock("@tauri-apps/api/core", async () => ({
    invoke: (await import("./fixtures")).ipc.invoke
}));
vi.mock("@tauri-apps/api/event", async () => ({
    listen: (await import("./fixtures")).ipc.listen
}));

beforeEach(({ onTestFinished }) => {
    const restore = installBrowserMocks();
    // Run after suite teardown even when an assertion in afterEach fails.
    onTestFinished(() => finish(restore));
});
function finish(restore: () => void) {
    try {
        document.body.innerHTML = "";
        document.documentElement.removeAttribute("data-theme");
        document.documentElement.removeAttribute("lang");
    } finally {
        try {
            finishFixtureClock();
        } finally {
            vi.restoreAllMocks();
            vi.useRealTimers();
            restore();
        }
    }
    expect(ipc.unexpected).toEqual([]);
}
