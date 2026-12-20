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
  const MAX_OVERLAYS = 20;
  const MAX_COLLECTION_CHARS = 12000;
  const INSTANCE_ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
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

  // ---- Multiple overlay instances ---------------------------------------

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function validInstanceId(value) {
    return typeof value === "string" && INSTANCE_ID_PATTERN.test(value);
  }

  function configWithoutId(instance) {
    const config = { ...instance };
    delete config.id;
    return config;
  }

  // Canonical state keeps the legacy top-level fields (mirroring the first
  // instance) so old readers and saved overlays stay compatible while
  // `overlays` is the authoritative list of independent instances.
  function buildOverlayState(instances) {
    const list = (instances || []).map(item => ({ id: item.id, ...configWithoutId(item) }));
    const base = defaults();
    const first = list.length ? configWithoutId(list[0]) : base;
    return {
      ...base,
      ...first,
      enabled: list.some(item => item.enabled === true),
      overlays: list
    };
  }

  function sanitiseOverlays(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const clean = [];
    for (const item of list) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      if (!validInstanceId(item.id) || seen.has(item.id)) continue;
      const config = sanitiseOverlay(item);
      if (!config.text.trim()) continue;
      seen.add(item.id);
      clean.push({ id: item.id, ...config, enabled: item.enabled === true && config.text.trim().length > 0 });
      if (clean.length >= MAX_OVERLAYS) break;
    }
    return clean;
  }

  // Strict validation for outbound instance lists. An empty list is valid and
  // means no overlay is active.
  function normaliseOverlays(list) {
    if (!Array.isArray(list) || list.length > MAX_OVERLAYS) return null;
    const seen = new Set();
    const clean = [];
    for (const item of list) {
      if (!item || typeof item !== "object" || Array.isArray(item)) return null;
      if (!validInstanceId(item.id) || seen.has(item.id)) return null;
      const config = normaliseOverlay(item);
      if (!config) return null;
      seen.add(item.id);
      clean.push({ id: item.id, ...config });
    }
    return JSON.stringify(clean).length <= MAX_COLLECTION_CHARS ? clean : null;
  }

  // Strict normalising for an outbound textOverlay.set payload. Legacy single
  // overlays are wrapped as the stable "primary" instance; multi payloads use
  // an `overlays` array of instances.
  function normaliseOverlayPayload(payload) {
    if (Array.isArray(payload)) {
      const list = normaliseOverlays(payload);
      if (!list) return null;
      const state = buildOverlayState(list);
      return JSON.stringify(state).length <= MAX_COLLECTION_CHARS + MAX_CONFIG_CHARS ? state : null;
    }
    if (!payload || typeof payload !== "object") return null;
    if (own(payload, "overlays")) {
      if (!Array.isArray(payload.overlays)) return null;
      const list = normaliseOverlays(payload.overlays);
      if (!list) return null;
      const state = buildOverlayState(list);
      return JSON.stringify(state).length <= MAX_COLLECTION_CHARS + MAX_CONFIG_CHARS ? state : null;
    }
    const single = normaliseOverlay(payload);
    if (!single) return null;
    const id = validInstanceId(payload.id) ? payload.id : "primary";
    return buildOverlayState([{ id, ...single }]);
  }

  // Lenient state conversion for stored state and remote replies. Supports
  // both the new `overlays` list and the legacy single-overlay object.
  function sanitiseOverlayState(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return buildOverlayState([]);
    if (Array.isArray(value.overlays)) {
      return buildOverlayState(sanitiseOverlays(value.overlays));
    }
    const config = sanitiseOverlay(value);
    if (config.enabled || config.text.trim()) {
      const id = validInstanceId(value.id) ? value.id : "primary";
      return buildOverlayState([{ id, ...config, enabled: config.enabled && config.text.trim().length > 0 }]);
    }
    return buildOverlayState([]);
  }

  // Two enabled overlays collide when their anchor coordinates are effectively
  // the same. Deliberate overlap is still allowed by editing positions later.
  function overlaysOverlap(a, b) {
    if (!a || !b || a.enabled === false || b.enabled === false) return false;
    const left = coordinates(a);
    const right = coordinates(b);
    return Math.abs(left.x - right.x) < 12 && Math.abs(left.y - right.y) < 8;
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

  // Preview uses the exact same rendering maths as the applied watermark;
  // only the positioning context and layer size are adapted to the preview.
  function watermarkPreviewStyles(state, width, height) {
    return Object.assign(watermarkStyles(state, width, height, 0), {
      position: "absolute",
      left: "50%",
      top: "50%",
      width: "200%",
      height: "200%",
      transform: "translate(-50%,-50%) rotate(" + state.angle + "deg)",
      zIndex: "auto"
    });
  }

  ROOT.PuppetClientTextOverlayShared = Object.freeze({
    FONTS,
    POSITIONS,
    WEIGHTS,
    ALIGNMENTS,
    EFFECTS,
    MAX_TEXT_CHARS,
    MAX_CONFIG_CHARS,
    MAX_OVERLAYS,
    MAX_COLLECTION_CHARS,
    INSTANCE_ID_PATTERN,
    MAX_WATERMARK_TEXT_CHARS,
    MAX_WATERMARK_CONFIG_CHARS,
    defaults,
    validInstanceId,
    sanitiseOverlay,
    normaliseOverlay,
    sanitiseOverlays,
    normaliseOverlays,
    normaliseOverlayPayload,
    sanitiseOverlayState,
    buildOverlayState,
    overlaysOverlap,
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
