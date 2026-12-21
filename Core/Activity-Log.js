/* Puppet Client shared activity log schema.
 * Pure shared definitions used by Session, Storage validation and the UI.
 * Entries describe observable relationship events only. Nothing in this
 * module can change permissions, tethers, Safeword or commands.
 */
(() => {
  "use strict";
  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const VERSION = 1;
  const MAX_ENTRIES = 240;
  const MAX_PER_TETHER = 80;
  const MAX_JSON_CHARS = 600;
  const MAX_DETAIL_CHARS = 80;
  const ID_PATTERN = /^[A-Za-z0-9._:-]{1,160}$/;
  const OUTCOMES = Object.freeze(["ok", "denied", "failed", "info"]);

  const CATEGORY_LABELS = Object.freeze({
    tether: "Tether",
    safety: "Safety",
    permission: "Permission",
    connection: "Connection",
    control: "Control"
  });

  const OUTCOME_LABELS = Object.freeze({
    ok: "Completed",
    denied: "Rejected",
    failed: "Failed",
    info: "Recorded"
  });

  // Each type has one fixed category and a readable description builder.
  // actor and subject are member-number strings (or null); detail is only
  // used for readable control labels, never raw internal command names.
  const TYPES = Object.freeze({
    "tether-requested": {
      category: "tether",
      describe: (e, actor, subject) => actor + " sent a tether request to " + subject
    },
    "tether-declined": {
      category: "tether",
      describe: (e, actor, subject) => actor + " declined the tether request from " + subject
    },
    "tether-cancelled": {
      category: "tether",
      describe: (e, actor, subject) => "Tether request between " + actor + " and " + subject + " was cancelled"
    },
    "tether-established": {
      category: "tether",
      describe: (e, actor, subject) => "Tether established between " + actor + " and " + subject
    },
    "tether-released": {
      category: "tether",
      describe: (e, actor, subject) => actor + " released the tether with " + subject
    },
    "control-transferred": {
      category: "tether",
      describe: (e, actor, subject) => "Control transferred between " + actor + " and " + subject
    },
    "tether-restricted": {
      category: "tether",
      describe: (e, actor, subject) => actor + " restricted Puppeteer access for " + subject
    },
    "control-restriction-permission": {
      category: "permission",
      describe: (e, actor, subject) => actor + (e.detail === "revoked"
        ? " revoked control restriction permission for "
        : " allowed control restriction for ") + subject
    },
    "control-restriction-enabled": {
      category: "permission",
      describe: (e, actor, subject) => actor + " restricted controls for " + subject
    },
    "control-restriction-released": {
      category: "permission",
      describe: (e, actor, subject) => actor + " released control restrictions for " + subject
    },
    "control-restriction-denied": {
      category: "permission",
      describe: (e, actor, subject) => actor + " tried to restrict controls for " + subject + " without permission"
    },
    "safeword-block-permission": {
      category: "permission",
      describe: (e, actor, subject) => actor + (e.detail === "revoked"
        ? " revoked permission to block Safeword for "
        : " allowed Safeword blocking for ") + subject
    },
    "safeword-block-enabled": {
      category: "permission",
      describe: (e, actor, subject) => actor + " blocked the Safeword button for " + subject
    },
    "safeword-block-released": {
      category: "permission",
      describe: (e, actor, subject) => actor + " released the Safeword block for " + subject
    },
    "safeword-block-denied": {
      category: "permission",
      describe: (e, actor, subject) => actor + " tried to block Safeword for " + subject + " without permission"
    },
    "safeword-used": {
      category: "safety",
      describe: (e, actor) => actor + " used Safeword and released the tether"
    },
    "dom-client-blocked": {
      category: "safety",
      describe: (e, actor, subject) => actor + " blocked the Dom Client for " + subject
    },
    "dom-client-unblocked": {
      category: "safety",
      describe: (e, actor, subject) => actor + " unblocked the Dom Client for " + subject
    },
    "participant-connected": {
      category: "connection",
      describe: (e, actor) => actor + " connected to the tether"
    },
    "participant-reconnected": {
      category: "connection",
      describe: (e, actor) => actor + " reconnected to the tether"
    },
    "participant-disconnected": {
      category: "connection",
      describe: (e, actor) => actor + " disconnected from the tether"
    },
    "control-action": {
      category: "control",
      describe: (e, actor, subject) => actor + " used " + (e.detail || "a control") + " on " + subject
    }
  });

  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function member(value) {
    if (typeof value !== "string" && typeof value !== "number") return null;
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
  }

  function cleanText(value, max) {
    if (typeof value !== "string") return "";
    return Array.from(value.replace(/[\u0000-\u001f\u007f]/g, " ").trim())
      .slice(0, max).join("");
  }

  function sanitiseId(value) {
    if (typeof value !== "string") return "";
    return value.replace(/[^A-Za-z0-9._:-]/g, "-").slice(0, 160);
  }

  function generateId(prefix, puppeteer, puppet, ts) {
    const rand = Math.random().toString(36).slice(2, 8);
    return sanitiseId(
      (cleanText(prefix, 32) || "log") + "-" + puppeteer + "-" + puppet + "-" +
      Math.floor(ts).toString(36) + "-" + rand
    );
  }

  function categoryFor(type) {
    return Object.prototype.hasOwnProperty.call(TYPES, type) ? TYPES[type].category : null;
  }

  // Strict validation for incoming packets and saved entries. The category
  // must match the type definition and the pair must contain both accounts.
  function validate(input) {
    if (!isObject(input)) return null;
    const type = cleanText(input.type, 60);
    const def = Object.prototype.hasOwnProperty.call(TYPES, type) ? TYPES[type] : null;
    if (!def) return null;
    if (input.category !== undefined && input.category !== def.category) return null;
    const puppeteer = member(input.puppeteer);
    const puppet = member(input.puppet);
    if (!puppeteer || !puppet || puppeteer === puppet) return null;
    const actor = input.actor == null || input.actor === "" ? null : member(input.actor);
    const subject = input.subject == null || input.subject === "" ? null : member(input.subject);
    if (input.actor != null && input.actor !== "" && !actor) return null;
    if (input.subject != null && input.subject !== "" && !subject) return null;
    if (actor && actor !== puppeteer && actor !== puppet) return null;
    if (subject && subject !== puppeteer && subject !== puppet) return null;
    if (typeof input.outcome !== "string" || !OUTCOMES.includes(input.outcome)) return null;
    if (typeof input.ts !== "number" || !Number.isFinite(input.ts) || input.ts < 0) return null;
    if (typeof input.id !== "string" || !ID_PATTERN.test(input.id)) return null;
    if (input.detail !== undefined && input.detail !== null && typeof input.detail !== "string") return null;
    const detail = cleanText(input.detail || "", MAX_DETAIL_CHARS);
    const entry = {
      id: input.id,
      ts: input.ts,
      category: def.category,
      type,
      actor,
      subject,
      puppeteer,
      puppet,
      outcome: input.outcome,
      detail
    };
    if (JSON.stringify(entry).length > MAX_JSON_CHARS) return null;
    return entry;
  }

  // Lenient builder for locally observed events. It sanitises the id so both
  // sides of a deterministic event (for example a release id) converge.
  function build(input) {
    if (!isObject(input)) return null;
    const type = cleanText(input.type, 60);
    const def = Object.prototype.hasOwnProperty.call(TYPES, type) ? TYPES[type] : null;
    if (!def) return null;
    const puppeteer = member(input.puppeteer);
    const puppet = member(input.puppet);
    if (!puppeteer || !puppet || puppeteer === puppet) return null;
    const ts = input.ts === undefined ? Date.now() : Number(input.ts);
    if (!Number.isFinite(ts) || ts < 0) return null;
    const prefix = type.split("-")[0] || "log";
    const rawId = sanitiseId(input.id);
    const id = rawId && ID_PATTERN.test(rawId)
      ? rawId : generateId(prefix, puppeteer, puppet, ts);
    return validate({
      id,
      ts,
      category: def.category,
      type,
      actor: input.actor,
      subject: input.subject,
      puppeteer,
      puppet,
      outcome: input.outcome === undefined ? "ok" : input.outcome,
      detail: input.detail || ""
    });
  }

  function validMemberId(value) {
    return !!member(value);
  }

  function playerName(resolveName, id) {
    if (!id) return "Unknown participant";
    try {
      const resolved = typeof resolveName === "function" ? resolveName(String(id)) : "";
      const clean = cleanText(resolved, 80);
      if (clean) return clean;
    } catch {}
    return "Player " + id;
  }

  function describe(input, resolveName) {
    const entry = validate(input) || input;
    if (!entry || !Object.prototype.hasOwnProperty.call(TYPES, entry.type)) {
      return "Activity recorded";
    }
    const def = TYPES[entry.type];
    const actor = playerName(resolveName, entry.actor);
    const subject = playerName(resolveName, entry.subject);
    let text;
    try {
      text = def.describe(entry, actor, subject);
    } catch {
      text = "Activity recorded";
    }
    if (entry.outcome === "denied") text += " (rejected)";
    else if (entry.outcome === "failed") text += " (failed)";
    return text;
  }

  function categoryLabel(category) {
    return CATEGORY_LABELS[category] || "Activity";
  }

  function outcomeLabel(outcome) {
    return OUTCOME_LABELS[outcome] || "Recorded";
  }

  // Maps raw command names to user-facing control labels before an entry is
  // stored. Unknown future controls fall back to a readable generic label.
  function controlLabel(command) {
    const key = String(command || "").trim().toLowerCase();
    if (!key) return "a control";
    if (key.includes("watermark")) return "Screen Watermark";
    if (key === "speech-controls.say" || key.startsWith("speech-controls.say.")) return "Forced Speech";
    if (key.startsWith("speech-controls")) return "Speech Controls";
    if (key.startsWith("textoverlay") || key.startsWith("text-overlay")) return "Text Overlay";
    for (const [prefix, label] of [
      ["luck", "Luck"],
      ["sedate", "Sedate"],
      ["blindness", "Blindness"],
      ["type", "Type"],
      ["words", "Words"]
    ]) {
      if (key === prefix || key.startsWith(prefix + ".") || key.startsWith(prefix + "-")) return label;
    }
    return "Control";
  }

  function relationKey(entry) {
    if (!entry || !member(entry.puppeteer) || !member(entry.puppet)) return "";
    return String(entry.puppeteer) + ":" + String(entry.puppet);
  }

  function matchesPair(entry, puppeteer, puppet) {
    const left = member(puppeteer);
    const right = member(puppet);
    if (!left || !right || !entry) return false;
    return String(entry.puppeteer) === left && String(entry.puppet) === right;
  }

  function doneId(entry) {
    return !!(entry && typeof entry.id === "string" && ID_PATTERN.test(entry.id));
  }

  ROOT.PuppetClientActivityLog = Object.freeze({
    version: VERSION,
    maxEntries: MAX_ENTRIES,
    maxPerTether: MAX_PER_TETHER,
    maxJsonChars: MAX_JSON_CHARS,
    outcomes: OUTCOMES,
    types: Object.freeze(Object.keys(TYPES)),
    validate,
    build,
    describe,
    categoryFor,
    categoryLabel,
    outcomeLabel,
    controlLabel,
    relationKey,
    matchesPair,
    validMemberId,
    sanitiseId,
    doneId
  });
  console.info("[Puppet Client Activity Log] Shared log schema ready.");
})();
