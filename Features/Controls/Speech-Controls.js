/* Puppet Client Speech Controls workspace: blocked words, replacements,
 * message limits, shouting and forced speech. Uses the shared design tokens
 * and the existing shared control-state persistence path.
 */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientControlPanel) {
    console.error("[Puppet Client Speech Controls] Control panel is not loaded.");
    return;
  }
  const RULES = ROOT.PuppetClientSpeechRules;
  if (!RULES) {
    console.error("[Puppet Client Speech Controls] Shared speech rules are not loaded.");
    return;
  }

  ROOT.PuppetClientControlPanel.registerControl({
    id: "speech-controls",
    title: "Speech Controls",
    description: "Manage blocked words, word replacements, message limits, shouting and forced speech.",
    keywords: [
      "speech", "chat", "blocked", "words", "replacement", "shouting",
      "limit", "characters", "forced speech", "puppet says", "filter"
    ],

    mount(context, workspace) {
      let selectedId = null;
      let selectedBonded = false;
      let config = RULES.defaultConfig();
      let savedSnapshot = JSON.stringify(config);
      let activeSection = "blocked";
      let editingBlocked = -1;
      let editingReplacement = -1;
      let saveState = null;
      const lastSent = new Map();
      const forcedByPeer = new Map();
      const timers = new Set();
      const sectionRefs = new Map();

      function later(fn, ms) {
        const id = setTimeout(() => {
          timers.delete(id);
          fn();
        }, ms);
        timers.add(id);
        return id;
      }

      const make = (tag, className, value) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (value !== undefined) node.textContent = String(value);
        return node;
      };

      function chatLimit() {
        try {
          const input = ROOT.document?.getElementById?.("InputChat");
          const maxLength = Number(input?.maxLength);
          if (Number.isSafeInteger(maxLength) && maxLength > 0) return maxLength;
        } catch {}
        return RULES.LIMITS.DEFAULT_CHAT_LENGTH;
      }

      const style = make("style");
      style.textContent = `
        .pc-speech{display:grid;gap:10px;min-width:0}
        .pc-speech-nav{display:flex;gap:6px;flex-wrap:wrap}
        .pc-speech-tab{min-height:30px;padding:0 10px;border:1px solid var(--pc-border);border-radius:999px;background:var(--pc-surface-1);color:var(--pc-text-2);font:600 11px/1 var(--pc-font);cursor:pointer;transition:background var(--pc-ease),border-color var(--pc-ease),color var(--pc-ease)}
        .pc-speech-tab:hover{border-color:var(--pc-border-accent);color:var(--pc-text)}
        .pc-speech-tab.active{background:var(--pc-accent-soft);border-color:var(--pc-accent);color:var(--pc-accent-ink)}
        .pc-speech-tab:focus-visible{outline:none;box-shadow:var(--pc-ring)}
        .pc-speech-card{display:grid;gap:10px;min-width:0}
        .pc-speech-section{display:grid;gap:8px;min-width:0}
        .pc-speech-section[hidden]{display:none}
        .pc-speech-row{display:flex;gap:8px;align-items:center;min-width:0;flex-wrap:wrap}
        .pc-speech-row > .pc-input{flex:1 1 150px;min-width:0}
        .pc-speech-label{font-size:11px;font-weight:600;color:var(--pc-text-2)}
        .pc-speech-meta{font-size:10.5px;line-height:1.5;color:var(--pc-text-3);margin:0}
        .pc-speech-error{font-size:11px;line-height:1.45;color:var(--pc-danger);margin:0;min-height:0}
        .pc-speech-error:empty{display:none}
        .pc-speech-list{list-style:none;margin:0;padding:0;display:grid;gap:6px;max-height:220px;overflow-y:auto;scrollbar-width:thin}
        .pc-speech-item{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 9px;background:var(--pc-surface-2);border:1px solid var(--pc-border);border-radius:7px;min-width:0;flex-wrap:wrap}
        .pc-speech-edit-options{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:1 1 100%;min-width:0}
        .pc-speech-inline-range{width:110px;flex:0 1 110px;min-width:60px}
        .pc-speech-inline-number{width:64px;flex:0 0 64px;text-align:right}
        .pc-speech-pill-row[hidden]{display:none}
        .pc-speech-item-text{font-size:11.5px;color:var(--pc-text);overflow-wrap:anywhere;min-width:0;flex:1 1 auto}
        .pc-speech-item-actions{display:flex;gap:5px;flex:0 0 auto}
        .pc-speech-item > .pc-input{flex:1 1 90px;min-width:0;width:auto}
        .pc-speech-count{font-size:10px;color:var(--pc-text-3);font-weight:600}
        .pc-speech-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
        .pc-speech-savebar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:9px 11px;background:var(--pc-surface-2);border:1px solid var(--pc-border);border-radius:8px}
        .pc-speech-savebar .pc-button{flex:0 0 auto}
        .pc-speech-save-status{font-size:11px;line-height:1.45;color:var(--pc-text-2);margin:0;min-width:0;flex:1 1 auto;overflow-wrap:anywhere}
        .pc-speech-save-status.dirty{color:var(--pc-warning)}
        .pc-speech-save-status.ok{color:var(--pc-success)}
        .pc-speech-limit{display:grid;gap:7px;padding:10px 11px;background:var(--pc-surface-2);border:1px solid var(--pc-border);border-radius:8px;min-width:0}
        .pc-speech-limit-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
        .pc-speech-limit-title{font-size:12px;font-weight:700;color:var(--pc-text)}
        .pc-speech-limit-body{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
        .pc-speech-limit-body .pc-input{width:96px;flex:0 0 auto}
        .pc-speech-preview{min-height:38px;padding:8px 10px;background:var(--pc-bg-sidebar);border:1px solid var(--pc-border);border-radius:7px;color:var(--pc-text);font-size:11.5px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}
        .pc-speech-result{padding:8px 10px;border-radius:7px;border:1px solid var(--pc-border);background:var(--pc-surface-2);font-size:11px;line-height:1.5;color:var(--pc-text-2);overflow-wrap:anywhere}
        .pc-speech-result.bad{border-color:var(--pc-danger);color:var(--pc-danger)}
        .pc-speech-result.good{border-color:var(--pc-success);color:var(--pc-success)}
        .pc-speech-counter{font-size:10px;color:var(--pc-text-3);font-variant-numeric:tabular-nums;margin-left:auto}
        .pc-speech-pill-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
        @media(max-width:420px){
          .pc-speech-item{flex-direction:column;align-items:stretch}
          .pc-speech-item-actions{justify-content:flex-end}
          .pc-speech-savebar{align-items:stretch}
          .pc-speech-savebar .pc-button{width:100%}
        }
      `;

      const shell = make("div", "pc-feature pc-speech");
      const target = make("div", "pc-control-target", "No Puppet selected.");

      const nav = make("div", "pc-speech-nav");
      nav.setAttribute("role", "tablist");
      const tabs = [
        ["blocked", "Blocked Words"],
        ["replacements", "Word Replacement"],
        ["limits", "Message Limits"],
        ["shouting", "Shouting"],
        ["forced", "Forced Speech"]
      ];
      const tabButtons = new Map();
      for (const [id, label] of tabs) {
        const button = make("button", "pc-speech-tab", label);
        button.type = "button";
        button.setAttribute("role", "tab");
        button.dataset.section = id;
        button.addEventListener("click", () => {
          activeSection = id;
          refreshSections();
        });
        tabButtons.set(id, button);
        nav.appendChild(button);
      }

      const saveStatus = make("p", "pc-speech-save-status", "Choose a Puppet to configure Speech Controls.");
      saveStatus.setAttribute("aria-live", "polite");
      const applyButton = make("button", "pc-button pc-button--primary", "Apply to Puppet");
      applyButton.type = "button";
      const saveBar = make("div", "pc-speech-savebar");
      saveBar.append(saveStatus, applyButton);

      const sectionsHost = make("div", "pc-speech-section-wrap");

      // ---- Blocked Words ---------------------------------------------------
      const blockedSection = make("section", "pc-feature-card pc-speech-card pc-speech-section");
      blockedSection.append(
        make("div", "pc-feature-kicker", "Speech filter"),
        make("h2", "pc-feature-title", "Blocked Words"),
        make("p", "pc-feature-desc", "Messages containing these words or phrases are blocked before sending. Matching ignores case, spacing, punctuation and hyphen separators, repeated letters and small evasions. Whole words are matched, so blocking \"ass\" does not block \"class\".")
      );
      const blockedInputRow = make("div", "pc-speech-row");
      const blockedInput = make("input", "pc-input");
      blockedInput.type = "text";
      blockedInput.placeholder = "Add a blocked word or phrase";
      blockedInput.setAttribute("aria-label", "New blocked word or phrase");
      blockedInput.maxLength = RULES.LIMITS.MAX_ENTRY_CHARS;
      const blockedAdd = make("button", "pc-button pc-button--primary pc-button--compact", "Add");
      blockedAdd.type = "button";
      blockedInputRow.append(blockedInput, blockedAdd);
      const blockedError = make("p", "pc-speech-error", "");
      const blockedCount = make("span", "pc-speech-count", "0 / " + RULES.LIMITS.MAX_BLOCKED_WORDS);
      const blockedHead = make("div", "pc-speech-row");
      blockedHead.append(make("span", "pc-speech-label", "Blocked entries"), blockedCount);
      const blockedList = make("ul", "pc-speech-list");
      const blockedEmpty = make("div", "pc-empty", "No blocked words yet. Add a word or phrase above.");
      blockedSection.append(blockedInputRow, blockedError, blockedHead, blockedList, blockedEmpty);

      const blockedTest = make("div", "pc-speech-limit");
      blockedTest.append(make("span", "pc-speech-label", "Test a message against this list"));
      const blockedTestInput = make("textarea", "pc-textarea");
      blockedTestInput.rows = 2;
      blockedTestInput.placeholder = "Type a message to check whether it would be blocked";
      const blockedTestButton = make("button", "pc-button pc-button--compact", "Check message");
      blockedTestButton.type = "button";
      const blockedTestResult = make("div", "pc-speech-result", "Results appear here.");
      blockedTest.append(blockedTestInput, blockedTestButton, blockedTestResult);
      blockedSection.append(blockedTest);

      // ---- Word Replacement ------------------------------------------------
      const replacementSection = make("section", "pc-feature-card pc-speech-card pc-speech-section");
      replacementSection.append(
        make("div", "pc-feature-kicker", "Speech transform"),
        make("h2", "pc-feature-title", "Word Replacement"),
        make("p", "pc-feature-desc", "Automatically replace words before the message is sent. Use the format word:replacementword. Longer matches win, replacements never run recursively, and the transformed message is checked against Blocked Words and every limit.")
      );
      const replaceInputRow = make("div", "pc-speech-row");
      const replaceInput = make("input", "pc-input");
      replaceInput.type = "text";
      replaceInput.placeholder = "word:replacementword";
      replaceInput.setAttribute("aria-label", "New word replacement in word:replacementword format");
      replaceInput.maxLength = RULES.LIMITS.MAX_ENTRY_CHARS * 2 + 8;
      const replaceAdd = make("button", "pc-button pc-button--primary pc-button--compact", "Add");
      replaceAdd.type = "button";
      replaceInputRow.append(replaceInput, replaceAdd);
      const replaceOptions = make("div", "pc-speech-limit-body");
      const replaceModeSelect = make("select", "pc-input");
      replaceModeSelect.setAttribute("aria-label", "Replacement mode");
      for (const [value, label] of [["chance", "Chance"], ["every", "Every Nth occurrence"]]) {
        const option = make("option", "", label);
        option.value = value;
        replaceModeSelect.appendChild(option);
      }
      replaceModeSelect.value = "chance";
      const replaceChanceGroup = make("span", "pc-speech-pill-row");
      const replaceChanceRange = make("input", "pc-range pc-speech-inline-range");
      replaceChanceRange.type = "range";
      replaceChanceRange.min = String(RULES.LIMITS.REPLACEMENT_CHANCE_MIN);
      replaceChanceRange.max = String(RULES.LIMITS.REPLACEMENT_CHANCE_MAX);
      replaceChanceRange.step = "1";
      replaceChanceRange.value = String(RULES.LIMITS.DEFAULT_REPLACEMENT_CHANCE);
      replaceChanceRange.setAttribute("aria-label", "Replacement chance percentage");
      const replaceChanceValue = make("span", "pc-control-value", RULES.LIMITS.DEFAULT_REPLACEMENT_CHANCE + "%");
      replaceChanceGroup.append(make("span", "pc-speech-label", "Chance"), replaceChanceRange, replaceChanceValue);
      const replaceEveryGroup = make("span", "pc-speech-pill-row");
      const replaceEveryInput = make("input", "pc-input pc-speech-inline-number");
      replaceEveryInput.type = "number";
      replaceEveryInput.min = String(RULES.LIMITS.REPLACEMENT_EVERY_N_MIN);
      replaceEveryInput.max = String(RULES.LIMITS.REPLACEMENT_EVERY_N_MAX);
      replaceEveryInput.step = "1";
      replaceEveryInput.value = String(RULES.LIMITS.DEFAULT_REPLACEMENT_EVERY_N);
      replaceEveryInput.setAttribute("aria-label", "Replace every Nth eligible occurrence");
      replaceEveryGroup.append(make("span", "pc-speech-label", "Every"), replaceEveryInput,
        make("span", "pc-speech-label", "eligible occurrence(s)"));
      replaceOptions.append(make("span", "pc-speech-label", "Mode"), replaceModeSelect,
        replaceChanceGroup, replaceEveryGroup);
      function refreshReplacementInputMode() {
        const every = replaceModeSelect.value === "every";
        replaceChanceGroup.hidden = every;
        replaceEveryGroup.hidden = !every;
      }
      replaceModeSelect.addEventListener("change", refreshReplacementInputMode);
      replaceChanceRange.addEventListener("input", () => {
        replaceChanceValue.textContent = Number(replaceChanceRange.value) + "%";
      });
      refreshReplacementInputMode();
      function replacementModeText(entry) {
        if (entry.mode === "every") {
          return "Every " + entry.everyN + " occurrence" + (entry.everyN === 1 ? "" : "s");
        }
        return entry.chance + "% chance";
      }
      const replaceError = make("p", "pc-speech-error", "");
      const replaceCount = make("span", "pc-speech-count", "0 / " + RULES.LIMITS.MAX_REPLACEMENTS);
      const replaceHead = make("div", "pc-speech-row");
      replaceHead.append(make("span", "pc-speech-label", "Saved replacements"), replaceCount);
      const replaceList = make("ul", "pc-speech-list");
      const replaceEmpty = make("div", "pc-empty", "No replacements yet. Add an entry using word:replacementword.");
      replacementSection.append(replaceInputRow, replaceOptions, replaceError, replaceHead, replaceList, replaceEmpty);

      const replaceTest = make("div", "pc-speech-limit");
      replaceTest.append(make("span", "pc-speech-label", "Preview a message"));
      const replaceTestInput = make("textarea", "pc-textarea");
      replaceTestInput.rows = 2;
      replaceTestInput.placeholder = "Type a message to preview replacements and rule checks";
      const replaceTestButton = make("button", "pc-button pc-button--compact", "Preview message");
      replaceTestButton.type = "button";
      const replaceTestResult = make("div", "pc-speech-result", "The transformed message and rule checks appear here.");
      replaceTest.append(replaceTestInput, replaceTestButton, replaceTestResult);
      replacementSection.append(replaceTest);

      // ---- Message Limits --------------------------------------------------
      const limitsSection = make("section", "pc-feature-card pc-speech-card pc-speech-section");
      limitsSection.append(
        make("div", "pc-feature-kicker", "Message size"),
        make("h2", "pc-feature-title", "Message Limits"),
        make("p", "pc-feature-desc", "Block messages that are too long, too short, or that contain a word over the character limit. Word count splits on whitespace; a token counts as a word when it contains a letter or number. Hyphenated expressions count as one word; hyphen-separated parts are checked separately for the character limit. Surrounding punctuation and symbols are ignored, and emoji/graphemes count as one visible character.")
      );
      const limits = {};
      function limitCard(key, title, description, min, max) {
        const card = make("div", "pc-speech-limit");
        const head = make("div", "pc-speech-limit-head");
        const titleEl = make("span", "pc-speech-limit-title", title);
        const toggle = make("input", "pc-toggle");
        toggle.type = "checkbox";
        toggle.setAttribute("aria-label", title);
        head.append(titleEl, toggle);
        const body = make("div", "pc-speech-limit-body");
        const input = make("input", "pc-input");
        input.type = "number";
        input.min = String(min);
        input.max = String(max);
        input.step = "1";
        input.setAttribute("aria-label", title + " value");
        const suffix = make("span", "pc-speech-meta", key === "maxCharsPerWord" ? "characters per word" : "words per message");
        body.append(make("span", "pc-speech-label", "Limit"), input, suffix);
        card.append(head, body, make("p", "pc-speech-meta", description));
        toggle.addEventListener("change", () => {
          config[key].enabled = toggle.checked === true;
          limits[key].input.disabled = !config[key].enabled;
          markChanged();
        });
        input.addEventListener("input", () => {
          const raw = input.value.trim();
          config[key].value = raw === "" ? NaN : Number(raw);
          markChanged();
        });
        limits[key] = { toggle, input };
        limitsSection.append(card);
      }
      limitCard("maxWords", "Maximum words per message", "Blocks messages with more words than this limit.", 1, RULES.LIMITS.MAX_WORDS_MAX);
      limitCard("minWords", "Minimum words per message", "Blocks messages with fewer words than this limit.", 0, RULES.LIMITS.MAX_WORDS_MAX);
      limitCard("maxCharsPerWord", "Maximum characters per word", "Blocks messages containing any single word longer than this limit.", 1, RULES.LIMITS.MAX_CHARS_PER_WORD_MAX);
      const limitsError = make("p", "pc-speech-error", "");
      limitsSection.append(limitsError);

      // ---- Shouting --------------------------------------------------------
      const shoutingSection = make("section", "pc-feature-card pc-speech-card pc-speech-section");
      shoutingSection.append(
        make("div", "pc-feature-kicker", "Tone"),
        make("h2", "pc-feature-title", "Forbid Shouting"),
        make("p", "pc-feature-desc", "Blocks messages where too much of the text is uppercase. Punctuation and numbers are ignored, and short all-capital acronyms such as UK, ID or OK are not counted as shouting.")
      );
      const shoutingCard = make("div", "pc-speech-limit");
      const shoutingHead = make("div", "pc-speech-limit-head");
      shoutingHead.append(make("span", "pc-speech-limit-title", "Forbid Shouting"));
      const shoutingToggle = make("input", "pc-toggle");
      shoutingToggle.type = "checkbox";
      shoutingToggle.setAttribute("aria-label", "Forbid Shouting");
      shoutingHead.appendChild(shoutingToggle);
      const shoutingBody = make("div", "pc-speech-limit-body");
      const shoutingRange = make("input", "pc-range");
      shoutingRange.type = "range";
      shoutingRange.min = String(RULES.LIMITS.SHOUTING_THRESHOLD_MIN);
      shoutingRange.max = String(RULES.LIMITS.SHOUTING_THRESHOLD_MAX);
      shoutingRange.step = "5";
      shoutingRange.setAttribute("aria-label", "Shouting sensitivity threshold");
      const shoutingValue = make("span", "pc-control-value", "60%");
      shoutingBody.append(make("span", "pc-speech-label", "Uppercase threshold"), shoutingRange, shoutingValue);
      shoutingCard.append(shoutingHead, shoutingBody, make("p", "pc-speech-meta", "A message is treated as shouting when the share of uppercase letters reaches this threshold (and it has at least three uppercase letters). Lower values are stricter."));
      shoutingToggle.addEventListener("change", () => {
        config.shouting.enabled = shoutingToggle.checked === true;
        shoutingRange.disabled = !config.shouting.enabled;
        markChanged();
      });
      shoutingRange.addEventListener("input", () => {
        config.shouting.threshold = Number(shoutingRange.value);
        shoutingValue.textContent = config.shouting.threshold + "%";
        markChanged();
      });
      shoutingSection.append(shoutingCard);

      // ---- Forced Speech ---------------------------------------------------
      const forcedSection = make("section", "pc-feature-card pc-speech-card pc-speech-section");
      forcedSection.append(
        make("div", "pc-feature-kicker", "Puppeteer message"),
        make("h2", "pc-feature-title", "Forced Speech"),
        make("p", "pc-feature-desc", "Write a message and send it as ordinary room chat from your Puppet's character. Only plain room chat is supported; commands, emotes, whispers and OOC syntax are rejected. Blocked Words, replacements, shouting and message limits apply to the final text.")
      );
      const forcedPillRow = make("div", "pc-speech-pill-row");
      const forcedConnectionPill = make("span", "pc-pill pc-pill--muted", "No Puppet selected");
      const forcedPermissionPill = make("span", "pc-pill pc-pill--muted", "Tether check on send");
      forcedPillRow.append(forcedConnectionPill, forcedPermissionPill);
      const forcedInput = make("textarea", "pc-textarea");
      forcedInput.rows = 3;
      forcedInput.placeholder = "Message for your Puppet to say in room chat";
      forcedInput.setAttribute("aria-label", "Forced Speech message");
      const forcedCounter = make("span", "pc-speech-counter", "0 / " + chatLimit());
      const forcedPreview = make("div", "pc-speech-preview", "Preview appears here.");
      const forcedActions = make("div", "pc-speech-actions");
      const forcedSend = make("button", "pc-button pc-button--primary", "Send as Puppet");
      forcedSend.type = "button";
      const forcedClear = make("button", "pc-button", "Clear");
      forcedClear.type = "button";
      forcedActions.append(forcedSend, forcedClear, forcedCounter);
      const forcedStatus = make("p", "pc-feature-status", "Choose a verified Puppet tether to use Forced Speech.");
      forcedStatus.setAttribute("aria-live", "polite");
      forcedSection.append(forcedPillRow, forcedInput, forcedPreview, forcedActions, forcedStatus);

      sectionsHost.append(blockedSection, replacementSection, limitsSection, shoutingSection, forcedSection);
      sectionRefs.set("blocked", blockedSection);
      sectionRefs.set("replacements", replacementSection);
      sectionRefs.set("limits", limitsSection);
      sectionRefs.set("shouting", shoutingSection);
      sectionRefs.set("forced", forcedSection);

      shell.append(target, nav, saveBar, sectionsHost);
      workspace.append(style, shell);

      // ---- State helpers ---------------------------------------------------
      function validate() {
        return RULES.validateConfig(config);
      }

      function isDirty() {
        return JSON.stringify(config) !== savedSnapshot;
      }

      function updateSaveBar() {
        const validation = validate();
        const dirty = isDirty();
        const peer = selectedId;
        const canApply = !!peer && selectedBonded && dirty && validation.ok && saveState !== "sending";
        applyButton.disabled = !canApply;
        saveStatus.classList.toggle("dirty", dirty && validation.ok && saveState !== "ok");
        saveStatus.classList.toggle("ok", saveState === "ok");
        if (saveState === "sending") {
          saveStatus.textContent = "Sending Speech Controls to Puppet…";
        } else if (!selectedId) {
          saveStatus.textContent = "Choose a Puppet to configure Speech Controls.";
        } else if (!selectedBonded) {
          saveStatus.textContent = "The Puppet tether is not verified. Saved settings are shown but not applied.";
        } else if (!validation.ok) {
          saveStatus.textContent = "Cannot apply: " + validation.errors[0];
        } else if (saveState === "pending") {
          saveStatus.textContent = "Saved locally — pending delivery to the Puppet.";
        } else if (saveState === "ok" && !dirty) {
          saveStatus.textContent = "Saved and confirmed on Puppet.";
        } else if (saveState === "error") {
          // Error text is set by the response handler until the next edit.
        } else if (dirty) {
          saveStatus.textContent = "Unsaved changes. Press Apply to Puppet.";
        } else if (saveState) {
          saveStatus.textContent = saveState;
        } else {
          const info = context.getControlStatus?.("speech-controls", selectedId);
          if (!info || info.status === "none") saveStatus.textContent = "No saved Speech Controls on this Puppet yet.";
          else if (info.status === "pending") saveStatus.textContent = "Saved locally — pending delivery to the Puppet.";
          else if (info.status === "failed") saveStatus.textContent = "Last change failed: " + (info.error || "not applied") + ".";
          else saveStatus.textContent = (info.label || "Saved") + " · revision " + info.revision + ".";
        }
      }

      function markChanged() {
        saveState = null;
        updateSaveBar();
        updateLimitsError();
        updateBlockedTestHint();
        refreshShouting();
      }

      function updateLimitsError() {
        const validation = validate();
        limitsError.textContent = validation.ok ? "" : validation.errors.join(" ");
      }

      function updateBlockedTestHint() {
        blockedCount.textContent = config.blockedWords.length + " / " + RULES.LIMITS.MAX_BLOCKED_WORDS;
        replaceCount.textContent = config.replacements.length + " / " + RULES.LIMITS.MAX_REPLACEMENTS;
      }

      function refreshShouting() {
        shoutingToggle.checked = config.shouting.enabled === true;
        shoutingRange.disabled = !config.shouting.enabled;
        shoutingRange.value = String(config.shouting.threshold);
        shoutingValue.textContent = config.shouting.threshold + "%";
      }

      function refreshLimits() {
        for (const key of Object.keys(limits)) {
          const value = config[key]?.value;
          limits[key].toggle.checked = config[key]?.enabled === true;
          limits[key].input.disabled = config[key]?.enabled !== true;
          limits[key].input.value = Number.isFinite(value) ? String(value) : "";
        }
        updateLimitsError();
      }

      function refreshSections() {
        for (const [id, node] of sectionRefs) node.hidden = id !== activeSection;
        for (const [id, button] of tabButtons) {
          const on = id === activeSection;
          button.classList.toggle("active", on);
          button.setAttribute("aria-selected", on ? "true" : "false");
        }
      }

      function rebuildBlockedList() {
        blockedList.replaceChildren();
        blockedEmpty.hidden = config.blockedWords.length > 0;
        blockedCount.textContent = config.blockedWords.length + " / " + RULES.LIMITS.MAX_BLOCKED_WORDS;
        if (editingBlocked >= config.blockedWords.length) editingBlocked = -1;
        config.blockedWords.forEach((word, index) => {
          const item = make("li", "pc-speech-item");
          if (editingBlocked === index) {
            const input = make("input", "pc-input");
            input.type = "text";
            input.value = word;
            input.maxLength = RULES.LIMITS.MAX_ENTRY_CHARS;
            input.setAttribute("aria-label", "Edit blocked word");
            const actions = make("div", "pc-speech-item-actions");
            const save = make("button", "pc-button pc-button--primary pc-button--compact", "Save");
            save.type = "button";
            const cancel = make("button", "pc-button pc-button--compact", "Cancel");
            cancel.type = "button";
            save.addEventListener("click", () => {
              const next = input.value.trim();
              const updated = config.blockedWords.slice();
              updated[index] = next;
              const test = RULES.validateConfig({ ...config, blockedWords: updated });
              if (!test.ok) {
                blockedError.textContent = test.errors.join(" ");
                return;
              }
              blockedError.textContent = "";
              config.blockedWords = test.config.blockedWords;
              editingBlocked = -1;
              rebuildBlockedList();
              markChanged();
            });
            cancel.addEventListener("click", () => {
              editingBlocked = -1;
              blockedError.textContent = "";
              rebuildBlockedList();
            });
            actions.append(save, cancel);
            item.append(input, actions);
          } else {
            const edit = make("button", "pc-button pc-button--compact", "Edit");
            edit.type = "button";
            const del = make("button", "pc-button pc-button--danger pc-button--compact", "Delete");
            del.type = "button";
            edit.addEventListener("click", () => {
              editingBlocked = index;
              blockedError.textContent = "";
              rebuildBlockedList();
            });
            del.addEventListener("click", () => {
              config.blockedWords = config.blockedWords.filter((_, i) => i !== index);
              editingBlocked = -1;
              blockedError.textContent = "";
              rebuildBlockedList();
              markChanged();
            });
            const actions = make("div", "pc-speech-item-actions");
            actions.append(edit, del);
            item.append(make("span", "pc-speech-item-text", word), actions);
          }
          blockedList.appendChild(item);
        });
      }

      function rebuildReplacementList() {
        replaceList.replaceChildren();
        replaceEmpty.hidden = config.replacements.length > 0;
        replaceCount.textContent = config.replacements.length + " / " + RULES.LIMITS.MAX_REPLACEMENTS;
        if (editingReplacement >= config.replacements.length) editingReplacement = -1;
        config.replacements.forEach((entry, index) => {
          const item = make("li", "pc-speech-item");
          if (editingReplacement === index) {
            const fromInput = make("input", "pc-input");
            fromInput.type = "text";
            fromInput.value = entry.from;
            fromInput.placeholder = "word";
            fromInput.maxLength = RULES.LIMITS.MAX_ENTRY_CHARS;
            fromInput.setAttribute("aria-label", "Replacement source word");
            const toInput = make("input", "pc-input");
            toInput.type = "text";
            toInput.value = entry.to;
            toInput.placeholder = "replacementword";
            toInput.maxLength = RULES.LIMITS.MAX_ENTRY_CHARS;
            toInput.setAttribute("aria-label", "Replacement destination word");
            const editOptions = make("div", "pc-speech-edit-options");
            const editMode = make("select", "pc-input");
            editMode.setAttribute("aria-label", "Edit replacement mode");
            for (const [value, label] of [["chance", "Chance"], ["every", "Every Nth occurrence"]]) {
              const option = make("option", "", label);
              option.value = value;
              editMode.appendChild(option);
            }
            editMode.value = entry.mode === "every" ? "every" : "chance";
            const editChanceGroup = make("span", "pc-speech-pill-row");
            const editChanceInput = make("input", "pc-range pc-speech-inline-range");
            editChanceInput.type = "range";
            editChanceInput.min = String(RULES.LIMITS.REPLACEMENT_CHANCE_MIN);
            editChanceInput.max = String(RULES.LIMITS.REPLACEMENT_CHANCE_MAX);
            editChanceInput.step = "1";
            editChanceInput.value = String(entry.chance);
            editChanceInput.setAttribute("aria-label", "Edit replacement chance percentage");
            const editChanceValue = make("span", "pc-control-value", entry.chance + "%");
            editChanceGroup.append(make("span", "pc-speech-label", "Chance"), editChanceInput, editChanceValue);
            const editEveryGroup = make("span", "pc-speech-pill-row");
            const editEveryInput = make("input", "pc-input pc-speech-inline-number");
            editEveryInput.type = "number";
            editEveryInput.min = String(RULES.LIMITS.REPLACEMENT_EVERY_N_MIN);
            editEveryInput.max = String(RULES.LIMITS.REPLACEMENT_EVERY_N_MAX);
            editEveryInput.step = "1";
            editEveryInput.value = String(entry.everyN);
            editEveryInput.setAttribute("aria-label", "Edit replace every Nth eligible occurrence");
            editEveryGroup.append(make("span", "pc-speech-label", "Every"), editEveryInput,
              make("span", "pc-speech-label", "eligible occurrence(s)"));
            const syncEditMode = () => {
              const every = editMode.value === "every";
              editChanceGroup.hidden = every;
              editEveryGroup.hidden = !every;
            };
            editMode.addEventListener("change", syncEditMode);
            editChanceInput.addEventListener("input", () => {
              editChanceValue.textContent = Number(editChanceInput.value) + "%";
            });
            syncEditMode();
            editOptions.append(make("span", "pc-speech-label", "Mode"), editMode,
              editChanceGroup, editEveryGroup);
            const actions = make("div", "pc-speech-item-actions");
            const save = make("button", "pc-button pc-button--primary pc-button--compact", "Save");
            save.type = "button";
            const cancel = make("button", "pc-button pc-button--compact", "Cancel");
            cancel.type = "button";
            save.addEventListener("click", () => {
              const updated = config.replacements.slice();
              updated[index] = {
                from: fromInput.value, to: toInput.value,
                mode: editMode.value, chance: Number(editChanceInput.value),
                everyN: editMode.value === "every"
                  ? Number(editEveryInput.value)
                  : RULES.LIMITS.DEFAULT_REPLACEMENT_EVERY_N
              };
              const test = RULES.validateConfig({ ...config, replacements: updated });
              if (!test.ok) {
                replaceError.textContent = test.errors.join(" ");
                return;
              }
              replaceError.textContent = "";
              config.replacements = test.config.replacements;
              editingReplacement = -1;
              rebuildReplacementList();
              markChanged();
            });
            cancel.addEventListener("click", () => {
              editingReplacement = -1;
              replaceError.textContent = "";
              rebuildReplacementList();
            });
            actions.append(save, cancel);
            item.append(fromInput, toInput, editOptions, actions);
          } else {
            const edit = make("button", "pc-button pc-button--compact", "Edit");
            edit.type = "button";
            const del = make("button", "pc-button pc-button--danger pc-button--compact", "Delete");
            del.type = "button";
            edit.addEventListener("click", () => {
              editingReplacement = index;
              replaceError.textContent = "";
              rebuildReplacementList();
            });
            del.addEventListener("click", () => {
              config.replacements = config.replacements.filter((_, i) => i !== index);
              editingReplacement = -1;
              replaceError.textContent = "";
              rebuildReplacementList();
              markChanged();
            });
            const actions = make("div", "pc-speech-item-actions");
            actions.append(edit, del);
            item.append(make("span", "pc-speech-item-text",
              entry.from + ":" + entry.to + " · " + replacementModeText(entry)), actions);
          }
          replaceList.appendChild(item);
        });
      }

      function addBlocked() {
        const value = blockedInput.value;
        const candidate = config.blockedWords.concat([value]);
        const test = RULES.validateConfig({ ...config, blockedWords: candidate });
        if (!test.ok) {
          blockedError.textContent = test.errors[0];
          return;
        }
        blockedError.textContent = "";
        config.blockedWords = test.config.blockedWords;
        blockedInput.value = "";
        editingBlocked = -1;
        rebuildBlockedList();
        markChanged();
      }

      function addReplacement() {
        const value = replaceInput.value;
        let nextEntry = value;
        const splitAt = value.indexOf(":");
        if (splitAt >= 0) {
          nextEntry = {
            from: value.slice(0, splitAt),
            to: value.slice(splitAt + 1),
            mode: replaceModeSelect.value,
            chance: Number(replaceChanceRange.value),
            everyN: replaceModeSelect.value === "every"
              ? Number(replaceEveryInput.value)
              : RULES.LIMITS.DEFAULT_REPLACEMENT_EVERY_N
          };
        }
        const candidate = config.replacements.concat([nextEntry]);
        const test = RULES.validateConfig({ ...config, replacements: candidate });
        if (!test.ok) {
          replaceError.textContent = test.errors[0];
          return;
        }
        replaceError.textContent = "";
        config.replacements = test.config.replacements;
        replaceInput.value = "";
        replaceModeSelect.value = "chance";
        replaceChanceRange.value = String(RULES.LIMITS.DEFAULT_REPLACEMENT_CHANCE);
        replaceChanceValue.textContent = RULES.LIMITS.DEFAULT_REPLACEMENT_CHANCE + "%";
        replaceEveryInput.value = String(RULES.LIMITS.DEFAULT_REPLACEMENT_EVERY_N);
        refreshReplacementInputMode();
        editingReplacement = -1;
        rebuildReplacementList();
        markChanged();
      }

      function describeOutcome(outcome, name) {
        if (!outcome.ok) return RULES.feedbackFor(outcome.reason, name, outcome.value);
        const parts = ["Allowed."];
        if (outcome.changes.length) {
          parts.push("Would send: \"" + outcome.output + "\"");
        }
        parts.push("Words: " + outcome.counts.words + " · longest word: " + outcome.counts.maxWordLength);
        if (outcome.conflicts.length) {
          parts.push("Overlapping replacement rules: " + outcome.conflicts.map(c =>
            c.text + " (" + c.kept + " kept, " + c.skipped + " skipped)").join("; "));
        }
        return parts.join(" ");
      }

      function testBlockedMessage() {
        const text = blockedTestInput.value;
        const engine = RULES.createEngine(config);
        const blocked = engine.findBlocked(text);
        if (blocked) {
          blockedTestResult.className = "pc-speech-result bad";
          blockedTestResult.textContent = "Blocked by rule \"" + blocked.rule.raw + "\".";
        } else {
          blockedTestResult.className = "pc-speech-result good";
          blockedTestResult.textContent = "Allowed: no blocked word or phrase was found.";
        }
      }

      function previewMessage() {
        const text = replaceTestInput.value;
        const engine = RULES.createEngine(config);
        const outcome = engine.evaluate(text);
        replaceTestResult.className = "pc-speech-result " + (outcome.ok ? "good" : "bad");
        replaceTestResult.textContent = describeOutcome(outcome, selectedId ? "Puppet" : "Puppet");
      }

      function updateForcedUi() {
        const peer = context.getSelectedParticipant();
        const bonded = !!(peer && peer.bonded);
        const limit = chatLimit();
        const value = forcedInput.value;
        const trimmed = value.trim();
        const len = value.length;
        forcedCounter.textContent = len + " / " + limit;
        forcedPreview.textContent = trimmed || "Preview appears here.";
        if (!peer) {
          forcedConnectionPill.textContent = "No Puppet selected";
          forcedConnectionPill.className = "pc-pill pc-pill--muted";
        } else if (bonded) {
          forcedConnectionPill.textContent = "Connected";
          forcedConnectionPill.className = "pc-pill pc-pill--ok";
        } else {
          forcedConnectionPill.textContent = "Not verified / offline";
          forcedConnectionPill.className = "pc-pill pc-pill--warn";
        }
        const state = peer ? forcedByPeer.get(peer.id) : null;
        const pending = !!(state && state.pending);
        const validation = RULES.validateForcedMessage(value, limit);
        forcedSend.disabled = !peer || !bonded || pending || !validation.ok;
        if (state && state.text) {
          forcedStatus.textContent = state.text;
        } else if (!peer) {
          forcedStatus.textContent = "Choose a verified Puppet tether to use Forced Speech.";
        } else if (!bonded) {
          forcedStatus.textContent = "The Puppet tether is not verified. Forced Speech is disabled.";
        } else {
          forcedStatus.textContent = "Ready. The Puppet validates the tether, permission and Speech Controls before sending.";
        }
      }

      function loadFor(peer) {
        selectedId = peer ? String(peer.id) : null;
        selectedBonded = !!peer?.bonded;
        target.textContent = peer
          ? "Target Puppet: " + (peer.label || peer.id) + " · ID " + peer.id
          : "No Puppet selected. Choose one on Dashboard or press Open Control in Tethering.";
        const saved = peer ? context.getSetting("state", null, peer.id) : null;
        config = saved ? RULES.sanitiseConfig(saved) : RULES.defaultConfig();
        savedSnapshot = JSON.stringify(config);
        saveState = null;
        editingBlocked = -1;
        editingReplacement = -1;
        blockedError.textContent = "";
        replaceError.textContent = "";
        blockedTestResult.className = "pc-speech-result";
        blockedTestResult.textContent = "Results appear here.";
        replaceTestResult.className = "pc-speech-result";
        replaceTestResult.textContent = "The transformed message and rule checks appear here.";
        refreshLimits();
        refreshShouting();
        rebuildBlockedList();
        rebuildReplacementList();
        refreshSections();
        updateSaveBar();
        updateForcedUi();
      }

      function applyConfig() {
        const peer = context.getSelectedParticipant();
        if (!peer || !peer.bonded) {
          saveStatus.textContent = "Select a verified Puppet tether on Dashboard first.";
          return;
        }
        const validation = validate();
        if (!validation.ok) {
          saveStatus.textContent = "Cannot apply: " + validation.errors[0];
          return;
        }
        const plain = validation.config;
        saveState = "sending";
        updateSaveBar();
        try {
          lastSent.set(peer.id, JSON.stringify(plain));
          context.sendCommand("speech-controls.set", plain, peer.id);
        } catch (error) {
          saveState = "error";
          saveStatus.textContent = "Could not send Speech Controls: " + (error.message || error);
        }
        updateSaveBar();
      }

      function sendForced() {
        const peer = context.getSelectedParticipant();
        if (!peer || !peer.bonded) {
          forcedStatus.textContent = "Select a verified Puppet tether first.";
          return;
        }
        const state = forcedByPeer.get(peer.id);
        if (state && state.pending) return;
        const validation = RULES.validateForcedMessage(forcedInput.value, chatLimit());
        if (!validation.ok) {
          forcedByPeer.set(peer.id, { pending: false, text: "Rejected: " + validation.error });
          updateForcedUi();
          return;
        }
        const operationId = "fs-" + (String(ROOT.Player?.MemberNumber || "0")) + "-" +
          Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
        const entry = {
          operationId,
          peerId: peer.id,
          pending: true,
          text: "Pending: waiting for Puppet acknowledgement.",
          timer: null
        };
        forcedByPeer.set(peer.id, entry);
        updateForcedUi();
        try {
          entry.requestId = context.sendCommand("speech-controls.say", {
            message: validation.text,
            operationId
          }, peer.id);
        } catch (error) {
          entry.pending = false;
          entry.text = "Failed: " + (error.message || error);
          updateForcedUi();
          return;
        }
        entry.timer = later(() => {
          const current = forcedByPeer.get(peer.id);
          if (!current || current.operationId !== operationId || !current.pending) return;
          current.pending = false;
          current.text = "Not confirmed. The message may or may not have been sent. It will not be resent automatically.";
          if (selectedId === peer.id) updateForcedUi();
        }, 15000);
      }

      // ---- Events ----------------------------------------------------------
      blockedAdd.addEventListener("click", addBlocked);
      blockedInput.addEventListener("keydown", event => {
        if (event.key === "Enter") {
          event.preventDefault();
          addBlocked();
        }
      });
      replaceAdd.addEventListener("click", addReplacement);
      replaceInput.addEventListener("keydown", event => {
        if (event.key === "Enter") {
          event.preventDefault();
          addReplacement();
        }
      });
      blockedTestButton.addEventListener("click", testBlockedMessage);
      replaceTestButton.addEventListener("click", previewMessage);
      applyButton.addEventListener("click", applyConfig);
      forcedInput.addEventListener("input", updateForcedUi);
      forcedSend.addEventListener("click", sendForced);
      forcedClear.addEventListener("click", () => {
        forcedInput.value = "";
        const peer = context.getSelectedParticipant();
        if (peer) forcedByPeer.set(peer.id, { pending: false, text: "Message cleared." });
        updateForcedUi();
        forcedInput.focus();
      });

      const offSelection = context.onSelectionChange(peer => loadFor(peer));
      const offStatus = context.onParticipantStatus(peer => {
        if (!peer) return;
        if (String(peer.id) !== selectedId) return;
        if (!!peer.bonded !== selectedBonded) {
          selectedBonded = !!peer.bonded;
          updateSaveBar();
        }
        updateForcedUi();
      });
      const offResponse = context.onResponse(message => {
        if (String(message.from) !== String(selectedId)) return;
        if (message.command === "speech-controls.set" || message.command === "speech-controls.clear") {
          if (message.status === "ok") {
            const sent = lastSent.get(selectedId);
            if (sent) savedSnapshot = sent;
            saveState = "ok";
          } else if (["queued", "pending", "timeout"].includes(message.status)) {
            saveState = "pending";
          } else {
            saveState = "error";
            saveStatus.textContent = "Puppet could not apply Speech Controls: " +
              (message.error?.message || message.status || "unknown error");
            updateSaveBar();
            saveStatus.textContent = "Puppet could not apply Speech Controls: " +
              (message.error?.message || message.status || "unknown error");
            return;
          }
          updateSaveBar();
          return;
        }
        if (message.command === "speech-controls.say") {
          const entry = forcedByPeer.get(selectedId);
          if (!entry) return;
          const result = message.result || {};
          if (message.status === "ok" && result.operationId && entry.operationId &&
              result.operationId !== entry.operationId) return;
          if (entry.timer) {
            clearTimeout(entry.timer);
            timers.delete(entry.timer);
            entry.timer = null;
          }
          if (message.status === "ok") {
            entry.pending = false;
            entry.text = result.duplicate
              ? "Sent to room (already delivered; no duplicate message was sent)."
              : "Sent to room as your Puppet.";
          } else if (message.status === "error") {
            entry.pending = false;
            entry.text = "Rejected: " + (message.error?.message || "the Puppet refused the message.");
          } else if (message.status === "timeout") {
            entry.pending = false;
            entry.text = "Not confirmed. The message may or may not have been sent. It will not be resent automatically.";
          } else if (["queued", "pending"].includes(message.status)) {
            entry.text = "Pending: waiting for Puppet acknowledgement.";
          }
          updateForcedUi();
        }
      });

      loadFor(context.getSelectedParticipant());

      return () => {
        offStatus?.();
        offSelection?.();
        offResponse?.();
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
        style.remove();
      };
    }
  });

  console.info("[Puppet Client Speech Controls] browser interface control registered.");
})();
