"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const loaderPath = path.join(root, "Puppet-Client.user.js");
const source = fs.readFileSync(loaderPath, "utf8");
const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

test("the single main userscript parses and advertises the expected install/update URLs", () => {
  assert.doesNotThrow(() => new vm.Script(source, { filename: "Puppet-Client.user.js" }));
  assert.match(source, /^\/\/ ==UserScript==/);
  assert.equal(source.includes("// @name         Puppet Client"), true);
  assert.equal(source.includes("// @version      " + packageJson.version), true);
  assert.match(source, /^\/\/ @downloadURL\s+https:\/\/raw\.githubusercontent\.com\/AliciaxxBC\/Puppet-Client\/main\/Puppet-Client\.user\.js$/m);
  assert.match(source, /^\/\/ @updateURL\s+https:\/\/raw\.githubusercontent\.com\/AliciaxxBC\/Puppet-Client\/main\/Puppet-Client\.user\.js$/m);
  assert.doesNotMatch(source, /^\/\/ @require/m);
  assert.equal((source.match(/const CHANNEL\s*=/g) || []).length, 1);
  assert.match(source, /const CHANNEL\s*=\s*"main";/);
});

test("the loader fetches the four delivery bundles from one main commit", () => {
  const sourcesStart = source.indexOf("const SOURCES=");
  assert.notEqual(sourcesStart, -1, "loader source manifest must exist");
  const arrayStart = source.indexOf("[", sourcesStart);
  const arrayEnd = source.indexOf("];", arrayStart);
  assert.ok(arrayStart >= 0 && arrayEnd > arrayStart, "loader source manifest must be a complete array");
  const entries = JSON.parse(source.slice(arrayStart, arrayEnd + 1));
  assert.deepEqual(entries.map(entry => entry.path), [
    "dist/Puppet-Client.bootstrap.js",
    "dist/Puppet-Client.runtime-1.js",
    "dist/Puppet-Client.runtime-2.js",
    "dist/Puppet-Client.runtime-3.js"
  ]);
  assert.equal(source.includes("@require"), false);
  assert.equal(source.includes("getModsInfo"), true);
  assert.equal(source.includes("new Set(entries.map"), false);
  assert.equal(new Set(entries.map(entry => entry.path)).size, entries.length);
  for (const entry of entries) {
    assert.equal(typeof entry.path, "string");
    assert.ok(fs.existsSync(path.join(root, entry.path)), "missing loader source: " + entry.path);
    assert.doesNotThrow(() => new vm.Script(fs.readFileSync(path.join(root, entry.path), "utf8")));
  }
  assert.equal((source.match(/https:\/\/raw\.githubusercontent\.com\//g) || []).length >= 1, true);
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
  // Profile menu hooks are gone from Core/UI. Features/Executors/Sedate.js keeps
  // its unrelated game item-menu restriction hooks for the Sedate control.
  for (const file of [...walk(path.join(root, "Core")), ...walk(path.join(root, "UI"))]) {
    const text = fs.readFileSync(file, "utf8");
    const name = path.relative(root, file).replace(/\\/g, "/");
    assert.equal(text.includes("DialogMenuButton"), false, "profile menu hook remnant in " + name);
    assert.equal(text.includes("CharacterGetCurrent"), false, "profile menu hook remnant in " + name);
  }

  const panel = fs.readFileSync(path.join(root, "UI/Tethering-Panel.js"), "utf8");
  assert.equal(panel.includes('id: "tethering"'), true);
  assert.equal(panel.includes('title: "Tethering"'), true);
  assert.equal(panel.includes("registerFeature"), true);
  assert.equal(source.includes("PuppetClientTethering"), true);
  assert.equal(source.includes("PuppetProfileMenu"), false);
  const runtime2 = fs.readFileSync(path.join(root, "dist/Puppet-Client.runtime-2.js"), "utf8");
  assert.equal(runtime2.includes("UI/Tethering-Panel.js"), true, "runtime-2 bundle must include the Tethering tab");
});
