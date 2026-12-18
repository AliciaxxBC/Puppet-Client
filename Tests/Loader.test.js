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
