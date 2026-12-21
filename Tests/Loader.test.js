"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const loaderPath = path.join(root, "Puppet-Client.user.js");
const source = fs.readFileSync(loaderPath, "utf8");
const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const manifest = JSON.parse(fs.readFileSync(path.join(root, "dist/manifest.json"), "utf8"));
const allowedPaths = [
  "dist/Puppet-Client.bootstrap.js",
  "dist/Puppet-Client.runtime-1.js",
  "dist/Puppet-Client.runtime-2.js",
  "dist/Puppet-Client.runtime-3.js"
];
const optionalPaths = ["dist/Puppet-Client.runtime-3.js"];
const requiredPaths = allowedPaths.filter(item => !optionalPaths.includes(item));

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

test("the single permanent userscript parses and advertises the expected install/update URLs", () => {
  assert.doesNotThrow(() => new vm.Script(source, { filename: "Puppet-Client.user.js" }));
  assert.match(source, /^\/\/ ==UserScript==/);
  assert.equal(source.includes("// @name         Puppet Client"), true);
  assert.equal(source.includes("// @version      " + packageJson.version), true);
  assert.match(source, /^\/\/ @downloadURL\s+https:\/\/raw\.githubusercontent\.com\/AliciaxxBC\/Puppet-Client\/main\/Puppet-Client\.user\.js$/m);
  assert.match(source, /^\/\/ @updateURL\s+https:\/\/raw\.githubusercontent\.com\/AliciaxxBC\/Puppet-Client\/main\/Puppet-Client\.user\.js$/m);
  assert.doesNotMatch(source, /^\/\/ @require/m);
  assert.equal((source.match(/const CHANNEL\s*=/g) || []).length, 1);
  assert.match(source, /const CHANNEL\s*=\s*"main";/);
  assert.match(source, /const LOADER_VERSION\s*=\s*"([0-9]+\.[0-9]+\.[0-9]+)";/);
});

test("the loader validates a pinned manifest and all bundles before executing any code", () => {
  const manifestStart = source.indexOf("const ALLOWED_BUNDLES=");
  assert.notEqual(manifestStart, -1, "loader bundle allow-list must exist");
  const arrayStart = source.indexOf("[", manifestStart);
  const arrayEnd = source.indexOf("];", arrayStart);
  assert.ok(arrayStart >= 0 && arrayEnd > arrayStart, "loader allow-list must be a complete array");
  const entries = JSON.parse(source.slice(arrayStart, arrayEnd + 1));
  assert.deepEqual(entries, allowedPaths);
  assert.equal(new Set(entries).size, entries.length);

  assert.equal(source.includes("const MANIFEST_PATH=\"dist/manifest.json\""), true);
  assert.equal(source.includes("validateManifest"), true);
  assert.equal(source.includes("entry.path!==ALLOWED_BUNDLES[index]"), true, "manifest cannot redirect to arbitrary URLs");
  assert.equal(source.includes("SHA-256 integrity verification"), true);
  assert.equal(source.includes("downloadBundles"), true);
  assert.equal(source.includes("fetchWithRetry"), true);
  assert.equal(source.includes("RETRY_BASE_MS=500"), true);
  assert.equal(source.includes("Math.min(RETRY_MAX_MS"), true);
  assert.equal(source.includes("BOOTSTRAP_KEY"), true);
  assert.equal(source.includes("Loader already started on this page"), true);
  assert.equal(source.includes("window.bcModSdk.registerMod"), true);
  assert.equal(source.includes("getModsInfo"), true);
  assert.equal(source.includes("startRuntime"), true);
  assert.equal(source.includes("showErrorBadge"), true);
  assert.equal(/\beval\s*\(/.test(source), false, "loader must not use eval");
  assert.equal(source.includes("new Function"), false, "loader must not use new Function");
});

test("the loader uses a TextEncoder instance, never a static constructor method", () => {
  // Regression for "encoder.encode is not a function": the TextEncoder
  // constructor has no static encode(); only an instance does.
  assert.equal(source.includes("ROOT.TextEncoder||(typeof TextEncoder"), true);
  assert.equal(/new Encoder\(\)/.test(source), true, "loader must construct a TextEncoder instance");
  assert.equal(/\.encode\(/.test(source), true);
  assert.equal(/\bTextEncoder\.encode\s*\(/.test(source), false);
});

test("the committed build manifest matches the committed bundles and package version", () => {
  assert.equal(manifest.manifestVersion, 1);
  assert.equal(manifest.channel, "main");
  assert.equal(manifest.version, packageJson.version);
  assert.equal(manifest.minLoaderVersion, "0.10.1");
  assert.match(manifest.buildId, /^[0-9a-f]{16}$/);
  assert.deepEqual(manifest.bundles.map(entry => entry.path), allowedPaths);
  manifest.bundles.forEach((entry, index) => {
    assert.equal(entry.order, index + 1);
    const filePath = path.join(root, entry.path);
    assert.equal(fs.existsSync(filePath), true, "missing bundle: " + entry.path);
    const bytes = fs.readFileSync(filePath);
    assert.equal(entry.bytes, bytes.length, "bundle size mismatch: " + entry.path);
    assert.equal(entry.sha256, sha256(bytes), "bundle hash mismatch: " + entry.path);
    assert.doesNotThrow(() => new vm.Script(bytes.toString("utf8"), { filename: entry.path }));
  });
  const expectedBuildId = sha256(Buffer.from(
    manifest.bundles.map(item => `${item.path}:${item.sha256}`).join("\n"),
    "utf8"
  )).slice(0, 16);
  assert.equal(manifest.buildId, expectedBuildId);
});

test("the installable userscript is the only userscript loader in the repository root", () => {
  const files = fs.readdirSync(root).filter(name => name.endsWith(".user.js"));
  assert.deepEqual(files, ["Puppet-Client.user.js"]);
});

function walk(directory, extensions = [".js"]) {
  const output = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) output.push(...walk(full, extensions));
    else if (extensions.some(ext => entry.name.endsWith(ext))) output.push(full);
  }
  return output;
}

test("tethering lives inside the Puppet Client panel and no profile injection remains", () => {
  assert.equal(fs.existsSync(path.join(root, "UI/Profile-Menu.js")), false);
  assert.equal(fs.existsSync(path.join(root, "UI/Bond-Dialogs.js")), false);
  assert.equal(fs.existsSync(path.join(root, "UI/Tethering-Panel.js")), true);

  const sources = [path.join(root, "Puppet-Client.user.js"),
    ...walk(path.join(root, "Core")), ...walk(path.join(root, "UI")),
    ...walk(path.join(root, "dist"))];
  for (const file of sources) {
    const text = fs.readFileSync(file, "utf8");
    const name = path.relative(root, file).replace(/\\/g, "/");
    assert.equal(text.includes("PuppetProfileMenu"), false, "profile menu remnant in " + name);
    assert.equal(text.includes("Profile-Menu"), false, "profile menu source reference in " + name);
    assert.equal(text.includes("PuppetBondDialogs"), false, "popup dialog remnant in " + name);
    assert.equal(text.includes("puppet-bond-overlay"), false, "floating overlay remnant in " + name);
    assert.equal(text.includes("puppet-safety-dock"), false, "floating safety dock remnant in " + name);
  }
  for (const file of [...walk(path.join(root, "Core")), ...walk(path.join(root, "UI"))]) {
    const text = fs.readFileSync(file, "utf8");
    const name = path.relative(root, file).replace(/\\/g, "/");
    assert.equal(text.includes("DialogMenuButton"), false, "profile menu hook remnant in " + name);
    assert.equal(text.includes("CharacterGetCurrent"), false, "profile menu hook remnant in " + name);
  }
  const panel = fs.readFileSync(path.join(root, "UI/Tethering-Panel.js"), "utf8");
  assert.equal(panel.includes('id: "tethering"'), true);
  assert.equal(panel.includes('title: "Tethering"'), true);
});

// ---------------------------------------------------------------------------
// Permanent-loader integration tests in a mocked browser context.
// These run the real Puppet-Client.user.js source with a fake fetch, DOM and
// crypto.subtle so encoding, validation, ordering and auto-update are tested
// against the production loader, not a reimplementation.
// ---------------------------------------------------------------------------

const REF = "0123456789abcdef0123456789abcdef01234567";
const PAD = "/* padding for minimum source length */\n".repeat(20);
const UNICODE_COMMENT = "// caf\u00e9 na\u00efve fa\u00e7ade \u65e5\u672c\u8a9e \ud83c\udfac\n";

function makeBundles(label, overrides = {}) {
  const bundles = {};
  allowedPaths.forEach((bundlePath, index) => {
    const body = `(() => {\n"use strict";\n${UNICODE_COMMENT}// build ${label} module ${index + 1}\n${PAD}})();\n`;
    bundles[bundlePath] = Object.prototype.hasOwnProperty.call(overrides, bundlePath)
      ? overrides[bundlePath]
      : body;
  });
  return bundles;
}

function makeManifest(version, bundles, mutate) {
  const entries = allowedPaths.map((bundlePath, index) => {
    const sourceText = bundles[bundlePath];
    const bytes = Buffer.from(sourceText, "utf8");
    return {
      order: index + 1,
      path: bundlePath,
      bytes: bytes.length,
      sha256: sha256(bytes)
    };
  });
  const manifestValue = {
    manifestVersion: 1,
    channel: "main",
    version,
    buildId: sha256(Buffer.from(entries.map(item => `${item.path}:${item.sha256}`).join("\n"), "utf8")).slice(0, 16),
    minLoaderVersion: "0.10.1",
    bundles: entries
  };
  if (typeof mutate === "function") mutate(manifestValue);
  return manifestValue;
}

function mockElement(tagName) {
  return {
    tagName: String(tagName || "").toUpperCase(),
    style: {},
    nonce: "",
    src: "",
    textContent: "",
    onload: null,
    onerror: null,
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    appendChild() {},
    remove() {}
  };
}

function createLoaderEnvironment({ manifestValue, bundles, rawFailures = 0, apiFailure = false, manifestText = null, scriptError = false, scriptErrorPath = null }) {
  const requests = [];
  const executionOrder = [];
  const logs = [];
  let remainingRawFailures = rawFailures;
  const cryptoSubtle = crypto.webcrypto && crypto.webcrypto.subtle;

  function resolveBundlePath(url) {
    const cleanUrl = String(url).split("?")[0];
    if (cleanUrl.endsWith("/dist/manifest.json")) return "dist/manifest.json";
    for (const bundlePath of allowedPaths) {
      if (cleanUrl.endsWith("/" + bundlePath)) return bundlePath;
    }
    return null;
  }

  function respond(body) {
    return {
      ok: true,
      status: 200,
      text: async () => body,
      json: async () => JSON.parse(body)
    };
  }

  async function fakeFetch(url) {
    const target = String(url);
    requests.push(target);
    if (target.startsWith("https://api.github.com/")) {
      if (apiFailure) return { ok: false, status: 403, text: async () => "rate limited", json: async () => ({}) };
      return respond(JSON.stringify({ object: { sha: REF } }));
    }
    if (remainingRawFailures > 0) {
      remainingRawFailures -= 1;
      throw new Error("simulated temporary network failure");
    }
    const bundlePath = resolveBundlePath(target);
    if (!bundlePath) return { ok: false, status: 404, text: async () => "Not found", json: async () => ({}) };
    if (bundlePath === "dist/manifest.json") return respond(manifestText !== null ? manifestText : JSON.stringify(manifestValue));
    if (Object.prototype.hasOwnProperty.call(bundles, bundlePath)) return respond(bundles[bundlePath]);
    return { ok: false, status: 404, text: async () => "Not found", json: async () => ({}) };
  }

  const document = {
    body: mockElement("body"),
    head: {
      appendChild(script) {
        if (script.src) {
          const bundlePath = resolveBundlePath(script.src);
          if (scriptError || (scriptErrorPath && bundlePath === scriptErrorPath)) {
            queueMicrotask(() => {
              if (typeof script.onerror === "function") script.onerror({ type: "error" });
            });
            return;
          }
          if (bundlePath) executionOrder.push(bundlePath);
          queueMicrotask(() => {
            if (typeof script.onload === "function") script.onload();
          });
        }
      }
    },
    documentElement: mockElement("html"),
    hidden: false,
    querySelector() { return null; },
    getElementById() { return null; },
    createElement: mockElement,
    addEventListener() {},
    removeEventListener() {}
  };
  document.body.appendChild = () => {};

  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }

  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.console = {
    info: (...args) => logs.push(args),
    warn: (...args) => logs.push(args),
    error: (...args) => logs.push(args)
  };
  sandbox.location = { href: "https://www.bondageprojects.elementfx.com/example/" };
  sandbox.document = document;
  sandbox.fetch = fakeFetch;
  sandbox.setTimeout = (fn, ms = 0, ...rest) => {
    // Keep sandbox timers referenced: an awaited unref'd timer lets the Node
    // 22 test event loop drain while a loader promise is still pending.
    return setTimeout(fn, Math.min(ms, 5), ...rest);
  };
  sandbox.clearTimeout = clearTimeout;
  sandbox.TextEncoder = TextEncoder;
  sandbox.crypto = crypto.webcrypto;
  sandbox.MutationObserver = FakeMutationObserver;
  sandbox.performance = performance;
  sandbox.addEventListener = () => {};
  sandbox.removeEventListener = () => {};

  // Fake post-bootstrap globals so a successful load can run all four bundles
  // and finish the loader start() sequence. The game account is absent, so the
  // runtime monitor only waits; it is stopped after each test.
  sandbox.bcModSdk = {
    registerMod() { return { hookFunction() {} }; },
    getModsInfo() { return [{ name: "PuppetClient" }]; }
  };
  sandbox.PuppetClientModSDK = {
    api: { hookFunction() {} },
    identity: { fullName: "Puppet Client", version: "1.31.0" }
  };
  sandbox.PuppetClientTethering = {};
  sandbox.PuppetClientLogs = {};
  sandbox.PuppetClientPuppeteer = { setIdentity() {} };
  sandbox.PuppetClientPuppetCore = {};
  sandbox.PuppetClientPuppetFeatures = {};
  sandbox.PuppetClientTransport = {};
  sandbox.PuppetClientSession = {};
  sandbox.PuppetClientLayers = {};

  const context = vm.createContext(sandbox);
  vm.runInContext(source, context, { filename: "Puppet-Client.user.js" });
  return { sandbox, context, requests, executionOrder, logs, cryptoSubtle };
}

async function waitForLoader(sandbox, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const state = sandbox.__PUPPET_CLIENT_REMOTE_LOADER__;
    if (state && (state.status === "ready" || state.status === "failed")) return state;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for loader: " + JSON.stringify(sandbox.__PUPPET_CLIENT_REMOTE_LOADER__));
}

function stopRuntime(sandbox) {
  try { sandbox.__PUPPET_CLIENT_RUNTIME__?.stop?.(); } catch {}
}

test("loader downloads, verifies with a real UTF-8 encoder and executes bundles in order", async () => {
  const bundles = makeBundles("v1");
  const manifestValue = makeManifest("0.10.1", bundles);
  const env = createLoaderEnvironment({ manifestValue, bundles });
  try {
    const state = await waitForLoader(env.sandbox);
    assert.equal(state.status, "ready", "loader must reach ready: " + state.error);
    assert.equal(state.error, undefined);
    assert.equal(state.executed, 3);
    assert.equal(state.commit, REF);
    assert.deepEqual(env.executionOrder, requiredPaths);
    assert.equal(env.requests.some(url => url.includes(optionalPaths[0])), false, "optional UI bundle must not download during startup");
    assert.equal(env.requests.some(url => url.includes("puppetFresh=")), true, "downloads must be cache-busted");
    assert.equal(env.logs.some(args => args.join(" ").includes("encoder.encode")), false);
  } finally {
    stopRuntime(env.sandbox);
  }
});

test("loader verifies accented and Unicode bundle bytes as UTF-8, not string length", async () => {
  const bundles = makeBundles("unicode");
  assert.equal(Buffer.byteLength(bundles[allowedPaths[2]], "utf8") > bundles[allowedPaths[2]].length, true);
  const manifestValue = makeManifest("0.10.1", bundles);
  const env = createLoaderEnvironment({ manifestValue, bundles });
  try {
    const state = await waitForLoader(env.sandbox);
    assert.equal(state.status, "ready", "Unicode bundles must pass UTF-8 size and SHA-256 checks: " + state.error);
    assert.equal(state.executed, 3);
  } finally {
    stopRuntime(env.sandbox);
  }
});

test("loader rejects a manifest size that used character count instead of UTF-8 bytes", async () => {
  const bundles = makeBundles("bad-size");
  const manifestValue = makeManifest("0.10.1", bundles, value => {
    value.bundles[2].bytes = bundles[allowedPaths[2]].length; // wrong: JS chars, not UTF-8 bytes
  });
  const env = createLoaderEnvironment({ manifestValue, bundles });
  try {
    const state = await waitForLoader(env.sandbox);
    assert.equal(state.status, "failed");
    assert.match(state.error, /does not match manifest size/);
    assert.equal(state.executed, 0);
    assert.deepEqual(env.executionOrder, []);
  } finally {
    stopRuntime(env.sandbox);
  }
});

test("loader rejects a bundle whose content fails SHA-256 verification", async () => {
  const bundles = makeBundles("hash");
  const manifestValue = makeManifest("0.10.1", bundles, value => {
    value.bundles[1].sha256 = "0".repeat(64);
  });
  const env = createLoaderEnvironment({ manifestValue, bundles });
  try {
    const state = await waitForLoader(env.sandbox);
    assert.equal(state.status, "failed");
    assert.match(state.error, /SHA-256 integrity verification/);
    assert.equal(state.executed, 0);
    assert.deepEqual(env.executionOrder, []);
  } finally {
    stopRuntime(env.sandbox);
  }
});

test("loader rejects an incomplete bundle download without executing anything", async () => {
  const bundles = makeBundles("missing");
  const manifestValue = makeManifest("0.10.1", bundles);
  const served = { ...bundles };
  delete served[requiredPaths[2]];
  const env = createLoaderEnvironment({ manifestValue, bundles: served });
  try {
    const state = await waitForLoader(env.sandbox, 8000);
    assert.equal(state.status, "failed");
    assert.match(state.error, /HTTP 404/);
    assert.equal(state.executed, 0);
    assert.deepEqual(env.executionOrder, []);
    const missingRequests = env.requests.filter(url => url.includes(requiredPaths[2]));
    assert.ok(missingRequests.length >= 3, "missing required bundle must be retried");
  } finally {
    stopRuntime(env.sandbox);
  }
});

test("loader retries a temporary network failure and still starts", async () => {
  const bundles = makeBundles("retry");
  const manifestValue = makeManifest("0.10.1", bundles);
  const env = createLoaderEnvironment({ manifestValue, bundles, rawFailures: 1 });
  try {
    const state = await waitForLoader(env.sandbox);
    assert.equal(state.status, "ready", "temporary failure should recover: " + state.error);
    assert.equal(state.executed, 3);
  } finally {
    stopRuntime(env.sandbox);
  }
});

test("loader falls back to cache-busted main URLs when GitHub ref lookup fails", async () => {
  const bundles = makeBundles("no-api");
  const manifestValue = makeManifest("0.10.1", bundles);
  const env = createLoaderEnvironment({ manifestValue, bundles, apiFailure: true });
  try {
    const state = await waitForLoader(env.sandbox, 8000);
    assert.equal(state.status, "ready", "fallback build must start: " + state.error);
    assert.equal(state.commit, "main");
    assert.equal(state.executed, 3);
  } finally {
    stopRuntime(env.sandbox);
  }
});

test("an unchanged installed loader starts a newer published build without reinstall", async () => {
  const firstBundles = makeBundles("release-one");
  const firstEnv = createLoaderEnvironment({
    manifestValue: makeManifest("0.10.1", firstBundles),
    bundles: firstBundles
  });
  let firstState;
  try {
    firstState = await waitForLoader(firstEnv.sandbox);
    assert.equal(firstState.status, "ready", firstState.error);
    assert.equal(firstState.version, "0.10.1");
  } finally {
    stopRuntime(firstEnv.sandbox);
  }

  firstManifestBuildId(firstBundles);
  // Simulate a new repository release: same installed loader source, no
  // reinstall, different bundles, size hashes and application version.
  const secondBundles = makeBundles("release-two");
  secondBundles[allowedPaths[1]] += "// newer application build\n";
  const secondManifest = makeManifest("0.10.2", secondBundles);
  assert.notEqual(secondManifest.buildId, firstManifestBuildId(firstBundles));
  const secondEnv = createLoaderEnvironment({ manifestValue: secondManifest, bundles: secondBundles });
  try {
    const secondState = await waitForLoader(secondEnv.sandbox);
    assert.equal(secondState.status, "ready", "existing loader must start the newer build: " + secondState.error);
    assert.equal(secondState.version, "0.10.2");
    assert.equal(secondState.buildId, secondManifest.buildId);
    assert.equal(secondState.executed, 3);
  } finally {
    stopRuntime(secondEnv.sandbox);
  }
});

function firstManifestBuildId(bundles) {
  return makeManifest("0.10.1", bundles).buildId;
}

test("a duplicate loader invocation on the same page does not start twice", async () => {
  const bundles = makeBundles("duplicate");
  const manifestValue = makeManifest("0.10.1", bundles);
  const env = createLoaderEnvironment({ manifestValue, bundles });
  try {
    const state = await waitForLoader(env.sandbox);
    assert.equal(state.status, "ready");
    const requestCount = env.requests.length;
    const executed = state.executed;
    vm.runInContext(source, env.context, { filename: "Puppet-Client.user.js" });
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(env.requests.length, requestCount);
    assert.equal(state.executed, executed);
  } finally {
    stopRuntime(env.sandbox);
  }
});

test("invalid JSON and HTML manifests fail closed before any bundle executes", async () => {
  for (const manifestText of ["{not valid json", "<!doctype html><html><body>not a manifest</body></html>"]) {
    const bundles = makeBundles("bad-manifest");
    const env = createLoaderEnvironment({ manifestValue: null, bundles, manifestText });
    try {
      const state = await waitForLoader(env.sandbox);
      assert.equal(state.status, "failed");
      assert.equal(state.failureCategory, "manifest");
      assert.equal(state.executed, 0);
      assert.deepEqual(env.executionOrder, []);
      assert.equal(env.requests.some(url => url.includes("dist/Puppet-Client.runtime-1.js")), false);
    } finally {
      stopRuntime(env.sandbox);
    }
  }
});

test("unsupported manifest format, loader, runtime contract and protocol are rejected with clear categories", async () => {
  const cases = [
    { mutate: value => { value.manifestVersion = 2; }, category: "manifest", pattern: /manifest version/i },
    { mutate: value => { value.minLoaderVersion = "9.9.9"; }, category: "incompatible-loader", pattern: /minimum compatible loader/i },
    { mutate: value => { value.runtimeContract = 99; }, category: "incompatible-runtime", pattern: /runtime contract/i },
    { mutate: value => { value.protocolVersion = "PUPPET/2"; }, category: "protocol", pattern: /requires protocol/i },
    { mutate: value => { value.unexpected = true; }, category: "manifest", pattern: /unexpected field/i }
  ];
  for (const item of cases) {
    const bundles = makeBundles("incompatible");
    const manifestValue = makeManifest("0.17.0", bundles, item.mutate);
    const env = createLoaderEnvironment({ manifestValue, bundles });
    try {
      const state = await waitForLoader(env.sandbox);
      assert.equal(state.status, "failed");
      assert.equal(state.failureCategory, item.category, JSON.stringify(state));
      assert.match(state.error, item.pattern);
      assert.equal(state.executed, 0);
      assert.deepEqual(env.executionOrder, []);
    } finally {
      stopRuntime(env.sandbox);
    }
  }
});

test("extra, duplicated and wrongly ordered bundle definitions never execute", async () => {
  const mutations = [
    value => { value.bundles.push({ ...value.bundles[0], order: 5, path: "dist/Puppet-Client.bootstrap.js" }); },
    value => { value.bundles[1].path = value.bundles[0].path; },
    value => { value.bundles[2].order = 1; },
    value => { value.bundles[0].unexpected = true; }
  ];
  for (const mutate of mutations) {
    const bundles = makeBundles("bad-bundles");
    const manifestValue = makeManifest("0.17.0", bundles, mutate);
    const env = createLoaderEnvironment({ manifestValue, bundles });
    try {
      const state = await waitForLoader(env.sandbox);
      assert.equal(state.status, "failed");
      assert.equal(state.failureCategory, "manifest");
      assert.equal(state.executed, 0);
      assert.deepEqual(env.executionOrder, []);
    } finally {
      stopRuntime(env.sandbox);
    }
  }
});

test("HTML returned instead of a JavaScript bundle is rejected before execution", async () => {
  const bundles = makeBundles("html-bundle");
  bundles[allowedPaths[2]] = "<!doctype html><html><body>proxy error" + PAD + "</body></html>";
  const manifestValue = makeManifest("0.17.0", bundles);
  const env = createLoaderEnvironment({ manifestValue, bundles });
  try {
    const state = await waitForLoader(env.sandbox);
    assert.equal(state.status, "failed");
    assert.equal(state.failureCategory, "integrity");
    assert.match(state.error, /returned HTML instead of JavaScript/);
    assert.equal(state.executed, 0);
    assert.deepEqual(env.executionOrder, []);
  } finally {
    stopRuntime(env.sandbox);
  }
});

test("retry exhaustion fails as a network error without executing partial downloads", async () => {
  const bundles = makeBundles("retry-exhausted");
  const manifestValue = makeManifest("0.17.0", bundles);
  const env = createLoaderEnvironment({ manifestValue, bundles, rawFailures: 1000 });
  try {
    const state = await waitForLoader(env.sandbox, 6000);
    assert.equal(state.status, "failed");
    assert.equal(state.failureCategory, "network");
    assert.match(state.error, /simulated temporary network failure/);
    assert.equal(state.executed, 0);
    assert.deepEqual(env.executionOrder, []);
    assert.ok(env.requests.filter(url => url.includes("manifest.json")).length >= 3, "manifest retry is bounded but attempted");
  } finally {
    stopRuntime(env.sandbox);
  }
});

test("script execution or CSP failure stops startup and does not claim ready", async () => {
  const bundles = makeBundles("exec-failure");
  const manifestValue = makeManifest("0.17.0", bundles);
  const env = createLoaderEnvironment({ manifestValue, bundles, scriptError: true });
  try {
    const state = await waitForLoader(env.sandbox, 6000);
    assert.equal(state.status, "failed");
    assert.equal(state.failureCategory, "execution");
    assert.match(state.error, /could not execute from its external URL/);
    assert.equal(state.failedVersion, "0.17.0");
    assert.equal(state.activeVersion, null);
    assert.equal(state.executed, 0);
    assert.deepEqual(env.executionOrder, []);
  } finally {
    stopRuntime(env.sandbox);
  }
});

test("optional UI bundle is deferred, shared across concurrent requests, verified and executed once", async () => {
  const bundles = makeBundles("deferred");
  const manifestValue = makeManifest("0.19.0", bundles);
  const env = createLoaderEnvironment({ manifestValue, bundles });
  try {
    const state = await waitForLoader(env.sandbox);
    assert.equal(state.status, "ready", state.error);
    assert.equal(state.executed, 3);
    assert.deepEqual(env.executionOrder, requiredPaths);
    assert.equal(env.requests.some(url => url.includes(optionalPaths[0])), false);
    const first = env.sandbox.PuppetClientRuntime.loadOptionalBundles();
    const second = env.sandbox.PuppetClientRuntime.loadOptionalBundles();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.loaded, true);
    assert.equal(b.loaded, true);
    assert.equal(state.executed, 4);
    assert.deepEqual(env.executionOrder, allowedPaths);
    const optionalRequests = env.requests.filter(url => url.includes(optionalPaths[0]));
    assert.equal(optionalRequests.length, 1, "concurrent requests share one download");
    const before = env.requests.length;
    const third = await env.sandbox.PuppetClientRuntime.loadOptionalBundles();
    assert.equal(third.loaded, true);
    assert.equal(env.requests.length, before, "already loaded bundle is not requested again");
    assert.equal(state.executed, 4);
  } finally {
    stopRuntime(env.sandbox);
  }
});

test("optional UI bundle integrity failure leaves core ready and fails closed", async () => {
  const bundles = makeBundles("optional-hash");
  const manifestValue = makeManifest("0.19.0", bundles);
  manifestValue.bundles[3].sha256 = "0".repeat(64);
  const env = createLoaderEnvironment({ manifestValue, bundles });
  try {
    const state = await waitForLoader(env.sandbox);
    assert.equal(state.status, "ready", state.error);
    assert.equal(state.executed, 3);
    await assert.rejects(env.sandbox.PuppetClientRuntime.loadOptionalBundles, /SHA-256 integrity verification/);
    assert.equal(state.optionalStatus, "failed");
    assert.match(state.optionalError, /SHA-256/);
    assert.equal(state.executed, 3);
    const requestsAfterFailure = env.requests.length;
    await assert.rejects(env.sandbox.PuppetClientRuntime.loadOptionalBundles, /Reload the page to retry safely/);
    assert.equal(env.requests.length, requestsAfterFailure, "failed integrity check is not retried into duplicate requests");
    assert.deepEqual(env.executionOrder, requiredPaths);
  } finally {
    stopRuntime(env.sandbox);
  }
});

test("missing optional UI bundle does not block startup and can be retried", async () => {
  const bundles = makeBundles("optional-missing");
  const manifestValue = makeManifest("0.19.0", bundles);
  const served = { ...bundles };
  delete served[optionalPaths[0]];
  const env = createLoaderEnvironment({ manifestValue, bundles: served });
  try {
    const state = await waitForLoader(env.sandbox, 8000);
    assert.equal(state.status, "ready", state.error);
    assert.equal(state.executed, 3);
    await assert.rejects(env.sandbox.PuppetClientRuntime.loadOptionalBundles, /HTTP 404/);
    assert.equal(state.executed, 3);
    served[optionalPaths[0]] = bundles[optionalPaths[0]];
    const retried = await env.sandbox.PuppetClientRuntime.loadOptionalBundles();
    assert.equal(retried.loaded, true);
    assert.equal(state.executed, 4);
    assert.deepEqual(env.executionOrder, allowedPaths);
  } finally {
    stopRuntime(env.sandbox);
  }
});

test("optional UI execution failure does not claim loaded or execute twice", async () => {
  const bundles = makeBundles("optional-exec");
  const manifestValue = makeManifest("0.19.0", bundles);
  const env = createLoaderEnvironment({ manifestValue, bundles, scriptErrorPath: optionalPaths[0] });
  try {
    const state = await waitForLoader(env.sandbox);
    assert.equal(state.status, "ready", state.error);
    assert.equal(state.executed, 3);
    await assert.rejects(env.sandbox.PuppetClientRuntime.loadOptionalBundles, /could not execute/);
    assert.equal(state.optionalStatus, "failed");
    assert.equal(state.executed, 3);
    const requestsAfterFailure = env.requests.length;
    await assert.rejects(env.sandbox.PuppetClientRuntime.loadOptionalBundles, /Reload the page to retry safely/);
    assert.equal(env.requests.length, requestsAfterFailure, "failed execution is not retried into duplicate modules");
    assert.equal(state.executed, 3);
  } finally {
    stopRuntime(env.sandbox);
  }
});
