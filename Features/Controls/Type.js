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
      style.textContent = [
        ".pc-type{display:grid;gap:12px;color:#f8eaf2}",
        ".lt-card{display:grid;gap:10px;padding:14px;background:#171019;border:1px solid #63334f;border-radius:11px}",
        ".lt-heading{font-size:14px;font-weight:800;color:#ff9bcc}",
        ".lt-intro{font-size:11px;line-height:1.55;color:#bba5b3;margin:0}",
        ".lt-field{display:grid;gap:6px}",
        ".lt-field-label{font-size:12px;font-weight:700;color:#eacddd}",
        ".lt-sentence{width:100%;min-height:104px;resize:vertical;box-sizing:border-box;padding:12px 13px;background:#100c11;color:#ffe4f1;border:1px solid #68415a;border-radius:9px;font:inherit;font-size:13px;line-height:1.5;outline:none}",
        ".lt-sentence:focus,.lt-number:focus{border-color:#ff9bcc;box-shadow:0 0 0 2px rgba(255,155,204,.12)}",
        ".lt-row{display:flex;align-items:center;justify-content:space-between;gap:12px}",
        ".lt-number{width:100px;box-sizing:border-box;padding:9px 10px;background:#100c11;color:#ffe4f1;border:1px solid #68415a;border-radius:8px;font:inherit}",
        ".lt-hint{font-size:10px;color:#a9909e;line-height:1.45}",
        ".lt-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 12px;background:#211421;border:1px solid #63334f;border-radius:9px}",
        ".lt-toggle-copy{display:grid;gap:3px}",
        ".lt-toggle-title{font-size:12px;font-weight:800;color:#ffb5d8}",
        ".lt-toggle-description{font-size:10px;color:#ad98a7;line-height:1.4}",
        ".lt-toggle{width:18px;height:18px;accent-color:#e879b1;flex:0 0 auto}",
        ".lt-actions{display:grid;grid-template-columns:1fr 1fr;gap:9px}",
        ".lt-button{border:1px solid #874568;border-radius:9px;padding:11px 12px;background:#512541;color:#fff0f8;font:inherit;font-size:12px;font-weight:800;cursor:pointer;transition:background .12s,border-color .12s}",
        ".lt-button:hover:not(:disabled){background:#703455;border-color:#ff9bcc}",
        ".lt-button-secondary{background:#211421;border-color:#63334f;color:#ffc6e1}",
        ".lt-button:disabled{opacity:.42;cursor:not-allowed}",
        ".lt-status{min-height:18px;margin:0;color:#ffb5d8;font-size:11px;line-height:1.45}",
        ".lt-note{margin:0;color:#927f8c;font-size:10px;line-height:1.55}",
        "@media(max-width:420px){.lt-actions{grid-template-columns:1fr}.lt-number{width:88px}}"
      ].join("");

      const shell = make("div", "pc-type");
      const target = make("div", "pc-control-target", "No Puppet selected.");
      const compose = make("section", "lt-card");
      compose.append(
        make("div", "lt-heading", "Typing task"),
        make("p", "lt-intro", "Enter the sentence exactly as you want it displayed. Completion is detected automatically as the Puppet types; the sentence is never sent to game chat.")
      );

      const sentenceField = make("label", "lt-field");
      sentenceField.appendChild(make("span", "lt-field-label", "Sentence to type"));
      const sentence = make("textarea", "lt-sentence");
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
      const repetitions = make("input", "lt-number");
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
      const blackout = make("input", "lt-toggle");
      blackout.type = "checkbox";
      blackoutRow.append(blackoutCopy, blackout);

      const strictRow = make("label", "lt-toggle-row");
      const strictCopy = make("span", "lt-toggle-copy");
      strictCopy.append(
        make("span", "lt-toggle-title", "Strict mode"),
        make("span", "lt-toggle-description", "One incorrect character immediately clears the Puppet's entry.")
      );
      const strictMode = make("input", "lt-toggle");
      strictMode.type = "checkbox";
      strictMode.setAttribute("aria-label", "Enable strict typing mode");
      strictRow.append(strictCopy, strictMode);

      compose.append(sentenceField, repeatField, blackoutRow, strictRow);

      const actions = make("div", "lt-actions");
      const sendButton = make("button", "lt-button", "Send typing task");
      sendButton.type = "button";
      const clearButton = make("button", "lt-button lt-button-secondary", "Clear task");
      clearButton.type = "button";
      actions.append(sendButton, clearButton);

      const status = make("p", "lt-status", "Choose a verified Puppet bond to begin.");
      const note = make("p", "lt-note", "The Puppet sees a Puppet Client overlay, not a chat message. Exact matches complete automatically. In normal mode Enter clears the current entry; Strict mode clears it immediately after an incorrect character. You can also clear the whole task here.");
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
          : "No Puppet selected. Choose one on Dashboard.";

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
          status.textContent = "Select a verified Puppet bond on Dashboard first.";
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
          status.textContent = "Select a verified Puppet bond on Dashboard first.";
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
        update();

        if (!peer) {
          status.textContent = "Choose a Puppet to configure Type.";
        } else if (peer.bonded) {
          status.textContent = "Ready to send a typing task to this Puppet.";
        } else {
          status.textContent = "The Puppet bond is not verified. Type settings are ready when they reconnect.";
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
        if (message.command === "type.set") {
          status.textContent = message.status === "ok"
            ? "Typing task is active on the Puppet's screen."
            : "Puppet could not start the task: " +
              (message.error?.message || message.status || "unknown error");
        } else if (message.command === "type.clear") {
          status.textContent = message.status === "ok"
            ? "Typing task cleared on the Puppet's screen."
            : "Puppet could not clear the task: " +
              (message.error?.message || message.status || "unknown error");
        }
      });

      loadFor(context.getSelectedParticipant());

      const pollTimer = setInterval(() => {
        const peer = context.getSelectedParticipant();
        const online = !!peer?.bonded;
        if ((peer?.id || null) !== selectedId || online !== lastBonded) {
          loadFor(peer);
        }
      }, 1000);

      return () => {
        clearInterval(pollTimer);
        offSelection?.();
        offResponse?.();
        style.remove();
      };
    }
  });

  console.info("[Puppet Client Type] browser interface control registered.");
})();