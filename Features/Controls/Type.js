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
    description: "Send a private sentence the Puppet must type on screen.",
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
      .pc-type{display:grid;gap:12px;min-width:0}
      .pc-type .pc-feature-head{padding-bottom:10px;border-bottom:1px solid var(--pc-border-soft)}
      .lt-card{gap:12px}
      .lt-field{display:grid;gap:7px;min-width:0}
      .lt-field-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
      .lt-field-label{font-size:11px;font-weight:600;letter-spacing:.07em;text-transform:uppercase;color:var(--pc-text-3)}
      #pc-puppeteer .pc-type .lt-sentence{min-height:156px;padding:13px 14px;font-size:13.5px;line-height:1.6;resize:vertical;background:var(--pc-well-bg);border-color:var(--pc-border);box-shadow:var(--pc-shadow-inset)}
      #pc-puppeteer .pc-type .lt-sentence:hover:not(:disabled){border-color:var(--pc-border-accent)}
      .lt-sentence-count{display:inline-flex;align-items:center;min-height:22px;padding:0 8px;border:1px solid var(--pc-border-soft);border-radius:var(--pc-radius-pill);background:var(--pc-well);font-size:11px;font-weight:600;color:var(--pc-text-2);font-variant-numeric:tabular-nums;box-shadow:var(--pc-shadow-inset)}
      .lt-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;border:1px solid var(--pc-border-soft);border-radius:var(--pc-radius-sm);background:linear-gradient(180deg,var(--pc-surface-2),var(--pc-surface-1));box-shadow:inset 0 1px 0 var(--pc-highlight)}
      .lt-repeat-copy{display:grid;gap:2px;min-width:0}
      .lt-repeat-copy .lt-field-label{font-size:12px;letter-spacing:0;text-transform:none;color:var(--pc-text)}
      .pc-type .lt-number{width:96px;flex:0 0 96px;text-align:right;font-size:15px;font-weight:700;font-variant-numeric:tabular-nums;background:var(--pc-well-bg);box-shadow:var(--pc-shadow-inset)}
      .lt-hint{font-size:11.5px;color:var(--pc-text-3);line-height:1.45}
      .lt-options{display:grid;gap:8px;margin:0}
      .lt-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 12px;border:1px solid var(--pc-border);border-radius:var(--pc-radius-sm);background:linear-gradient(180deg,var(--pc-surface-2),var(--pc-surface-1));box-shadow:inset 0 1px 0 var(--pc-highlight);cursor:pointer;min-width:0;transition:background var(--pc-ease),border-color var(--pc-ease),box-shadow var(--pc-ease)}
      .lt-toggle-row:hover{border-color:var(--pc-border-strong);background:linear-gradient(180deg,var(--pc-surface-3),var(--pc-surface-2));box-shadow:inset 0 1px 0 var(--pc-highlight),var(--pc-shadow-card)}
      .lt-toggle-row:focus-within{border-color:var(--pc-border-accent);background:var(--pc-accent-tint);box-shadow:var(--pc-ring),inset 3px 0 0 var(--pc-accent)}
      #pc-puppeteer .lt-toggle-row:focus-within .pc-toggle:focus-visible{box-shadow:none}
      .lt-toggle-row:has(.pc-toggle:checked){border-color:var(--pc-border-accent);background:linear-gradient(180deg,rgba(var(--pc-accent-rgb),.18),var(--pc-selected-to));box-shadow:inset 3px 0 0 var(--pc-accent),inset 0 1px 0 var(--pc-highlight-strong),var(--pc-shadow-card)}
      .lt-toggle-row:has(.pc-toggle:checked):hover:not(:has(.pc-toggle:disabled)){border-color:var(--pc-border-accent);background:linear-gradient(180deg,rgba(var(--pc-accent-rgb),.24),var(--pc-selected-to));box-shadow:inset 3px 0 0 var(--pc-accent),inset 0 1px 0 var(--pc-highlight-strong),var(--pc-shadow-raised)}
      .lt-toggle-row:has(.pc-toggle:checked) .lt-toggle-title{color:var(--pc-accent-soft)}
      .lt-toggle-row:has(.pc-toggle:checked) .lt-toggle-description{color:var(--pc-text-2)}
      .lt-toggle-row:has(.pc-toggle:disabled){cursor:not-allowed;border-color:var(--pc-border);background:var(--pc-surface-1);box-shadow:none}
      .lt-toggle-row:has(.pc-toggle:disabled):hover{background:var(--pc-surface-1);border-color:var(--pc-border);box-shadow:none}
      .lt-toggle-row:has(.pc-toggle:disabled) .lt-toggle-title,.lt-toggle-row:has(.pc-toggle:disabled) .lt-toggle-description{color:var(--pc-text-disabled)}
      .lt-toggle-copy{display:grid;gap:2px;min-width:0}
      .lt-toggle-title{font-size:12.5px;font-weight:600;color:var(--pc-text);line-height:1.35;transition:color var(--pc-ease)}
      .lt-toggle-description{font-size:11.5px;color:var(--pc-text-3);line-height:1.45}
      .lt-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
      .lt-actions .pc-button{flex:1 1 140px}
      .lt-actions .pc-button--primary{flex:2 1 160px}
      .lt-actions .pc-button--ghost{flex:1 1 110px}
      .lt-status{display:flex;align-items:center;margin:0;min-height:34px;padding:7px 10px;border:1px solid var(--pc-border-soft);border-radius:var(--pc-radius-sm);background:var(--pc-well-bg);font-size:12px;line-height:1.5;color:var(--pc-text-2);box-shadow:var(--pc-shadow-inset)}
      .lt-note{margin:0;padding-left:10px;border-left:2px solid var(--pc-border-soft);font-size:11.5px;line-height:1.5;color:var(--pc-text-3);max-width:62ch}
      @media(max-width:420px){.lt-row{flex-wrap:wrap}.pc-type .lt-number{width:100%;flex:1 1 100%}.lt-toggle-row{align-items:flex-start}}
      @media(prefers-reduced-motion:reduce){.lt-toggle-row,.lt-toggle-title,.lt-toggle-row:has(.pc-toggle:checked){transition:none}}
      `;

      const shell = make("div", "pc-feature pc-type");
      const target = make("div", "pc-control-target", "No Puppet selected.");
      const compose = make("section", "pc-feature-card lt-card");
      const composeHead = make("div", "pc-feature-head");
      composeHead.append(
        make("h2", "pc-feature-title", "Typing task"),
        make("p", "pc-feature-desc", "Shown on the Puppet's screen only; never sent to game chat.")
      );
      compose.append(composeHead);

      const sentenceField = make("label", "lt-field");
      const sentenceHead = make("span", "lt-field-head");
      const sentenceCount = make("span", "lt-sentence-count", "0 / 2000");
      sentenceHead.append(make("span", "lt-field-label", "Sentence to type"), sentenceCount);
      const sentence = make("textarea", "pc-textarea lt-sentence");
      sentence.rows = 3;
      sentence.maxLength = 2000;
      sentence.placeholder = "Write the sentence here…";
      sentence.setAttribute("aria-label", "Sentence the Puppet must type");
      sentence.spellcheck = false;
      sentenceField.append(sentenceHead, sentence);

      const repeatField = make("label", "lt-field");
      const repeatRow = make("div", "lt-row");
      const repeatCopy = make("div", "lt-repeat-copy");
      repeatCopy.append(
        make("span", "lt-field-label", "Repetitions"),
        make("span", "lt-hint", "Times the Puppet must type it.")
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

      const options = make("div", "lt-options");
      const blackoutRow = make("label", "lt-toggle-row");
      const blackoutCopy = make("span", "lt-toggle-copy");
      blackoutCopy.append(
        make("span", "lt-toggle-title", "Full-screen blackout"),
        make("span", "lt-toggle-description", "Black out the area behind the typing interface.")
      );
      const blackout = make("input", "pc-toggle lt-toggle");
      blackout.type = "checkbox";
      blackoutRow.append(blackoutCopy, blackout);

      const strictRow = make("label", "lt-toggle-row");
      const strictCopy = make("span", "lt-toggle-copy");
      strictCopy.append(
        make("span", "lt-toggle-title", "Strict mode"),
        make("span", "lt-toggle-description", "An incorrect character clears the entry immediately.")
      );
      const strictMode = make("input", "pc-toggle lt-toggle");
      strictMode.type = "checkbox";
      strictMode.setAttribute("aria-label", "Enable strict typing mode");
      strictRow.append(strictCopy, strictMode);
      options.append(blackoutRow, strictRow);

      const actions = make("div", "lt-actions");
      const sendButton = make("button", "pc-button pc-button--primary", "Send task");
      sendButton.type = "button";
      const clearButton = make("button", "pc-button pc-button--ghost", "Clear task");
      clearButton.type = "button";
      actions.append(sendButton, clearButton);

      const status = make("p", "pc-feature-status pc-control-state lt-status", "Choose a verified Puppet tether to begin.");
      status.setAttribute("aria-live", "polite");

      compose.append(sentenceField, repeatField, options, actions, status);
      const note = make("p", "pc-feature-note lt-note", "The Puppet types into a Puppet Client overlay, not chat. Exact matches complete automatically; Enter clears an entry, or Strict clears on the first wrong character.");
      shell.append(target, compose, note);
      workspace.append(style, shell);

      function onlinePeer() {
        const peer = context.getSelectedParticipant();
        return peer?.bonded ? peer : null;
      }

      function update() {
        const peer = context.getSelectedParticipant();
        target.textContent = peer
          ? "Target Puppet: " + (peer.label || peer.id) + " · ID " + peer.id
          : "No Puppet selected.";
        sentenceCount.textContent = sentence.value.length + " / " + sentence.maxLength;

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
