"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const loaderPath = path.join(root, "Puppet-Client.user.js");
const source = fs.readFileSync(loaderPath, "utf8");

test("the single main userscript parses and advertises the expected install/update URLs", () => {
  assert.doesNotThrow(() => new vm.Script(source, { filename: "Puppet-Client.user.js" }));
  assert.match(source, /^\/\/ ==UserScript==/);
  assert.equal(source.includes("// @name         Puppet Client"), true);
  assert.equal(source.includes("// @version      0.2.0"), true);
  assert.match(source, /^\/\/ @downloadURL\s+https:\/\/raw\.githubusercontent\.com\/AliciaxxBC\/Puppet-Client\/main\/Puppet-Client\.user\.js$/m);
  assert.match(source, /^\/\/ @updateURL\s+https:\/\/raw\.githubusercontent\.com\/AliciaxxBC\/Puppet-Client\/main\/Puppet-Client\.user\.js$/m);
  assert.doesNotMatch(source, /^\/\/ @require/m);
  assert.equal((source.match(/const CHANNEL\s*=/g) || []).length, 1);
  assert.match(source, /const CHANNEL\s*=\s*"main";/);
});

test("the loader fetches every existing source module from one main commit", () => {
  const sourcesStart = source.indexOf("const SOURCES=");
  assert.notEqual(sourcesStart, -1, "loader source manifest must exist");
  const arrayStart = source.indexOf("[", sourcesStart);
  const arrayEnd = source.indexOf("];", arrayStart);
  assert.ok(arrayStart >= 0 && arrayEnd > arrayStart, "loader source manifest must be a complete array");
  const entries = JSON.parse(source.slice(arrayStart, arrayEnd + 1));
  assert.equal(entries.length, 25);
  assert.deepEqual(entries.slice(0, 2).map(entry => entry.path), [
    "Core/Vendor-Mod-SDK.js",
    "Core/Mod-SDK.js"
  ]);
  assert.equal(source.includes("@require"), false);
  assert.equal(source.includes("getModsInfo"), true);
  const vendor = fs.readFileSync(path.join(root, "Core/Vendor-Mod-SDK.js"), "utf8");
  assert.equal(vendor.includes("window.bcModSdk = bcModSdk"), true);
  assert.equal(vendor.includes("Bondage Club Mod Development Kit v1.2.0"), true);
  assert.equal(new Set(entries.map(entry => entry.path)).size, entries.length);
  for (const entry of entries) {
    assert.equal(typeof entry.path, "string");
    assert.ok(fs.existsSync(path.join(root, entry.path)), "missing loader source: " + entry.path);
  }
  assert.equal((source.match(/https:\/\/raw\.githubusercontent\.com\//g) || []).length >= 1, true);
});

test("the installable userscript is the only userscript loader in the repository root", () => {
  const files = fs.readdirSync(root).filter(name => name.endsWith(".user.js"));
  assert.deepEqual(files, ["Puppet-Client.user.js"]);
});
