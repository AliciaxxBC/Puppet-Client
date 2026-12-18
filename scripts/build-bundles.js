"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const BUNDLES = {
  "dist/Puppet-Client.bootstrap.js": [
    "Core/Vendor-Mod-SDK.js",
    "Core/Mod-SDK.js"
  ],
  "dist/Puppet-Client.runtime-1.js": [
    "Core/Storage.js",
    "Core/Puppeteer-Core.js",
    "Core/Puppet-Core.js",
    "Core/Transport.js",
    "Core/Bond-Engine.js",
    "UI/Bond-Dialogs.js"
  ],
  "dist/Puppet-Client.runtime-2.js": [
    "Core/Session.js",
    "UI/Profile-Menu.js",
    "Core/Puppeteer-Features.js",
    "UI/Control-Panel.js",
    "Core/Puppet-Features.js",
    "Features/Executors/Luck.js",
    "Features/Executors/Sedate.js",
    "Features/Executors/Blindness.js",
    "Features/Executors/Type.js"
  ],
  "dist/Puppet-Client.runtime-3.js": [
    "Features/Executors/Words.js",
    "Features/Executors/Text-Overlay.js",
    "Features/Controls/Luck.js",
    "Features/Controls/Sedate.js",
    "Features/Controls/Blindness.js",
    "Features/Controls/Type.js",
    "Features/Controls/Words.js",
    "Features/Controls/Text-Overlay.js"
  ]
};

async function build() {
  for (const [output, modules] of Object.entries(BUNDLES)) {
    const parts = [];
    for (const modulePath of modules) {
      const source = await fs.readFile(path.join(ROOT, modulePath), "utf8");
      parts.push(
        `\n/* ===== Puppet Client source: ${modulePath} ===== */\n${source.trimEnd()}\n`
      );
    }
    const destination = path.join(ROOT, output);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, parts.join(""), "utf8");
    process.stdout.write(`Built ${output} from ${modules.length} source modules.\n`);
  }
}

build().catch(error => {
  process.stderr.write(`Puppet Client bundle build failed: ${error.stack || error}\n`);
  process.exitCode = 1;
});
