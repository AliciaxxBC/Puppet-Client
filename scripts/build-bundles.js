"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const config = require("./build-config.js");

const ROOT = path.resolve(__dirname, "..");
const EXPECTED_DIST_FILES = new Set([
  "manifest.json",
  ...config.ALLOWED_BUNDLES.map(bundlePath => path.basename(bundlePath))
]);

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

async function assertNoStaleBundles() {
  const distDirectory = path.join(ROOT, "dist");
  let entries;
  try {
    entries = await fs.readdir(distDirectory);
  } catch (error) {
    if (error && error.code === "ENOENT") return;
    throw error;
  }
  const stale = entries.filter(name => !EXPECTED_DIST_FILES.has(name));
  if (stale.length) {
    throw new Error("Unexpected stale file(s) in dist/: " + stale.join(", ") +
      ". Remove them before building so no old bundle can be mistaken for a release.");
  }
}

async function writeAtomic(destination, content) {
  const temporary = destination + ".tmp-" + process.pid;
  await fs.writeFile(temporary, content, "utf8");
  await fs.rename(temporary, destination);
}

async function build() {
  config.validateBuildConfig();
  await assertNoStaleBundles();

  const packageJson = JSON.parse(
    await fs.readFile(path.join(ROOT, "package.json"), "utf8")
  );
  if (typeof packageJson.version !== "string" || !/^\d+\.\d+\.\d+$/.test(packageJson.version)) {
    throw new Error("package.json must contain a valid semantic version.");
  }

  const manifestBundles = [];
  let order = 0;

  for (const output of config.ALLOWED_BUNDLES) {
    const modules = config.BUNDLES[output];
    const parts = [];
    for (const modulePath of modules) {
      let raw;
      try {
        raw = await fs.readFile(path.join(ROOT, modulePath), "utf8");
      } catch (error) {
        throw new Error("Required source module is missing or unreadable: " + modulePath + " (" + error.message + ")");
      }
      const source = raw.replace(/\r\n/g, "\n");
      parts.push(
        `\n/* ===== Puppet Client source: ${modulePath} ===== */\n${source.trimEnd()}\n`
      );
    }
    const destination = path.join(ROOT, output);
    const content = parts.join("");
    const bytes = Buffer.from(content, "utf8");
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await writeAtomic(destination, content);
    order += 1;
    manifestBundles.push({
      order,
      path: output,
      bytes: bytes.length,
      sha256: sha256(bytes)
    });
    process.stdout.write(`Built ${output} from ${modules.length} source modules.\n`);
  }

  const buildId = sha256(
    Buffer.from(
      manifestBundles.map(item => `${item.path}:${item.sha256}`).join("\n"),
      "utf8"
    )
  ).slice(0, 16);
  const manifest = {
    manifestVersion: config.MANIFEST_VERSION,
    channel: config.CHANNEL,
    version: packageJson.version,
    buildId,
    minLoaderVersion: config.MIN_LOADER_VERSION,
    runtimeContract: config.RUNTIME_CONTRACT_VERSION,
    protocolVersion: config.PROTOCOL_VERSION,
    bundles: manifestBundles
  };
  config.validateManifest(manifest, packageJson.version);
  const manifestPath = path.join(ROOT, "dist/manifest.json");
  await writeAtomic(
    manifestPath,
    JSON.stringify(manifest, null, 2) + "\n"
  );
  process.stdout.write(
    `Built dist/manifest.json for version ${manifest.version} (build ${manifest.buildId}).\n`
  );
}

if (require.main === module) {
  build().catch(error => {
    process.stderr.write(`Puppet Client bundle build failed: ${error.stack || error}\n`);
    process.exitCode = 1;
  });
}

module.exports = { build };
