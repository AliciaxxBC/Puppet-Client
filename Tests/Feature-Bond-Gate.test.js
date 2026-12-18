"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const names = [
  "Luck.js", "Blindness.js", "Sedate.js",
  "Type.js", "Words.js", "Text-Overlay.js"
];
const controls = names.map(name => ({
  name,
  source: fs.readFileSync(path.join(__dirname, "../Features/Controls", name), "utf8")
}));

test("feature controls gate on the reconciled bond roster, not peer presence", () => {
  for (const control of controls) {
    assert.doesNotMatch(control.source, /\.online\b/, control.name + " must not read the removed online field");
    assert.doesNotMatch(control.source, /selectedOnline|lastOnline/, control.name + " retains a presence-only flag");
    assert.match(control.source, /\.bonded\b/, control.name + " must use the verified Puppet roster");
  }
});

test("Text Overlay fetches Puppet-owned state rather than reading presence metadata", () => {
  const source = controls.find(control => control.name === "Text-Overlay.js").source;
  assert.doesNotMatch(source, /metadata\??\.textOverlay/, "presence metadata is not authoritative");
  assert.match(source, /textOverlay\.get/, "the Puppet account is the source of saved overlay state");
});
