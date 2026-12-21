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
    description: "Filter words, replace text, limit messages and send Forced Speech.",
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
        .pc-speech{display:grid;gap:12px;min-width:0}
        .pc-speech [hidden]{display:none!important}
        .pc-speech .pc-control-state{margin:0;min-height:18px;font-size:12px;line-height:1.5;color:var(--pc-text-2)}
        .pc-speech .pc-empty{padding:16px 12px;border:1px solid var(--pc-border-soft);border-radius:var(--pc-radius-sm);background:var(--pc-well-bg);color:var(--pc-text-3);font-size:12px;line-height:1.5;text-align:center;box-shadow:var(--pc-shadow-inset)}
        .pc-speech-nav{display:flex;gap:4px;min-width:0;padding:4px;overflow-x:auto;overflow-y:hidden;border:1px solid var(--pc-border-soft);border-radius:var(--pc-radius-md);background:var(--pc-well-bg);box-shadow:var(--pc-shadow-inset);scrollbar-width:none}
        .pc-speech-nav::-webkit-scrollbar{display:none}
        .pc-speech-tab{flex:0 0 auto;min-height:32px;padding:0 12px;margin:0;border:1px solid transparent;border-radius:var(--pc-radius-sm);background:transparent;color:var(--pc-text-2);font:600 12px/1 var(--pc-font);cursor:pointer;white-space:nowrap;transition:color var(--pc-ease),border-color var(--pc-ease),background var(--pc-ease),box-shadow var(--pc-ease)}
        .pc-speech-tab:hover{color:var(--pc-text);background:rgba(var(--pc-soft-rgb),.05)}
        .pc-speech-tab.active{color:var(--pc-accent-soft);border-color:var(--pc-border-accent);background:linear-gradient(180deg,rgba(var(--pc-accent-rgb),.22),rgba(var(--pc-accent-rgb),.09));box-shadow:inset 0 1px 0 var(--pc-highlight-strong),inset 0 -2px 0 var(--pc-accent)}
        .pc-speech-tab.active:hover{color:var(--pc-accent-soft);background:linear-gradient(180deg,rgba(var(--pc-accent-rgb),.28),rgba(var(--pc-accent-rgb),.13))}
        .pc-speech-tab:active{background:rgba(var(--pc-soft-rgb),.08)}
        .pc-speech-tab.active:active{background:linear-gradient(180deg,rgba(var(--pc-accent-rgb),.30),rgba(var(--pc-accent-rgb),.15))}
        .pc-speech-tab:focus-visible{outline:none;box-shadow:var(--pc-ring);border-radius:var(--pc-radius-sm)}
        .pc-speech-savebar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:10px 12px;border:1px solid var(--pc-border);border-left:3px solid var(--pc-border-strong);border-radius:var(--pc-radius-sm);background:linear-gradient(180deg,var(--pc-surface-2),var(--pc-surface-1));box-shadow:inset 0 1px 0 var(--pc-highlight),var(--pc-shadow-card)}
        .pc-speech-savebar .pc-button{flex:0 0 auto}
        .pc-speech-save-status{font-size:12px;line-height:1.45;color:var(--pc-text-2);margin:0;min-width:0;flex:1 1 180px;overflow-wrap:anywhere}
        .pc-speech-save-status.dirty{color:var(--pc-warning)}
        .pc-speech-save-status.ok{color:var(--pc-success)}
        .pc-speech-section-wrap{min-width:0}
        .pc-speech-card{display:grid;gap:12px;min-width:0}
        .pc-speech-section{display:grid;gap:12px;min-width:0}
        .pc-speech-section[hidden]{display:none}
        .pc-speech-head{display:grid;gap:3px;min-width:0;padding-bottom:2px}
        .pc-speech-head-row{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;min-width:0;flex-wrap:wrap;padding-bottom:10px;border-bottom:1px solid var(--pc-border-soft)}
        .pc-speech-help{font-size:11.5px;line-height:1.5;color:var(--pc-text-3);margin:0}
        .pc-speech-enable{display:inline-flex;align-items:center;gap:8px;flex:0 0 auto;min-height:30px;padding:4px 9px;border:1px solid var(--pc-border);border-radius:var(--pc-radius-pill);background:var(--pc-card-bg-quiet);font-size:11.5px;font-weight:600;color:var(--pc-text-2);cursor:pointer;white-space:nowrap;box-shadow:inset 0 1px 0 var(--pc-highlight);transition:background var(--pc-ease),border-color var(--pc-ease),color var(--pc-ease),box-shadow var(--pc-ease)}
        .pc-speech-enable:hover{color:var(--pc-text);border-color:var(--pc-border-strong);background:var(--pc-surface-2)}
        .pc-speech-enable:has(input:checked){border-color:var(--pc-border-accent);background:linear-gradient(180deg,rgba(var(--pc-accent-rgb),.20),rgba(var(--pc-accent-rgb),.08));color:var(--pc-accent-soft);box-shadow:inset 0 1px 0 var(--pc-highlight-strong),0 2px 8px -4px rgba(var(--pc-accent-rgb),.45)}
        .pc-speech-enable:has(input:focus-visible){box-shadow:var(--pc-ring);background:rgba(var(--pc-soft-rgb),.05)}
        #pc-puppeteer .pc-speech-enable:has(input:focus-visible) .pc-toggle:focus-visible{box-shadow:none}
        .pc-speech-enable:has(input:disabled){color:var(--pc-text-disabled);cursor:not-allowed;border-color:var(--pc-border);background:var(--pc-surface-1);box-shadow:none}
        .pc-speech-enable:has(input:disabled):hover{color:var(--pc-text-disabled);background:var(--pc-surface-1)}
        .pc-speech-row{display:flex;gap:8px;align-items:center;min-width:0;flex-wrap:wrap}
        .pc-speech-addrow > .pc-input{flex:1 1 180px;min-width:0}
        .pc-speech-label{font-size:12px;font-weight:600;color:var(--pc-text-2)}
        .pc-speech-meta{font-size:11.5px;line-height:1.5;color:var(--pc-text-3);margin:0}
        .pc-speech-error{font-size:11.5px;line-height:1.45;color:var(--pc-danger-soft);margin:0;padding:6px 9px;border:1px solid var(--pc-danger-border);border-radius:var(--pc-radius-sm);background:var(--pc-danger-bg);min-height:0}
        .pc-speech-error:empty{display:none}
        .pc-speech-listhead{display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0}
        .pc-speech-list{list-style:none;margin:0;padding:4px;display:grid;gap:2px;max-height:250px;overflow-y:auto;overflow-x:hidden;border:1px solid var(--pc-border-soft);border-radius:var(--pc-radius-sm);background:var(--pc-well-bg);box-shadow:var(--pc-shadow-inset)}
        .pc-speech-item{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 8px;border:0;border-bottom:1px solid var(--pc-border-soft);border-radius:var(--pc-radius-sm);min-width:0;flex-wrap:wrap;transition:background var(--pc-ease)}
        .pc-speech-item:last-child{border-bottom:0}
        .pc-speech-item:hover{background:rgba(var(--pc-soft-rgb),.045)}
        .pc-speech-item-text{font-size:12.5px;font-weight:500;color:var(--pc-text);overflow-wrap:anywhere;min-width:0;flex:1 1 160px;line-height:1.45}
        .pc-speech-item-actions{display:flex;gap:6px;flex:0 0 auto}
        .pc-speech-item > .pc-input{flex:1 1 110px;min-width:0;width:auto;background:var(--pc-well-bg);box-shadow:var(--pc-shadow-inset)}
        .pc-speech-edit-options{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:1 1 100%;min-width:0;padding:8px;border:1px solid var(--pc-border-soft);border-radius:var(--pc-radius-sm);background:var(--pc-surface-1)}
        .pc-speech-edit-options > .pc-input{flex:1 1 120px;width:auto;min-width:0}
        .pc-speech-pill-row{display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
        .pc-speech-pill-row[hidden]{display:none}
        .pc-speech .pc-speech-inline-range{width:clamp(90px,22vw,160px);flex:0 1 160px;min-width:70px}
        .pc-speech .pc-speech-inline-number{width:72px;flex:0 0 72px;text-align:right;background:var(--pc-well-bg);box-shadow:var(--pc-shadow-inset)}
        .pc-speech-modebar{display:flex;align-items:center;gap:8px 12px;flex-wrap:wrap;padding:10px 12px;background:var(--pc-well-bg);border:1px solid var(--pc-border);border-left:3px solid var(--pc-border-strong);border-radius:var(--pc-radius-sm);min-width:0;box-shadow:var(--pc-shadow-inset)}
        .pc-speech .pc-speech-mode-select{width:auto;min-width:140px;flex:0 1 auto}
        .pc-speech-count{display:inline-flex;align-items:center;min-height:22px;padding:0 8px;border:1px solid var(--pc-border-soft);border-radius:var(--pc-radius-pill);background:var(--pc-surface-2);font-size:11px;color:var(--pc-text-2);font-weight:600;font-variant-numeric:tabular-nums}
        .pc-speech-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
        .pc-speech-tool{display:grid;gap:9px;padding:12px;border:1px solid var(--pc-border-soft);border-radius:var(--pc-radius-sm);background:var(--pc-well-bg);box-shadow:var(--pc-shadow-inset);min-width:0}
        .pc-speech-tool .pc-button{justify-self:start}
        .pc-speech-limit{display:grid;gap:8px;padding:11px 12px;border:1px solid var(--pc-border);border-radius:var(--pc-radius-sm);background:linear-gradient(180deg,var(--pc-surface-2),var(--pc-surface-1));box-shadow:inset 0 1px 0 var(--pc-highlight);min-width:0}
        .pc-speech-limit-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
        .pc-speech-limit-title{font-size:12.5px;font-weight:600;color:var(--pc-text);line-height:1.35}
        .pc-speech-limit-body{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
        .pc-speech .pc-speech-limit-input{width:96px;flex:0 0 96px;text-align:right;font-weight:600;font-variant-numeric:tabular-nums;background:var(--pc-well-bg);box-shadow:var(--pc-shadow-inset)}
        #pc-puppeteer .pc-speech .pc-speech-limit-input:disabled{opacity:1;color:var(--pc-text-disabled);-webkit-text-fill-color:var(--pc-text-disabled);background:var(--pc-surface-1);border-color:var(--pc-border);box-shadow:none;cursor:not-allowed}
        .pc-speech-preview{min-height:46px;padding:11px 13px;background:linear-gradient(180deg,var(--pc-well),var(--pc-surface-1));border:1px solid var(--pc-border);border-left:3px solid var(--pc-accent);border-radius:var(--pc-radius-sm);box-shadow:inset 0 1px 0 var(--pc-highlight);color:var(--pc-text);font-size:12.5px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}
        .pc-speech-preview-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
        .pc-speech-preview-label{font-size:11px;font-weight:600;letter-spacing:.07em;text-transform:uppercase;color:var(--pc-text-3)}
        .pc-speech-result{padding:11px 13px;border-radius:var(--pc-radius-sm);border:1px solid var(--pc-border);border-left:3px solid var(--pc-border-strong);background:var(--pc-well-bg);box-shadow:var(--pc-shadow-inset);font-size:12px;line-height:1.5;color:var(--pc-text-2);overflow-wrap:anywhere}
        .pc-speech-result.bad{border-color:var(--pc-danger-border);border-left-color:var(--pc-danger);background:var(--pc-danger-bg);color:var(--pc-text);box-shadow:inset 3px 0 0 var(--pc-danger)}
        .pc-speech-result.good{border-color:var(--pc-success-border);border-left-color:var(--pc-success);background:var(--pc-success-bg);color:var(--pc-text);box-shadow:inset 3px 0 0 var(--pc-success)}
        .pc-speech-counter{font-size:11px;color:var(--pc-text-3);font-variant-numeric:tabular-nums}
        .pc-speech-details{margin-top:2px;padding:0 10px;border:1px solid var(--pc-border-soft);border-radius:var(--pc-radius-sm);background:var(--pc-well-bg);box-shadow:var(--pc-shadow-inset)}
        .pc-speech-details summary{cursor:pointer;font-size:11.5px;font-weight:600;color:var(--pc-text-2);list-style:none;display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:34px;padding:2px;margin:0;border-radius:var(--pc-radius-sm);transition:background var(--pc-ease),color var(--pc-ease)}
        .pc-speech-details summary::-webkit-details-marker{display:none}
        .pc-speech-details summary::after{content:"+";display:grid;place-items:center;width:20px;height:20px;border-radius:50%;background:var(--pc-surface-2);border:1px solid var(--pc-border-soft);color:var(--pc-text-3);font-size:13px;line-height:1;font-weight:600}
        .pc-speech-details[open] summary::after{content:"−";color:var(--pc-accent-soft);border-color:var(--pc-border-accent);background:var(--pc-accent-tint)}
        .pc-speech-details summary:hover{color:var(--pc-text)}
        .pc-speech-details summary:active{color:var(--pc-accent-soft)}
        .pc-speech-details summary:focus-visible{outline:none;box-shadow:var(--pc-ring)}
        .pc-speech-details p{margin:0;padding:8px 2px 10px;border-top:1px solid var(--pc-border-soft);font-size:11.5px;line-height:1.5;color:var(--pc-text-2)}
        .pc-speech-shout-body{display:grid;gap:9px;padding:10px 0 0;border-top:1px solid var(--pc-border-soft);min-width:0}
        .pc-speech-range-row{display:flex;align-items:center;gap:8px 10px;flex-wrap:wrap;min-width:0}
        .pc-speech-range-row .pc-range{flex:1 1 140px;width:auto;min-width:100px}
        .pc-speech-range-value{font-size:12px;font-weight:600;flex:0 0 auto;font-variant-numeric:tabular-nums}
        @media(max-width:560px){
          .pc-speech-nav{flex-wrap:wrap;overflow-x:visible}
          .pc-speech-tab{padding:0 10px}
        }
        @media(max-width:480px){
          .pc-speech-savebar{align-items:stretch;border-left-width:1px}
          .pc-speech-savebar .pc-button{width:100%}
          .pc-speech-item{align-items:flex-start}
          .pc-speech-item-actions{width:100%;justify-content:flex-end}
          .pc-speech-tool .pc-button{justify-self:stretch}
          .pc-speech .pc-speech-mode-select{flex:1 1 100%;width:100%}
        }
        @media(prefers-reduced-motion:reduce){.pc-speech-tab,.pc-speech-enable,.pc-speech-item,.pc-speech-details summary{transition:none}}
      `;

      const shell = make("div", "pc-feature pc-speech");
      const target = make("div", "pc-control-target", "No Puppet selected.");

      const tabs = [
        ["blocked", "Blocked Words"],
        ["replacements", "Word Replacement"],
        ["limits", "Message Limits"],
        ["shouting", "Shouting"],
        ["forced", "Forced Speech"]
      ];
      const nav = make("div", "pc-speech-nav");
      nav.setAttribute("role", "tablist");
      nav.setAttribute("aria-label", "Speech Controls sections");
      const tabButtons = new Map();
      for (const [id, label] of tabs) {
        const button = make("button", "pc-speech-tab", label);
        button.type = "button";
        button.id = "pc-speech-tab-" + id;
        button.setAttribute("role", "tab");
        button.setAttribute("aria-controls", "pc-speech-section-" + id);
        button.dataset.section = id;
        button.addEventListener("click", () => {
          activeSection = id;
          refreshSections();
        });
        tabButtons.set(id, button);
        nav.appendChild(button);
      }
      nav.addEventListener("keydown", event => {
        const ids = tabs.map(item => item[0]);
        const index = ids.indexOf(activeSection);
        let next = -1;
        if (event.key === "ArrowRight") next = (index + 1) % ids.length;
        else if (event.key === "ArrowLeft") next = (index - 1 + ids.length) % ids.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = ids.length - 1;
        if (next < 0) return;
        event.preventDefault();
        activeSection = ids[next];
        refreshSections();
        tabButtons.get(activeSection).focus();
      });

      const saveStatus = make("p", "pc-speech-save-status", "Choose a Puppet to configure Speech Controls.");
      saveStatus.setAttribute("aria-live", "polite");
      const applyButton = make("button", "pc-button pc-button--primary", "Apply to Puppet");
      applyButton.type = "button";
      const saveBar = make("div", "pc-speech-savebar");
      saveBar.append(saveStatus, applyButton);

      const sectionsHost = make("div", "pc-speech-section-wrap");

      // ---- Blocked Words ---------------------------------------------------
      const blockedSection = make("section", "pc-feature-card pc-speech-card pc-speech-section");
      const blockedHead = make("div", "pc-speech-head");
      blockedHead.append(
        make("h2", "pc-feature-title", "Blocked Words"),
        make("p", "pc-feature-desc", "Block messages containing these words or phrases."),
        make("p", "pc-speech-help", "Whole words and phrases only. Matching ignores case, spacing and punctuation.")
      );
      const blockedInputRow = make("div", "pc-speech-row pc-speech-addrow");
      const blockedInput = make("input", "pc-input");
      blockedInput.type = "text";
      blockedInput.placeholder = "Add a blocked word or phrase";
      blockedInput.setAttribute("aria-label", "New blocked word or phrase");
      blockedInput.maxLength = RULES.LIMITS.MAX_ENTRY_CHARS;
      const blockedAdd = make("button", "pc-button pc-button--primary", "Add");
      blockedAdd.type = "button";
      blockedInputRow.append(blockedInput, blockedAdd);
      const blockedError = make("p", "pc-speech-error", "");
      const blockedCount = make("span", "pc-speech-count", "0 / " + RULES.LIMITS.MAX_BLOCKED_WORDS);
      const blockedListHead = make("div", "pc-speech-listhead");
      blockedListHead.append(make("span", "pc-speech-label", "Blocked entries"), blockedCount);
      const blockedList = make("ul", "pc-speech-list");
      const blockedEmpty = make("div", "pc-empty", "No blocked words yet.");
      blockedSection.append(blockedHead, blockedInputRow, blockedError, blockedListHead, blockedList, blockedEmpty);

      const blockedTest = make("div", "pc-speech-tool");
      blockedTest.append(make("span", "pc-speech-label", "Test a message"));
      const blockedTestInput = make("textarea", "pc-textarea");
      blockedTestInput.rows = 2;
      blockedTestInput.placeholder = "Type a message to check whether it would be blocked";
      blockedTestInput.setAttribute("aria-label", "Message to test against blocked words");
      const blockedTestButton = make("button", "pc-button pc-button--compact", "Check message");
      blockedTestButton.type = "button";
      const blockedTestResult = make("div", "pc-speech-result", "Results appear here.");
      blockedTestResult.setAttribute("aria-live", "polite");
      blockedTest.append(blockedTestInput, blockedTestButton, blockedTestResult);
      blockedSection.append(blockedTest);

      // ---- Word Replacement ------------------------------------------------
      const replacementSection = make("section", "pc-feature-card pc-speech-card pc-speech-section");
      const replacementHead = make("div", "pc-speech-head");
      replacementHead.append(
        make("h2", "pc-feature-title", "Word Replacement"),
        make("p", "pc-feature-desc", "Replace words before sending. Use the format word:replacementword."),
        make("p", "pc-speech-help", "Longest match wins. Replacements do not run twice.")
      );
      const replaceInputRow = make("div", "pc-speech-row pc-speech-addrow");
      const replaceInput = make("input", "pc-input");
      replaceInput.type = "text";
      replaceInput.placeholder = "word:replacementword";
      replaceInput.setAttribute("aria-label", "New word replacement in word:replacementword format");
      replaceInput.maxLength = RULES.LIMITS.MAX_ENTRY_CHARS * 2 + 8;
      const replaceAdd = make("button", "pc-button pc-button--primary", "Add");
      replaceAdd.type = "button";
      replaceInputRow.append(replaceInput, replaceAdd);
      const replaceOptions = make("div", "pc-speech-modebar");
      const replaceModeSelect = make("select", "pc-select pc-speech-mode-select");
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
      const replaceHead = make("div", "pc-speech-listhead");
      replaceHead.append(make("span", "pc-speech-label", "Saved replacements"), replaceCount);
      const replaceList = make("ul", "pc-speech-list");
      const replaceEmpty = make("div", "pc-empty", "No replacements yet. Add an entry using word:replacementword.");
      replacementSection.append(replacementHead, replaceInputRow, replaceOptions, replaceError, replaceHead, replaceList, replaceEmpty);

      const replaceTest = make("div", "pc-speech-tool");
      replaceTest.append(make("span", "pc-speech-label", "Preview a message"));
      const replaceTestInput = make("textarea", "pc-textarea");
      replaceTestInput.rows = 2;
      replaceTestInput.placeholder = "Type a message to preview replacements and rule checks";
      replaceTestInput.setAttribute("aria-label", "Message to preview against Speech Controls");
      const replaceTestButton = make("button", "pc-button pc-button--compact", "Preview message");
      replaceTestButton.type = "button";
      const replaceTestResult = make("div", "pc-speech-result", "The transformed message and rule checks appear here.");
      replaceTestResult.setAttribute("aria-live", "polite");
      replaceTest.append(replaceTestInput, replaceTestButton, replaceTestResult);
      replacementSection.append(replaceTest);

      // ---- Message Limits --------------------------------------------------
      const limitsSection = make("section", "pc-feature-card pc-speech-card pc-speech-section");
      const limitsHead = make("div", "pc-speech-head");
      limitsHead.append(
        make("h2", "pc-feature-title", "Message Limits"),
        make("p", "pc-feature-desc", "Block messages that break these size limits.")
      );
      limitsSection.append(limitsHead);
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
        const input = make("input", "pc-input pc-speech-limit-input");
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
      limitCard("maxWords", "Maximum words per message", "Blocks messages with more words than this.", 1, RULES.LIMITS.MAX_WORDS_MAX);
      limitCard("minWords", "Minimum words per message", "Blocks messages with fewer words than this.", 0, RULES.LIMITS.MAX_WORDS_MAX);
      limitCard("maxCharsPerWord", "Maximum characters per word", "Blocks messages with a word longer than this.", 1, RULES.LIMITS.MAX_CHARS_PER_WORD_MAX);
      const limitsError = make("p", "pc-speech-error", "");
      const countingDetails = make("details", "pc-speech-details");
      countingDetails.append(
        make("summary", "", "How words are counted"),
        make("p", "", "Words are split on whitespace and must contain a letter or number. Hyphenated expressions count as one word; their parts are checked separately for the character limit. Surrounding punctuation is ignored, and emoji count as one visible character.")
      );
      limitsSection.append(limitsError, countingDetails);

      // ---- Shouting --------------------------------------------------------
      const shoutingSection = make("section", "pc-feature-card pc-speech-card pc-speech-section");
      const shoutingHeadRow = make("div", "pc-speech-head-row");
      const shoutingHead = make("div", "pc-speech-head");
      shoutingHead.append(
        make("h2", "pc-feature-title", "Forbid Shouting"),
        make("p", "pc-feature-desc", "Block messages with too many uppercase letters.")
      );
      const shoutingSwitch = make("label", "pc-speech-enable");
      const shoutingToggle = make("input", "pc-toggle");
      shoutingToggle.type = "checkbox";
      shoutingToggle.setAttribute("aria-label", "Forbid Shouting");
      shoutingSwitch.append(make("span", "", "Enabled"), shoutingToggle);
      shoutingHeadRow.append(shoutingHead, shoutingSwitch);
      const shoutingCard = make("div", "pc-speech-shout-body");
      const shoutingBody = make("div", "pc-speech-range-row");
      const shoutingRange = make("input", "pc-range");
      shoutingRange.type = "range";
      shoutingRange.min = String(RULES.LIMITS.SHOUTING_THRESHOLD_MIN);
      shoutingRange.max = String(RULES.LIMITS.SHOUTING_THRESHOLD_MAX);
      shoutingRange.step = "5";
      shoutingRange.setAttribute("aria-label", "Shouting sensitivity threshold");
      const shoutingValue = make("span", "pc-control-value pc-speech-range-value", "60%");
      shoutingBody.append(make("span", "pc-speech-label", "Uppercase threshold"), shoutingRange, shoutingValue);
      shoutingCard.append(shoutingBody, make("p", "pc-speech-meta", "Flags a message when uppercase letters reach this share (at least three). Lower values are stricter; short acronyms like UK, ID or OK do not count."));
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
      shoutingSection.append(shoutingHeadRow, shoutingCard);

      // ---- Forced Speech ---------------------------------------------------
      const forcedSection = make("section", "pc-feature-card pc-speech-card pc-speech-section");
      const forcedHead = make("div", "pc-speech-head");
      forcedHead.append(
        make("h2", "pc-feature-title", "Forced Speech"),
        make("p", "pc-feature-desc", "Send a message as your Puppet in room chat."),
        make("p", "pc-speech-help", "Plain room chat only; commands, emotes, whispers and OOC are rejected. Speech Controls still apply.")
      );
      const forcedPillRow = make("div", "pc-speech-pill-row");
      const forcedConnectionPill = make("span", "pc-pill pc-pill--muted", "No Puppet selected");
      const forcedPermissionPill = make("span", "pc-pill pc-pill--muted", "Tether check on send");
      forcedPillRow.append(forcedConnectionPill, forcedPermissionPill);
      const forcedInput = make("textarea", "pc-textarea");
      forcedInput.rows = 3;
      forcedInput.placeholder = "Message for your Puppet to say in room chat";
      forcedInput.setAttribute("aria-label", "Forced Speech message");
      const forcedPreviewHead = make("div", "pc-speech-preview-head");
      const forcedCounter = make("span", "pc-speech-counter", "0 / " + chatLimit());
      forcedPreviewHead.append(make("span", "pc-speech-preview-label", "Preview"), forcedCounter);
      const forcedPreview = make("div", "pc-speech-preview", "Preview appears here.");
      const forcedActions = make("div", "pc-speech-actions");
      const forcedSend = make("button", "pc-button pc-button--primary", "Send as Puppet");
      forcedSend.type = "button";
      const forcedClear = make("button", "pc-button pc-button--ghost", "Clear");
      forcedClear.type = "button";
      forcedActions.append(forcedSend, forcedClear);
      const forcedStatus = make("p", "pc-feature-status pc-control-state", "Choose a verified Puppet tether to use Forced Speech.");
      forcedStatus.setAttribute("aria-live", "polite");
      forcedSection.append(forcedHead, forcedPillRow, forcedInput, forcedPreviewHead, forcedPreview, forcedActions, forcedStatus);

      sectionsHost.append(blockedSection, replacementSection, limitsSection, shoutingSection, forcedSection);
      sectionRefs.set("blocked", blockedSection);
      sectionRefs.set("replacements", replacementSection);
      sectionRefs.set("limits", limitsSection);
      sectionRefs.set("shouting", shoutingSection);
      sectionRefs.set("forced", forcedSection);
      for (const [id, node] of sectionRefs) {
        node.id = "pc-speech-section-" + id;
        node.setAttribute("role", "tabpanel");
        node.setAttribute("aria-labelledby", "pc-speech-tab-" + id);
      }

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
          saveStatus.textContent = "Sending to Puppet…";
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
          saveStatus.textContent = "Unsaved changes.";
        } else if (saveState) {
          saveStatus.textContent = saveState;
        } else {
          const info = context.getControlStatus?.("speech-controls", selectedId);
          if (!info || info.status === "none") saveStatus.textContent = "No saved speech rules yet.";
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
          button.tabIndex = on ? 0 : -1;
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
            const editMode = make("select", "pc-select pc-speech-mode-select");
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
          forcedStatus.textContent = "Ready. Tether and your rules are checked before sending.";
        }
      }

      function loadFor(peer) {
        selectedId = peer ? String(peer.id) : null;
        selectedBonded = !!peer?.bonded;
        target.textContent = peer
          ? "Target Puppet: " + (peer.label || peer.id) + " · ID " + peer.id
          : "No Puppet selected.";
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
