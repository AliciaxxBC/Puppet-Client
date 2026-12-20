"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const layersSource = fs.readFileSync(path.join(root, "Core/Layers.js"), "utf8");

function loadLayers() {
  const window = { console };
  const context = vm.createContext({ window, console });
  vm.runInContext(layersSource, context, { filename: "Core/Layers.js" });
  return window.PuppetClientLayers;
}

test("central layer order keeps the menu above Blindness/Words and below Text Overlay", () => {
  const layers = loadLayers();
  assert.ok(layers);
  assert.ok(layers.BLINDNESS < layers.WORDS, "Blindness sits below Words presentation");
  assert.ok(layers.WORDS < layers.PANEL, "Words presentation sits below the menu");
  assert.ok(layers.BLINDNESS < layers.PANEL, "Blindness never hides the menu");
  assert.ok(layers.WORDS < layers.WATERMARK, "the repeating watermark sits above Words presentation");
  assert.ok(layers.WATERMARK < layers.PANEL, "the repeating watermark never hides the Puppet Client menu");
  assert.ok(layers.PANEL < layers.TEXT_OVERLAY, "active Text Overlay stays above the menu");
  assert.ok(layers.TEXT_OVERLAY < layers.POPUP, "request popup stays visible above overlays");
  assert.ok(layers.POPUP <= layers.TYPE_OVERLAY, "full-screen Type task stays above dialogs");
  assert.ok(layers.ERROR_BADGE >= layers.TYPE_OVERLAY, "startup error badge stays highest");
});

test("features use the centralized layer values instead of isolated values", () => {
  const read = file => fs.readFileSync(path.join(root, file), "utf8");
  assert.equal(read("Core/Puppeteer-Core.js").includes("ROOT.PuppetClientLayers"), true);
  assert.equal(read("UI/Tethering-Panel.js").includes("ROOT.PuppetClientLayers"), true);
  assert.equal(read("Features/Executors/Blindness.js").includes("ROOT.PuppetClientLayers"), true);
  assert.equal(read("Features/Executors/Text-Overlay.js").includes("ROOT.PuppetClientLayers"), true);
  assert.equal(read("Features/Executors/Type.js").includes("ROOT.PuppetClientLayers"), true);
  assert.equal(read("Features/Orgasm-Request-Popup.js").includes("ROOT.PuppetClientLayers"), true);
  assert.equal(read("Features/Executors/Orgasm-Controller.js").includes("ROOT.PuppetClientLayers"), true);

  // Text Overlay removes its layer when off, so normal menu visibility returns
  // with no reload or navigation requirement.
  const overlay = read("Features/Executors/Text-Overlay.js");
  assert.equal(overlay.includes("function removeOverlay()"), true);
  assert.equal(overlay.includes("layer.remove?.()"), true);
  assert.equal(overlay.includes("removeWatermark()"), true, "watermark cleans up its layer");
  assert.equal(read("Features/Text-Overlay-Shared.js").includes("watermarkStyles"), true);

  // Words has no separate fixed overlay that can cover the menu.
  const words = read("Features/Executors/Words.js");
  assert.equal(/z-index|zIndex|position:\s*"fixed"/i.test(words), false);
});
