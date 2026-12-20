/* Puppet Client Text Overlay executor: per-account persistent, click-through text. */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientPuppetFeatures) {
    console.error("[Puppet Client Text Overlay] Puppet composer is unavailable.");
    return;
  }
  const SHARED = ROOT.PuppetClientTextOverlayShared;
  if (!SHARED) {
    console.error("[Puppet Client Text Overlay] Shared Text Overlay schema is unavailable.");
    return;
  }

  const LAYERS = ROOT.PuppetClientLayers || {};
  const TEXT_OVERLAY_Z = Number(LAYERS.TEXT_OVERLAY) || 2147483360;
  const WATERMARK_Z = Number(LAYERS.WATERMARK) || 2147483200;
  const MAX_TEXT_CHARS = SHARED.MAX_TEXT_CHARS;

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function validateSingleOverlay(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new TypeError("Text Overlay settings must be an object.");
    }
    if (typeof payload.enabled !== "boolean") {
      throw new TypeError("Text Overlay enabled must be a boolean.");
    }
    if (typeof payload.text !== "string") {
      throw new TypeError("Text Overlay text must be a string.");
    }
    if (Array.from(payload.text).length > MAX_TEXT_CHARS) {
      throw new RangeError("Text Overlay text cannot exceed " + MAX_TEXT_CHARS + " characters.");
    }
    if (payload.enabled && !payload.text.trim()) {
      throw new TypeError("Enter text before turning the overlay on.");
    }
    if (typeof payload.color !== "string" || !/^#[0-9a-f]{6}$/i.test(payload.color)) {
      throw new TypeError("Text colour must be a six-digit hexadecimal colour.");
    }
    if (typeof payload.font !== "string" || !Object.prototype.hasOwnProperty.call(SHARED.FONTS, payload.font)) {
      throw new TypeError("Select one of the supported Text Overlay fonts.");
    }
    if (typeof payload.fontSize !== "number" || !Number.isFinite(payload.fontSize) ||
        payload.fontSize < 1 || payload.fontSize > 10) {
      throw new RangeError("Text size must be from 1 to 10 percent of screen height.");
    }
    if (typeof payload.position !== "string" ||
        !Object.prototype.hasOwnProperty.call(SHARED.POSITIONS, payload.position)) {
      throw new TypeError("Select a supported Text Overlay position.");
    }
    for (const key of ["offsetX", "offsetY"]) {
      if (!Number.isInteger(payload[key]) || payload[key] < -20 || payload[key] > 20) {
        throw new RangeError(key + " must be a whole number from -20 to +20.");
      }
    }
    // Advanced fields are optional; missing or invalid values get safe defaults.
    const next = SHARED.normaliseOverlay(payload);
    if (!next && payload.enabled) {
      throw new RangeError("Text Overlay settings exceed the safe message size.");
    }
    return next;
  }

  function validateCommand(payload) {
    if (!payload || typeof payload !== "object") {
      throw new TypeError("Text Overlay settings must be an object.");
    }
    if (Array.isArray(payload) || Object.prototype.hasOwnProperty.call(payload, "overlays")) {
      if (!Array.isArray(payload.overlays)) {
        throw new TypeError("Text Overlay messages must be a list.");
      }
      if (payload.overlays.length > SHARED.MAX_OVERLAYS) {
        throw new RangeError("Text Overlay can show up to " + SHARED.MAX_OVERLAYS + " messages at once.");
      }
      const seen = new Set();
      for (const item of payload.overlays) {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          throw new TypeError("Each Text Overlay message must be an object.");
        }
        if (!SHARED.validInstanceId(item.id)) {
          throw new TypeError("Each Text Overlay message needs a valid stable ID.");
        }
        if (seen.has(item.id)) {
          throw new TypeError("Text Overlay message IDs must be unique.");
        }
        seen.add(item.id);
        if (item.enabled === false && !String(item.text || "").trim()) {
          // Disabled empty placeholders are allowed in the list but never rendered.
          continue;
        }
        validateSingleOverlay(item);
      }
      const state = SHARED.normaliseOverlayPayload(payload);
      if (!state) {
        throw new RangeError("Text Overlay settings exceed the safe message size.");
      }
      return state;
    }
    validateSingleOverlay(payload);
    const state = SHARED.normaliseOverlayPayload(payload);
    if (!state) {
      throw new RangeError("Text Overlay settings exceed the safe message size.");
    }
    return state;
  }

  function validateWatermarkCommand(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new TypeError("Watermark settings must be an object.");
    }
    if (typeof payload.enabled !== "boolean") {
      throw new TypeError("Watermark enabled must be a boolean.");
    }
    if (typeof payload.text !== "string") {
      throw new TypeError("Watermark text must be a string.");
    }
    if (Array.from(payload.text).length > SHARED.MAX_WATERMARK_TEXT_CHARS) {
      throw new RangeError("Watermark text cannot exceed " + SHARED.MAX_WATERMARK_TEXT_CHARS + " characters.");
    }
    if (payload.enabled && !payload.text.trim()) {
      throw new TypeError("Enter watermark text before turning the watermark on.");
    }
    if (typeof payload.color !== "string" || !/^#[0-9a-f]{6}$/i.test(payload.color)) {
      throw new TypeError("Watermark colour must be a six-digit hexadecimal colour.");
    }
    if (typeof payload.fontSize !== "number" || !Number.isFinite(payload.fontSize) ||
        payload.fontSize < 1 || payload.fontSize > 15) {
      throw new RangeError("Watermark text size must be from 1 to 15 percent of screen height.");
    }
    if (typeof payload.opacity !== "number" || !Number.isFinite(payload.opacity) ||
        payload.opacity < 1 || payload.opacity > 100) {
      throw new RangeError("Watermark opacity must be from 1 to 100 percent.");
    }
    if (typeof payload.angle !== "number" || !Number.isFinite(payload.angle) ||
        payload.angle < -90 || payload.angle > 90) {
      throw new RangeError("Watermark angle must be from -90 to +90 degrees.");
    }
    if (typeof payload.spacingX !== "number" || !Number.isFinite(payload.spacingX) ||
        payload.spacingX < 10 || payload.spacingX > 100) {
      throw new RangeError("Watermark horizontal spacing must be from 10 to 100 percent.");
    }
    if (typeof payload.spacingY !== "number" || !Number.isFinite(payload.spacingY) ||
        payload.spacingY < 5 || payload.spacingY > 60) {
      throw new RangeError("Watermark vertical spacing must be from 5 to 60 percent.");
    }
    const next = SHARED.normaliseWatermark(payload);
    if (!next) {
      throw new RangeError("Watermark settings exceed the safe message size.");
    }
    return next;
  }

  ROOT.PuppetClientPuppetFeatures.registerModule({
    id: "text-overlay",

    register(Puppet) {
      const accountStore = ROOT.PuppetClientAccountStore;
      if (!accountStore || typeof accountStore.getFeatureState !== "function" ||
          typeof accountStore.setFeatureState !== "function") {
        throw new Error("Puppet Client account storage must be ready before Text Overlay installs.");
      }
      let state = SHARED.buildOverlayState([]);
      let revision = 0;
      let closed = false;
      let layer = null;
      const nodes = new Map();
      let watermark = SHARED.watermarkDefaults();
      let watermarkRevision = 0;
      let watermarkLayer = null;
      let watermarkResizeTimer = null;
      const sharedControls = ROOT.PuppetClientControls || null;

      // In the full runtime Puppet-Core owns validation, persistence and
      // restart restore through the shared control-state system. The legacy
      // accountStore fallback remains only for isolated module use.
      if (!sharedControls) {
        try {
          const stored = accountStore.getFeatureState("text-overlay");
          if (stored) {
            state = SHARED.sanitiseOverlayState(stored);
            if (Number.isSafeInteger(stored.revision) && stored.revision >= 0) revision = stored.revision;
          }
          const storedWatermark = accountStore.getFeatureState("text-overlay-watermark");
          if (storedWatermark) {
            watermark = SHARED.sanitiseWatermark(storedWatermark);
            if (Number.isSafeInteger(storedWatermark.revision) && storedWatermark.revision >= 0) {
              watermarkRevision = storedWatermark.revision;
            }
          }
        } catch (error) {
          console.warn("[Puppet Client Text Overlay] Could not restore this account's saved overlay:", error);
        }
      }

      function snapshot() {
        return { ...clone(state), overlays: clone(state.overlays), revision };
      }

      function save(next, nextRevision) {
        if (sharedControls) return;
        try {
          accountStore.setFeatureState("text-overlay", {
            ...clone(next),
            overlays: clone(next.overlays),
            revision: nextRevision
          });
        } catch (error) {
          throw new Error("Could not save Text Overlay to this Puppet account: " +
            (error && error.message ? error.message : "account synchronisation is unavailable."));
        }
      }

      function ensureLayer() {
        if (layer) return;
        layer = document.createElement("div");
        layer.id = "pc-text-overlay";
        layer.setAttribute("aria-hidden", "true");
        Object.assign(layer.style, {
          position: "fixed",
          inset: "0",
          zIndex: String(TEXT_OVERLAY_Z),
          pointerEvents: "none",
          overflow: "hidden"
        });
        document.documentElement.appendChild(layer);
      }

      function removeNode(id) {
        const node = nodes.get(id);
        if (node) {
          try { node.remove?.(); } catch {}
          nodes.delete(id);
        }
      }

      function removeOverlay() {
        for (const id of [...nodes.keys()]) removeNode(id);
        nodes.clear();
        if (layer) {
          try { layer.remove?.(); } catch {}
        }
        layer = null;
      }

      function isActiveOverlay(instance) {
        return !!instance && instance.enabled === true && String(instance.text || "").trim().length > 0;
      }

      function render() {
        const active = closed
          ? []
          : (state.overlays || []).filter(isActiveOverlay);
        if (!active.length) {
          removeOverlay();
          return;
        }
        ensureLayer();
        const activeIds = new Set(active.map(item => item.id));
        for (const id of [...nodes.keys()]) {
          if (!activeIds.has(id)) removeNode(id);
        }
        const viewportHeight = ROOT.innerHeight || 900;
        for (const instance of active) {
          let node = nodes.get(instance.id);
          if (!node) {
            node = document.createElement("div");
            node.className = "pc-text-overlay-item";
            node.id = instance.id === "primary" ? "pc-text-overlay-text" : "pc-text-overlay-text-" + instance.id;
            node.setAttribute("data-overlay-id", instance.id);
            node.setAttribute("aria-hidden", "true");
            layer.appendChild(node);
            nodes.set(instance.id, node);
          }
          const config = SHARED.sanitiseOverlay(instance);
          const { styles, coords } = SHARED.textStyles(config, viewportHeight, 1);
          Object.assign(node.style, styles);
          node.textContent = instance.text;
          node.style.left = coords.x + "%";
          node.style.top = coords.y + "%";
          node.style.transform = "translate(" + coords.tx + "," + coords.ty + ")";
        }
      }

      function apply(next) {
        const nextRevision = revision + 1;
        const normalised = SHARED.sanitiseOverlayState(next);
        save(normalised, nextRevision);
        state = normalised;
        revision = nextRevision;
        render();
        return snapshot();
      }

      // Watermark: one fixed, click-through layer with a repeating SVG tile.
      // Setting changes restyle the same element; the DOM is not rebuilt.
      function watermarkSnapshot() {
        return { ...watermark, revision: watermarkRevision };
      }

      function saveWatermark(next, nextRevision) {
        if (sharedControls) return;
        try {
          accountStore.setFeatureState("text-overlay-watermark", { ...next, revision: nextRevision });
        } catch (error) {
          throw new Error("Could not save Watermark to this Puppet account: " +
            (error && error.message ? error.message : "account synchronisation is unavailable."));
        }
      }

      function paintWatermark() {
        if (!watermarkLayer) return;
        const width = ROOT.innerWidth || 1280;
        const height = ROOT.innerHeight || 720;
        Object.assign(watermarkLayer.style, SHARED.watermarkStyles(watermark, width, height, WATERMARK_Z));
      }

      function onWatermarkResize() {
        if (closed || !watermark.enabled || !watermarkLayer) return;
        if (watermarkResizeTimer !== null) clearTimeout(watermarkResizeTimer);
        watermarkResizeTimer = setTimeout(() => {
          watermarkResizeTimer = null;
          if (!closed && watermark.enabled) paintWatermark();
        }, 120);
      }

      function renderWatermark() {
        if (closed || !watermark.enabled) {
          removeWatermark();
          return;
        }
        if (!watermarkLayer) {
          watermarkLayer = document.createElement("div");
          watermarkLayer.id = "pc-watermark-overlay";
          watermarkLayer.setAttribute("aria-hidden", "true");
          document.documentElement.appendChild(watermarkLayer);
          ROOT.addEventListener("resize", onWatermarkResize, true);
        }
        paintWatermark();
      }

      function removeWatermark() {
        if (watermarkResizeTimer !== null) {
          clearTimeout(watermarkResizeTimer);
          watermarkResizeTimer = null;
        }
        ROOT.removeEventListener("resize", onWatermarkResize, true);
        watermarkLayer?.remove();
        watermarkLayer = null;
      }

      function applyWatermark(next) {
        const nextRevision = watermarkRevision + 1;
        saveWatermark(next, nextRevision);
        watermark = next;
        watermarkRevision = nextRevision;
        renderWatermark();
        return watermarkSnapshot();
      }

      const unregisterSet = Puppet.registerCommand("textOverlay.set", payload => {
        if (closed) throw new Error("Text Overlay is unavailable.");
        return apply(validateCommand(payload));
      }, { controlId: "text-overlay", action: "set" });

      const unregisterClear = Puppet.registerCommand("textOverlay.clear", () => {
        if (closed) throw new Error("Text Overlay is unavailable.");
        return apply(SHARED.buildOverlayState([]));
      }, { controlId: "text-overlay", action: "clear" });

      const unregisterGet = Puppet.registerCommand("textOverlay.get", () => snapshot(), {
        controlId: "text-overlay", action: "get"
      });

      const unregisterWatermarkSet = Puppet.registerCommand("textOverlay.watermark.set", payload => {
        if (closed) throw new Error("Watermark is unavailable.");
        return applyWatermark(validateWatermarkCommand(payload));
      }, { controlId: "text-overlay-watermark", action: "set" });

      const unregisterWatermarkClear = Puppet.registerCommand("textOverlay.watermark.clear", () => {
        if (closed) throw new Error("Watermark is unavailable.");
        return applyWatermark(SHARED.watermarkDefaults());
      }, { controlId: "text-overlay-watermark", action: "clear" });

      const unregisterWatermarkGet = Puppet.registerCommand("textOverlay.watermark.get", () => watermarkSnapshot(), {
        controlId: "text-overlay-watermark", action: "get"
      });

      const presenceProvider = () => ({ textOverlay: snapshot(), watermark: watermarkSnapshot() });
      const unregisterPresence = Puppet.registerPresenceProvider(presenceProvider);

      if (state.enabled) render();
      if (watermark.enabled) renderWatermark();

      return () => {
        closed = true;
        removeOverlay();
        removeWatermark();
        unregisterPresence?.();
        unregisterSet?.();
        unregisterClear?.();
        unregisterGet?.();
        unregisterWatermarkSet?.();
        unregisterWatermarkClear?.();
        unregisterWatermarkGet?.();
      };
    }
  });

  console.info("[Puppet Client Text Overlay] Puppet executor registered.");
})();
