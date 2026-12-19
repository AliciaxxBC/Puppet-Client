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