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

test("the committed build manifest matches the committed bundles and package version", () => {
  assert.equal(manifest.manifestVersion, 1);
  assert.equal(manifest.channel, "main");
  assert.equal(manifest.version, packageJson.version);
  assert.equal(manifest.minLoaderVersion, "0.10.0");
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
