/* Puppet Client shared Timed Blindness model: validation, appearance presets,
 * safe custom style rules, duration formatting and timer IDs. Pure helpers only.
 */
(() => {
  "use strict";
  const ROOT = typeof window !== "undefined" ? window : globalThis;

  const LIMITS = Object.freeze({
    MIN_DURATION_MS: 1000,
    MAX_DURATION_MS: 24 * 60 * 60 * 1000,
    DEFAULT_DURATION_MS: 5 * 60 * 1000,
    MIN_FONT_SIZE: 14,
    MAX_FONT_SIZE: 72,
    DEFAULT_FONT_SIZE: 28,
    MAX_SAVED_PRESETS: 12,
    MAX_PRESET_NAME_CHARS: 24,
    ADJUST_STEP_MIN_MS: 1,
    ADJUST_STEP_MAX_MS: 24 * 60 * 60 * 1000,
    MAX_ADJUSTMENT_MS: 24 * 60 * 60 * 1000
  });

  const ADJUSTMENT_PRESETS = Object.freeze([
    Object.freeze({ id: "plus-30s", label: "+30 seconds", adjustMs: 30000 }),
    Object.freeze({ id: "plus-1m", label: "+1 minute", adjustMs: 60000 }),
    Object.freeze({ id: "minus-30s", label: "-30 seconds", adjustMs: -30000 })
  ]);

  const POSITIONS = Object.freeze([
    "top-left", "top-center", "top-right",
    "middle-left", "center", "middle-right",
    "bottom-left", "bottom-center", "bottom-right"
  ]);

  const PRESETS = Object.freeze({
    minimal: Object.freeze({
      label: "Minimal",
      description: "Small, discreet countdown",
      style: Object.freeze({ color: "#f4f0f7", fontSize: 18, position: "top-center", background: false, outline: true })
    }),
    classic: Object.freeze({
      label: "Classic",
      description: "Clear medium countdown",
      style: Object.freeze({ color: "#ffffff", fontSize: 28, position: "top-center", background: true, outline: true })
    }),
    bold: Object.freeze({
      label: "Bold",
      description: "Large, highly visible countdown",
      style: Object.freeze({ color: "#ffffff", fontSize: 44, position: "center", background: true, outline: true })
    }),
    elegant: Object.freeze({
      label: "Elegant",
      description: "Refined typography with subtle backing",
      style: Object.freeze({ color: "#ffe6f2", fontSize: 34, position: "bottom-center", background: true, outline: true })
    }),
    custom: Object.freeze({
      label: "Custom",
      description: "Choose colour, size, placement and backing",
      style: Object.freeze({ color: "#ffffff", fontSize: 28, position: "top-center", background: true, outline: true })
    })
  });

  const BUILT_IN_PRESETS = Object.freeze(["minimal", "classic", "bold", "elegant"]);
  const PRESET_NAMES = Object.freeze(["minimal", "classic", "bold", "elegant", "custom"]);
  const TIMER_ID_PATTERN = /^[A-Za-z0-9._:-]{1,120}$/;

  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function colourLuminance(hex) {
    const value = String(hex || "").replace("#", "");
    if (!/^[0-9a-f]{6}$/i.test(value)) return -1;
    const channels = [0, 2, 4].map(index => {
      const channel = parseInt(value.slice(index, index + 2), 16) / 255;
      return channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  }

  function presetStyle(name) {
    const preset = PRESETS[name] || PRESETS.classic;
    return clone(preset.style);
  }

  // Validate one appearance style. Omitted fields use the supplied fallback;
  // supplied fields must be valid so a timer cannot be made unreadable.
  function validateStyle(input, fallback = PRESETS.classic.style) {
    const errors = [];
    const base = isObject(fallback) ? fallback : PRESETS.classic.style;
    if (!isObject(input)) {
      return { ok: false, errors: ["Timer appearance must be an object."], style: null };
    }
    let color = base.color;
    if (input.color !== undefined) {
      if (typeof input.color !== "string" || !/^#[0-9a-f]{6}$/i.test(input.color)) {
        errors.push("Timer text colour must be a six-digit hex colour such as #ffffff.");
      } else {
        color = input.color.toLowerCase();
      }
    }
    if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) {
      errors.push("Timer text colour must be a six-digit hex colour.");
    } else if (colourLuminance(color) < 0.18) {
      errors.push("Timer text colour must be light enough to read over Black blindness.");
    }
    let fontSize = base.fontSize;
    if (input.fontSize !== undefined) {
      if (!Number.isFinite(input.fontSize) || !Number.isInteger(input.fontSize) ||
          input.fontSize < LIMITS.MIN_FONT_SIZE || input.fontSize > LIMITS.MAX_FONT_SIZE) {
        errors.push("Timer text size must be a whole number from " +
          LIMITS.MIN_FONT_SIZE + " to " + LIMITS.MAX_FONT_SIZE + ".");
      } else {
        fontSize = input.fontSize;
      }
    }
    if (!Number.isInteger(fontSize) || fontSize < LIMITS.MIN_FONT_SIZE || fontSize > LIMITS.MAX_FONT_SIZE) {
      errors.push("Timer text size is outside the readable range.");
    }
    let position = base.position;
    if (input.position !== undefined) {
      if (!POSITIONS.includes(input.position)) errors.push("Timer placement is not supported.");
      else position = input.position;
    }
    if (!POSITIONS.includes(position)) errors.push("Timer placement is not supported.");
    let background = base.background === true;
    if (input.background !== undefined) {
      if (typeof input.background !== "boolean") errors.push("Timer backing must be on or off.");
      else background = input.background;
    }
    let outline = base.outline === true;
    if (input.outline !== undefined) {
      if (typeof input.outline !== "boolean") errors.push("Timer outline must be on or off.");
      else outline = input.outline;
    }
    if (errors.length) return { ok: false, errors, style: null };
    return {
      ok: true,
      errors: [],
      style: { color, fontSize, position, background, outline }
    };
  }

  function validateDuration(value) {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      return { ok: false, error: "Timer duration must be a whole number of milliseconds." };
    }
    if (value < LIMITS.MIN_DURATION_MS) {
      return { ok: false, error: "Timer duration must be at least 1 second." };
    }
    if (value > LIMITS.MAX_DURATION_MS) {
      return { ok: false, error: "Timer duration cannot exceed 24 hours." };
    }
    return { ok: true, durationMs: value };
  }

  // A signed delta that changes the active timer without replacing blindness.
  // Positive values add time, negative values remove time. Zero is rejected
  // because an adjustment must actually change the timer.
  function validateAdjustment(value) {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      return { ok: false, error: "Timer adjustment must be a whole number of milliseconds." };
    }
    if (value === 0) {
      return { ok: false, error: "Timer adjustment cannot be zero." };
    }
    if (Math.abs(value) > LIMITS.MAX_ADJUSTMENT_MS) {
      return { ok: false, error: "Timer adjustment cannot exceed 24 hours." };
    }
    return { ok: true, adjustMs: value };
  }

  // Strict validation for timer configuration from the Puppeteer.
  function validateTimer(input) {
    if (input === undefined || input === null) return { ok: true, errors: [], timer: null };
    if (!isObject(input)) return { ok: false, errors: ["Timer settings must be an object."], timer: null };
    if (input.enabled === false) return { ok: true, errors: [], timer: null };
    const errors = [];
    if (input.enabled !== true) errors.push("Timer settings need an enabled flag.");
    if (typeof input.id !== "string" || !TIMER_ID_PATTERN.test(input.id)) {
      errors.push("Timer operation ID is missing or invalid.");
    }
    const duration = validateDuration(input.durationMs);
    if (!duration.ok) errors.push(duration.error);
    if (typeof input.preset !== "string" || !PRESET_NAMES.includes(input.preset)) {
      errors.push("Timer appearance preset is not supported.");
    }
    let adjustMs;
    if (input.adjustMs !== undefined) {
      const adjustment = validateAdjustment(input.adjustMs);
      if (!adjustment.ok) errors.push(adjustment.error);
      else adjustMs = adjustment.adjustMs;
    }
    let style = null;
    if (typeof input.preset === "string" && PRESET_NAMES.includes(input.preset)) {
      if (input.preset === "custom") {
        const checked = validateStyle(input.style === undefined ? PRESETS.custom.style : input.style,
          PRESETS.custom.style);
        if (!checked.ok) errors.push(...checked.errors);
        else style = checked.style;
      } else {
        style = presetStyle(input.preset);
      }
    }
    if (errors.length) return { ok: false, errors, timer: null };
    return {
      ok: true,
      errors: [],
      timer: {
        enabled: true,
        id: input.id,
        durationMs: duration.durationMs,
        preset: input.preset,
        style,
        ...(adjustMs !== undefined ? { adjustMs } : {})
      }
    };
  }

  // Lenient read for saved/restored records.
  function sanitiseTimer(input) {
    if (input === undefined || input === null) return null;
    if (!isObject(input)) return null;
    if (input.enabled === false) return null;
    if (input.enabled !== true) return null;
    if (typeof input.id !== "string" || !TIMER_ID_PATTERN.test(input.id)) return null;
    const duration = validateDuration(input.durationMs);
    if (!duration.ok) return null;
    if (typeof input.preset !== "string" || !PRESET_NAMES.includes(input.preset)) return null;
    let style;
    if (input.preset === "custom") {
      const checked = validateStyle(input.style || PRESETS.custom.style, PRESETS.custom.style);
      if (!checked.ok) return null;
      style = checked.style;
    } else {
      style = presetStyle(input.preset);
    }
    return { enabled: true, id: input.id, durationMs: duration.durationMs, preset: input.preset, style };
  }

  function formatCountdown(remainingMs) {
    const value = Number.isFinite(remainingMs) ? remainingMs : 0;
    const totalSeconds = Math.max(0, Math.ceil(value / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const pad = number => String(number).padStart(2, "0");
    return hours > 0
      ? hours + ":" + pad(minutes) + ":" + pad(seconds)
      : pad(minutes) + ":" + pad(seconds);
  }

  function formatDurationLabel(durationMs) {
    const duration = validateDuration(durationMs);
    if (!duration.ok) return "Invalid duration";
    const seconds = duration.durationMs / 1000;
    if (seconds < 60) return seconds + (seconds === 1 ? " second" : " seconds");
    const minutes = Math.floor(seconds / 60);
    const remainder = seconds % 60;
    if (minutes < 60) return minutes + (minutes === 1 ? " minute" : " minutes") +
      (remainder ? " " + remainder + "s" : "");
    const hours = Math.floor(minutes / 60);
    const mins = minutes % 60;
    return hours + (hours === 1 ? " hour" : " hours") +
      (mins ? " " + mins + "m" : "");
  }

  function createTimerId() {
    return "tb-" + Date.now().toString(36) + "-" +
      Math.random().toString(36).slice(2, 10);
  }

  ROOT.PuppetClientBlindnessTimer = Object.freeze({
    LIMITS,
    POSITIONS,
    PRESETS,
    BUILT_IN_PRESETS,
    PRESET_NAMES,
    presetStyle,
    validateStyle,
    validateDuration,
    validateAdjustment,
    ADJUSTMENT_PRESETS,
    validateTimer,
    sanitiseTimer,
    formatCountdown,
    formatDurationLabel,
    createTimerId,
    colourLuminance
  });
  console.info("[Puppet Client Blindness Timer] Shared timer model ready.");
})();
