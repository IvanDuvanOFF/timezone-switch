// Run only with separate CHECK authorization in an offline environment permitting
// loopback. Renderer CDP blocking and Edge flags do not prove OS network isolation.
// No server, installed app, ordinary browser/profile, Tauri runtime or test framework.
import { spawn } from "node:child_process";
import { access, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "vite";
import vue from "@vitejs/plugin-vue";

const root = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const approvedRoot = path.join(root, ".build", "TZ-006-R4");
const actionMs = 5000;
const startupMs = 15000;
const totalMs = 90000;
let child, childExit, profile, profileIdentity, cdp;
let ownedProfile = false, closingBrowser = false;
const targets = new Map();
const results = [];
const faults = [];
let phase = "bundle";
const transport = [];
let transportDropped = 0;
// Never record messages, URLs, protocol payloads or browser/profile/session IDs.
function socketError(error) {
  const name = ["Error", "TypeError", "SyntaxError", "DOMException"].includes(error?.name) ? error.name : "unknown";
  const code = error?.code;
  return { name, code: typeof code === "number" && Number.isSafeInteger(code) ? code :
    typeof code === "string" && /^(?:ERR_[A-Z_]{1,60}|E[A-Z]{2,20})$/.test(code) ? code : "unavailable" };
}
function recordTransport(event, socket, detail = {}) {
  if (transport.length >= 32) { transportDropped++; return; }
  transport.push({ event, phase, readyState: socket.readyState,
    lastMethod: cdp?.lastMethod,
    pendingMethods: cdp ? [...cdp.pending.values()].slice(0, 8).map(item => item.method) : [],
    pendingCount: cdp?.pending.size ?? 0, ...detail });
}
let rejectFatal;
const fatal = new Promise((_, reject) => { rejectFatal = reject; });
// Mark as handled also while setup is between races.
fatal.catch(() => {});
function fail(error) {
  const reason = error instanceof Error ? error : new Error(String(error));
  faults.push(reason.message);
  rejectFatal(reason);
}
function assert(condition, message) { if (!condition) throw new Error(message); }
function bounded(promise, ms, label) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}: timeout after ${ms} ms`)), ms);
  })]).finally(() => clearTimeout(timer));
}
const live = promise => Promise.race([promise, fatal]);

class CDP {
  pending = new Map();
  next = 0;
  handlers = [];
  lastMethod;
  constructor(socket) {
    this.socket = socket;
    socket.addEventListener("message", event => {
      try {
        const message = JSON.parse(String(event.data));
        if (message.id !== undefined) {
          const item = this.pending.get(message.id);
          if (!item) return;
          this.pending.delete(message.id);
          clearTimeout(item.timer);
          if (message.error) {
            recordTransport("protocol-error", socket, { method: item.method,
              code: Number.isSafeInteger(message.error.code) ? message.error.code : "unavailable" });
            item.reject(new Error(`CDP ${item.method}: protocol error`));
          }
          else item.resolve(message.result);
        } else {
          for (const handler of this.handlers) handler(message);
        }
      } catch (error) {
        recordTransport("message-handler-error", socket, { error: socketError(error) });
        fail("CDP message handling failed");
      }
    });
    socket.addEventListener("error", event => {
      recordTransport("socket-error", socket, { error: socketError(event.error), cause: socketError(event.error?.cause) });
      if (!closingBrowser) fail(`CDP socket error during ${phase}`);
    });
    socket.addEventListener("close", event => {
      recordTransport("socket-close", socket, { code: event.code, wasClean: event.wasClean,
        reasonLength: typeof event.reason === "string" ? event.reason.length : 0 });
      for (const item of this.pending.values()) {
        clearTimeout(item.timer);
        item.reject(new Error(`CDP closed during ${item.method}`));
      }
      this.pending.clear();
      if (!closingBrowser) fail("Unexpected CDP socket closure");
    });
  }
  send(method, params = {}, sessionId, timeout = actionMs) {
    this.lastMethod = method;
    if (this.socket.readyState !== WebSocket.OPEN) {
      recordTransport("unavailable", this.socket, { method });
      return Promise.reject(new Error(`CDP unavailable: ${method}`));
    }
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        recordTransport("command-timeout", this.socket, { method });
        this.pending.delete(id);
        reject(new Error(`CDP ${method}: timeout after ${timeout} ms`));
      }, timeout);
      this.pending.set(id, { method, resolve, reject, timer });
      try { this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); }
      catch (error) {
        recordTransport("send-error", this.socket, { method, error: socketError(error), cause: socketError(error?.cause) });
        clearTimeout(timer); this.pending.delete(id); reject(new Error(`CDP ${method}: send failed`));
      }
    });
  }
}

async function bundle() {
  const double = path.join(root, "tests", "browser", "r4-ipc.js");
  const output = await build({
    root, configFile: false, envFile: false, publicDir: false, logLevel: "warn",
    plugins: [vue(), {
      name: "r4-no-real-ipc-or-external-code",
      resolveId(source) {
        if (source.startsWith("@tauri-apps/") || source.startsWith("vitest") ||
            source.startsWith("@vue/test-utils") || /^(https?:|wss?:|\/\/)/i.test(source)) {
          this.error(`Forbidden browser import: ${source}`);
        }
      },
      generateBundle(_options, generated) {
        for (const item of Object.values(generated)) {
          if (item.type !== "chunk") this.error(`Unexpected browser asset: ${item.fileName}`);
          if (item.imports.length || item.dynamicImports.length) this.error("Browser bundle has external imports");
          for (const id of Object.keys(item.modules)) {
            if (/node_modules[\\/](?:@tauri-apps|vitest|@vue[\\/]test-utils)[\\/]/.test(id)) {
              this.error(`Real IPC/test framework reached bundle: ${id}`);
            }
          }
        }
      },
    }],
    resolve: { alias: [
      { find: /^@tauri-apps\/api\/core$/, replacement: double },
      { find: /^@tauri-apps\/api\/event$/, replacement: double },
      { find: "@", replacement: path.join(root, "src") },
    ] },
    build: {
      write: false, emptyOutDir: false, minify: false, sourcemap: false,
      lib: { entry: path.join(root, "tests", "browser", "r4-app.js"), formats: ["iife"], name: "R4Harness" },
      rollupOptions: {
        onwarn(warning, defaultHandler) {
          if (warning.code === "UNRESOLVED_IMPORT") throw new Error(warning.message);
          defaultHandler(warning);
        },
        output: { inlineDynamicImports: true },
      },
    },
  });
  const outputs = Array.isArray(output) ? output : [output];
  assert(outputs.length === 1 && outputs[0].output.length === 1 && outputs[0].output[0].type === "chunk",
    "Expected exactly one in-memory IIFE and no assets");
  const chunk = outputs[0].output[0];
  assert(!chunk.imports.length && !chunk.dynamicImports.length, "Unbundled browser imports");
  return chunk.code;
}

// Validate each existing path component; never follow a link when owning/removing fixtures.
async function safeDirectory(directory, create = false) {
  const relative = path.relative(root, directory);
  assert(relative && !relative.startsWith("..") && !path.isAbsolute(relative), "Directory outside workspace");
  assert((await realpath(root)).toLowerCase() === root.toLowerCase(), "Workspace path contains an alias/link");
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    let stat;
    try { stat = await lstat(current); }
    catch (error) {
      if (error.code !== "ENOENT" || !create) throw error;
      await mkdir(current);
      stat = await lstat(current);
    }
    assert(stat.isDirectory() && !stat.isSymbolicLink(), "Unsafe owned directory");
    assert((await realpath(current)).toLowerCase() === current.toLowerCase(), "Aliased owned directory");
  }
}
async function startEdge() {
  phase = "edge-startup";
  assert(process.platform === "win32", "Windows x64 is required");
  assert(process.arch === "x64", "Windows x64 is required");
  assert(path.resolve(process.cwd()).toLowerCase() === root.toLowerCase(), "Run from repository root only");
  await access(edge);
  assert((await lstat(edge)).isFile(), `Missing Edge executable: ${edge}`);
  await safeDirectory(approvedRoot, true);
  profile = await mkdtemp(path.join(approvedRoot, "edge-"));
  await safeDirectory(profile);
  profileIdentity = await lstat(profile);
  ownedProfile = true;
  child = spawn(edge, [
    "--headless=new", "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-sync", "--disable-background-networking",
    "--disable-component-update", "--disable-domain-reliability", "--disable-default-apps",
    "--disable-features=MediaRouter,OptimizationHints,AutofillServerCommunication",
    "--metrics-recording-only", "--password-store=basic",
    "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0",
    `--user-data-dir=${profile}`, "about:blank",
  ], { cwd: root, shell: false, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  // Drain without retaining Edge stderr, which can contain the endpoint/profile.
  child.stderr.resume();
  childExit = new Promise(resolve => {
    child.once("exit", (code, signal) => {
      if (!closingBrowser) fail(new Error(`Owned Edge exited unexpectedly: ${code}/${signal}`));
      resolve({ code, signal });
    });
    child.once("error", error => {
      const detail = socketError(error);
      fail(new Error(`Owned Edge process error: ${detail.name}/${detail.code}`));
      resolve({ error: detail });
    });
  });
  const endpoint = await live(bounded((async () => {
    const portFile = path.join(profile, "DevToolsActivePort");
    const deadline = Date.now() + startupMs;
    while (Date.now() < deadline) {
      assert(child.exitCode === null && child.signalCode === null, "Owned Edge exited during startup");
      try {
        const stat = await lstat(portFile);
        assert(stat.isFile() && !stat.isSymbolicLink(), "Unsafe DevToolsActivePort file");
        const lines = (await readFile(portFile, "utf8")).trim().split(/\r?\n/);
        const port = Number(lines[0]);
        assert(lines.length === 2 && /^\d+$/.test(lines[0]) && Number.isInteger(port) && port > 0 && port <= 65535,
          "Invalid owned debugging port");
        assert(/^\/devtools\/browser\/[A-Za-z0-9-]+$/.test(lines[1]), "Invalid owned browser WebSocket path");
        return `ws://127.0.0.1:${port}${lines[1]}`;
      } catch (error) { if (error.code !== "ENOENT") throw error; }
      await delay(50);
    }
    throw new Error("Owned Edge startup deadline exceeded");
  })(), startupMs, "Owned Edge startup"));
  const parsed = new URL(endpoint);
  assert(parsed.hostname === "127.0.0.1" && parsed.protocol === "ws:", "Non-loopback CDP refused");
  phase = "cdp-connect";
  const socket = new WebSocket(endpoint);
  cdp = new CDP(socket);
  await live(bounded(new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new Error("Owned CDP connection failed")), { once: true });
  }), actionMs, "CDP connection"));
  recordTransport("socket-open", socket);
  cdp.handlers.push(message => {
    const owned = [...targets.values()].find(t => t.sessionId === message.sessionId);
    if (message.method === "Target.detachedFromTarget") {
      const target = [...targets.values()].find(t => t.sessionId === message.params.sessionId);
      if (target && !target.closing && !closingBrowser) fail("Owned target detached unexpectedly");
    }
    if (!owned || owned.closing) return;
    const { method, params } = message;
    if (method === "Fetch.requestPaused") {
      // Block every attempted page request, including requests to loopback.
      cdp.send("Fetch.failRequest", { requestId: params.requestId, errorReason: "BlockedByClient" }, owned.sessionId).catch(fail);
      fail("Unexpected browser request");
    }
    if (method === "Network.requestWillBeSent") fail("Unexpected page request");
    if (method === "Runtime.exceptionThrown") fail("Page exception");
    if (method === "Inspector.targetCrashed") fail("Owned target crashed");
    if (method === "Page.frameNavigated" && owned.armed) fail("Unexpected navigation");
    if (method === "Runtime.executionContextsCleared" && owned.armed) fail("Owned document context lost");
  });
}
async function evaluate(owned, expression) {
  const result = await live(cdp.send("Runtime.evaluate", {
    expression, awaitPromise: true, returnByValue: true, timeout: actionMs,
  }, owned.sessionId));
  if (result.exceptionDetails) throw new Error("Page evaluation failed");
  assert(result.result.type !== "error", "Page returned an error");
  return result.result.value;
}
async function variant(code, blocked) {
  phase = blocked ? "blocked-setup" : "normal-setup";
  const { targetId } = await live(cdp.send("Target.createTarget", { url: "about:blank", background: true }));
  const owned = { targetId, sessionId: undefined, closing: false, armed: false };
  targets.set(targetId, owned);
  let injected = false;
  let variantFailure;
  const cleanupFailures = [];
  try {
    ({ sessionId: owned.sessionId } = await live(cdp.send("Target.attachToTarget", { targetId, flatten: true })));
    for (const method of ["Page.enable", "Runtime.enable", "Network.enable", "Inspector.enable"]) {
      await live(cdp.send(method, {}, owned.sessionId));
    }
    await live(cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] }, owned.sessionId));
    await live(cdp.send("Network.setCacheDisabled", { cacheDisabled: true }, owned.sessionId));
    await live(cdp.send("Network.emulateNetworkConditions", {
      offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0,
    }, owned.sessionId));
    const { frameTree } = await live(cdp.send("Page.getFrameTree", {}, owned.sessionId));
    assert(frameTree.frame.url === "about:blank" && !frameTree.childFrames?.length, "Owned blank target prerequisite failed");
    owned.armed = true;
    await live(cdp.send("Page.bringToFront", {}, owned.sessionId));
    await evaluate(owned, code);
    injected = true;
    const setup = await evaluate(owned, `window.__r4.start(${blocked})`);
    phase = blocked ? "blocked-enter" : "normal-enter";
    await live(cdp.send("Input.insertText", { text: "  Ctrl+Alt+T  " }, owned.sessionId));
    await evaluate(owned, "window.__r4.typed()");
    // Exactly one physical Enter pair. Never dispatch a script key/submit or click Save.
    await live(cdp.send("Input.dispatchKeyEvent", {
      type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13, text: "\r", unmodifiedText: "\r", autoRepeat: false,
    }, owned.sessionId));
    await live(cdp.send("Input.dispatchKeyEvent", {
      type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13, autoRepeat: false,
    }, owned.sessionId));
    const outcome = await evaluate(owned, "window.__r4.afterEnter()");
    assert(outcome.identity === setup.identity && outcome.url === setup.url, "Document identity changed");
    results.push(outcome);
    console.log(JSON.stringify({ case: "TC-006-R4-02", ...outcome }));
  } catch (error) { variantFailure = error; }
  finally {
    phase = blocked ? "blocked-cleanup" : "normal-cleanup";
    // Run cleanup without racing the already-failed fatal promise.
    try {
      if (injected && cdp.socket.readyState === WebSocket.OPEN) {
        const cleanup = await cdp.send("Runtime.evaluate", {
          expression: "window.__r4.dispose()", awaitPromise: true, returnByValue: true, timeout: actionMs,
        }, owned.sessionId);
        assert(!cleanup.exceptionDetails, "Mount cleanup failed");
        console.log(JSON.stringify({ case: "TC-006-R4-02", variant: blocked ? "blocked" : "normal", teardown: cleanup.result.value }));
      }
    } catch (error) { cleanupFailures.push(error); }
    finally {
      owned.closing = true;
      try {
        const response = await cdp.send("Target.closeTarget", { targetId });
        assert(response.success, "Could not close owned target");
        targets.delete(targetId);
      } catch (error) { cleanupFailures.push(error); }
    }
  }
  if (cleanupFailures.length) throw new AggregateError(
    [...(variantFailure ? [variantFailure] : []), ...cleanupFailures], "R4 variant or cleanup failed");
  if (variantFailure) throw variantFailure;
}

async function rejectLinks(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    const stat = await lstat(target);
    assert(!stat.isSymbolicLink(), "Refusing profile cleanup containing link");
    if (stat.isDirectory()) await rejectLinks(target);
  }
}
async function cleanup() {
  phase = "browser-cleanup";
  const errors = [];
  closingBrowser = true;
  if (cdp?.socket.readyState === WebSocket.OPEN) {
    for (const owned of targets.values()) {
      owned.closing = true;
      try { assert((await cdp.send("Target.closeTarget", { targetId: owned.targetId })).success, "Owned target close failed"); }
      catch (error) { errors.push(error.message); }
    }
    try { await cdp.send("Browser.close"); }
    catch (error) {
      // Browser.close can close its transport before replying. Child exit is checked below.
      if (!/CDP closed during Browser.close/.test(error.message)) errors.push(error.message);
    }
  }
  if (child) {
    try { await bounded(childExit, 5000, "Owned Edge exit"); }
    catch {
      try {
        assert(child.exitCode === null && child.signalCode === null && child.pid, "Ambiguous owned child state");
        assert(child.kill(), "Could not terminate owned Edge child");
        await bounded(childExit, 5000, "Owned Edge termination");
      } catch (error) { errors.push(error.message); }
    }
  }
  cdp?.socket.close();
  if (ownedProfile) {
    try {
      assert(!child || child.exitCode !== null || child.signalCode !== null, "Refusing profile cleanup while child may be alive");
      await safeDirectory(profile);
      const current = await lstat(profile);
      assert(current.dev === profileIdentity.dev && current.ino === profileIdentity.ino && current.birthtimeMs === profileIdentity.birthtimeMs,
        "Transient profile identity changed");
      assert(path.dirname(profile).toLowerCase() === approvedRoot.toLowerCase() && /^edge-/.test(path.basename(profile)), "Profile ownership mismatch");
      await bounded((async () => {
        for (let attempt = 0; attempt < 3; attempt++) {
          try { await rejectLinks(profile); await rm(profile, { recursive: true, force: false, maxRetries: 0 }); return; }
          catch (error) {
            if (error.code === "ENOENT" && attempt > 0) return;
            if (attempt === 2 || !["EBUSY", "EPERM", "ENOTEMPTY"].includes(error.code)) throw error;
            await delay(200);
          }
        }
      })(), 5000, "Owned profile cleanup");
      ownedProfile = false;
    } catch (error) {
      const detail = socketError(error);
      errors.push(`Owned profile cleanup failed: ${detail.name}/${detail.code}; residue under .build/TZ-006-R4/`);
    }
  }
  assert(!errors.length, `Cleanup failed: ${errors.join("; ")}`);
}

let failure;
const totalTimer = setTimeout(() => fail(`Total execution exceeded ${totalMs} ms`), totalMs);
try {
  console.log(JSON.stringify({ case: "TC-006-R4-02", prerequisite: "Authorized offline Windows x64 environment with loopback; browser flags do not establish OS isolation" }));
  assert(typeof WebSocket === "function", "Node WebSocket support required");
  const code = await live(bounded(bundle(), startupMs, "In-memory browser bundle"));
  await startEdge();
  await variant(code, false);
  await variant(code, true);
  assert(results.length === 2 && results[0].outcome === "pass" && results[1].outcome === "verified-negative-control", "Incomplete variant evidence");
  assert(!faults.length, `Browser/protocol faults: ${faults.join("; ")}`);
} catch (error) { failure = error; }
finally {
  clearTimeout(totalTimer);
  try { await cleanup(); }
  catch (error) { failure = new AggregateError([...(failure ? [failure] : []), error], "R4 run or cleanup failed"); }
}
if (!failure && faults.length) failure = new Error(`Browser/protocol faults: ${faults.join("; ")}`);
if (failure) {
  console.error(JSON.stringify({ case: "TC-006-R4-02", outcome: "fail", error: String(failure),
    causes: failure instanceof AggregateError ? failure.errors.flatMap(error =>
      error instanceof AggregateError ? [String(error), ...error.errors.map(String)] : [String(error)]) : [],
    faults, transport, transportDropped, completedVariants: results.length,
    residue: ownedProfile ? "owned transient directory under .build/TZ-006-R4/" : undefined }));
  process.exitCode = 1;
} else {
  console.log(JSON.stringify({ case: "TC-006-R4-02", outcome: "pass", variants: 2, cleanup: "complete" }));
}
