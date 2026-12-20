"use strict";

const path = require("node:path");

const MANIFEST_VERSION = 1;
const CHANNEL = "main";
const MIN_LOADER_VERSION = "0.10.1";
const RUNTIME_CONTRACT_VERSION = 1;
const PROTOCOL_VERSION = "PUPPET/1";

const ALLOWED_BUNDLES = Object.freeze([
  "dist/Puppet-Client.bootstrap.js",
  "dist/Puppet-Client.runtime-1.js",
  "dist/Puppet-Client.runtime-2.js",
  "dist/Puppet-Client.runtime-3.js"
]);

// Optional bundles are still listed and hash-verified in the manifest. New
// loaders defer them until the UI needs them; older loaders safely load all.
const OPTIONAL_BUNDLES = Object.freeze(["dist/Puppet-Client.runtime-3.js"]);

const BUNDLES = Object.freeze({
  "dist/Puppet-Client.bootstrap.js": Object.freeze([
    "Core/Vendor-Mod-SDK.js",
    "Core/Mod-SDK.js"
  ]),
  "dist/Puppet-Client.runtime-1.js": Object.freeze([
    "Core/Layers.js",
    "Core/Compatibility.js",
    "Core/Contracts.js",
    "Core/Health.js",
    "Core/Activity-Log.js",
    "Core/Control-State.js",
    "Core/Storage.js",
    "Core/Logo.js",
    "Core/Puppeteer-Core.js",
    "Core/Puppet-Core.js",
    "Core/Transport.js",
    "Core/Bond-Engine.js"
  ]),
  "dist/Puppet-Client.runtime-2.js": Object.freeze([
    "Core/Session.js",
    "UI/Tethering-Panel.js",
    "Core/Puppeteer-Features.js",
    "UI/Control-Panel.js",
    "UI/Logs-Panel.js",
    "Core/Puppet-Features.js",
    "Features/Speech-Rules.js",
    "Features/Text-Overlay-Shared.js",
    "Features/Blindness-Timer.js",
    "Features/Executors/Sedate.js",
    "Features/Executors/Speech-Controls.js",
    "Features/Executors/Words.js",
    "Features/Executors/Text-Overlay.js",
    "Features/Executors/Luck.js",
    "Features/Executors/Blindness.js",
    "Features/Executors/Type.js",
    "Features/Orgasm-Controller-Shared.js",
    "Features/Executors/Orgasm-Controller.js",
    "Features/Orgasm-Request-Popup.js",
    "Features/Position-Controller-Shared.js",
    "Features/Executors/Position-Controller.js"
  ]),
  "dist/Puppet-Client.runtime-3.js": Object.freeze([
    "Core/Branding.js",
    "Features/Controls/Speech-Controls.js",
    "Features/Controls/Luck.js",
    "Features/Controls/Sedate.js",
    "Features/Controls/Blindness.js",
    "Features/Controls/Type.js",
    "Features/Controls/Words.js",
    "Features/Controls/Text-Overlay.js",
    "Features/Controls/Orgasm-Controller.js",
    "Features/Controls/Position-Controller.js"
  ])
});

function validateSourcePath(modulePath) {
  if (typeof modulePath !== "string" || !modulePath) {
    return "Source module path must be a non-empty string.";
  }
  const normalized = modulePath.replace(/\\/g, "/");
  if (normalized.startsWith("/") || normalized.includes("..") ||
      path.posix.normalize(normalized) !== normalized) {
    return "Unsafe source module path: " + modulePath;
  }
  if (!/\.(js)$/.test(normalized)) {
    return "Source module must be a .js file: " + modulePath;
  }
  return null;
}

function validateBuildConfig(config = {}) {
  const errors = [];
  const bundles = config.bundles || BUNDLES;
  const allowed = config.allowedBundles || ALLOWED_BUNDLES;
  const optional = config.optionalBundles || OPTIONAL_BUNDLES;
  const bundlePaths = Object.keys(bundles);

  if (!Array.isArray(allowed) || !allowed.length) {
    errors.push("The allowed bundle list must be a non-empty array.");
  } else {
    if (new Set(allowed).size !== allowed.length) {
      errors.push("The allowed bundle list contains duplicates.");
    }
    for (const bundlePath of allowed) {
      if (!bundles[bundlePath]) errors.push("Denied bundle is missing from the build: " + bundlePath);
    }
    if (new Set(optional).size !== optional.length) {
      errors.push("The optional bundle list contains duplicates.");
    }
    for (const bundlePath of optional) {
      if (!allowed.includes(bundlePath)) errors.push("Optional bundle is not allowed: " + bundlePath);
      if (!bundles[bundlePath]) errors.push("Optional bundle is missing from the build: " + bundlePath);
    }
  }
  for (const bundlePath of bundlePaths) {
    if (!allowed.includes(bundlePath)) {
      errors.push("Bundle is not in the loader allow-list: " + bundlePath);
    }
    const modules = bundles[bundlePath];
    if (!Array.isArray(modules) || !modules.length) {
      errors.push("Bundle has no source modules: " + bundlePath);
      continue;
    }
    const seen = new Set();
    for (const modulePath of modules) {
      const pathError = validateSourcePath(modulePath);
      if (pathError) {
        errors.push(bundlePath + ": " + pathError);
        continue;
      }
      if (seen.has(modulePath)) {
        errors.push("Duplicate source module in " + bundlePath + ": " + modulePath);
      }
      seen.add(modulePath);
    }
  }
  if (errors.length) {
    const error = new Error("Invalid Puppet Client build configuration:\n- " + errors.join("\n- "));
    error.code = "INVALID_BUILD_CONFIG";
    error.errors = errors;
    throw error;
  }
  return { ok: true, bundlePaths: [...allowed] };
}

function validateManifest(manifest, packageVersion) {
  const errors = [];
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    errors.push("Manifest must be an object.");
  } else {
    if (manifest.manifestVersion !== MANIFEST_VERSION) errors.push("Manifest format version mismatch.");
    if (manifest.channel !== CHANNEL) errors.push("Manifest channel mismatch.");
    if (manifest.version !== packageVersion) errors.push("Manifest version does not match package.json.");
    if (manifest.minLoaderVersion !== MIN_LOADER_VERSION) errors.push("Manifest minimum loader version mismatch.");
    if (manifest.runtimeContract !== RUNTIME_CONTRACT_VERSION) errors.push("Manifest runtime contract mismatch.");
    if (manifest.protocolVersion !== PROTOCOL_VERSION) errors.push("Manifest protocol version mismatch.");
    if (!/^[0-9a-f]{16}$/.test(String(manifest.buildId || ""))) errors.push("Manifest build ID is invalid.");
    if (!Array.isArray(manifest.bundles)) {
      errors.push("Manifest bundles must be an array.");
    } else {
      if (manifest.bundles.length !== ALLOWED_BUNDLES.length) errors.push("Manifest bundle count mismatch.");
      manifest.bundles.forEach((entry, index) => {
        if (entry.path !== ALLOWED_BUNDLES[index]) errors.push("Manifest bundle order mismatch at position " + (index + 1) + ".");
        if (entry.order !== index + 1) errors.push("Manifest order field mismatch for " + entry.path + ".");
        if (!Number.isInteger(entry.bytes) || entry.bytes <= 0) errors.push("Manifest byte size invalid for " + entry.path + ".");
        if (!/^[0-9a-f]{64}$/.test(String(entry.sha256 || ""))) errors.push("Manifest hash invalid for " + entry.path + ".");
      });
    }
  }
  if (errors.length) {
    const error = new Error("Generated manifest is inconsistent:\n- " + errors.join("\n- "));
    error.code = "INVALID_MANIFEST";
    error.errors = errors;
    throw error;
  }
  return true;
}

module.exports = Object.freeze({
  MANIFEST_VERSION,
  CHANNEL,
  MIN_LOADER_VERSION,
  RUNTIME_CONTRACT_VERSION,
  PROTOCOL_VERSION,
  ALLOWED_BUNDLES,
  OPTIONAL_BUNDLES,
  BUNDLES,
  validateSourcePath,
  validateBuildConfig,
  validateManifest
});
