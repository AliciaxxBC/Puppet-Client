/* Lucy Text Overlay executor: per-account persistent, click-through text. */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.LucySUBFeatures) {
    console.error("[Lucy Text Overlay] SUB composer is unavailable.");
    return;
  }

  const STORAGE_PREFIX = "lucy.text-overlay.v1.";
  const MAX_TEXT_CHARS = 280;
  const FONTS = Object.freeze({
    system: "system-ui, -apple-system, Segoe UI, sans-serif",
    arial: "Arial, Helvetica, sans-serif",
    serif: 'Georgia, "Times New Roman", serif',
    mono: '"Courier New", monospace',
    rounded: '"Trebuchet MS", Arial, sans-serif'
  });
  const POSITIONS = Object.freeze({
    "top-left": [7, 7],
    "top-center": [50, 7],
    "top-right": [93, 7],
    "middle-left": [7, 50],
    center: [50, 50],
    "middle-right": [93, 50],
    "bottom-left": [7, 93],
    "bottom-center": [50, 93],
    "bottom-right": [93, 93]
  });

  function defaults() {
    return {
      enabled: false,
      text: "",
      color: "#ffffff",
      font: "system",
      fontSize: 4,
      position: "center",
      offsetX: 0,
      offsetY: 0
    };
  }

  function accountStorageKey() {
    const memberNumber = Number(ROOT.Player && ROOT.Player.MemberNumber);
    if (!Number.isSafeInteger(memberNumber) || memberNumber <= 0) {
      throw new Error("Cannot identify the Sub account for Text Overlay storage.");
    }
    return STORAGE_PREFIX + String(memberNumber);
  }

  function sanitiseStored(value) {
    const fallback = defaults();
    if (!value || typeof value !== "object" || Array.isArray(value)) return fallback;

    const text = typeof value.text === "string" && Array.from(value.text).length <= MAX_TEXT_CHARS
      ? value.text
      : "";
    const color = typeof value.color === "string" && /^#[0-9a-f]{6}$/i.test(value.color)
      ? value.color.toLowerCase()
      : fallback.color;
    const font = Object.prototype.hasOwnProperty.call(FONTS, value.font)
      ? value.font
      : fallback.font;
    const fontSize = typeof value.fontSize === "number" && Number.isFinite(value.fontSize)
      ? Math.max(1, Math.min(10, value.fontSize))
      : fallback.fontSize;
    const position = Object.prototype.hasOwnProperty.call(POSITIONS, value.position)
      ? value.position
      : fallback.position;
    const offsetX = Number.isInteger(value.offsetX)
      ? Math.max(-20, Math.min(20, value.offsetX))
      : 0;
    const offsetY = Number.isInteger(value.offsetY)
      ? Math.max(-20, Math.min(20, value.offsetY))
      : 0;

    return {
      enabled: value.enabled === true && text.trim().length > 0,
      text,
      color,
      font,
      fontSize,
      position,
      offsetX,
      offsetY
    };
  }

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
    if (typeof payload.font !== "string" || !Object.prototype.hasOwnProperty.call(FONTS, payload.font)) {
      throw new TypeError("Select one of the supported Text Overlay fonts.");
    }
    if (typeof payload.fontSize !== "number" || !Number.isFinite(payload.fontSize) ||
        payload.fontSize < 1 || payload.fontSize > 10) {
      throw new RangeError("Text size must be from 1 to 10 percent of screen height.");
    }
    if (typeof payload.position !== "string" || !Object.prototype.hasOwnProperty.call(POSITIONS, payload.position)) {
      throw new TypeError("Select a supported Text Overlay position.");
    }
    for (const key of ["offsetX", "offsetY"]) {
      if (!Number.isInteger(payload[key]) || payload[key] < -20 || payload[key] > 20) {
        throw new RangeError(key + " must be a whole number from -20 to +20.");
      }
    }

    const next = {
      enabled: payload.enabled,
      text: payload.text,
      color: payload.color.toLowerCase(),
      font: payload.font,
      fontSize: payload.fontSize,
      position: payload.position,
      offsetX: payload.offsetX,
      offsetY: payload.offsetY
    };
    if (JSON.stringify(next).length > 1600) {
      throw new RangeError("Text Overlay settings exceed the safe message size.");
    }
    return next;
  }

  ROOT.LucySUBFeatures.registerModule({
    id: "text-overlay",

    register(listener) {
      const storageKey = accountStorageKey();
      let state = defaults();
      let revision = 0;
      let closed = false;
      let layer = null;
      let textNode = null;

      try {
        const saved = localStorage.getItem(storageKey);
        if (saved) {
          const stored = JSON.parse(saved);
          state = sanitiseStored(stored);
          if (Number.isSafeInteger(stored?.revision) && stored.revision >= 0) {
            revision = stored.revision;
          }
        }
      } catch (error) {
        console.warn("[Lucy Text Overlay] Could not restore this account's saved overlay:", error);
      }

      function snapshot() {
        return { ...state, revision };
      }

      function save(next, nextRevision) {
        try {
          localStorage.setItem(storageKey, JSON.stringify({ ...next, revision: nextRevision }));
        } catch (error) {
          throw new Error("Could not save Text Overlay for this Sub account: " +
            (error && error.message ? error.message : "browser storage is unavailable."));
        }
      }

      function getCoordinates(current) {
        const base = POSITIONS[current.position];
        const horizontal = current.position.endsWith("left") ? "left"
          : current.position.endsWith("right") ? "right" : "center";
        const vertical = current.position.startsWith("top-") ? "top"
          : current.position.startsWith("bottom-") ? "bottom" : "middle";
        return {
          x: Math.max(2, Math.min(98, base[0] + current.offsetX)),
          y: Math.max(2, Math.min(98, base[1] + current.offsetY)),
          transformX: horizontal === "left" ? "0%" : horizontal === "right" ? "-100%" : "-50%",
          transformY: vertical === "top" ? "0%" : vertical === "bottom" ? "-100%" : "-50%",
          align: horizontal === "left" ? "left" : horizontal === "right" ? "right" : "center"
        };
      }

      function render() {
        if (closed || !state.enabled) {
          removeOverlay();
          return;
        }

        if (!layer) {
          layer = document.createElement("div");
          layer.id = "lucy-text-overlay";
          layer.setAttribute("aria-hidden", "true");
          Object.assign(layer.style, {
            position: "fixed",
            inset: "0",
            zIndex: "2147483640",
            pointerEvents: "none",
            overflow: "hidden"
          });

          textNode = document.createElement("div");
          textNode.id = "lucy-text-overlay-text";
          Object.assign(textNode.style, {
            position: "absolute",
            maxWidth: "90vw",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            lineHeight: "1.2",
            fontWeight: "600",
            pointerEvents: "none",
            userSelect: "none"
          });
          layer.appendChild(textNode);
          document.documentElement.appendChild(layer);
        }

        const coords = getCoordinates(state);
        textNode.textContent = state.text;
        textNode.style.color = state.color;
        textNode.style.fontFamily = FONTS[state.font];
        textNode.style.fontSize = state.fontSize + "vh";
        textNode.style.left = coords.x + "%";
        textNode.style.top = coords.y + "%";
        textNode.style.transform = "translate(" + coords.transformX + "," + coords.transformY + ")";
        textNode.style.textAlign = coords.align;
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

      const unregisterSet = listener.registerCommand("textOverlay.set", payload => {
        if (closed) throw new Error("Text Overlay is unavailable.");
        return apply(validateCommand(payload));
      });

      const unregisterClear = listener.registerCommand("textOverlay.clear", () => {
        if (closed) throw new Error("Text Overlay is unavailable.");
        return apply(defaults());
      });

      const unregisterGet = listener.registerCommand("textOverlay.get", () => snapshot());

      const presenceProvider = () => ({ textOverlay: snapshot() });
      const unregisterPresence = listener.registerPresenceProvider(presenceProvider);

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

  console.info("[Lucy Text Overlay] SUB executor registered.");
})();
