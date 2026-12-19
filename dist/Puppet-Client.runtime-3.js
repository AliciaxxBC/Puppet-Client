
/* ===== Puppet Client source: Features/Executors/Words.js ===== */
/* Puppet Client Words executor: count outgoing chat words and coordinate Sedate's communication lock. */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientPuppetFeatures) {
    console.error("[Puppet Client Words] Puppet feature composer is not loaded.");
    return;
  }

  ROOT.PuppetClientPuppetFeatures.registerModule({
    id: "words",

    register(Puppet) {
      const sedate = ROOT.PuppetClientSedateIntegration;
      if (!sedate || typeof sedate.setWordsLock !== "function") {
        throw new Error("Puppet Client Sedate must be installed before the Words executor.");
      }

      let enabled = false;
      let total = 0;
      let remaining = 0;
      let controllerId = null;
      let closed = false;
      let exhaustionAnnounced = false;

      function snapshot() {
        return {
          enabled,
          total,
          remaining,
          locked: enabled && remaining === 0
        };
      }

      const whitespaceCharacter = /\s/u;
      function countWords(text) {
        let count = 0;
        let insideWord = false;
        for (const character of text) {
          if (whitespaceCharacter.test(character)) {
            insideWord = false;
          } else if (!insideWord) {
            count += 1;
            insideWord = true;
          }
        }
        return count;
      }

      function applyLock() {
        const locked = enabled && remaining === 0;
        sedate.setWordsLock(locked);
        return locked;
      }

      function notifyExhausted() {
        if (exhaustionAnnounced) return false;
        if (
          typeof ROOT.ServerSend !== "function" ||
          !ROOT.Player ||
          typeof ROOT.Player.MemberNumber !== "number"
        ) {
          return false;
        }

        const playerName = typeof ROOT.CharacterNickname === "function"
          ? ROOT.CharacterNickname(ROOT.Player)
          : String(ROOT.Player.Name || ROOT.Player.Nickname || "Puppet");

        try {
          // Reuse Sedate's BCX-style Action message format. Type "Action"
          // makes the game display this as a parenthesised room action.
          ROOT.ServerSend("ChatRoomChat", {
            Content: "BCX_PLAYER_CUSTOM_DIALOG",
            Type: "Action",
            Target: undefined,
            Dictionary: [
              {
                Tag: 'MISSING TEXT IN "Interface.csv": BCX_PLAYER_CUSTOM_DIALOG',
                Text: "SourceCharacter Has Ran Out Of Words"
              },
              {
                Tag: "SourceCharacter",
                MemberNumber: ROOT.Player.MemberNumber,
                Text: playerName
              }
            ]
          });
          exhaustionAnnounced = true;
          return true;
        } catch (error) {
          console.warn("[Puppet Client Words] Could not announce word exhaustion:", error);
          return false;
        }
      }

      function publishStatus() {
        if (!controllerId || closed) return false;
        try {
          return Puppet.announce({ words: snapshot() }, controllerId);
        } catch (error) {
          console.warn("[Puppet Client Words] Could not publish word count:", error);
          return false;
        }
      }

      function setAllowance(payload, context) {
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          throw new TypeError("Word allowance must be an object.");
        }

        const limit = Number(payload.limit);
        if (!Number.isSafeInteger(limit) || limit < 0 || limit > 1000000) {
          throw new RangeError("Word allowance must be a whole number from 0 to 1,000,000.");
        }

        enabled = true;
        total = limit;
        remaining = limit;
        controllerId = context && context.puppeteerId != null
          ? String(context.puppeteerId)
          : null;
        exhaustionAnnounced = false;

        const locked = applyLock();
        if (locked) notifyExhausted();
        publishStatus();

        return { ...snapshot(), locked };
      }

      function clearAllowance(payload, context) {
        controllerId = context && context.puppeteerId != null
          ? String(context.puppeteerId)
          : null;
        enabled = false;
        total = 0;
        remaining = 0;
        exhaustionAnnounced = false;
        applyLock();
        publishStatus();
        return snapshot();
      }

      function onChatSent(message) {
        if (!enabled || remaining <= 0 || closed) return;

        const rawText = typeof message === "string" ? message.trim() : "";
        if (!rawText) return;

        // Chat text, whisper text, and the spoken body of /me, /action and /do
        // all count. Other slash commands are controls rather than spoken words.
        const lower = rawText.toLowerCase();
        let text = rawText;
        if (lower.startsWith("/me ") || lower.startsWith("/action ") || lower.startsWith("/do ")) {
          text = rawText.slice(rawText.indexOf(" ") + 1).trim();
        } else if (rawText.startsWith("/")) {
          return;
        } else if (rawText.startsWith("*")) {
          text = rawText.replace(/^\*+\s*/, "").trim();
        }

        if (!text) return;

        // Count whitespace-separated words once per submitted chat message.
        // This runs only after ChatRoomSendChat has passed Sedate's block hook.
        const wordCount = countWords(text);
        if (wordCount <= 0) return;

        const previousRemaining = remaining;
        remaining = Math.max(0, remaining - wordCount);
        const locked = applyLock();

        if (previousRemaining > 0 && remaining === 0) {
          notifyExhausted();
        }

        publishStatus();
      }

      const counterApi = Object.freeze({ onChatSent });
      ROOT.PuppetClientWordsCounter = counterApi;

      const unregisterSet = Puppet.registerCommand("words.set", setAllowance, { controlId: "words", action: "set" });
      const unregisterClear = Puppet.registerCommand("words.clear", clearAllowance, { controlId: "words", action: "clear" });

      return () => {
        closed = true;
        enabled = false;
        total = 0;
        remaining = 0;
        controllerId = null;
        exhaustionAnnounced = false;
        if (ROOT.PuppetClientWordsCounter === counterApi) delete ROOT.PuppetClientWordsCounter;
        // Sedate's own cleanup resets the shared automatic lock when the
        // Puppet addon is stopped; this is also safe for isolated removal.
        ROOT.PuppetClientSedateIntegration?.setWordsLock(false);
        unregisterSet?.();
        unregisterClear?.();
      };
    }
  });

  console.info("[Puppet Client Words] Puppet executor registered.");
})();

/* ===== Puppet Client source: Features/Text-Overlay-Shared.js ===== */
/* Puppet Client Text Overlay shared schema and rendering maths.
 * Loaded before the Text Overlay executor and control so both sides validate,
 * default and render the same overlay configuration without duplicate logic.
 */
(() => {
  "use strict";

  const ROOT = window;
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
  const WEIGHTS = Object.freeze({ normal: "400", semibold: "600", bold: "800" });
  const ALIGNMENTS = Object.freeze(["auto", "left", "center", "right"]);
  const EFFECTS = Object.freeze(["none", "shadow", "outline"]);
  const MAX_TEXT_CHARS = 280;
  const MAX_CONFIG_CHARS = 1600;
  const MAX_WATERMARK_TEXT_CHARS = 120;
  const MAX_WATERMARK_CONFIG_CHARS = 800;
  const RANGES = Object.freeze({
    fontSize: [1, 10],
    offsetX: [-20, 20],
    offsetY: [-20, 20],
    opacity: [10, 100],
    lineHeight: [1, 2],
    letterSpacing: [0, 12],
    maxWidth: [30, 100],
    bg: [0, 80]
  });
  const WATERMARK_RANGES = Object.freeze({
    fontSize: [1, 15],
    opacity: [1, 100],
    angle: [-90, 90],
    spacingX: [10, 100],
    spacingY: [5, 60],
    offsetX: [-50, 50],
    offsetY: [-50, 50]
  });

  const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

  function defaults() {
    return {
      enabled: false,
      text: "",
      color: "#ffffff",
      font: "system",
      fontSize: 4,
      position: "center",
      offsetX: 0,
      offsetY: 0,
      opacity: 100,
      weight: "semibold",
      align: "auto",
      lineHeight: 1.2,
      letterSpacing: 0,
      maxWidth: 90,
      effect: "none",
      bg: 0
    };
  }

  function clampNumber(value, key, fallback, decimals) {
    const range = RANGES[key];
    if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
    const clamped = Math.max(range[0], Math.min(range[1], value));
    const factor = Math.pow(10, decimals);
    return Math.round(clamped * factor) / factor;
  }

  function pickEnum(value, allowed, fallback) {
    return typeof value === "string" && allowed.includes(value) ? value : fallback;
  }

  // Advanced fields use the default when a value is missing or out of range.
  function safeRange(value, key, fallback, decimals) {
    const range = RANGES[key];
    if (typeof value !== "number" || !Number.isFinite(value) ||
        value < range[0] || value > range[1]) return fallback;
    const factor = Math.pow(10, decimals);
    return Math.round(value * factor) / factor;
  }

  // Lenient sanitising for stored state and incoming remote payloads.
  // Every missing or invalid advanced value becomes a safe default.
  function sanitiseOverlay(value) {
    const base = defaults();
    if (!value || typeof value !== "object" || Array.isArray(value)) return base;

    const text = typeof value.text === "string" && Array.from(value.text).length <= MAX_TEXT_CHARS
      ? value.text : "";
    const color = typeof value.color === "string" && /^#[0-9a-f]{6}$/i.test(value.color)
      ? value.color.toLowerCase() : base.color;
    const font = typeof value.font === "string" && own(FONTS, value.font) ? value.font : base.font;
    const position = typeof value.position === "string" && own(POSITIONS, value.position)
      ? value.position : base.position;

    return {
      enabled: value.enabled === true && text.trim().length > 0,
      text,
      color,
      font,
      fontSize: clampNumber(value.fontSize, "fontSize", base.fontSize, 2),
      position,
      offsetX: Math.round(clampNumber(value.offsetX, "offsetX", base.offsetX, 0)),
      offsetY: Math.round(clampNumber(value.offsetY, "offsetY", base.offsetY, 0)),
      opacity: Math.round(safeRange(value.opacity, "opacity", base.opacity, 0)),
      weight: pickEnum(value.weight, Object.keys(WEIGHTS), base.weight),
      align: pickEnum(value.align, ALIGNMENTS, base.align),
      lineHeight: safeRange(value.lineHeight, "lineHeight", base.lineHeight, 2),
      letterSpacing: safeRange(value.letterSpacing, "letterSpacing", base.letterSpacing, 1),
      maxWidth: Math.round(safeRange(value.maxWidth, "maxWidth", base.maxWidth, 0)),
      effect: pickEnum(value.effect, EFFECTS, base.effect),
      bg: Math.round(safeRange(value.bg, "bg", base.bg, 0))
    };
  }

  // Strict normalising for outbound configurations. Core fields must be
  // valid; advanced fields fall back to safe defaults when absent or invalid.
  function normaliseOverlay(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    if (typeof value.enabled !== "boolean" || typeof value.text !== "string" ||
        Array.from(value.text).length > MAX_TEXT_CHARS) return null;
    if (value.enabled && !value.text.trim()) return null;
    if (typeof value.color !== "string" || !/^#[0-9a-f]{6}$/i.test(value.color)) return null;
    if (typeof value.font !== "string" || !own(FONTS, value.font)) return null;
    if (typeof value.position !== "string" || !own(POSITIONS, value.position)) return null;
    const strictNumber = (key) => {
      const range = RANGES[key];
      return typeof value[key] === "number" && Number.isFinite(value[key]) &&
        value[key] >= range[0] && value[key] <= range[1];
    };
    if (!strictNumber("fontSize") || !Number.isInteger(value.offsetX) ||
        value.offsetX < -20 || value.offsetX > 20 ||
        !Number.isInteger(value.offsetY) ||
        value.offsetY < -20 || value.offsetY > 20) return null;

    const state = sanitiseOverlay(value);
    state.enabled = value.enabled;
    state.text = value.text;
    state.color = value.color.toLowerCase();
    state.font = value.font;
    state.fontSize = value.fontSize;
    state.position = value.position;
    state.offsetX = value.offsetX;
    state.offsetY = value.offsetY;
    return JSON.stringify(state).length <= MAX_CONFIG_CHARS ? state : null;
  }

  function coordinates(state) {
    const base = POSITIONS[state.position] || POSITIONS.center;
    const horizontal = state.position.endsWith("left") ? "left"
      : state.position.endsWith("right") ? "right" : "center";
    const vertical = state.position.startsWith("top-") ? "top"
      : state.position.startsWith("bottom-") ? "bottom" : "middle";
    const derivedAlign = horizontal === "left" ? "left" : horizontal === "right" ? "right" : "center";
    return {
      x: Math.max(2, Math.min(98, base[0] + state.offsetX)),
      y: Math.max(2, Math.min(98, base[1] + state.offsetY)),
      tx: horizontal === "left" ? "0%" : horizontal === "right" ? "-100%" : "-50%",
      ty: vertical === "top" ? "0%" : vertical === "bottom" ? "-100%" : "-50%",
      align: state.align && state.align !== "auto" ? state.align : derivedAlign
    };
  }

  function effectShadow(effect) {
    if (effect === "outline") {
      return "0 0 2px #000, 0 0 2px #000, 1px 1px 0 #000, -1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000";
    }
    if (effect === "shadow") return "0 2px 6px rgba(0,0,0,0.85)";
    return "none";
  }

  // Plain style values shared by the remote renderer and the local preview.
  function textStyles(state, viewportHeight, scale = 1) {
    const coords = coordinates(state);
    const height = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 900;
    const factor = Number.isFinite(scale) && scale > 0 ? scale : 1;
    const styles = {
      color: state.color,
      fontFamily: FONTS[state.font] || FONTS.system,
      fontWeight: WEIGHTS[state.weight] || WEIGHTS.semibold,
      fontSize: Math.max(1, height * state.fontSize / 100) + "px",
      lineHeight: String(state.lineHeight),
      letterSpacing: (state.letterSpacing * factor) + "px",
      opacity: String(state.opacity / 100),
      maxWidth: state.maxWidth + "%",
      textAlign: coords.align,
      textShadow: effectShadow(state.effect),
      backgroundColor: state.bg > 0 ? "rgba(0,0,0," + (state.bg / 100) + ")" : "transparent",
      padding: state.bg > 0 ? "0.12em 0.3em" : "0",
      borderRadius: state.bg > 0 ? "0.15em" : "0",
      whiteSpace: "pre-wrap",
      overflowWrap: "anywhere",
      pointerEvents: "none",
      userSelect: "none"
    };
    return { styles, coords };
  }

  function watermarkDefaults() {
    return {
      enabled: false,
      text: "",
      color: "#ffffff",
      fontSize: 4,
      opacity: 12,
      angle: -30,
      spacingX: 35,
      spacingY: 18,
      weight: "bold",
      effect: "none",
      offsetX: 0,
      offsetY: 0
    };
  }

  function safeWatermarkRange(value, key, fallback, decimals) {
    const range = WATERMARK_RANGES[key];
    if (typeof value !== "number" || !Number.isFinite(value) ||
        value < range[0] || value > range[1]) return fallback;
    const factor = Math.pow(10, decimals);
    return Math.round(value * factor) / factor;
  }

  // Lenient sanitising for stored watermark state and incoming remote replies.
  function sanitiseWatermark(value) {
    const base = watermarkDefaults();
    if (!value || typeof value !== "object" || Array.isArray(value)) return base;
    const text = typeof value.text === "string" && Array.from(value.text).length <= MAX_WATERMARK_TEXT_CHARS
      ? value.text : "";
    const color = typeof value.color === "string" && /^#[0-9a-f]{6}$/i.test(value.color)
      ? value.color.toLowerCase() : base.color;
    return {
      enabled: value.enabled === true && text.trim().length > 0,
      text,
      color,
      fontSize: safeWatermarkRange(value.fontSize, "fontSize", base.fontSize, 2),
      opacity: Math.round(safeWatermarkRange(value.opacity, "opacity", base.opacity, 0)),
      angle: Math.round(safeWatermarkRange(value.angle, "angle", base.angle, 0)),
      spacingX: Math.round(safeWatermarkRange(value.spacingX, "spacingX", base.spacingX, 0)),
      spacingY: Math.round(safeWatermarkRange(value.spacingY, "spacingY", base.spacingY, 0)),
      weight: pickEnum(value.weight, Object.keys(WEIGHTS), base.weight),
      effect: pickEnum(value.effect, EFFECTS, base.effect),
      offsetX: Math.round(safeWatermarkRange(value.offsetX, "offsetX", base.offsetX, 0)),
      offsetY: Math.round(safeWatermarkRange(value.offsetY, "offsetY", base.offsetY, 0))
    };
  }

  // Strict normalising for outbound watermark configuration.
  function normaliseWatermark(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    if (typeof value.enabled !== "boolean" || typeof value.text !== "string" ||
        Array.from(value.text).length > MAX_WATERMARK_TEXT_CHARS) return null;
    if (value.enabled && !value.text.trim()) return null;
    if (typeof value.color !== "string" || !/^#[0-9a-f]{6}$/i.test(value.color)) return null;
    const strict = (key) => {
      const range = WATERMARK_RANGES[key];
      return typeof value[key] === "number" && Number.isFinite(value[key]) &&
        value[key] >= range[0] && value[key] <= range[1];
    };
    if (!strict("fontSize") || !strict("opacity") || !strict("angle") ||
        !strict("spacingX") || !strict("spacingY")) return null;
    const state = sanitiseWatermark(value);
    state.enabled = value.enabled;
    state.text = value.text;
    state.color = value.color.toLowerCase();
    return JSON.stringify(state).length <= MAX_WATERMARK_CONFIG_CHARS ? state : null;
  }

  function escapeXml(value) {
    return String(value)
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  // One SVG tile repeated as a CSS background keeps the watermark to a single
  // non-interactive DOM layer. Values are generated from the validated config.
  function watermarkBackground(state, width, height) {
    const safeW = Number.isFinite(width) && width > 0 ? width : 1280;
    const safeH = Number.isFinite(height) && height > 0 ? height : 720;
    const tileW = Math.max(80, Math.round(safeW * state.spacingX / 100));
    const tileH = Math.max(40, Math.round(safeH * state.spacingY / 100));
    const fontSizePx = Math.max(8, Math.min(tileH * 0.9, safeH * state.fontSize / 100));
    const text = escapeXml(String(state.text || "").replace(/\s+/g, " ").trim());
    const weight = WEIGHTS[state.weight] || WEIGHTS.bold;
    let effectAttr = "";
    if (state.effect === "outline") {
      effectAttr = ' stroke="#000000" stroke-width="' +
        Math.max(1, Math.round(fontSizePx * 0.06)) + '" paint-order="stroke"';
    } else if (state.effect === "shadow") {
      effectAttr = ' filter="drop-shadow(2px 2px 3px #000000)"';
    }
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + tileW + '" height="' + tileH +
      '" viewBox="0 0 ' + tileW + ' ' + tileH + '">' +
      '<text x="50%" y="50%" text-anchor="middle" dominant-baseline="central" ' +
      'font-family="Arial, Helvetica, sans-serif" font-size="' + fontSizePx.toFixed(1) +
      '" font-weight="' + weight + '" fill="' + state.color + '"' + effectAttr + '>' + text + '</text></svg>';
    return {
      backgroundImage: 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")',
      backgroundRepeat: "repeat",
      backgroundSize: tileW + "px " + tileH + "px",
      backgroundPosition: Math.round(state.offsetX * safeW / 100) + "px " +
        Math.round(state.offsetY * safeH / 100) + "px"
    };
  }

  function watermarkStyles(state, width, height, zIndex) {
    return Object.assign({
      position: "fixed",
      left: "50%",
      top: "50%",
      width: "200vmax",
      height: "200vmax",
      transform: "translate(-50%,-50%) rotate(" + state.angle + "deg)",
      opacity: String(state.opacity / 100),
      pointerEvents: "none",
      userSelect: "none",
      overflow: "hidden",
      zIndex: String(Number.isFinite(zIndex) ? zIndex : 2147483200)
    }, watermarkBackground(state, width, height));
  }

  function watermarkPreviewStyles(state, width, height) {
    return Object.assign({
      position: "absolute",
      left: "50%",
      top: "50%",
      width: "200%",
      height: "200%",
      transform: "translate(-50%,-50%) rotate(" + state.angle + "deg)",
      opacity: String(state.opacity / 100),
      pointerEvents: "none",
      overflow: "hidden"
    }, watermarkBackground(state, width, height));
  }

  ROOT.PuppetClientTextOverlayShared = Object.freeze({
    FONTS,
    POSITIONS,
    WEIGHTS,
    ALIGNMENTS,
    EFFECTS,
    MAX_TEXT_CHARS,
    MAX_CONFIG_CHARS,
    MAX_WATERMARK_TEXT_CHARS,
    MAX_WATERMARK_CONFIG_CHARS,
    defaults,
    sanitiseOverlay,
    normaliseOverlay,
    coordinates,
    textStyles,
    watermarkDefaults,
    sanitiseWatermark,
    normaliseWatermark,
    watermarkBackground,
    watermarkStyles,
    watermarkPreviewStyles
  });
})();

/* ===== Puppet Client source: Features/Executors/Text-Overlay.js ===== */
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
      let state = SHARED.defaults();
      let revision = 0;
      let closed = false;
      let layer = null;
      let textNode = null;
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
            state = SHARED.sanitiseOverlay(stored);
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
        return { ...state, revision };
      }

      function save(next, nextRevision) {
        if (sharedControls) return;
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
        return apply(SHARED.defaults());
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

/* ===== Puppet Client source: Features/Controls/Luck.js ===== */
/* Puppet Client Luck control: browser interface-side settings and command sender. */
(() => {
  "use strict";
  const ROOT=window;
  if(!ROOT.PuppetClientControlPanel){console.error("[Puppet Client Luck] Control panel is not loaded.");return;}
  ROOT.PuppetClientControlPanel.registerControl({
    id:"luck",title:"Luck",description:"Adjust the selected Puppet's outgoing dice-roll weighting.",
    keywords:["dice","rolls","random","probability","boost","penalty"],
    mount(context,workspace){
      let enabled=false,luck=0,selectedId=null;
      const make=(tag,cls,value)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value!==undefined)n.textContent=String(value);return n;};
      const toggle=make("input","pc-toggle");
      toggle.type="checkbox";
      const number=make("input","pc-input");
      number.type="number";number.min="-99";number.max="10000";number.step="1";number.value="0";
      number.setAttribute("aria-label","Luck setting");
      const valueLabel=make("span","pc-control-value","0");
      const multiplier=make("div","pc-control-multiplier");
      const status=make("p","pc-feature-status pc-control-state","");
      const target=make("div","pc-control-target","No Puppet selected.");
      const shell=make("div","pc-feature pc-luck");
      const card=make("section","pc-feature-card");
      const head=make("div","pc-feature-head");
      head.append(
        make("div","pc-feature-kicker","Dice weighting"),
        make("h2","pc-feature-title","Luck"),
        make("p","pc-feature-desc","Adjust the selected Puppet's outgoing dice-roll weighting.")
      );
      const enableLabel=make("label","pc-control-toggle");
      enableLabel.append(toggle,make("span","","Enable luck control"));
      const valueField=make("div","pc-control-field");
      const label=make("label","");label.append("Luck setting · ",valueLabel);
      valueField.append(label,number);
      const scale=make("div","pc-control-scale");scale.append(make("span","","-99"),make("span","","0 = Fair"),make("span","","+10,000"));
      valueField.append(scale);
      card.append(head,enableLabel,valueField,multiplier,make("p","pc-control-note","Positive values favour higher dice results. Negative values favour lower results. A value of 0 keeps normal fair rolls."),status);
      shell.append(target,card);
      workspace.append(shell);

      function update(){
        toggle.checked=enabled;number.value=String(luck);valueLabel.textContent=luck>0?"+"+luck:String(luck);
        const m=1+luck/100;
        multiplier.textContent=luck===0?"Effective luck: 1.00× · Fair dice rolls":
          "Effective luck: "+m.toFixed(2)+"× · "+(m>=1?"best of "+m.toFixed(2)+" dice":"worst of "+(1/m).toFixed(1)+" dice");
        const peer=context.getSelectedParticipant();
        target.textContent=peer?"Controlling: "+(peer.label||peer.id)+" · ID "+peer.id:"No Puppet selected. Choose one on Dashboard or press Open Control in Tethering.";
        toggle.disabled=number.disabled=!peer||!peer.bonded;
      }
      function normaliseState(value){
        if(!value||typeof value!=="object")return {enabled:false,luck:0};
        const raw=Number(value.luck);
        return {enabled:value.enabled===true,luck:Number.isFinite(raw)?Math.max(-99,Math.min(10000,Math.trunc(raw))):0};
      }
      function sendState(peer,save=true){
        if(!peer||!peer.bonded){status.textContent="Select a verified Puppet tether on Dashboard first.";return;}
        const payload={enabled,luck};
        if(save)context.setSetting("state",payload,peer.id);
        status.textContent="Sending luck settings…";
        try{context.sendCommand("luck.set",payload,peer.id);}
        catch(error){status.textContent="Could not send: "+(error.message||error);}
      }
      function persistedStatus(peer){
        const info=context.getControlStatus?.("luck",peer.id);
        if(!info||info.status==="none")return "No saved Luck state on this Puppet yet.";
        if(info.status==="pending")return "Saved locally — pending delivery to the Puppet.";
        if(info.status==="failed")return "Last Luck change failed: "+(info.error||"not applied")+".";
        return info.label+" · revision "+info.revision+".";
      }
      function loadFor(peer,applySaved){
        selectedId=peer?.id||null;
        const saved=peer?context.getSetting("state",null,peer.id):null;
        const state=normaliseState(saved);
        enabled=state.enabled;luck=state.luck;update();
        if(!peer)status.textContent="Choose a Puppet to control.";
        else if(!peer.bonded)status.textContent="The Puppet tether is not verified. Settings will apply when it reconnects.";
        else status.textContent=persistedStatus(peer);
      }
      toggle.addEventListener("change",()=>{
        enabled=toggle.checked;update();sendState(context.getSelectedParticipant());
      });
      number.addEventListener("change",()=>{
        const parsed=Number(number.value);
        luck=number.value.trim()===""?0:Math.max(-99,Math.min(10000,Number.isFinite(parsed)?Math.trunc(parsed):0));
        update();sendState(context.getSelectedParticipant());
      });
      const offSelection=context.onSelectionChange(peer=>loadFor(peer,true));
      const offResponse=context.onResponse(message=>{
        if(message.command!=="luck.set"||String(message.from)!==String(selectedId))return;
        if(message.status==="ok"){
          status.textContent="Luck settings saved and confirmed on Puppet.";
        }else if(["queued","pending","timeout"].includes(message.status)){
          status.textContent="Saved locally — pending delivery. Waiting for Puppet confirmation; delivery retries automatically.";
        }else{
          status.textContent="Puppet could not apply settings: "+(message.error?.message||message.status||"unknown error");
        }
      });
      loadFor(context.getSelectedParticipant(),true);
      return()=>{offSelection?.();offResponse?.();};
    }
  });
  console.info("[Puppet Client Luck] browser interface control registered.");
})();

/* ===== Puppet Client source: Features/Controls/Sedate.js ===== */
/* Puppet Client Sedate control: per-Puppet restriction settings and browser interface workspace. */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientControlPanel) {
    console.error("[Puppet Client Sedate] Control panel is not loaded.");
    return;
  }

  ROOT.PuppetClientControlPanel.registerControl({
    id: "sedate",
    title: "Sedate",
    description: "Manage movement, interaction and communication restrictions for the selected Puppet.",
    keywords: [
      "sedate", "restrictions", "remove", "struggle", "escape",
      "tie", "items", "chat", "whisper", "emote", "silence"
    ],

    mount(context, workspace) {
      const state = {
        blockSelfEscape: false,
        blockTyingOthers: false,
        blockCommunication: false
      };

      let selectedId = null;
      let lastBonded = null;

      const make = (tag, className, value) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (value !== undefined) node.textContent = String(value);
        return node;
      };

      const shell = make("div", "pc-feature pc-sedate");
      const target = make("div", "pc-control-target", "No Puppet selected.");
      const status = make("p", "pc-feature-status pc-control-state", "Choose a Puppet to configure Sedate.");
      const feedback = make("div", "pc-sedate-feedback");
      feedback.append(
        make("span", "pc-sedate-feedback-label", "Blocked-action feedback"),
        make("span", "pc-sedate-feedback-message", "(Puppet Client forbids talking sweetie:3) · (Puppet Client forbids escaping sweetie:3) · (Puppet Client forbids tying others sweetie:3)")
      );

      const controls = {};

      function createSection(title, subtitle, entries, open = true) {
        const section = make("details", "pc-sedate-section");
        section.open = open;

        const summary = make("summary", "pc-sedate-section-summary");
        const heading = make("span", "pc-sedate-section-title", title);
        const description = make("span", "pc-sedate-section-subtitle", subtitle);
        summary.append(heading, description);
        section.appendChild(summary);

        const grid = make("div", "pc-sedate-grid");
        for (const entry of entries) {
          const card = make("label", "pc-sedate-card");
          const copy = make("span", "pc-sedate-card-copy");
          copy.append(
            make("span", "pc-sedate-card-title", entry.title),
            make("span", "pc-sedate-card-description", entry.description)
          );

          const toggle = make("input", "pc-toggle pc-sedate-toggle");
          toggle.type = "checkbox";
          toggle.checked = state[entry.key];
          toggle.addEventListener("change", () => {
            state[entry.key] = toggle.checked;
            update();
            sendState(context.getSelectedParticipant(), true);
          });

          controls[entry.key] = toggle;

          const switchWrap = make("span", "pc-sedate-switch");
          switchWrap.appendChild(toggle);
          card.append(copy, switchWrap);
          grid.appendChild(card);
        }

        section.appendChild(grid);
        return section;
      }

      const style = make("style");
      style.textContent = `
        .pc-sedate{display:grid;gap:10px;min-width:0}
        .pc-sedate-header{display:flex;align-items:center;justify-content:space-between;gap:10px}
        .pc-sedate-kicker{font-size:9.5px;font-weight:700;letter-spacing:.11em;color:var(--pc-accent);text-transform:uppercase}
        .pc-sedate-pill{font-size:10px}
        .pc-sedate-intro{font-size:11px;line-height:1.5;color:var(--pc-text-3);margin:0}
        .pc-sedate-section{background:var(--pc-surface-1);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);overflow:hidden;min-width:0}
        .pc-sedate-section[open]{border-color:var(--pc-border-strong)}
        .pc-sedate-section-summary{list-style:none;cursor:pointer;display:flex;flex-direction:column;gap:3px;padding:11px 13px;position:relative;background:transparent;transition:background var(--pc-ease)}
        .pc-sedate-section-summary::-webkit-details-marker{display:none}
        .pc-sedate-section-summary:hover{background:var(--pc-surface-2)}
        .pc-sedate-section-summary:focus-visible{outline:none;box-shadow:var(--pc-ring);border-radius:var(--pc-radius-md)}
        .pc-sedate-section-summary:after{content:"+";position:absolute;right:13px;top:10px;color:var(--pc-text-3);font-size:15px;font-weight:600;line-height:1}
        .pc-sedate-section[open]>.pc-sedate-section-summary:after{content:"−";color:var(--pc-accent-text)}
        .pc-sedate-section-title{font-size:12.5px;font-weight:700;color:var(--pc-text);padding-right:24px;line-height:1.3}
        .pc-sedate-section-subtitle{font-size:10.5px;color:var(--pc-text-3);padding-right:24px;line-height:1.45}
        .pc-sedate-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:0 11px 11px}
        .pc-sedate-card{min-width:0;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 11px;background:var(--pc-surface-2);border:1px solid var(--pc-border);border-radius:8px;cursor:pointer;transition:background var(--pc-ease),border-color var(--pc-ease)}
        .pc-sedate-card:hover{border-color:var(--pc-border-accent);background:var(--pc-surface-hover)}
        .pc-sedate-card-copy{display:grid;gap:3px;min-width:0}
        .pc-sedate-card-title{font-size:12px;font-weight:700;color:var(--pc-text);line-height:1.35}
        .pc-sedate-card-description{font-size:10.5px;line-height:1.45;color:var(--pc-text-3)}
        .pc-sedate-switch{flex:0 0 auto;display:flex;align-items:center}
        .pc-sedate-feedback{display:grid;gap:4px;padding:9px 11px;background:var(--pc-surface-2);border:1px solid var(--pc-border);border-left:2px solid var(--pc-border-accent);border-radius:8px}
        .pc-sedate-feedback-label{font-size:9.5px;text-transform:uppercase;letter-spacing:.09em;color:var(--pc-text-3);font-weight:700}
        .pc-sedate-feedback-message{font-size:11px;color:var(--pc-text);font-weight:600;line-height:1.45}
        .pc-sedate-note{font-size:10px;color:var(--pc-text-3);line-height:1.55;margin:0}
        @media(max-width:460px){.pc-sedate-grid{grid-template-columns:1fr}.pc-sedate-card{padding:9px 10px}}
      `;

      const header = make("div", "pc-sedate-header");
      header.append(
        make("span", "pc-sedate-kicker", "Puppet RESTRICTIONS"),
        make("span", "pc-pill pc-pill--muted pc-sedate-pill", "Expandable controls")
      );

      shell.append(
        header,
        make("p", "pc-sedate-intro", "Configure restrictions for the selected Puppet. Each category can be expanded or collapsed, and each restriction can be controlled independently."),
        target,
        createSection("Movement & escape", "Control the Puppet's ability to remove restraints or escape.", [
          {
            key: "blockSelfEscape",
            title: "Block removal & escape",
            description: "Prevents Remove, Struggle, Dismount and Escape actions on the Puppet's own character."
          }
        ]),
        createSection("Interactions", "Control item use against other people in the room.", [
          {
            key: "blockTyingOthers",
            title: "Forbid tying others",
            description: "Prevents the Puppet from using items on other characters."
          }
        ]),
        createSection("Communication", "Restrict outgoing messages across the available chat channels.", [
          {
            key: "blockCommunication",
            title: "Block outgoing communication",
            description: "Blocks public chat, whispers, emotes, OOC, typed commands and outgoing beeps."
          }
        ]),
        feedback,
        make("p", "pc-sedate-note", "Changes are applied on the Puppet's client. Puppet Client's private hidden control messages remain available so the browser interface and Puppet can stay connected."),
        status
      );

      workspace.append(style, shell);

      function normalise(value) {
        return {
          blockSelfEscape: value?.blockSelfEscape === true,
          blockTyingOthers: value?.blockTyingOthers === true,
          blockCommunication: value?.blockCommunication === true
        };
      }

      function update() {
        for (const key of Object.keys(controls)) {
          controls[key].checked = state[key];
        }

        const peer = context.getSelectedParticipant();
        target.textContent = peer
          ? "Controlling: " + (peer.label || peer.id) + " · ID " + peer.id
          : "No Puppet selected. Choose one on Dashboard or press Open Control in Tethering.";

        const disabled = !peer || !peer.bonded;
        for (const toggle of Object.values(controls)) toggle.disabled = disabled;
      }

      function sendState(peer, save) {
        if (!peer || !peer.bonded) {
          status.textContent = "Select a verified Puppet tether on Dashboard first.";
          return;
        }

        const payload = { ...state };
        if (save) context.setSetting("state", payload, peer.id);

        status.textContent = "Sending Sedate settings…";
        try {
          context.sendCommand("sedate.set", payload, peer.id);
        } catch (error) {
          status.textContent = "Could not send settings: " + (error.message || error);
        }
      }

      function loadFor(peer, applySaved) {
        selectedId = peer?.id || null;
        lastBonded = !!peer?.bonded;
        const saved = peer ? context.getSetting("state", null, peer.id) : null;
        Object.assign(state, normalise(saved));
        update();

        if (peer?.bonded) {
          const info = context.getControlStatus?.("sedate", peer.id);
          status.textContent = !info || info.status === "none"
            ? "No saved Sedate state on this Puppet yet."
            : info.status === "pending"
              ? "Saved locally — pending delivery to the Puppet."
              : info.status === "failed"
                ? "Last Sedate change failed: " + (info.error || "not applied") + "."
                : info.label + " · revision " + info.revision + ".";
        } else {
          status.textContent = peer
            ? "The Puppet tether is not verified. Settings will apply when connected."
            : "Choose a Puppet to configure Sedate.";
        }
      }

      const offSelection = context.onSelectionChange(peer => loadFor(peer, true));
      const offResponse = context.onResponse(message => {
        if (message.command !== "sedate.set" ||
            String(message.from) !== String(selectedId)) return;

        if (message.status === "ok") {
          status.textContent = "Sedate restrictions saved and confirmed on Puppet.";
        } else if (["queued", "pending", "timeout"].includes(message.status)) {
          status.textContent = "Saved locally — pending delivery. Waiting for Puppet confirmation; delivery retries automatically.";
        } else {
          status.textContent = "Puppet could not apply Sedate settings: " +
            (message.error?.message || message.status || "unknown error");
        }
      });

      loadFor(context.getSelectedParticipant(), true);
      const offStatus = context.onParticipantStatus(peer => {
        if (peer?.id === selectedId && !!peer.bonded !== lastBonded) {
          loadFor(peer, true);
        }
      });

      return () => {
        offStatus?.();
        offSelection?.();
        offResponse?.();
        style.remove();
      };
    }
  });

  console.info("[Puppet Client Sedate] browser interface control registered.");
})();

/* ===== Puppet Client source: Features/Controls/Blindness.js ===== */
/* Puppet Client Blindness control: persistent overlay settings for the selected Puppet. */
(() => {
  "use strict";
  const ROOT=window;
  if(!ROOT.PuppetClientControlPanel){console.error("[Puppet Client Blindness] Control panel unavailable.");return;}
  ROOT.PuppetClientControlPanel.registerControl({
    id:"blindness",title:"Blindness",
    description:"Apply persistent blur and blackout overlays to the Puppet's room and/or chat.",
    keywords:["blindness","blur","blackout","overlay","opacity","obscure","screen"],
    mount(context,workspace){
      const state={blurEnabled:false,blackoutEnabled:false,blurCoverage:"room",blackoutCoverage:"room",blurStrength:50,blackoutOpacity:100};
      let selectedId=null,lastBonded=false;
      const el=(tag,cls,txt)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(txt!==undefined)n.textContent=txt;return n;};
      const root=el("div","pc-feature pc-blindness"),target=el("div","pc-control-target","No Puppet selected."),status=el("p","pc-feature-status pc-control-state","Choose a Puppet.");
      const controls={};
      const previews={};
      const previewBase="https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/reform/Features/Controls/assets/";
      function refreshPreviews(){
        const subBlurPx=(state.blurStrength/100)*(state.blurStrength/100)*30;
        for(const area of ["room","chat"]){
          const preview=previews[area];
          if(!preview)continue;
          const blurApplies=state.blurEnabled&&state.blurStrength>0&&(state.blurCoverage==="both"||state.blurCoverage===area);
          const darkenApplies=state.blackoutEnabled&&state.blackoutOpacity>0&&(state.blackoutCoverage==="both"||state.blackoutCoverage===area);
          const width=preview.card.clientWidth;
          const height=preview.card.clientHeight;
          const imageWidth=preview.image.naturalWidth;
          const imageHeight=preview.image.naturalHeight;
          const coverScale=width>0&&height>0&&imageWidth>0&&imageHeight>0
            ?Math.max(width/imageWidth,height/imageHeight):0;
          const previewBlurPx=subBlurPx*coverScale;
          preview.blur.style.backdropFilter=blurApplies&&previewBlurPx>0?"blur("+previewBlurPx+"px)":"none";
          preview.blur.style.webkitBackdropFilter=blurApplies&&previewBlurPx>0?"blur("+previewBlurPx+"px)":"none";
          preview.darken.style.opacity=darkenApplies?String(state.blackoutOpacity/100):"0";
        }
      }
      const style=el("style");
      style.textContent=`
        .pc-blindness{display:grid;gap:10px;min-width:0}
        .lb-card{display:grid;gap:10px;min-width:0}
        .lb-heading{font-size:11.5px;font-weight:700;color:var(--pc-text)}
        .lb-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 11px;background:var(--pc-surface-2);border:1px solid var(--pc-border);border-radius:8px;cursor:pointer}
        .lb-toggle-row .lb-heading{font-size:12px;font-weight:700}
        .lb-value-row{display:flex;align-items:center;justify-content:space-between;gap:10px}
        .lb-coverage{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
        .lb-coverage .pc-button{width:100%}
        #pc-puppeteer .lb-number{width:78px;flex:0 0 78px;text-align:right}
        .lb-caption{font-size:10.5px;line-height:1.5;color:var(--pc-text-3);margin:0}
        .lb-preview-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
        .lb-preview-card{position:relative;min-width:0;aspect-ratio:1.42;overflow:hidden;border:1px solid var(--pc-border-strong);border-radius:8px;background:#0c0b10}
        .lb-preview-image{display:block;width:100%;height:100%;object-fit:cover;object-position:center}
        .lb-preview-blur{position:absolute;inset:0;pointer-events:none;-webkit-backdrop-filter:blur(0);backdrop-filter:blur(0)}
        .lb-preview-darken{position:absolute;inset:0;background:#000;opacity:0;pointer-events:none;transition:opacity .12s ease}
        .lb-preview-label{position:absolute;left:8px;top:8px;padding:3px 7px;border-radius:5px;background:rgba(11,9,14,.82);border:1px solid rgba(255,255,255,.08);color:var(--pc-text);font-size:9.5px;font-weight:700;letter-spacing:.05em;pointer-events:none}
        @media(max-width:360px){.lb-preview-grid{gap:6px}.lb-preview-label{left:5px;top:5px;padding:2px 5px;font-size:9px}}
      `;
      function field(label,control){const wrap=el("div","");const l=el("div","lb-value-row");l.append(el("span","lb-heading",label),control);wrap.append(l);return wrap;}
      function makeToggle(key,label,desc){
        const row=el("label","lb-toggle-row"),copy=el("div","");copy.append(el("div","lb-heading",label),el("div","lb-caption",desc));
        const input=el("input","pc-toggle lb-toggle");input.type="checkbox";input.checked=state[key];input.addEventListener("change",()=>{state[key]=input.checked;refreshPreviews();send(true);});controls[key]=input;
        row.append(copy,input);
        return row;
      }
      function makeCoverage(key){
        const wrap=el("div","lb-coverage");
        for(const [value,label] of [["room","Room"],["chat","Chat"],["both","Both"]]){
          const b=el("button","pc-button pc-button--compact lb-choice",label);b.type="button";b.setAttribute("aria-pressed",String(state[key]===value));
          b.addEventListener("click",()=>{state[key]=value;for(const x of wrap.children)x.setAttribute("aria-pressed",String(x===b));refreshPreviews();send(true);});wrap.append(b);
        }return wrap;
      }
      function makePercent(key,label,max=100){
        const wrap=el("div","pc-control-field");const head=el("div","lb-value-row");head.append(el("span","lb-heading",label));
        const number=el("input","pc-input lb-number");number.type="number";number.min="0";number.max=String(max);number.step="1";number.value=String(state[key]);number.setAttribute("aria-label",label+" percentage");head.append(number);
        const range=el("input","pc-range lb-range");range.type="range";range.min="0";range.max=String(max);range.step="1";range.value=String(state[key]);range.setAttribute("aria-label",label);
        const set=v=>{const n=Math.max(0,Math.min(max,Math.round(Number(v)||0)));state[key]=n;range.value=String(n);number.value=String(n);refreshPreviews();};
        range.addEventListener("input",()=>{set(range.value);});range.addEventListener("change",()=>send(true));
        number.addEventListener("input",()=>{if(number.value!=="")set(number.value);});
        number.addEventListener("change",()=>{set(number.value);send(true);});
        wrap.append(head,range);return wrap;
      }
      const blur=el("section","pc-feature-card lb-card");
      const blurHead=el("div","pc-feature-head");blurHead.append(el("div","pc-feature-kicker","Visual overlay"),el("h2","pc-feature-title","Blur"));
      blur.append(blurHead,makeToggle("blurEnabled","Enable blur","Applies a backdrop blur to the selected area."),field("Coverage",makeCoverage("blurCoverage")),makePercent("blurStrength","Blur strength"));
      const previewSection=el("section","pc-feature-card lb-card lb-preview-section");
      const previewHead=el("div","pc-feature-head");previewHead.append(el("div","pc-feature-kicker","Preview"),el("h2","pc-feature-title","What the Puppet sees"));
      previewSection.append(previewHead);
      const previewGrid=el("div","lb-preview-grid");
      for(const [area,label,file] of [["room","ROOM","pc-blindness-room.webp"],["chat","CHAT","pc-blindness-chat.webp"]]){
        const card=el("div","lb-preview-card");
        const image=el("img","lb-preview-image");
        image.src=previewBase+file;
        image.alt=area==="room"?"Room view preview":"Chat view preview";
        image.loading="lazy";
        const blur=el("div","lb-preview-blur");
        const darken=el("div","lb-preview-darken");
        const tag=el("div","lb-preview-label",label);
        card.append(image,blur,darken,tag);
        image.addEventListener("load",refreshPreviews,{once:true});
        previewGrid.append(card);
        previews[area]={card,image,blur,darken};
      }
      previewSection.append(previewGrid,el("div","lb-caption","These previews mirror the selected Puppet's Room and Chat blur and blackout settings."));
      const blackout=el("section","pc-feature-card lb-card");
      const blackoutHead=el("div","pc-feature-head");blackoutHead.append(el("div","pc-feature-kicker","Visual overlay"),el("h2","pc-feature-title","Blackout"));
      blackout.append(blackoutHead,makeToggle("blackoutEnabled","Enable blackout","Adds a black overlay; percentage controls its opacity."),field("Coverage",makeCoverage("blackoutCoverage")),makePercent("blackoutOpacity","Blackout opacity"));
      root.append(target,blur,previewSection,blackout,status,el("p","pc-feature-note lb-caption","Effects remain active on the Puppet until changed or disabled by the Puppeteer. Overlays are click-through. Room/chat bounds use a fixed 50/50 screen split."));
      workspace.append(style,root);
      refreshPreviews();
      function payload(){return {...state};}
      function update(){
        const p=context.getSelectedParticipant();target.textContent=p?"Controlling: "+(p.label||p.id)+" · ID "+p.id:"No Puppet selected. Choose one on Dashboard or press Open Control in Tethering.";
        const disabled=!p||!p.bonded;for(const c of Object.values(controls))c.disabled=disabled;
      }
      function send(save){
        const p=context.getSelectedParticipant();if(!p||!p.bonded){status.textContent="Select a verified Puppet tether first.";return;}
        if(save)context.setSetting("state",payload(),p.id);
        status.textContent="Sending Blindness settings…";
        try{context.sendCommand("blindness.set",payload(),p.id);}catch(e){status.textContent="Could not send settings: "+(e.message||e);}
      }
      function load(p){
        selectedId=p?.id||null;lastBonded=!!p?.bonded;
        const saved=p?context.getSetting("state",null,p.id):null;
        Object.assign(state,{blurEnabled:false,blackoutEnabled:false,blurCoverage:"room",blackoutCoverage:"room",blurStrength:50,blackoutOpacity:100});
        if(saved){Object.assign(state,{blurEnabled:saved.blurEnabled===true,blackoutEnabled:saved.blackoutEnabled===true,blurCoverage:["room","chat","both"].includes(saved.blurCoverage)?saved.blurCoverage:"room",blackoutCoverage:["room","chat","both"].includes(saved.blackoutCoverage)?saved.blackoutCoverage:"room",blurStrength:Math.max(0,Math.min(100,Number(saved.blurStrength)||0)),blackoutOpacity:Math.max(0,Math.min(100,Number(saved.blackoutOpacity)||0))});}
        for(const k of Object.keys(controls))controls[k].checked=state[k];
        const ranges=root.querySelectorAll(".lb-range");const nums=root.querySelectorAll(".lb-number");
        ranges[0].value=String(state.blurStrength);nums[0].value=String(state.blurStrength);ranges[1].value=String(state.blackoutOpacity);nums[1].value=String(state.blackoutOpacity);
        for(const group of root.querySelectorAll(".lb-coverage")){const key=group===blur.querySelector(".lb-coverage")?"blurCoverage":"blackoutCoverage";for(const b of group.children)b.setAttribute("aria-pressed",String(b.textContent.toLowerCase()===state[key]));}
        update();
        refreshPreviews();
        if(!p)status.textContent="Choose a Puppet.";
        else if(!p.bonded)status.textContent="Puppet tether not verified. Settings will apply when connected.";
        else {
          const info=context.getControlStatus?.("blindness",p.id);
          status.textContent=!info||info.status==="none"?"No saved Blindness state on this Puppet yet.":
            info.status==="pending"?"Saved locally — pending delivery to the Puppet.":
            info.status==="failed"?"Last Blindness change failed: "+(info.error||"not applied")+".":
            info.label+" · revision "+info.revision+".";
        }
      }
      const off=context.onSelectionChange(load),offResponse=context.onResponse(m=>{
        if(m.command!=="blindness.set"||String(m.from)!==String(selectedId))return;
        status.textContent=m.status==="ok"?"Blindness settings saved and confirmed on Puppet.":
          ["queued","pending","timeout"].includes(m.status)?"Saved locally — pending delivery. Waiting for Puppet confirmation; delivery retries automatically.":
          "Could not apply Blindness: "+(m.error?.message||m.status);
      });
      const offStatus=context.onParticipantStatus(p=>{if(p?.id===selectedId&&!!p.bonded!==lastBonded)load(p);});
      load(context.getSelectedParticipant());
      return()=>{offStatus?.();off?.();offResponse?.();style.remove();};
    }
  });
  console.info("[Puppet Client Blindness] browser interface control registered.");
})();

/* ===== Puppet Client source: Features/Controls/Type.js ===== */
/* Puppet Client Type control: private on-screen typing task for the selected Puppet. */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientControlPanel) {
    console.error("[Puppet Client Type] Control panel is not loaded.");
    return;
  }

  ROOT.PuppetClientControlPanel.registerControl({
    id: "type",
    title: "Type",
    description: "Send a private on-screen sentence that the Puppet must type repeatedly.",
    keywords: ["type", "typing", "sentence", "repeat", "blackout", "screen", "task", "strict"],

    mount(context, workspace) {
      const state = { text: "", repetitions: 1, blackout: false, strict: false };
      let selectedId = null;
      let lastBonded = false;

      const make = (tag, className, value) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (value !== undefined) node.textContent = String(value);
        return node;
      };

      const style = make("style");
      style.textContent = `
      .pc-type{display:grid;gap:10px;min-width:0}
      .lt-card{display:grid;gap:10px;min-width:0}
      .lt-field{display:grid;gap:5px;min-width:0}
      .lt-field-label{font-size:11px;font-weight:600;color:var(--pc-text-2)}
      .lt-row{display:flex;align-items:center;justify-content:space-between;gap:12px}
      #pc-puppeteer .lt-number{width:100px;flex:0 0 100px}
      .lt-hint{font-size:10px;color:var(--pc-text-3);line-height:1.45}
      .lt-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 11px;background:var(--pc-surface-2);border:1px solid var(--pc-border);border-radius:8px;cursor:pointer}
      .lt-toggle-copy{display:grid;gap:3px;min-width:0}
      .lt-toggle-title{font-size:12px;font-weight:700;color:var(--pc-text)}
      .lt-toggle-description{font-size:10.5px;color:var(--pc-text-3);line-height:1.45}
      .lt-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
      .lt-actions .pc-button{min-height:34px}
      @media(max-width:420px){.lt-actions{grid-template-columns:1fr}#pc-puppeteer .lt-number{width:88px;flex-basis:88px}}
      `;

      const shell = make("div", "pc-feature pc-type");
      const target = make("div", "pc-control-target", "No Puppet selected.");
      const compose = make("section", "pc-feature-card lt-card");
      const composeHead = make("div", "pc-feature-head");
      composeHead.append(
        make("div", "pc-feature-kicker", "On-screen task"),
        make("h2", "pc-feature-title", "Typing task"),
        make("p", "pc-feature-desc", "Enter the sentence exactly as you want it displayed. Completion is detected automatically as the Puppet types; the sentence is never sent to game chat.")
      );
      compose.append(composeHead);

      const sentenceField = make("label", "lt-field");
      sentenceField.appendChild(make("span", "lt-field-label", "Sentence to type"));
      const sentence = make("textarea", "pc-textarea lt-sentence");
      sentence.rows = 3;
      sentence.maxLength = 2000;
      sentence.placeholder = "Write the sentence here…";
      sentence.setAttribute("aria-label", "Sentence the Puppet must type");
      sentence.spellcheck = false;
      sentenceField.appendChild(sentence);

      const repeatField = make("label", "lt-field");
      const repeatRow = make("div", "lt-row");
      const repeatCopy = make("div", "");
      repeatCopy.append(
        make("div", "lt-field-label", "Number of repetitions"),
        make("div", "lt-hint", "The same sentence must be entered this many times.")
      );
      const repetitions = make("input", "pc-input lt-number");
      repetitions.type = "number";
      repetitions.min = "1";
      repetitions.max = "100";
      repetitions.step = "1";
      repetitions.value = "1";
      repetitions.setAttribute("aria-label", "Number of repetitions");
      repeatRow.append(repeatCopy, repetitions);
      repeatField.appendChild(repeatRow);

      const blackoutRow = make("label", "lt-toggle-row");
      const blackoutCopy = make("span", "lt-toggle-copy");
      blackoutCopy.append(
        make("span", "lt-toggle-title", "Full-screen blackout"),
        make("span", "lt-toggle-description", "Makes the area behind the typing interface completely black.")
      );
      const blackout = make("input", "pc-toggle lt-toggle");
      blackout.type = "checkbox";
      blackoutRow.append(blackoutCopy, blackout);

      const strictRow = make("label", "lt-toggle-row");
      const strictCopy = make("span", "lt-toggle-copy");
      strictCopy.append(
        make("span", "lt-toggle-title", "Strict mode"),
        make("span", "lt-toggle-description", "One incorrect character immediately clears the Puppet's entry.")
      );
      const strictMode = make("input", "pc-toggle lt-toggle");
      strictMode.type = "checkbox";
      strictMode.setAttribute("aria-label", "Enable strict typing mode");
      strictRow.append(strictCopy, strictMode);

      compose.append(sentenceField, repeatField, blackoutRow, strictRow);

      const actions = make("div", "lt-actions");
      const sendButton = make("button", "pc-button pc-button--primary", "Send typing task");
      sendButton.type = "button";
      const clearButton = make("button", "pc-button", "Clear task");
      clearButton.type = "button";
      actions.append(sendButton, clearButton);

      const status = make("p", "pc-feature-status lt-status", "Choose a verified Puppet tether to begin.");
      const note = make("p", "pc-feature-note lt-note", "The Puppet sees a Puppet Client overlay, not a chat message. Exact matches complete automatically. In normal mode Enter clears the current entry; Strict mode clears it immediately after an incorrect character. You can also clear the whole task here.");
      shell.append(target, compose, actions, status, note);
      workspace.append(style, shell);

      function onlinePeer() {
        const peer = context.getSelectedParticipant();
        return peer?.bonded ? peer : null;
      }

      function update() {
        const peer = context.getSelectedParticipant();
        target.textContent = peer
          ? "Target Puppet: " + (peer.label || peer.id) + " · ID " + peer.id
          : "No Puppet selected. Choose one on Dashboard or press Open Control in Tethering.";

        sendButton.disabled = !peer?.bonded || !sentence.value.trim();
        clearButton.disabled = !peer?.bonded;
      }

      function readForm() {
        const text = String(sentence.value || "").replace(/\s+/g, " ").trim();
        const rawCount = Number(repetitions.value);
        const count = Number.isFinite(rawCount)
          ? Math.max(1, Math.min(100, Math.round(rawCount)))
          : 1;

        repetitions.value = String(count);
        state.text = text;
        state.repetitions = count;
        state.blackout = blackout.checked;
        state.strict = strictMode.checked;
        return {
          text,
          repetitions: count,
          blackout: state.blackout,
          strict: state.strict
        };
      }

      function sendTask() {
        const peer = onlinePeer();
        if (!peer) {
          status.textContent = "Select a verified Puppet tether on Dashboard first.";
          update();
          return;
        }

        const payload = readForm();
        if (!payload.text) {
          status.textContent = "Enter a sentence before sending the task.";
          update();
          sentence.focus();
          return;
        }

        status.textContent = "Sending typing task…";
        update();
        try {
          context.sendCommand("type.set", payload, peer.id);
        } catch (error) {
          status.textContent = "Could not send the typing task: " + (error.message || error);
        }
      }

      function clearTask() {
        const peer = onlinePeer();
        if (!peer) {
          status.textContent = "Select a verified Puppet tether on Dashboard first.";
          update();
          return;
        }

        status.textContent = "Clearing typing task…";
        try {
          context.sendCommand("type.clear", {}, peer.id);
        } catch (error) {
          status.textContent = "Could not clear the task: " + (error.message || error);
        }
      }

      function loadFor(peer) {
        selectedId = peer?.id || null;
        lastBonded = !!peer?.bonded;
        const record = peer ? context.getControlState?.("type", peer.id) : null;
        if (record && record.enabled && record.payload && typeof record.payload === "object") {
          sentence.value = typeof record.payload.text === "string" ? record.payload.text : sentence.value;
          repetitions.value = String(Number.isInteger(record.payload.repetitions) ? record.payload.repetitions : 1);
          blackout.checked = record.payload.blackout === true;
          strictMode.checked = record.payload.strict === true;
        }
        update();

        if (!peer) {
          status.textContent = "Choose a Puppet to configure Type.";
        } else if (peer.bonded) {
          const info = context.getControlStatus?.("type", peer.id);
          status.textContent = info && info.status !== "none"
            ? (info.status === "pending"
              ? "Saved locally — pending delivery to the Puppet."
              : info.status === "failed"
                ? "Last task change failed: " + (info.error || "not applied") + "."
                : info.label + " · revision " + info.revision + ".")
            : "Ready to send a typing task to this Puppet.";
        } else {
          status.textContent = "The Puppet tether is not verified. Type settings are ready when they reconnect.";
        }
      }

      sentence.addEventListener("input", update);
      repetitions.addEventListener("change", () => {
        const value = Number(repetitions.value);
        repetitions.value = String(Number.isFinite(value)
          ? Math.max(1, Math.min(100, Math.round(value)))
          : 1);
        update();
      });
      blackout.addEventListener("change", update);
      sendButton.addEventListener("click", sendTask);
      clearButton.addEventListener("click", clearTask);

      const offSelection = context.onSelectionChange(loadFor);
      const offResponse = context.onResponse(message => {
        if (String(message.from) !== String(selectedId)) return;
        const pendingStatus = ["queued", "pending", "timeout"].includes(message.status)
          ? "Saved locally — pending delivery. Waiting for Puppet confirmation; delivery retries automatically."
          : null;
        if (message.command === "type.set") {
          status.textContent = message.status === "ok"
            ? "Typing task saved, confirmed and active on the Puppet's screen."
            : pendingStatus || "Puppet could not start the task: " +
              (message.error?.message || message.status || "unknown error");
        } else if (message.command === "type.clear") {
          status.textContent = message.status === "ok"
            ? "Typing task cleared and saved as disabled."
            : pendingStatus || "Puppet could not clear the task: " +
              (message.error?.message || message.status || "unknown error");
        }
      });

      loadFor(context.getSelectedParticipant());

      const offStatus = context.onParticipantStatus(peer => {
        if (peer?.id === selectedId && !!peer.bonded !== lastBonded) {
          loadFor(peer);
        }
      });

      return () => {
        offStatus?.();
        offSelection?.();
        offResponse?.();
        style.remove();
      };
    }
  });

  console.info("[Puppet Client Type] browser interface control registered.");
})();

/* ===== Puppet Client source: Features/Controls/Words.js ===== */
/* Puppet Client Words control: configure a Puppet's chat word allowance. */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientControlPanel) {
    console.error("[Puppet Client Words] Control panel is not loaded.");
    return;
  }

  ROOT.PuppetClientControlPanel.registerControl({
    id: "words",
    title: "Words",
    description: "Set and monitor the Puppet's remaining chat word allowance.",
    keywords: ["words", "word count", "allowance", "chat", "communication", "limit"],

    mount(context, workspace) {
      let selectedId = null;
      let selectedBonded = false;
      let currentWords = null;

      const make = (tag, className, value) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (value !== undefined) node.textContent = String(value);
        return node;
      };

      const style = make("style");
      style.textContent = `
      .pc-words{display:grid;gap:10px;min-width:0}
      .lw-card{display:grid;gap:10px;min-width:0}
      .lw-field{display:grid;gap:5px;min-width:0}
      .lw-label{font-size:11px;font-weight:600;color:var(--pc-text-2)}
      .lw-input{font-size:14px;font-weight:600}
      .lw-stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
      .lw-stat{padding:11px 10px;background:var(--pc-surface-2);border:1px solid var(--pc-border);border-radius:8px;text-align:center;min-width:0}
      .lw-stat-label{display:block;color:var(--pc-text-3);font-size:9.5px;text-transform:uppercase;letter-spacing:.09em;font-weight:700;margin-bottom:4px}
      .lw-stat-value{display:block;color:var(--pc-accent-text);font-size:23px;line-height:1.1;font-weight:700;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
      .lw-progress{height:6px;overflow:hidden;border-radius:99px;background:var(--pc-surface-active)}
      .lw-progress-fill{height:100%;width:0;border-radius:99px;background:var(--pc-accent);transition:width .18s ease}
      .lw-lock{padding:9px 11px;border-radius:8px;border:1px solid var(--pc-border);background:var(--pc-surface-2);color:var(--pc-text-2);font-size:10.5px;font-weight:600;line-height:1.45}
      .lw-lock-active{border-color:var(--pc-warning-border);background:var(--pc-warning-bg);color:var(--pc-warning)}
      .lw-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
      .lw-actions .pc-button{min-height:34px}
      @media(max-width:420px){.lw-actions{grid-template-columns:1fr}}
      `;

      const shell = make("div", "pc-feature pc-words");
      const target = make("div", "pc-control-target", "No Puppet selected.");
      const compose = make("section", "pc-feature-card lw-card");
      const composeHead = make("div", "pc-feature-head");
      composeHead.append(
        make("div", "pc-feature-kicker", "Chat limit"),
        make("h2", "pc-feature-title", "Word allowance"),
        make("p", "pc-feature-desc", "Set how many words the Puppet may send in chat. Regular messages, whispers, and spoken /me, /action or /do text are counted once. When the allowance reaches zero, Puppet Client automatically activates Sedate's existing Block outgoing communication restriction.")
      );
      compose.append(composeHead);

      const field = make("label", "lw-field");
      field.appendChild(make("span", "lw-label", "Words allowed"));
      const input = make("input", "pc-input lw-input");
      input.type = "number";
      input.min = "0";
      input.max = "1000000";
      input.step = "1";
      input.placeholder = "Enter a word allowance";
      input.setAttribute("aria-label", "Word allowance");
      field.appendChild(input);
      compose.appendChild(field);

      const stats = make("div", "lw-stats");
      const remainingCard = make("div", "lw-stat");
      const remainingLabel = make("span", "lw-stat-label", "Words remaining");
      const remainingValue = make("strong", "lw-stat-value", "—");
      remainingCard.append(remainingLabel, remainingValue);
      const totalCard = make("div", "lw-stat");
      const totalLabel = make("span", "lw-stat-label", "Allowance");
      const totalValue = make("strong", "lw-stat-value", "—");
      totalCard.append(totalLabel, totalValue);
      stats.append(remainingCard, totalCard);

      const progress = make("div", "lw-progress");
      const progressFill = make("div", "lw-progress-fill");
      progress.appendChild(progressFill);
      const lock = make("div", "lw-lock", "Automatic communication lock: inactive");
      compose.append(stats, progress, lock);

      const actions = make("div", "lw-actions");
      const setButton = make("button", "pc-button pc-button--primary", "Set word allowance");
      setButton.type = "button";
      const clearButton = make("button", "pc-button", "Clear word count");
      clearButton.type = "button";
      actions.append(setButton, clearButton);

      const status = make("p", "pc-feature-status lw-status", "Choose a verified Puppet tether to begin.");
      const note = make("p", "pc-feature-note lw-note", "Regular chat, whisper text and spoken /me, /action or /do text are counted; utility commands and Puppet Client's hidden control traffic are not. A manual Sedate communication lock remains independent and is not removed when the word counter is cleared.");
      shell.append(target, compose, actions, status, note);
      workspace.append(style, shell);

      function validLimit() {
        const raw = String(input.value || "").trim();
        if (!raw) return null;
        const value = Number(raw);
        if (!Number.isSafeInteger(value) || value < 0 || value > 1000000) return null;
        return value;
      }

      function updateButtons() {
        setButton.disabled = !selectedBonded || validLimit() === null;
        clearButton.disabled = !selectedBonded;
      }

      function renderWords(snapshot) {
        currentWords = snapshot && typeof snapshot === "object" ? snapshot : null;
        if (!currentWords || currentWords.enabled !== true) {
          remainingValue.textContent = "—";
          totalValue.textContent = "—";
          progressFill.style.width = "0%";
          lock.textContent = "Automatic communication lock: inactive";
          lock.classList.remove("lw-lock-active");
          return;
        }

        const total = Number.isSafeInteger(currentWords.total) ? currentWords.total : 0;
        const remaining = Number.isSafeInteger(currentWords.remaining)
          ? Math.max(0, currentWords.remaining)
          : 0;
        remainingValue.textContent = String(remaining);
        totalValue.textContent = String(total);
        progressFill.style.width = total > 0
          ? (Math.max(0, Math.min(100, (remaining / total) * 100)) + "%")
          : "0%";

        const locked = currentWords.locked === true || remaining === 0;
        lock.textContent = locked
          ? "Automatic communication lock: ACTIVE"
          : "Automatic communication lock: inactive";
        lock.classList.toggle("lw-lock-active", locked);
      }

      function renderPeer(peer) {
        const snapshot = peer?.metadata?.words || null;
        renderWords(snapshot);

        if (snapshot?.enabled === true) {
          const remaining = Number.isSafeInteger(snapshot.remaining)
            ? Math.max(0, snapshot.remaining)
            : 0;
          status.textContent = remaining === 0 || snapshot.locked === true
            ? "Word allowance exhausted. Sedate's automatic communication lock is active."
            : remaining + " words remaining.";
        } else {
          status.textContent = "No active word allowance.";
        }
      }

      function loadFor(peer) {
        selectedId = peer?.id || null;
        selectedBonded = !!peer?.bonded;
        target.textContent = peer
          ? "Target Puppet: " + (peer.label || peer.id) + " · ID " + peer.id
          : "No Puppet selected. Choose one on Dashboard or press Open Control in Tethering.";
        renderPeer(peer);
        updateButtons();

        if (!peer) {
          status.textContent = "Choose a Puppet to configure Words.";
        } else if (peer.bonded) {
          if (!currentWords) {
            const info = context.getControlStatus?.("words", peer.id);
            if (info && info.status === "pending") {
              status.textContent = "Saved locally — pending delivery to the Puppet.";
              return;
            }
            if (info && info.status === "failed") {
              status.textContent = "Last Words change failed: " + (info.error || "not applied") + ".";
              return;
            }
          }
          status.textContent = currentWords?.enabled
            ? (currentWords.locked || currentWords.remaining === 0
              ? "Word allowance exhausted. Sedate's automatic communication lock is active."
              : currentWords.remaining + " words remaining.")
            : (context.getControlStatus?.("words", peer.id)?.label || "Saved on Puppet — disabled") + ".";
        } else {
          status.textContent = "The Puppet tether is not verified.";
        }
      }

      function setAllowance() {
        const peer = context.getSelectedParticipant();
        const limit = validLimit();
        if (!peer?.bonded) {
          status.textContent = "Select a verified Puppet tether on Dashboard first.";
          return;
        }
        if (limit === null) {
          status.textContent = "Enter a whole number from 0 to 1,000,000.";
          input.focus();
          return;
        }

        status.textContent = "Setting word allowance…";
        try {
          context.sendCommand("words.set", { limit }, peer.id);
        } catch (error) {
          status.textContent = "Could not set the word allowance: " + (error.message || error);
        }
      }

      function clearAllowance() {
        const peer = context.getSelectedParticipant();
        if (!peer?.bonded) {
          status.textContent = "Select a verified Puppet tether on Dashboard first.";
          return;
        }

        status.textContent = "Clearing word allowance…";
        try {
          context.sendCommand("words.clear", {}, peer.id);
        } catch (error) {
          status.textContent = "Could not clear the word allowance: " + (error.message || error);
        }
      }

      input.addEventListener("input", updateButtons);
      setButton.addEventListener("click", setAllowance);
      clearButton.addEventListener("click", clearAllowance);

      const offSelection = context.onSelectionChange(loadFor);
      const offResponse = context.onResponse(message => {
        if (String(message.from) !== String(selectedId)) return;
        if (message.command === "words.set" || message.command === "words.clear") {
          if (message.status === "ok") {
            renderWords(message.result);
            status.textContent = message.result?.enabled
              ? (message.result.locked
                ? "Allowance set to zero. Sedate's communication lock is active."
                : message.result.remaining + " words remaining.")
              : "Word counter cleared. Any manual Sedate lock is unchanged.";
          } else if (["queued", "pending", "timeout"].includes(message.status)) {
            status.textContent = "Saved locally — pending delivery. Waiting for Puppet confirmation; delivery retries automatically.";
          } else {
            status.textContent = "Puppet could not update Words: " +
              (message.error?.message || message.status || "unknown error");
          }
        }
      });

      loadFor(context.getSelectedParticipant());

      const offStatus = context.onParticipantStatus(peer => {
        const peerId = peer?.id || null;
        if (peerId !== selectedId) return;
        if (!!peer?.bonded !== selectedBonded) {
          loadFor(peer);
          return;
        }
        if (peer) {
          renderPeer(peer);
          updateButtons();
        }
      });

      return () => {
        offStatus?.();
        offSelection?.();
        offResponse?.();
        style.remove();
      };
    }
  });

  console.info("[Puppet Client Words] browser interface control registered.");
})();

/* ===== Puppet Client source: Features/Controls/Text-Overlay.js ===== */
/* Puppet Client Text Overlay control: compose locally, save reusable overlays and apply only after explicit confirmation. */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientControlPanel) {
    console.error("[Puppet Client Text Overlay] Control panel is unavailable.");
    return;
  }
  const SHARED = ROOT.PuppetClientTextOverlayShared;
  if (!SHARED) {
    console.error("[Puppet Client Text Overlay] Shared Text Overlay schema is unavailable.");
    return;
  }

  const MAX_TEXT_CHARS = SHARED.MAX_TEXT_CHARS;
  const MAX_SAVED_OVERLAYS = 20;
  const MAX_NAME_CHARS = 40;
  const defaults = SHARED.defaults;
  const normalise = SHARED.normaliseOverlay;

  function derivedName(text) {
    const line = String(text || "").split(/\r?\n/).map(part => part.trim()).find(Boolean) || "Overlay";
    const chars = Array.from(line);
    return chars.length > 28 ? chars.slice(0, 28).join("") + "…" : line;
  }

  ROOT.PuppetClientControlPanel.registerControl({
    id: "text-overlay",
    title: "Text Overlay",
    description: "Design a message, save reusable overlays and display one on the selected Puppet's screen.",
    keywords: ["text", "overlay", "screen", "message", "font", "colour", "color", "position", "saved", "preset", "template"],

    mount(context, workspace) {
      let selectedId = null;
      let selectedBonded = false;
      let confirmed = defaults();
      let draft = defaults();
      let dirty = false;
      let pending = null;
      const pendingBlocked = () => !!pending && !pending.timedOut && !pending.queued;
      let syncRequestedFor = null;
      let remoteKnown = false;
      let editingId = null;
      let deleteArmedId = null;
      let deleteArmedTimer = null;
      let saved = loadLibrary();
      let savedCounter = 0;
      const savedActionButtons = [];
      let watermarkDraft = SHARED.watermarkDefaults();
      let confirmedWatermark = SHARED.watermarkDefaults();
      let watermarkKnown = false;
      let watermarkUnsupported = false;
      let watermarkSyncRequestedFor = null;
      let watermarkPreviewVisible = false;
      const make = (tag, className, value) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (value !== undefined) node.textContent = String(value);
        return node;
      };

      const style = make("style");
      style.textContent = `
      .pc-text-overlay-control{display:grid;gap:10px;color:var(--pc-text);min-width:0}
      .lto-modebar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
      .lto-segment{display:inline-flex;padding:3px;gap:2px;background:var(--pc-bg-sidebar);border:1px solid var(--pc-border);border-radius:8px}
      .lto-segment-btn{appearance:none;border:1px solid transparent;background:transparent;color:var(--pc-text-2);font:600 11.5px/1 var(--pc-font);padding:7px 12px;min-height:28px;border-radius:6px;cursor:pointer;transition:background var(--pc-ease),color var(--pc-ease),border-color var(--pc-ease)}
      .lto-segment-btn:hover{color:var(--pc-text);background:var(--pc-surface-2)}
      .lto-segment-btn[aria-selected="true"]{background:var(--pc-surface-active);border-color:var(--pc-border-accent);color:var(--pc-accent-soft)}
      .lto-segment-btn:focus-visible{outline:none;box-shadow:var(--pc-ring)}
      .lto-mode-panel{display:grid;gap:10px;min-width:0}
      .lto-mode-panel[hidden]{display:none}
      .lto-card{display:grid;gap:10px;padding:13px;background:var(--pc-surface-1);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);min-width:0}
      .lto-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
      .lto-heading{font-size:13px;font-weight:700;color:var(--pc-text);line-height:1.3}
      .lto-heading-row{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
      .lto-kicker{font-size:9.5px;font-weight:700;letter-spacing:.09em;text-transform:uppercase;color:var(--pc-accent);margin-bottom:3px}
      .lto-caption{font-size:10.5px;line-height:1.5;color:var(--pc-text-3);margin:0}
      .lto-group{display:grid;gap:8px;min-width:0;padding-top:10px;border-top:1px solid var(--pc-border)}
      .lto-group:first-child{padding-top:0;border-top:0}
      .lto-group-title{font-size:9.5px;font-weight:700;letter-spacing:.09em;text-transform:uppercase;color:var(--pc-text-3)}
      .lto-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;min-width:0}
      .lto-field{display:grid;gap:5px;min-width:0}
      .lto-field-full{grid-column:1/-1}
      .lto-label{font-size:11px;font-weight:600;color:var(--pc-text-2)}
      .lto-text{min-height:76px;resize:vertical;white-space:pre-wrap}
      .lto-value-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
      .lto-value{font-size:10.5px;color:var(--pc-accent-text);font-variant-numeric:tabular-nums;font-weight:600}
      .lto-preview{position:relative;width:100%;max-width:420px;aspect-ratio:16/9;margin-inline:auto;overflow:hidden;background:#000;border:1px solid var(--pc-border-strong);border-radius:8px}
      .lto-preview-text{position:absolute;max-width:90%;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.2;font-weight:600;pointer-events:none;user-select:none}
      .lto-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 11px;background:var(--pc-surface-2);border:1px solid var(--pc-border);border-radius:8px}
      .lto-toggle-copy{display:grid;gap:3px;min-width:0}
      .lto-toggle-title{font-size:12px;font-weight:700;color:var(--pc-text)}
      .lto-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
      .lto-actions .pc-button{min-height:34px}
      .lto-status{min-height:17px;margin:0;color:var(--pc-text-2);font-size:11px;line-height:1.5}
      .lto-statusbar{padding:2px 1px 0}
      .lto-confirmed{padding:8px 10px;background:var(--pc-bg-sidebar);border:1px solid var(--pc-border);border-left:2px solid var(--pc-border-accent);border-radius:var(--pc-radius-sm);color:var(--pc-text-2);font-size:10.5px;line-height:1.5;overflow-wrap:anywhere}
      .lto-edit-hint{font-size:10.5px;color:var(--pc-accent-text);margin:0}
      .lto-saved-list{display:grid;gap:2px;max-height:190px;overflow:auto;padding:2px}
      .lto-saved-row{display:flex;align-items:center;gap:6px;min-width:0;padding:5px 4px;border-top:1px solid var(--pc-border);border-radius:6px}
      .lto-saved-row:first-child{border-top:0}
      .lto-saved-row:hover{background:var(--pc-surface-2)}
      .lto-saved-row.editing{background:var(--pc-surface-active)}
      .lto-saved-name{flex:1 1 auto;min-width:0;text-align:left;background:transparent;border:0;padding:4px 6px;color:var(--pc-text);font:600 11.5px/1.3 var(--pc-font);cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-radius:5px;transition:background var(--pc-ease),color var(--pc-ease)}
      .lto-saved-name:hover{background:var(--pc-surface-3);color:var(--pc-accent-soft)}
      .lto-saved-name:focus-visible{outline:none;box-shadow:var(--pc-ring)}
      .lto-saved-actions{display:flex;gap:4px;flex:0 0 auto}
      .lto-mini{min-height:24px!important;padding:0 7px!important;font-size:10px!important}
      .lto-saved-empty{font-size:11px;color:var(--pc-text-3);padding:4px 2px;margin:0}
      .lto-advanced{border:1px solid var(--pc-border);border-radius:8px;padding:9px 11px;background:var(--pc-bg-sidebar);display:grid;gap:8px}
      .lto-advanced-title{font-size:11px;font-weight:600;color:var(--pc-text);cursor:pointer;user-select:none;list-style:none;display:flex;align-items:center;justify-content:space-between;gap:8px}
      .lto-advanced-title::-webkit-details-marker{display:none}
      .lto-advanced-title::after{content:"+";color:var(--pc-accent-text);font-size:13px;font-weight:700;line-height:1}
      .lto-advanced[open] .lto-advanced-title::after{content:"−"}
      .lto-advanced .lto-group-title{display:none}
      .lto-advanced-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}
      .lto-wm-actions{grid-template-columns:repeat(3,minmax(0,1fr))}
      .lto-watermark-groups{display:grid;gap:10px;min-width:0}
      .lto-watermark-sub{display:grid;gap:7px;min-width:0;padding-top:10px;border-top:1px solid var(--pc-border)}
      .lto-watermark-sub:first-child{padding-top:0;border-top:0}
      .lto-watermark-preview{position:relative;width:100%;max-width:420px;aspect-ratio:16/9;margin-inline:auto;overflow:hidden;background:#000;border:1px solid var(--pc-border-strong);border-radius:8px}
      .lto-watermark-preview[hidden]{display:none}
      .lto-watermark-preview-layer{will-change:transform}
      @media(max-width:420px){.lto-fields,.lto-advanced-grid{grid-template-columns:1fr}.lto-actions,.lto-wm-actions{grid-template-columns:1fr 1fr}.lto-card{padding:11px}.lto-saved-row{flex-wrap:wrap}.lto-saved-actions{margin-left:6px}}
      `;

      const shell = make("div", "pc-text-overlay-control");
      const target = make("div", "pc-control-target", "No Puppet selected.");

      // Two-mode workspace: Messages and Watermark keep independent state.
      const modeBar = make("div", "lto-modebar");
      const segment = make("div", "lto-segment");
      segment.setAttribute("role", "tablist");
      segment.setAttribute("aria-label", "Text Overlay mode");
      const messagesTab = make("button", "lto-segment-btn", "Messages");
      messagesTab.type = "button";
      messagesTab.setAttribute("role", "tab");
      messagesTab.setAttribute("aria-selected", "true");
      const watermarkTab = make("button", "lto-segment-btn", "Watermark");
      watermarkTab.type = "button";
      watermarkTab.setAttribute("role", "tab");
      watermarkTab.setAttribute("aria-selected", "false");
      segment.append(messagesTab, watermarkTab);
      modeBar.append(segment, make("span", "lto-caption", "Messages and watermark are independent."));
      const messagesPanel = make("div", "lto-mode-panel");
      const watermarkPanel = make("div", "lto-mode-panel");
      watermarkPanel.hidden = true;
      function setMode(mode) {
        const showWatermark = mode === "watermark";
        messagesPanel.hidden = showWatermark;
        watermarkPanel.hidden = !showWatermark;
        messagesTab.setAttribute("aria-selected", String(!showWatermark));
        watermarkTab.setAttribute("aria-selected", String(showWatermark));
        messagesTab.tabIndex = showWatermark ? -1 : 0;
        watermarkTab.tabIndex = showWatermark ? 0 : -1;
        if (showWatermark) renderWatermarkPreview();
      }
      messagesTab.addEventListener("click", () => setMode("messages"));
      watermarkTab.addEventListener("click", () => setMode("watermark"));
      segment.addEventListener("keydown", event => {
        if (!event || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
        const next = event.key === "ArrowRight" ? (watermarkTab.getAttribute("aria-selected") === "true" ? "messages" : "watermark") : (messagesTab.getAttribute("aria-selected") === "true" ? "watermark" : "messages");
        setMode(next);
        (next === "watermark" ? watermarkTab : messagesTab).focus?.();
      });

      const compose = make("section", "lto-card lto-editor");
      const composeHead = make("div", "lto-card-head");
      const composeTitle = make("div");
      composeTitle.append(make("div", "lto-kicker", "Message editor"), make("div", "lto-heading", "Message"));
      composeHead.appendChild(composeTitle);
      compose.appendChild(composeHead);
      compose.appendChild(make("p", "lto-caption", "Write and design the text here. The preview is local; nothing is sent to the Puppet until you turn the overlay on or press Apply."));

      const nameField = make("label", "lto-field");
      nameField.appendChild(make("span", "lto-label", "Overlay name (optional)"));
      const nameInput = make("input", "pc-input lto-input");
      nameInput.type = "text";
      nameInput.maxLength = MAX_NAME_CHARS;
      nameInput.placeholder = "Example: Short reminder";
      nameInput.setAttribute("aria-label", "Saved overlay name");
      nameField.appendChild(nameInput);

      const textField = make("label", "lto-field");
      textField.appendChild(make("span", "lto-label", "Text (maximum " + MAX_TEXT_CHARS + " characters)"));
      const textInput = make("textarea", "pc-textarea lto-text");
      textInput.rows = 3;
      textInput.maxLength = MAX_TEXT_CHARS;
      textInput.placeholder = "Write the text to display on the Puppet's screen…";
      textInput.setAttribute("aria-label", "Text Overlay message");
      textField.appendChild(textInput);
      const counter = make("span", "lto-caption", "0 / " + MAX_TEXT_CHARS);
      textField.appendChild(counter);

      const fields = make("div", "lto-fields");
      const colorField = make("label", "lto-field");
      colorField.appendChild(make("span", "lto-label", "Text colour"));
      const colorInput = make("input", "pc-input lto-input");
      colorInput.type = "color";
      colorInput.value = draft.color;
      colorInput.setAttribute("aria-label", "Text colour");
      colorField.appendChild(colorInput);

      const fontField = make("label", "lto-field");
      fontField.appendChild(make("span", "lto-label", "Font"));
      const fontInput = make("select", "pc-select lto-select");
      for (const [value, label] of [
        ["system", "System Sans"],
        ["arial", "Arial"],
        ["serif", "Georgia Serif"],
        ["mono", "Monospace"],
        ["rounded", "Trebuchet"]
      ]) {
        const option = make("option", "", label);
        option.value = value;
        fontInput.appendChild(option);
      }
      fontField.appendChild(fontInput);
      fields.append(colorField, fontField);

      const sizeField = make("label", "lto-field");
      const sizeHead = make("div", "lto-value-row");
      sizeHead.append(make("span", "lto-label", "Font size (screen height)"));
      const sizeValue = make("span", "lto-value", "4.0%");
      sizeHead.appendChild(sizeValue);
      const sizeInput = make("input", "pc-range lto-range");
      sizeInput.type = "range";
      sizeInput.min = "1";
      sizeInput.max = "10";
      sizeInput.step = "0.1";
      sizeField.append(sizeHead, sizeInput);

      const positionField = make("label", "lto-field");
      positionField.appendChild(make("span", "lto-label", "Placement"));
      const positionInput = make("select", "pc-select lto-select");
      for (const [value, label] of [
        ["top-left", "Top left"], ["top-center", "Top centre"], ["top-right", "Top right"],
        ["middle-left", "Middle left"], ["center", "Centre"], ["middle-right", "Middle right"],
        ["bottom-left", "Bottom left"], ["bottom-center", "Bottom centre"], ["bottom-right", "Bottom right"]
      ]) {
        const option = make("option", "", label);
        option.value = value;
        positionInput.appendChild(option);
      }
      positionField.appendChild(positionInput);

      const horizontalField = make("label", "lto-field");
      const horizontalHead = make("div", "lto-value-row");
      horizontalHead.append(make("span", "lto-label", "Fine horizontal adjustment"), make("span", "lto-value", "0%"));
      const horizontalValue = horizontalHead.lastChild;
      const horizontalInput = make("input", "pc-range lto-range");
      horizontalInput.type = "range";
      horizontalInput.min = "-20";
      horizontalInput.max = "20";
      horizontalInput.step = "1";
      horizontalField.append(horizontalHead, horizontalInput);

      const verticalField = make("label", "lto-field");
      const verticalHead = make("div", "lto-value-row");
      verticalHead.append(make("span", "lto-label", "Fine vertical adjustment"), make("span", "lto-value", "0%"));
      const verticalValue = verticalHead.lastChild;
      const verticalInput = make("input", "pc-range lto-range");
      verticalInput.type = "range";
      verticalInput.min = "-20";
      verticalInput.max = "20";
      verticalInput.step = "1";
      verticalField.append(verticalHead, verticalInput);

      // Advanced appearance settings stay collapsed so the main form stays compact.
      const advanced = make("details", "lto-advanced");
      advanced.appendChild(make("summary", "lto-advanced-title", "Advanced appearance"));
      advanced.appendChild(make("p", "lto-caption", "Opacity, weight, alignment, spacing, wrapping, outline and background. Defaults are applied when a field is missing."));
      const advancedGrid = make("div", "lto-advanced-grid");

      function rangeControl(labelText, min, max, step, ariaLabel, initialText) {
        const field = make("label", "lto-field");
        const head = make("div", "lto-value-row");
        head.appendChild(make("span", "lto-label", labelText));
        const value = make("span", "lto-value", initialText);
        head.appendChild(value);
        const input = make("input", "pc-range lto-range");
        input.type = "range";
        input.min = String(min);
        input.max = String(max);
        input.step = String(step);
        input.setAttribute("aria-label", ariaLabel);
        field.append(head, input);
        return { field, input, value };
      }

      function selectControl(labelText, ariaLabel, options) {
        const field = make("label", "lto-field");
        field.appendChild(make("span", "lto-label", labelText));
        const input = make("select", "pc-select lto-select");
        input.setAttribute("aria-label", ariaLabel);
        for (const [value, label] of options) {
          const option = make("option", "", label);
          option.value = value;
          input.appendChild(option);
        }
        field.appendChild(input);
        return { field, input };
      }

      const opacity = rangeControl("Opacity", 10, 100, 1, "Text opacity", "100%");
      const weight = selectControl("Font weight", "Font weight", [
        ["normal", "Normal"], ["semibold", "Semi-bold"], ["bold", "Bold"]
      ]);
      const align = selectControl("Text alignment", "Text alignment", [
        ["auto", "Auto (follow placement)"], ["left", "Left"], ["center", "Centre"], ["right", "Right"]
      ]);
      const lineHeight = rangeControl("Line spacing", 1, 2, 0.05, "Line spacing", "1.20");
      const letterSpacing = rangeControl("Letter spacing", 0, 12, 0.5, "Letter spacing", "0px");
      const maxWidth = rangeControl("Maximum width", 30, 100, 1, "Maximum text width", "90%");
      const effect = selectControl("Outline or shadow", "Text outline or shadow", [
        ["none", "None"], ["shadow", "Soft shadow"], ["outline", "Outline"]
      ]);
      const background = rangeControl("Background darkness", 0, 80, 1, "Background darkness", "0%");

      advancedGrid.append(opacity.field, weight.field, align.field, lineHeight.field,
        letterSpacing.field, maxWidth.field, effect.field, background.field);
      advanced.appendChild(advancedGrid);

      const contentGroup = make("div", "lto-group");
      contentGroup.append(make("div", "lto-group-title", "Content"), nameField, textField);
      const appearanceGroup = make("div", "lto-group");
      appearanceGroup.append(make("div", "lto-group-title", "Appearance"), fields, sizeField);
      const layoutGroup = make("div", "lto-group");
      layoutGroup.append(make("div", "lto-group-title", "Position & layout"), positionField, horizontalField, verticalField);
      compose.append(contentGroup, appearanceGroup, layoutGroup, advanced);

      // Compact saved overlay list.
      const savedCard = make("section", "lto-card lto-saved");
      const savedHead = make("div", "lto-heading-row");
      const savedTitle = make("div");
      savedTitle.append(make("div", "lto-kicker", "Library"), make("div", "lto-heading", "Saved overlays"));
      savedHead.appendChild(savedTitle);
      const savedHeadActions = make("span", "lto-saved-actions");
      const newOverlayButton = make("button", "pc-button pc-button--compact", "New");
      newOverlayButton.type = "button";
      newOverlayButton.title = "Start a new saved overlay";
      const saveOverlayButton = make("button", "pc-button pc-button--primary pc-button--compact", "Save new");
      saveOverlayButton.type = "button";
      saveOverlayButton.title = "Save the current text and settings as a reusable overlay";
      savedHeadActions.append(newOverlayButton, saveOverlayButton);
      savedHead.appendChild(savedHeadActions);
      const editHint = make("p", "lto-edit-hint", "");
      editHint.hidden = true;
      const savedList = make("div", "lto-saved-list");
      savedCard.append(savedHead, editHint, savedList,
        make("p", "lto-caption", "Click a name to load it, Edit to change it, or Apply to send it to the selected Puppet."));

      const previewCard = make("section", "lto-card");
      const previewHead = make("div", "lto-card-head");
      const previewTitle = make("div");
      previewTitle.append(make("div", "lto-kicker", "Preview & activation"), make("div", "lto-heading", "Live preview"));
      previewHead.appendChild(previewTitle);
      previewCard.appendChild(previewHead);
      const preview = make("div", "lto-preview");
      const previewText = make("div", "lto-preview-text");
      preview.appendChild(previewText);
      previewCard.append(preview, make("p", "lto-caption", "Black 16:9 screen preview. The text is scaled to the preview and mirrors the Puppet's screen-relative size and placement."));

      const liveRow = make("label", "lto-toggle-row");
      const liveCopy = make("span", "lto-toggle-copy");
      liveCopy.append(make("span", "lto-toggle-title", "Overlay on Puppet"));
      liveCopy.append(make("span", "lto-caption", "The switch changes only after the Puppet confirms it."));
      const liveToggle = make("input", "pc-toggle lto-toggle");
      liveToggle.type = "checkbox";
      liveToggle.title = "Turn the overlay on with the current text, or turn it off";
      liveToggle.setAttribute("aria-label", "Turn Text Overlay on or off");
      liveRow.append(liveCopy, liveToggle);

      const actions = make("div", "lto-actions");
      const applyButton = make("button", "pc-button pc-button--primary", "Apply");
      applyButton.type = "button";
      applyButton.title = "Send the edited text and settings to the switched-on overlay";
      const clearButton = make("button", "pc-button", "Clear");
      clearButton.type = "button";
      clearButton.title = "Turn the overlay off and clear the Puppet's overlay text";
      actions.append(applyButton, clearButton);

      const confirmedLabel = make("div", "lto-confirmed", "Puppet state has not been received yet.");
      confirmedLabel.setAttribute("aria-live", "polite");
      previewCard.append(liveRow, actions, confirmedLabel);

      // Full-screen repeating watermark: independent from the normal Text Overlay.
      const watermarkCard = make("section", "lto-card lto-watermark");
      const watermarkHead = make("div", "lto-card-head");
      const watermarkTitle = make("div");
      watermarkTitle.append(make("div", "lto-kicker", "Screen pattern"), make("div", "lto-heading", "Screen watermark"));
      watermarkHead.appendChild(watermarkTitle);
      watermarkCard.append(
        watermarkHead,
        make("p", "lto-caption", "A repeating text pattern across the Puppet's whole game screen. It is separate from the normal Text Overlay, never blocks game clicks and stays below the Puppet Client menu.")
      );
      const wmGrid = make("div", "lto-watermark-groups");
      const wmTextField = make("label", "lto-field lto-field-full");
      wmTextField.appendChild(make("span", "lto-label", "Watermark text (maximum " + SHARED.MAX_WATERMARK_TEXT_CHARS + " characters)"));
      const wmTextInput = make("input", "pc-input lto-input");
      wmTextInput.type = "text";
      wmTextInput.maxLength = SHARED.MAX_WATERMARK_TEXT_CHARS;
      wmTextInput.placeholder = "PUPPET CLIENT TEST";
      wmTextInput.setAttribute("aria-label", "Watermark text");
      const wmCounter = make("span", "lto-caption", "0 / " + SHARED.MAX_WATERMARK_TEXT_CHARS);
      wmTextField.append(wmTextInput, wmCounter);
      const wmColorField = make("label", "lto-field");
      wmColorField.appendChild(make("span", "lto-label", "Watermark colour"));
      const wmColorInput = make("input", "pc-input lto-input");
      wmColorInput.type = "color";
      wmColorInput.setAttribute("aria-label", "Watermark colour");
      wmColorField.appendChild(wmColorInput);

      const wmFontSize = rangeControl("Text size", 1, 15, 0.5, "Watermark text size", "4%");
      const wmOpacity = rangeControl("Opacity", 1, 100, 1, "Watermark opacity", "12%");
      const wmAngle = rangeControl("Rotation angle", -90, 90, 1, "Watermark angle", "-30°");
      const wmSpacingX = rangeControl("Horizontal spacing", 10, 100, 1, "Watermark horizontal spacing", "35%");
      const wmSpacingY = rangeControl("Vertical spacing", 5, 60, 1, "Watermark vertical spacing", "18%");
      const wmWeight = selectControl("Font weight", "Watermark font weight", [
        ["normal", "Normal"], ["semibold", "Semi-bold"], ["bold", "Bold"]
      ]);
      const wmEffect = selectControl("Outline or shadow", "Watermark outline or shadow", [
        ["none", "None"], ["shadow", "Soft shadow"], ["outline", "Outline"]
      ]);
      const wmOffsetX = rangeControl("Horizontal position", -50, 50, 1, "Watermark horizontal position", "0%");
      const wmOffsetY = rangeControl("Vertical position", -50, 50, 1, "Watermark vertical position", "0%");
      wmAngle.field.className = "lto-field lto-field-full";
      function watermarkGroup(title, fields) {
        const group = make("div", "lto-watermark-sub");
        const grid = make("div", "lto-fields");
        grid.append(...fields);
        group.append(make("div", "lto-group-title", title), grid);
        return group;
      }
      wmGrid.append(
        watermarkGroup("Text", [wmTextField, wmColorField]),
        watermarkGroup("Appearance", [wmFontSize.field, wmOpacity.field, wmWeight.field, wmEffect.field]),
        watermarkGroup("Angle", [wmAngle.field]),
        watermarkGroup("Spacing & density", [wmSpacingX.field, wmSpacingY.field]),
        watermarkGroup("Position", [wmOffsetX.field, wmOffsetY.field])
      );

      const wmPreview = make("div", "lto-watermark-preview");
      wmPreview.hidden = true;
      const wmPreviewLayer = make("div", "lto-watermark-preview-layer");
      wmPreview.appendChild(wmPreviewLayer);

      const wmState = make("div", "lto-confirmed", "Puppet watermark state has not been received yet.");
      wmState.setAttribute("aria-live", "polite");
      const wmActions = make("div", "lto-actions lto-wm-actions");
      const wmPreviewButton = make("button", "pc-button pc-button--compact", "Preview");
      wmPreviewButton.type = "button";
      wmPreviewButton.title = "Show or hide a local preview of the watermark pattern";
      const wmToggleButton = make("button", "pc-button pc-button--primary pc-button--compact", "Activate on Puppet");
      wmToggleButton.type = "button";
      const wmRestoreButton = make("button", "pc-button pc-button--compact", "Restore defaults");
      wmRestoreButton.type = "button";
      wmRestoreButton.title = "Reset the local watermark settings to their defaults";
      wmActions.append(wmPreviewButton, wmToggleButton, wmRestoreButton);
      watermarkCard.append(wmGrid, wmPreview, wmState, wmActions);

      const status = make("p", "lto-status", "Choose an online Puppet to synchronise Text Overlay.");
      status.setAttribute("aria-live", "polite");
      messagesPanel.append(savedCard, compose, previewCard);
      watermarkPanel.appendChild(watermarkCard);
      const statusBar = make("div", "lto-statusbar");
      statusBar.appendChild(status);
      shell.append(target, modeBar, messagesPanel, watermarkPanel, statusBar);
      workspace.append(style, shell);
      setMode("messages");

      function loadLibrary() {
        let raw = null;
        try { raw = context.getLibrary?.(); } catch { raw = null; }
        const items = raw && Array.isArray(raw.items) ? raw.items : [];
        const seen = new Set();
        const clean = [];
        for (const item of items) {
          if (!item || typeof item !== "object") continue;
          if (typeof item.id !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(item.id) || seen.has(item.id)) continue;
          const config = normalise({ ...(item.config || {}), enabled: false });
          if (!config || !config.text.trim()) continue;
          const name = typeof item.name === "string" ? item.name.trim().slice(0, MAX_NAME_CHARS) : "";
          seen.add(item.id);
          clean.push({ id: item.id, name: name || derivedName(config.text), config });
          if (clean.length >= MAX_SAVED_OVERLAYS) break;
        }
        return clean;
      }

      function persistLibrary(next) {
        try {
          context.setLibrary?.({ version: 1, items: next.map(item => ({ id: item.id, name: item.name, config: item.config })) });
          saved = next;
          return true;
        } catch (error) {
          status.textContent = "Could not save the overlay list: " + (error && error.message ? error.message : "account storage is unavailable.");
          return false;
        }
      }

      function newOverlayId() {
        savedCounter += 1;
        return "ov-" + Date.now().toString(36) + "-" + savedCounter.toString(36);
      }

      function clearDeleteTimer() {
        if (deleteArmedTimer !== null) {
          clearTimeout(deleteArmedTimer);
          deleteArmedTimer = null;
        }
      }

      function syncForm() {
        textInput.value = draft.text;
        counter.textContent = Array.from(draft.text).length + " / " + MAX_TEXT_CHARS;
        colorInput.value = draft.color;
        fontInput.value = draft.font;
        sizeInput.value = String(draft.fontSize);
        sizeValue.textContent = draft.fontSize.toFixed(1) + "%";
        positionInput.value = draft.position;
        horizontalInput.value = String(draft.offsetX);
        horizontalValue.textContent = (draft.offsetX > 0 ? "+" : "") + draft.offsetX + "%";
        verticalInput.value = String(draft.offsetY);
        verticalValue.textContent = (draft.offsetY > 0 ? "+" : "") + draft.offsetY + "%";
        opacity.input.value = String(draft.opacity);
        opacity.value.textContent = draft.opacity + "%";
        weight.input.value = draft.weight;
        align.input.value = draft.align;
        lineHeight.input.value = String(draft.lineHeight);
        lineHeight.value.textContent = Number(draft.lineHeight).toFixed(2);
        letterSpacing.input.value = String(draft.letterSpacing);
        letterSpacing.value.textContent = draft.letterSpacing + "px";
        maxWidth.input.value = String(draft.maxWidth);
        maxWidth.value.textContent = draft.maxWidth + "%";
        effect.input.value = draft.effect;
        background.input.value = String(draft.bg);
        background.value.textContent = draft.bg + "%";
      }

      function renderPreview() {
        previewText.textContent = draft.text;
        const height = preview.clientHeight || 180;
        const scale = Math.max(0.3, height / 720);
        const { styles, coords } = SHARED.textStyles(draft, height, scale);
        Object.assign(previewText.style, styles);
        previewText.style.left = coords.x + "%";
        previewText.style.top = coords.y + "%";
        previewText.style.transform = "translate(" + coords.tx + "," + coords.ty + ")";
      }

      function syncWatermarkForm() {
        wmTextInput.value = watermarkDraft.text;
        wmCounter.textContent = Array.from(watermarkDraft.text).length + " / " + SHARED.MAX_WATERMARK_TEXT_CHARS;
        wmColorInput.value = watermarkDraft.color;
        wmFontSize.input.value = String(watermarkDraft.fontSize);
        wmFontSize.value.textContent = watermarkDraft.fontSize + "%";
        wmOpacity.input.value = String(watermarkDraft.opacity);
        wmOpacity.value.textContent = watermarkDraft.opacity + "%";
        wmAngle.input.value = String(watermarkDraft.angle);
        wmAngle.value.textContent = watermarkDraft.angle + "°";
        wmSpacingX.input.value = String(watermarkDraft.spacingX);
        wmSpacingX.value.textContent = watermarkDraft.spacingX + "%";
        wmSpacingY.input.value = String(watermarkDraft.spacingY);
        wmSpacingY.value.textContent = watermarkDraft.spacingY + "%";
        wmWeight.input.value = watermarkDraft.weight;
        wmEffect.input.value = watermarkDraft.effect;
        wmOffsetX.input.value = String(watermarkDraft.offsetX);
        wmOffsetX.value.textContent = watermarkDraft.offsetX + "%";
        wmOffsetY.input.value = String(watermarkDraft.offsetY);
        wmOffsetY.value.textContent = watermarkDraft.offsetY + "%";
      }

      function readWatermarkDraft() {
        return {
          enabled: confirmedWatermark.enabled,
          text: wmTextInput.value,
          color: wmColorInput.value,
          fontSize: Number(wmFontSize.input.value),
          opacity: Number(wmOpacity.input.value),
          angle: Number(wmAngle.input.value),
          spacingX: Number(wmSpacingX.input.value),
          spacingY: Number(wmSpacingY.input.value),
          weight: wmWeight.input.value,
          effect: wmEffect.input.value,
          offsetX: Number(wmOffsetX.input.value),
          offsetY: Number(wmOffsetY.input.value)
        };
      }

      function renderWatermarkPreview() {
        if (!watermarkPreviewVisible) return;
        const width = wmPreview.clientWidth || 320;
        const height = wmPreview.clientHeight || 180;
        Object.assign(wmPreviewLayer.style, SHARED.watermarkPreviewStyles(watermarkDraft, width, height));
      }

      function renderWatermarkButtons() {
        const available = selectedBonded && !pending;
        wmToggleButton.disabled = !available;
        wmRestoreButton.disabled = pendingBlocked();
        wmPreviewButton.disabled = false;
        wmPreviewButton.textContent = watermarkPreviewVisible ? "Hide preview" : "Preview";
        wmToggleButton.textContent = confirmedWatermark.enabled ? "Deactivate on Puppet" : "Activate on Puppet";
        wmToggleButton.title = confirmedWatermark.enabled
          ? "Remove the repeating watermark from the selected Puppet's screen"
          : "Show the repeating watermark on the selected Puppet's whole screen";
        wmPreview.hidden = !watermarkPreviewVisible;
      }

      function renderWatermarkRemote() {
        if (watermarkUnsupported) {
          wmState.textContent = "This Puppet's client does not support the screen watermark yet. Update the Puppet's Puppet Client before activating it.";
        } else if (!watermarkKnown) {
          wmState.textContent = selectedId
            ? "Puppet watermark state has not been received yet."
            : "Select a verified Puppet to configure the watermark.";
        } else {
          wmState.textContent = confirmedWatermark.enabled
            ? "Puppet confirmed: watermark ON · " + confirmedWatermark.opacity + "% opacity · " + confirmedWatermark.angle + "° angle."
            : "Puppet confirmed: watermark OFF.";
        }
        renderWatermarkButtons();
      }

      function setWatermarkDraftFromForm() {
        watermarkDraft = readWatermarkDraft();
        renderWatermarkPreview();
        renderWatermarkButtons();
      }

      function sendWatermark(next, action) {
        const peer = context.getSelectedParticipant();
        if (!peer?.bonded) {
          status.textContent = "The Puppet tether is not verified. No watermark change was sent.";
          return;
        }
        if (pendingBlocked()) {
          status.textContent = "A Text Overlay change is already awaiting confirmation.";
          return;
        }
        const payload = SHARED.normaliseWatermark(next);
        if (!payload) {
          status.textContent = next && next.enabled && !String(next.text || "").trim()
            ? "Enter watermark text before activating the watermark."
            : "Check the watermark text and settings before sending.";
          return;
        }
        try {
          const requestId = context.sendCommand("textOverlay.watermark.set", payload, peer.id);
          pending = { requestId: String(requestId), action, peerId: String(peer.id), kind: "watermark" };
          status.textContent = "Waiting for Puppet confirmation…";
          renderButtons();
        } catch (error) {
          status.textContent = "The Puppet did not confirm the watermark: " +
            (error && error.message ? error.message : "send failed");
          renderButtons();
        }
      }

      function requestWatermarkState(peer) {
        if (!peer?.bonded || pendingBlocked() || watermarkSyncRequestedFor === String(peer.id)) return;
        watermarkSyncRequestedFor = String(peer.id);
        try {
          const requestId = context.sendCommand("textOverlay.watermark.get", {}, peer.id);
          pending = { requestId: String(requestId), action: "sync", peerId: String(peer.id), kind: "watermark" };
          renderButtons();
        } catch (error) {
          watermarkUnsupported = true;
          renderWatermarkRemote();
        }
      }

      function watermarkToggle() {
        const enable = !confirmedWatermark.enabled;
        if (enable && !watermarkDraft.text.trim()) {
          status.textContent = "Enter watermark text first.";
          return;
        }
        const base = enable ? watermarkDraft : { ...confirmedWatermark, enabled: false };
        sendWatermark({ ...base, enabled: enable }, enable ? "on" : "off");
      }

      function restoreWatermarkDefaults() {
        watermarkDraft = SHARED.watermarkDefaults();
        syncWatermarkForm();
        renderWatermarkPreview();
        renderWatermarkRemote();
        status.textContent = "Watermark settings restored to defaults locally. Press Activate on Puppet to send them.";
      }

      function renderEditorChrome() {
        const editing = editingId ? saved.find(item => item.id === editingId) : null;
        saveOverlayButton.textContent = editing ? "Update" : "Save new";
        saveOverlayButton.title = editing
          ? "Update the saved overlay that is being edited"
          : "Save the current text and settings as a new reusable overlay";
        newOverlayButton.hidden = !editing;
        if (editing) {
          editHint.hidden = false;
          editHint.textContent = "Editing saved overlay: " + editing.name;
        } else {
          editHint.hidden = true;
          editHint.textContent = "";
        }
      }

      function renderSavedList() {
        savedActionButtons.length = 0;
        savedList.replaceChildren();
        if (!saved.length) {
          savedList.appendChild(make("p", "lto-saved-empty", "No saved overlays yet. Write a message and press Save new."));
          renderEditorChrome();
          return;
        }
        for (const entry of saved) {
          const row = make("div", "lto-saved-row" + (editingId === entry.id ? " editing" : ""));
          const nameButton = make("button", "lto-saved-name", entry.name);
          nameButton.type = "button";
          nameButton.title = "Load \"" + entry.name + "\" into the editor";
          nameButton.addEventListener("click", () => editSaved(entry));
          const actionsHost = make("span", "lto-saved-actions");

          const edit = make("button", "pc-button pc-button--ghost pc-button--compact lto-mini", editingId === entry.id ? "Editing" : "Edit");
          edit.type = "button";
          edit.disabled = pendingBlocked();
          edit.title = "Load this saved overlay into the editor";
          edit.addEventListener("click", () => editSaved(entry));
          actionsHost.appendChild(edit);

          const apply = make("button", "pc-button pc-button--compact lto-mini", "Apply");
          apply.type = "button";
          apply.disabled = pendingBlocked() || !selectedBonded;
          apply.title = selectedBonded
            ? "Send this saved overlay to the selected Puppet"
            : "Select a verified Puppet before applying a saved overlay.";
          apply.addEventListener("click", () => applySaved(entry));
          actionsHost.appendChild(apply);

          const remove = make("button", "pc-button pc-button--danger pc-button--compact lto-mini", deleteArmedId === entry.id ? "Confirm delete" : "Delete");
          remove.type = "button";
          remove.title = "Delete this saved overlay (it does not clear the Puppet's screen by itself)";
          remove.addEventListener("click", () => requestDelete(entry, remove));
          actionsHost.appendChild(remove);
          savedActionButtons.push({ edit, apply, remove });

          row.append(nameButton, actionsHost);
          savedList.appendChild(row);
        }
        renderEditorChrome();
        renderButtons();
      }

      function requestDelete(entry, button) {
        if (deleteArmedId !== entry.id) {
          deleteArmedId = entry.id;
          button.textContent = "Confirm delete";
          if (deleteArmedTimer !== null) clearTimeout(deleteArmedTimer);
          deleteArmedTimer = setTimeout(() => {
            deleteArmedTimer = null;
            if (deleteArmedId === entry.id) {
              deleteArmedId = null;
              renderSavedList();
            }
          }, 3000);
          return;
        }
        clearDeleteTimer();
        deleteArmedId = null;
        deleteSaved(entry);
      }

      function deleteSaved(entry) {
        const next = saved.filter(item => item.id !== entry.id);
        if (next.length === saved.length) return;
        if (editingId === entry.id) {
          editingId = null;
          nameInput.value = "";
        }
        if (persistLibrary(next)) {
          status.textContent = "Deleted saved overlay \"" + entry.name + "\". The Puppet's current screen was not changed.";
          renderSavedList();
        }
      }

      function editSaved(entry) {
        clearDeleteTimer();
        deleteArmedId = null;
        if (pendingBlocked()) {
          status.textContent = "Wait for the current Text Overlay change to finish before editing a saved overlay.";
          return;
        }
        editingId = entry.id;
        nameInput.value = entry.name;
        draft = { ...entry.config, enabled: confirmed.enabled };
        dirty = true;
        syncForm();
        renderPreview();
        renderSavedList();
        status.textContent = "Editing saved overlay \"" + entry.name + "\". Press Update to save the changes.";
      }

      function startNewOverlay() {
        editingId = null;
        nameInput.value = "";
        draft = defaults();
        dirty = false;
        syncForm();
        renderPreview();
        renderSavedList();
        status.textContent = "New overlay. Write text and press Save new to keep it in the list.";
      }

      function saveCurrentOverlay() {
        if (pendingBlocked()) {
          status.textContent = "Wait for the current Text Overlay change to finish before saving.";
          return;
        }
        const config = normalise({ ...draft, enabled: false });
        if (!config || !config.text.trim()) {
          status.textContent = "Write some text before saving an overlay.";
          return;
        }
        const name = String(nameInput.value || "").trim().slice(0, MAX_NAME_CHARS) || derivedName(config.text);
        nameInput.value = name;
        if (editingId) {
          const index = saved.findIndex(item => item.id === editingId);
          if (index >= 0) {
            const next = saved.slice();
            next[index] = { ...next[index], name, config };
            if (persistLibrary(next)) {
              status.textContent = "Updated saved overlay \"" + name + "\".";
              renderSavedList();
            }
            return;
          }
        }
        if (saved.length >= MAX_SAVED_OVERLAYS) {
          status.textContent = "You can keep up to " + MAX_SAVED_OVERLAYS + " saved overlays. Delete one before saving another.";
          return;
        }
        const entry = { id: newOverlayId(), name, config };
        editingId = entry.id;
        if (persistLibrary([...saved, entry])) {
          status.textContent = "Saved overlay \"" + name + "\".";
          renderSavedList();
        }
      }

      function applySaved(entry) {
        const next = normalise({ ...entry.config, enabled: true });
        if (!next || !next.text.trim()) {
          status.textContent = "This saved overlay has no text to send.";
          return;
        }
        draft = { ...entry.config, enabled: confirmed.enabled };
        syncForm();
        renderPreview();
        if (!context.getSelectedParticipant()?.bonded) {
          status.textContent = "The Puppet tether is not verified. No change was sent.";
          renderButtons();
          return;
        }
        send("textOverlay.set", next, "apply-saved");
      }

      function renderConfirmed() {
        if (!remoteKnown) {
          confirmedLabel.textContent = "Puppet state has not been received yet.";
        } else {
          confirmedLabel.textContent = confirmed.enabled
            ? "Puppet confirmed: overlay ON · " + Array.from(confirmed.text).length + " characters."
            : "Puppet confirmed: overlay OFF.";
        }
        liveToggle.checked = confirmed.enabled;
        renderButtons();
      }

      function formInputs() {
        return [nameInput, textInput, colorInput, fontInput, sizeInput, positionInput, horizontalInput, verticalInput,
          opacity.input, weight.input, align.input, lineHeight.input, letterSpacing.input, maxWidth.input, effect.input, background.input,
          wmTextInput, wmColorInput, wmFontSize.input, wmOpacity.input, wmAngle.input, wmSpacingX.input, wmSpacingY.input,
          wmWeight.input, wmEffect.input, wmOffsetX.input, wmOffsetY.input];
      }

      function renderButtons() {
        const available = selectedBonded && !pending;
        liveToggle.disabled = !available || (!confirmed.enabled && !draft.text.trim());
        applyButton.disabled = !available || !confirmed.enabled || !draft.text.trim();
        clearButton.disabled = !available;
        saveOverlayButton.disabled = pendingBlocked() || !draft.text.trim();
        newOverlayButton.disabled = pendingBlocked();
        for (const input of formInputs()) {
          input.disabled = pendingBlocked();
        }
        refreshSavedButtons();
        renderWatermarkButtons();
      }

      // Only toggle the existing saved-row buttons; the list DOM is not rebuilt
      // for participant status or pending-request changes.
      function refreshSavedButtons() {
        for (const item of savedActionButtons) {
          item.edit.disabled = pendingBlocked();
          item.apply.disabled = pendingBlocked() || !selectedBonded;
          item.remove.disabled = pendingBlocked();
        }
      }

      function updateAvailability(peer) {
        selectedBonded = !!peer?.bonded;
        const disabled = !selectedBonded || pendingBlocked();
        liveToggle.disabled = disabled || (!confirmed.enabled && !draft.text.trim());
        applyButton.disabled = disabled || !confirmed.enabled || !draft.text.trim();
        clearButton.disabled = disabled;
        for (const input of formInputs()) {
          input.disabled = pendingBlocked();
        }
        renderButtons();
        renderWatermarkRemote();
      }

      function readDraft() {
        return {
          enabled: confirmed.enabled,
          text: textInput.value,
          color: colorInput.value,
          font: fontInput.value,
          fontSize: Number(sizeInput.value),
          position: positionInput.value,
          offsetX: Number(horizontalInput.value),
          offsetY: Number(verticalInput.value),
          opacity: Number(opacity.input.value),
          weight: weight.input.value,
          align: align.input.value,
          lineHeight: Number(lineHeight.input.value),
          letterSpacing: Number(letterSpacing.input.value),
          maxWidth: Number(maxWidth.input.value),
          effect: effect.input.value,
          bg: Number(background.input.value)
        };
      }

      function setDraftFromForm() {
        draft = readDraft();
        dirty = true;
        renderPreview();
        renderButtons();
      }

      function showPeerState(peer, announce) {
        if (peer?.bonded && !remoteKnown) {
          status.textContent = "Requesting the Puppet's current Text Overlay state…";
          requestState(peer);
        }
        updateAvailability(peer);
      }

      function setPeer(peer, reselect = false) {
        const nextId = peer?.id || null;
        const changed = nextId !== selectedId;
        if (changed) {
          selectedId = nextId;
          remoteKnown = false;
          syncRequestedFor = null;
          dirty = false;
          pending = null;
          editingId = null;
          deleteArmedId = null;
          clearDeleteTimer();
          confirmed = defaults();
          draft = defaults();
          nameInput.value = "";
          syncForm();
          renderPreview();
          renderConfirmed();
          renderSavedList();
          watermarkKnown = false;
          watermarkUnsupported = false;
          watermarkSyncRequestedFor = null;
          confirmedWatermark = SHARED.watermarkDefaults();
          watermarkDraft = SHARED.watermarkDefaults();
          syncWatermarkForm();
          renderWatermarkPreview();
          renderWatermarkRemote();
        }
        target.textContent = peer
          ? "Target Puppet: " + (peer.label || peer.id) + " · ID " + peer.id
          : "No Puppet selected. Select a verified Puppet tether on Dashboard or Tethering.";
        if (!peer) {
          selectedBonded = false;
          status.textContent = "Choose a Puppet to configure Text Overlay.";
          updateAvailability(null);
          return;
        }
        showPeerState(peer, reselect || changed);
        if (!peer.bonded) {
          status.textContent = "The Puppet tether is not verified. No changes can be sent.";
        } else if (!remoteKnown) {
          status.textContent = "Waiting for the Puppet's saved overlay state…";
        }
      }

      function send(command, payload, action) {
        const peer = context.getSelectedParticipant();
        if (!peer?.bonded) {
          status.textContent = "The Puppet tether is not verified. No change was sent.";
          return;
        }
        if (pendingBlocked()) {
          status.textContent = "A Text Overlay change is already awaiting confirmation.";
          return;
        }

        const nextPayload = command === "textOverlay.clear" ? {} : normalise(payload);
        if (command !== "textOverlay.clear" && !nextPayload) {
          status.textContent = "Check the text and settings before sending.";
          return;
        }

        try {
          const requestId = context.sendCommand(command, nextPayload, peer.id);
          pending = { requestId: String(requestId), action, peerId: String(peer.id) };
          status.textContent = "Waiting for Puppet confirmation…";
          renderButtons();
        } catch (error) {
          status.textContent = "The Puppet did not confirm the change: " +
            (error && error.message ? error.message : "send failed");
          renderButtons();
        }
      }

      function requestState(peer) {
        if (!peer?.bonded || syncRequestedFor === String(peer.id) || pendingBlocked()) return;
        syncRequestedFor = String(peer.id);
        try {
          const requestId = context.sendCommand("textOverlay.get", {}, peer.id);
          pending = { requestId: String(requestId), action: "sync", peerId: String(peer.id) };
          renderButtons();
        } catch (error) {
          status.textContent = "Puppet is online but its Text Overlay state could not be requested: " +
            (error && error.message ? error.message : "send failed");
        }
      }

      function sendToggle() {
        const enabled = !confirmed.enabled;
        // Turning on applies the local draft. Turning off changes only the
        // last Puppet-confirmed state; un-applied edits require the Apply button.
        const next = enabled
          ? { ...draft, enabled: true }
          : { ...confirmed, enabled: false };
        if (enabled && !next.text.trim()) {
          liveToggle.checked = confirmed.enabled;
          status.textContent = "Write your text first, then turn the overlay on.";
          return;
        }
        send("textOverlay.set", next, enabled ? "on" : "off");
        liveToggle.checked = confirmed.enabled;
      }

      function applyChanges() {
        const next = { ...draft, enabled: true };
        send("textOverlay.set", next, "apply");
      }

      function clearOverlay() {
        send("textOverlay.clear", {}, "clear");
      }

      function applyResponse(message) {
        if (!pending ||
            String(message.requestId) !== pending.requestId ||
            String(message.from) !== pending.peerId) return;

        const action = pending.action;
        const kind = pending.kind || "overlay";
        if (["queued", "pending"].includes(message.status)) {
          pending.queued = true;
          status.textContent = "Saved and pending delivery — waiting for the Puppet to confirm. Delivery retries automatically.";
          if (kind === "watermark") renderWatermarkRemote();
          else renderConfirmed();
          updateAvailability(context.getSelectedParticipant());
          return;
        }
        if (message.status === "timeout") {
          // Keep the request identity so a late journal retry can still
          // confirm and update the UI. New edits are allowed because the
          // request is marked timed out.
          pending.timedOut = true;
          status.textContent = action === "sync"
            ? "No confirmation from the Puppet (request timed out). The last confirmed state is unchanged."
            : "Saved and queued — no confirmation yet. Delivery retries automatically; the last confirmed state is unchanged.";
          if (kind === "watermark") renderWatermarkRemote();
          else renderConfirmed();
          updateAvailability(context.getSelectedParticipant());
          return;
        }
        pending = null;

        if (message.status !== "ok") {
          if (kind === "watermark") {
            watermarkUnsupported = message.status === "unsupported";
            const errorText = message.error?.message || message.status || "unknown error";
            status.textContent = message.status === "unsupported"
              ? "This Puppet's client does not support the screen watermark. Update Puppet Client on the Puppet's account."
              : "The Puppet could not update the watermark: " + errorText;
            renderWatermarkRemote();
            renderConfirmed();
            updateAvailability(context.getSelectedParticipant());
            return;
          }
          status.textContent = "The Puppet could not update Text Overlay: " +
            (message.error?.message || message.status || "unknown error");
          renderConfirmed();
          updateAvailability(context.getSelectedParticipant());
          return;
        }

        if (kind === "watermark") {
          if (!message.result || typeof message.result !== "object" ||
              typeof message.result.enabled !== "boolean") {
            status.textContent = "The Puppet replied, but its watermark state was invalid. The last confirmed state is unchanged.";
            renderWatermarkRemote();
            updateAvailability(context.getSelectedParticipant());
            return;
          }
          confirmedWatermark = SHARED.sanitiseWatermark(message.result);
          watermarkKnown = true;
          watermarkUnsupported = false;
          watermarkDraft = { ...confirmedWatermark };
          syncWatermarkForm();
          renderWatermarkPreview();
          renderWatermarkRemote();
          status.textContent = action === "on"
            ? "Puppet confirmed: watermark turned on."
            : action === "off"
              ? "Puppet confirmed: watermark turned off."
              : action === "sync"
                ? "Received the Puppet's current watermark state."
                : "Puppet confirmed: watermark updated.";
          updateAvailability(context.getSelectedParticipant());
          return;
        }

        const next = normalise(message.result);
        if (!next) {
          status.textContent = "The Puppet replied, but its Text Overlay state was invalid. The last confirmed state is unchanged.";
          renderConfirmed();
          updateAvailability(context.getSelectedParticipant());
          return;
        }

        confirmed = next;
        remoteKnown = true;
        dirty = false;
        draft = { ...next };
        const peer = context.getSelectedParticipant();
        if (peer && String(peer.id) === selectedId) {
          try { context.setSetting("confirmedState", next, peer.id); } catch {}
        }
        syncForm();
        renderPreview();
        renderConfirmed();
        status.textContent = action === "clear"
          ? "Puppet confirmed: text cleared and overlay turned off."
          : action === "off"
            ? "Puppet confirmed: Text Overlay turned off."
            : action === "on"
              ? "Puppet confirmed: Text Overlay turned on."
              : action === "sync"
                ? "Received the Puppet's current Text Overlay state."
                : "Puppet confirmed: Text Overlay changes applied.";
        updateAvailability(peer);
        if (action === "sync") requestWatermarkState(peer);
      }

      textInput.addEventListener("input", () => {
        counter.textContent = Array.from(textInput.value).length + " / " + MAX_TEXT_CHARS;
        setDraftFromForm();
      });
      for (const input of [colorInput, fontInput, sizeInput, positionInput, horizontalInput, verticalInput,
        opacity.input, weight.input, align.input, lineHeight.input, letterSpacing.input, maxWidth.input, effect.input, background.input]) {
        input.addEventListener("input", setDraftFromForm);
        input.addEventListener("change", setDraftFromForm);
      }
      liveToggle.addEventListener("change", sendToggle);
      applyButton.addEventListener("click", applyChanges);
      clearButton.addEventListener("click", clearOverlay);
      saveOverlayButton.addEventListener("click", saveCurrentOverlay);
      newOverlayButton.addEventListener("click", startNewOverlay);
      wmTextInput.addEventListener("input", () => {
        wmCounter.textContent = Array.from(wmTextInput.value).length + " / " + SHARED.MAX_WATERMARK_TEXT_CHARS;
        setWatermarkDraftFromForm();
      });
      for (const input of [wmColorInput, wmFontSize.input, wmOpacity.input, wmAngle.input,
        wmSpacingX.input, wmSpacingY.input, wmWeight.input, wmEffect.input, wmOffsetX.input, wmOffsetY.input]) {
        input.addEventListener("input", setWatermarkDraftFromForm);
        input.addEventListener("change", setWatermarkDraftFromForm);
      }
      wmPreviewButton.addEventListener("click", () => {
        watermarkPreviewVisible = !watermarkPreviewVisible;
        renderWatermarkButtons();
        if (watermarkPreviewVisible) renderWatermarkPreview();
      });
      wmToggleButton.addEventListener("click", watermarkToggle);
      wmRestoreButton.addEventListener("click", restoreWatermarkDefaults);

      const offSelection = context.onSelectionChange(peer => setPeer(peer, true));
      const offStatus = context.onParticipantStatus(peer => {
        if (String(peer.id) !== String(selectedId)) return;
        target.textContent = "Target Puppet: " + (peer.label || peer.id) + " · ID " + peer.id;
        setPeer(peer, true);
      });
      const offResponse = context.onResponse(applyResponse);

      let previewFrame = null;
      function schedulePreview() {
        if (previewFrame !== null) return;
        previewFrame = requestAnimationFrame(() => {
          previewFrame = null;
          renderPreview();
          renderWatermarkPreview();
        });
      }
      window.addEventListener("resize", schedulePreview);
      syncForm();
      renderPreview();
      syncWatermarkForm();
      renderWatermarkPreview();
      renderWatermarkRemote();
      renderSavedList();
      setPeer(context.getSelectedParticipant(), true);

      return () => {
        offSelection?.();
        offStatus?.();
        offResponse?.();
        clearDeleteTimer();
        if (previewFrame !== null) {
          cancelAnimationFrame(previewFrame);
          previewFrame = null;
        }
        window.removeEventListener("resize", schedulePreview);
        style.remove();
      };
    }
  });

  console.info("[Puppet Client Text Overlay] browser interface control registered.");
})();
