"use strict";

/* Repeatable local benchmark harness. Uses Node VM and mocked game/timer
 * environments; it does not measure real Bondage Club browser rendering.
 */
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const root = path.resolve(__dirname, "..");

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function time(fn) {
  const start = process.hrtime.bigint();
  const value = fn();
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  return { value, ms };
}

function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

const OPTIONAL_STARTUP_BUNDLES = ["dist/Puppet-Client.runtime-3.js"];

function startupBenchmark() {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "dist/manifest.json"), "utf8"));
  const sources = new Map();
  for (const entry of manifest.bundles) {
    const source = fs.readFileSync(path.join(root, entry.path), "utf8");
    sources.set(entry.path, source);
  }
  const isOptional = entry => entry.optional === true || OPTIONAL_STARTUP_BUNDLES.includes(entry.path);
  const initialBytes = manifest.bundles.filter(entry => !isOptional(entry))
    .reduce((sum, entry) => sum + entry.bytes, 0);
  const required = manifest.bundles.filter(entry => !isOptional(entry));
  const parseRuns = [];
  const parseRequiredRuns = [];
  for (let run = 0; run < 12; run += 1) {
    parseRuns.push(time(() => {
      for (const entry of manifest.bundles) {
        new vm.Script(sources.get(entry.path), { filename: entry.path });
      }
    }).ms);
    parseRequiredRuns.push(time(() => {
      for (const entry of required) {
        new vm.Script(sources.get(entry.path), { filename: entry.path });
      }
    }).ms);
  }
  return {
    bundleBytes: Object.fromEntries(manifest.bundles.map(entry => [entry.path, entry.bytes])),
    initialDownloadedBytes: initialBytes,
    deferredBundleBytes: manifest.bundles.reduce((sum, entry) => sum + entry.bytes, 0) - initialBytes,
    totalBundleBytes: manifest.bundles.reduce((sum, entry) => sum + entry.bytes, 0),
    parseRequiredBundlesMedianMs: Number(median(parseRequiredRuns).toFixed(2)),
    parseRequiredBundlesWorstMs: Number(Math.max(...parseRequiredRuns).toFixed(2)),
    parseAllBundlesMedianMs: Number(median(parseRuns).toFixed(2)),
    parseAllBundlesWorstMs: Number(Math.max(...parseRuns).toFixed(2))
  };
}

function createTimerHarness(start) {
  const clock = { now: start };
  let timerId = 0;
  const timers = new Map();
  function setTimeoutFn(fn, delay) {
    const id = ++timerId;
    timers.set(id, { at: clock.now + Math.max(0, Number(delay) || 0), fn });
    return id;
  }
  function clearTimeoutFn(id) { timers.delete(id); }
  function advance(ms) {
    const target = clock.now + ms;
    let guard = 0;
    while (guard < 20000) {
      guard += 1;
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      const [id, timer] = due;
      timers.delete(id);
      clock.now = timer.at;
      timer.fn();
    }
    clock.now = target;
  }
  return { clock, setTimeoutFn, clearTimeoutFn, advance };
}

function runSessionScenario(options = {}) {
  const sessionSource = fs.readFileSync(path.join(root, "Core/Session.js"), "utf8");
  const Bond = require("../Core/Bond-Engine.js");
  const timer = createTimerHarness(1_000_000);
  let roomReads = 0;
  let room = [];
  const sent = [];
  let handler = null;
  const records = new Map();
  const world = Bond.createWorld(["1", "2"]);
  records.set("1", plain(Bond.snapshot(world, "1")));
  records.set("2", plain(Bond.snapshot(world, "2")));
  const store = {
    memberNumber: "1",
    getAllRecords: () => [...records.values()].map(plain),
    getRelationshipRecord: () => plain(records.get("1")),
    getPeerRecord: id => plain(records.get(String(id)) || null),
    saveWorldRecords(nextOwn, peers) {
      records.set(String(nextOwn.memberNumber), plain(nextOwn));
      for (const peer of peers) records.set(String(peer.memberNumber), plain(peer));
      return true;
    },
    appendJournal() { return true; },
    ackJournal() { return true; },
    getJournal: () => [],
    getJournalHealth: () => ({ count: 0, softLimit: 80, healthy: true })
  };
  const transport = {
    subscribe(fn) { handler = fn; return () => { if (handler === fn) handler = null; }; },
    sendRoom(packet, target) { sent.push({ packet: plain(packet), target: String(target) }); return true; },
    sendBeep() { return false; },
    close() {}
  };
  const window = {
    console: { log() {}, info() {}, warn() {}, error() {} },
    Player: { MemberNumber: 1 },
    PuppetBondEngine: Bond,
    PuppetClientStorage: {},
    PuppetClientTransport: {},
    PuppetClientPuppeteer: {},
    navigator: { onLine: true },
    addEventListener() {},
    removeEventListener() {},
    document: { hidden: options.hidden === true, addEventListener() {}, removeEventListener() {} }
  };
  if (options.withHook) {
    window.ChatRoomCharacterUpdate = function () {};
  }
  Object.defineProperty(window, "ChatRoomCharacter", {
    enumerable: true,
    configurable: true,
    get() { roomReads += 1; return room; },
    set(value) { room = value; }
  });
  const context = vm.createContext({
    window,
    console: window.console,
    setTimeout: timer.setTimeoutFn,
    clearTimeout: timer.clearTimeoutFn,
    Date: { now: () => timer.clock.now },
    Math
  });
  vm.runInContext(sessionSource, context, { filename: "Core/Session.js" });
  const session = window.PuppetClientSession.create({
    memberNumber: "1",
    store,
    transport,
    now: () => timer.clock.now,
    setTimeout: timer.setTimeoutFn,
    clearTimeout: timer.clearTimeoutFn
  });
  const startReads = roomReads;
  timer.advance(120_000);
  const idleScans = roomReads - startReads;
  const latencyRuns = [];
  if (options.measureLatency !== false) {
    for (const phase of [250, 900, 1500, 1850]) {
      const before = sent.length;
      const settle = options.withHook ? 5000 : 2000;
      timer.advance(settle);
      timer.advance(phase);
      room = [{ MemberNumber: 2, Name: "Peer" }];
      if (options.withHook && typeof window.ChatRoomCharacterUpdate === "function") {
        window.ChatRoomCharacterUpdate({ MemberNumber: 2 });
      }
      let waited = 0;
      while (waited < 12000 && !sent.slice(before).some(item => item.packet.kind === "record-request" && item.target === "2")) {
        timer.advance(20);
        waited += 20;
      }
      latencyRuns.push(waited);
      room = [];
      if (options.withHook && typeof window.ChatRoomCharacterUpdate === "function") {
        window.ChatRoomCharacterUpdate({ MemberNumber: 2 });
      }
      timer.advance(settle);
    }
  }
  session.stop();
  return {
    idleScanReadsPer120s: idleScans,
    detectionLatencyMedianMs: latencyRuns.length ? median(latencyRuns) : null,
    detectionLatencyWorstMs: latencyRuns.length ? Math.max(...latencyRuns) : null
  };
}

function sessionBenchmark() {
  const fallback = runSessionScenario();
  const hook = runSessionScenario({ withHook: true });
  const hidden = runSessionScenario({ hidden: true, measureLatency: false });
  return {
    idleScanReadsPer120s: fallback.idleScanReadsPer120s,
    detectionLatencyMedianMs: fallback.detectionLatencyMedianMs,
    detectionLatencyWorstMs: fallback.detectionLatencyWorstMs,
    hookInstalled: {
      idleScanReadsPer120s: hook.idleScanReadsPer120s,
      detectionLatencyMedianMs: hook.detectionLatencyMedianMs,
      detectionLatencyWorstMs: hook.detectionLatencyWorstMs
    },
    hiddenTab: {
      idleScanReadsPer120s: hidden.idleScanReadsPer120s
    }
  };
}

function storageBenchmark() {
  const storageSource = fs.readFileSync(path.join(root, "Core/Storage.js"), "utf8");
  const timer = createTimerHarness(10_000);
  const player = { MemberNumber: "1", ExtensionSettings: {} };
  let syncCalls = 0;
  const window = {
    console: { log() {}, info() {}, warn() {}, error() {} },
    Player: player,
    localStorage: { getItem: () => null },
    setTimeout: timer.setTimeoutFn,
    clearTimeout: timer.clearTimeoutFn,
    addEventListener() {},
    removeEventListener() {},
    document: { hidden: false, addEventListener() {}, removeEventListener() {} },
    ServerPlayerExtensionSettingsSync() { syncCalls += 1; }
  };
  const context = vm.createContext({
    window,
    console: window.console,
    setTimeout: timer.setTimeoutFn,
    clearTimeout: timer.clearTimeoutFn,
    Date: { now: () => timer.clock.now }
  });
  vm.runInContext(storageSource, context, { filename: "Core/Storage.js" });
  const store = window.PuppetClientStorage.create("1");
  const baseline = syncCalls;
  const result = time(() => {
    for (let index = 0; index < 100; index += 1) {
      store.setControlSettings("blindness", "2", { step: index, mode: index % 2 ? "black" : "blur" });
    }
  });
  timer.advance(500);
  return {
    writesPer100RapidSettings: syncCalls - baseline,
    workloadMedianMs: Number(result.ms.toFixed(2))
  };
}

function speechBenchmark() {
  const rulesSource = fs.readFileSync(path.join(root, "Features/Speech-Rules.js"), "utf8");
  const sandbox = { window: {}, console: { info() {}, log() {}, warn() {}, error() {} } };
  sandbox.window.console = sandbox.console;
  const context = vm.createContext(sandbox);
  vm.runInContext(rulesSource, context, { filename: "Features/Speech-Rules.js" });
  const rules = sandbox.window.PuppetClientSpeechRules;
  const blockedWords = [];
  const replacements = [];
  for (let index = 0; index < 100; index += 1) {
    blockedWords.push("blockedword" + String.fromCharCode(97 + (index % 26)) + "x" + index);
    replacements.push({ from: "sourceword" + index, to: "replacement" + index });
  }
  const config = { ...rules.defaultConfig(), blockedWords, replacements };
  const engine = rules.createEngine(config);
  const corpus = [
    "This is a normal chat message with class and ass in it.",
    "Blockedwordax0 should be caught while class should not.",
    "Please replace sourceword42 with the generic text, and sourceword99 too.",
    "F-o-r-b-i-d-d-e-n spaced words test with punctuation, Unicode café and 12345.",
    "A longer message " + "with several ordinary words and no blocked content ".repeat(18),
    "SOURCEWORD12 and sourceword12 both appear."
  ];
  const iterations = 20;
  let outputHash = crypto.createHash("sha256");
  const runs = [];
  for (let run = 0; run < 5; run += 1) {
    const measured = time(() => {
      let okCount = 0;
      for (let index = 0; index < iterations; index += 1) {
        for (const message of corpus) {
          const outcome = engine.evaluate(message);
          okCount += outcome.ok ? 1 : 0;
          if (run === 0) outputHash.update(JSON.stringify(outcome));
        }
      }
      return okCount;
    });
    runs.push(measured.ms);
  }
  return {
    rules: { blocked: blockedWords.length, replacements: replacements.length },
    messagesPerRun: iterations * corpus.length,
    medianMs: Number(median(runs).toFixed(2)),
    worstMs: Number(Math.max(...runs).toFixed(2)),
    resultHash: outputHash.digest("hex")
  };
}

module.exports = { startupBenchmark, sessionBenchmark, storageBenchmark, speechBenchmark };

if (require.main === module) {
  const only = process.argv[2] || "all";
  const report = {
    generatedAt: new Date().toISOString(),
    node: process.version,
    platform: process.platform + " " + process.arch
  };
  if (only === "all" || only === "startup") report.startup = startupBenchmark();
  if (only === "all" || only === "session") report.session = sessionBenchmark();
  if (only === "all" || only === "storage") report.storage = storageBenchmark();
  if (only === "all" || only === "speech") report.speech = speechBenchmark();
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
}
