"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const ROOT = path.resolve(__dirname, "..");
const MANIFEST_VERSION = 1;
const CHANNEL = "main";
const MIN_LOADER_VERSION = "0.10.1";
const BUNDLES = {
  "dist/Puppet-Client.bootstrap.js": [
    "Core/Vendor-Mod-SDK.js",
    "Core/Mod-SDK.js"
  ],
  "dist/Puppet-Client.runtime-1.js": [
    "Core/Layers.js",
    "Core/Activity-Log.js",
    "Core/Branding.js",
    "Core/Control-State.js",
    "Core/Storage.js",
    "Core/Puppeteer-Core.js",
    "Core/Puppet-Core.js",
    "Core/Transport.js",
    "Core/Bond-Engine.js"
  ],
  "dist/Puppet-Client.runtime-2.js": [
    "Core/Session.js",
    "UI/Tethering-Panel.js",
    "Core/Puppeteer-Features.js",
    "UI/Control-Panel.js",
    "UI/Logs-Panel.js",
    "Core/Puppet-Features.js",
    "Features/Executors/Luck.js",
    "Features/Executors/Sedate.js",
    "Features/Executors/Blindness.js",
    "Features/Executors/Type.js"
  ],
  "dist/Puppet-Client.runtime-3.js": [
    "Features/Speech-Rules.js",
    "Features/Executors/Speech-Controls.js",
    "Features/Controls/Speech-Controls.js",
    "Features/Executors/Words.js",
    "Features/Text-Overlay-Shared.js",
    "Features/Executors/Text-Overlay.js",
    "Features/Controls/Luck.js",
    "Features/Controls/Sedate.js",
    "Features/Controls/Blindness.js",
    "Features/Controls/Type.js",
    "Features/Controls/Words.js",
    "Features/Controls/Text-Overlay.js"
  ]
};

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

async function build() {
  const packageJson = JSON.parse(
    await fs.readFile(path.join(ROOT, "package.json"), "utf8")
  );
  const manifestBundles = [];
  let order = 0;

  for (const [output, modules] of Object.entries(BUNDLES)) {
    const parts = [];
    for (const modulePath of modules) {
      const raw = await fs.readFile(path.join(ROOT, modulePath), "utf8");
      const source = raw.replace(/\r\n/g, "\n");
      parts.push(
        `\n/* ===== Puppet Client source: ${modulePath} ===== */\n${source.trimEnd()}\n`
      );
    }
    const destination = path.join(ROOT, output);
    const content = parts.join("");
    const bytes = Buffer.from(content, "utf8");
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, content, "utf8");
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
    manifestVersion: MANIFEST_VERSION,
    channel: CHANNEL,
    version: packageJson.version,
    buildId,
    minLoaderVersion: MIN_LOADER_VERSION,
    bundles: manifestBundles
  };
  const manifestPath = path.join(ROOT, "dist/manifest.json");
  await fs.writeFile(
    manifestPath,
    JSON.stringify(manifest, null, 2) + "\n",
    "utf8"
  );
  process.stdout.write(
    `Built dist/manifest.json for version ${manifest.version} (build ${manifest.buildId}).\n`
  );
}

build().catch(error => {
  process.stderr.write(`Puppet Client bundle build failed: ${error.stack || error}\n`);
  process.exitCode = 1;
});
