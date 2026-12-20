"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const config = require("../scripts/build-config.js");
const loaderSource = fs.readFileSync(path.join(root, "Puppet-Client.user.js"), "utf8");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "dist/manifest.json"), "utf8"));
const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

test("loader allow-list and build configuration cannot drift", () => {
  const start = loaderSource.indexOf("const ALLOWED_BUNDLES=");
  const arrayStart = loaderSource.indexOf("[", start);
  const arrayEnd = loaderSource.indexOf("];", arrayStart);
  const loaderAllowed = JSON.parse(loaderSource.slice(arrayStart, arrayEnd + 1));
  assert.deepEqual(loaderAllowed, [...config.ALLOWED_BUNDLES]);
  const optionalStart = loaderSource.indexOf("const OPTIONAL_BUNDLES=");
  assert.notEqual(optionalStart, -1, "loader optional bundle list must exist");
  const optionalArrayStart = loaderSource.indexOf("[", optionalStart);
  const optionalArrayEnd = loaderSource.indexOf("];", optionalArrayStart);
  const loaderOptional = JSON.parse(loaderSource.slice(optionalArrayStart, optionalArrayEnd + 1));
  assert.deepEqual(loaderOptional, [...config.OPTIONAL_BUNDLES]);
  assert.deepEqual(Object.keys(config.BUNDLES), [...config.ALLOWED_BUNDLES]);
  assert.match(loaderSource, new RegExp("const RUNTIME_CONTRACT_VERSION=" + config.RUNTIME_CONTRACT_VERSION + ";"));
  assert.match(loaderSource, new RegExp("const PROTOCOL_VERSION=\\\"" + config.PROTOCOL_VERSION.replace("/", "\\/") + "\\\";"));
});

test("build configuration rejects missing, duplicate, extra and unsafe definitions", () => {
  assert.doesNotThrow(() => config.validateBuildConfig());

  const missing = {
    allowedBundles: [...config.ALLOWED_BUNDLES, "dist/Puppet-Client.extra.js"],
    bundles: clone(config.BUNDLES)
  };
  assert.throws(() => config.validateBuildConfig(missing), /Denied bundle is missing/);

  const duplicate = clone(config.BUNDLES);
  duplicate["dist/Puppet-Client.runtime-1.js"].push("Core/Layers.js");
  assert.throws(() => config.validateBuildConfig({ allowedBundles: config.ALLOWED_BUNDLES, bundles: duplicate }), /Duplicate source module/);

  const extra = clone(config.BUNDLES);
  extra["dist/Puppet-Client.extra.js"] = ["Core/Layers.js"];
  assert.throws(() => config.validateBuildConfig({ allowedBundles: config.ALLOWED_BUNDLES, bundles: extra }), /not in the loader allow-list/);

  const empty = clone(config.BUNDLES);
  empty["dist/Puppet-Client.bootstrap.js"] = [];
  assert.throws(() => config.validateBuildConfig({ allowedBundles: config.ALLOWED_BUNDLES, bundles: empty }), /no source modules/);

  const unsafe = clone(config.BUNDLES);
  unsafe["dist/Puppet-Client.bootstrap.js"].push("../outside.js");
  assert.throws(() => config.validateBuildConfig({ allowedBundles: config.ALLOWED_BUNDLES, bundles: unsafe }), /Unsafe source module path/);
});

test("manifest validation rejects version, order, size, hash and metadata mismatches", () => {
  assert.doesNotThrow(() => config.validateManifest(manifest, packageJson.version));

  const badVersion = clone(manifest);
  badVersion.version = "0.0.0";
  assert.throws(() => config.validateManifest(badVersion, packageJson.version), /does not match package.json/);

  const badOrder = clone(manifest);
  badOrder.bundles[1].order = 99;
  assert.throws(() => config.validateManifest(badOrder, packageJson.version), /order field mismatch/);

  const badSize = clone(manifest);
  badSize.bundles[0].bytes = 0;
  assert.throws(() => config.validateManifest(badSize, packageJson.version), /byte size invalid/);

  const badHash = clone(manifest);
  badHash.bundles[2].sha256 = "abc";
  assert.throws(() => config.validateManifest(badHash, packageJson.version), /hash invalid/);

  const badContract = clone(manifest);
  badContract.runtimeContract = 99;
  assert.throws(() => config.validateManifest(badContract, packageJson.version), /runtime contract/);

  const badProtocol = clone(manifest);
  badProtocol.protocolVersion = "PUPPET/2";
  assert.throws(() => config.validateManifest(badProtocol, packageJson.version), /protocol version/);
});

test("committed bundles and manifest agree deterministically with build configuration", () => {
  config.validateManifest(manifest, packageJson.version);
  const actual = manifest.bundles.map(entry => {
    const bytes = fs.readFileSync(path.join(root, entry.path));
    return { path: entry.path, bytes: bytes.length, sha256: sha256(bytes) };
  });
  assert.deepEqual(actual, manifest.bundles.map(({ path: bundlePath, bytes, sha256: hash }) => ({ path: bundlePath, bytes, sha256: hash })));
  const buildId = sha256(Buffer.from(manifest.bundles.map(item => `${item.path}:${item.sha256}`).join("\n"), "utf8")).slice(0, 16);
  assert.equal(manifest.buildId, buildId);
  const distFiles = fs.readdirSync(path.join(root, "dist")).sort();
  assert.deepEqual(distFiles, ["Puppet-Client.bootstrap.js", "Puppet-Client.runtime-1.js", "Puppet-Client.runtime-2.js", "Puppet-Client.runtime-3.js", "manifest.json"]);
  for (const modules of Object.values(config.BUNDLES)) {
    for (const modulePath of modules) {
      assert.equal(fs.existsSync(path.join(root, modulePath)), true, "missing configured source module: " + modulePath);
    }
  }
});
