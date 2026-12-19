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

  ROOT.PuppetClientTextOverlayShared = Object.freeze({
    FONTS,
    POSITIONS,
    WEIGHTS,
    ALIGNMENTS,
    EFFECTS,
    MAX_TEXT_CHARS,
    MAX_CONFIG_CHARS,
    defaults,
    sanitiseOverlay,
    normaliseOverlay,
    coordinates,
    textStyles
  });
})();
