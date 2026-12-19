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
  const MAX_TEXT_CHARS = SHARED.MAX_TEXT_CHARS;

  function validateCommand(payload) {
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
    if (!next) {
      throw new RangeError("Text Overlay settings exceed the safe message size.");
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
      let state = SHARED.defaults();
      let revision = 0;
      let closed = false;
      let layer = null;
      let textNode = null;

      try {
        const stored = accountStore.getFeatureState("text-overlay");
        if (stored) {
          state = SHARED.sanitiseOverlay(stored);
          if (Number.isSafeInteger(stored.revision) && stored.revision >= 0) revision = stored.revision;
        }
      } catch (error) {
        console.warn("[Puppet Client Text Overlay] Could not restore this account's saved overlay:", error);
      }

      function snapshot() {
        return { ...state, revision };
      }

      function save(next, nextRevision) {
        try {
          accountStore.setFeatureState("text-overlay", { ...next, revision: nextRevision });
        } catch (error) {
          throw new Error("Could not save Text Overlay to this Puppet account: " +
            (error && error.message ? error.message : "account synchronisation is unavailable."));
        }
      }

      function render() {
        if (closed || !state.enabled) {
          removeOverlay();
          return;
        }

        if (!layer) {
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

          textNode = document.createElement("div");
          textNode.id = "pc-text-overlay-text";
          textNode.style.position = "absolute";
          layer.appendChild(textNode);
          document.documentElement.appendChild(layer);
        }

        const { styles, coords } = SHARED.textStyles(state, ROOT.innerHeight || 900, 1);
        Object.assign(textNode.style, styles);
        textNode.textContent = state.text;
        textNode.style.left = coords.x + "%";
        textNode.style.top = coords.y + "%";
        textNode.style.transform = "translate(" + coords.tx + "," + coords.ty + ")";
      }

      function removeOverlay() {
        layer?.remove();
        layer = null;
        textNode = null;
      }

      function apply(next) {
        const nextRevision = revision + 1;
        save(next, nextRevision);
        state = next;
        revision = nextRevision;
        render();
        return snapshot();
      }

      const unregisterSet = Puppet.registerCommand("textOverlay.set", payload => {
        if (closed) throw new Error("Text Overlay is unavailable.");
        return apply(validateCommand(payload));
      });

      const unregisterClear = Puppet.registerCommand("textOverlay.clear", () => {
        if (closed) throw new Error("Text Overlay is unavailable.");
        return apply(SHARED.defaults());
      });

      const unregisterGet = Puppet.registerCommand("textOverlay.get", () => snapshot());

      const presenceProvider = () => ({ textOverlay: snapshot() });
      const unregisterPresence = Puppet.registerPresenceProvider(presenceProvider);

      if (state.enabled) render();

      return () => {
        closed = true;
        removeOverlay();
        unregisterPresence?.();
        unregisterSet?.();
        unregisterClear?.();
        unregisterGet?.();
      };
    }
  });

  console.info("[Puppet Client Text Overlay] Puppet executor registered.");
})();
