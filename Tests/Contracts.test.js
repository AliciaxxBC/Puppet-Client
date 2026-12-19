"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const source = fs.readFileSync(path.join(root, "Core/Contracts.js"), "utf8");

function load(target = {}) {
  const window = { console, ...target };
  window.window = window;
  const context = vm.createContext({ window, console });
  vm.runInContext(source, context, { filename: "Core/Contracts.js" });
  return window.PuppetClientContracts;
}

test("contract validation identifies a missing module and names missing methods", () => {
  const contracts = load({});
  const missing = contracts.validateModule("PuppetClientStorage");
  assert.equal(missing.ok, false);
  assert.deepEqual(Array.from(missing.missing), ["PuppetClientStorage"]);
  assert.match(missing.errors[0], /not loaded/);

  const partial = load({ PuppetClientStorage: { key: "PuppetClient", version: 3, create() {} } });
  const result = partial.validateModule("PuppetClientStorage");
  assert.equal(result.ok, true, "top-level contract is satisfied");

  const broken = load({ PuppetClientTransport: { protocol: "PUPPET/1", version: 1, create() {} } });
  const transport = broken.validateModule("PuppetClientTransport");
  assert.equal(transport.ok, false);
  assert.ok(transport.missing.includes("createSession()"));
  assert.ok(transport.missing.includes("status()"));
  assert.throws(() => broken.assertModule("PuppetClientTransport"), error => {
    assert.equal(error.code, "CONTRACT_MISMATCH");
    assert.equal(error.module, "PuppetClientTransport");
    return true;
  });
});

test("storage instance contract detects a removed or renamed method", () => {
  const contracts = load({});
  const required = contracts.getContract("PuppetClientStorage").instanceRequiredMethods;
  assert.ok(required.includes("saveRelationshipRecord"));
  assert.ok(required.includes("getControlLibrary"));
  const fake = {};
  for (const method of required) fake[method] = () => true;
  delete fake.getActivityLog;
  const result = contracts.validateInstance("PuppetClientStorage", fake);
  assert.equal(result.ok, false);
  assert.deepEqual(Array.from(result.missing), ["getActivityLog"]);
});

test("validateAll separates required failures from optional missing modules", () => {
  const contracts = load({});
  const report = contracts.validateAll({}, { loadedOnly: false });
  assert.equal(report.ok, false);
  assert.ok(report.failed.includes("PuppetClientStorage"));
  assert.ok(report.failed.includes("PuppetClientTransport"));
  assert.ok(report.optionalMissing.includes("PuppetClientPuppet"));
  assert.equal(report.modules.length, contracts.CONTRACTS.length);
});

test("documented contracts cover every runtime module loaded by the build", () => {
  const config = require("../scripts/build-config.js");
  const contracts = load({});
  const requiredGlobals = [
    "PuppetClientCompat", "PuppetClientStorage", "PuppetClientTransport",
    "PuppetBondEngine", "PuppetClientSession", "PuppetClientPuppeteerCore",
    "PuppetClientPuppetCore", "PuppetClientControls", "PuppetClientPuppeteerFeatures",
    "PuppetClientPuppetFeatures", "PuppetClientActivityLog"
  ];
  for (const name of requiredGlobals) {
    assert.ok(contracts.CONTRACTS.includes(name), "missing contract for " + name);
  }
  const sources = Object.values(config.BUNDLES).flat().map(file => fs.readFileSync(path.join(root, file), "utf8"));
  for (const name of ["PuppetClientStorage", "PuppetClientTransport", "PuppetClientSession", "PuppetClientControls", "PuppetClientPuppetFeatures", "PuppetClientPuppeteerFeatures"]) {
    assert.ok(sources.some(text => text.includes("ROOT." + name) || text.includes(name)), "contract target not present in runtime sources: " + name);
  }
});
