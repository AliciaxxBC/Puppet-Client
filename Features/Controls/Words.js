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
      style.textContent = [
        ".pc-words{display:grid;gap:12px;color:#f8eaf2}",
        ".lw-card{display:grid;gap:11px;padding:14px;background:#171019;border:1px solid #63334f;border-radius:11px}",
        ".lw-heading{font-size:14px;font-weight:800;color:#ff9bcc}",
        ".lw-intro{font-size:11px;line-height:1.55;color:#bba5b3;margin:0}",
        ".lw-field{display:grid;gap:6px}",
        ".lw-label{font-size:12px;font-weight:700;color:#eacddd}",
        ".lw-input{width:100%;box-sizing:border-box;padding:11px 12px;background:#100c11;color:#ffe4f1;border:1px solid #68415a;border-radius:9px;font:inherit;font-size:15px;outline:none}",
        ".lw-input:focus{border-color:#ff9bcc;box-shadow:0 0 0 2px rgba(255,155,204,.12)}",
        ".lw-stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}",
        ".lw-stat{padding:13px 10px;background:#211421;border:1px solid #63334f;border-radius:10px;text-align:center;min-width:0}",
        ".lw-stat-label{display:block;color:#a9909e;font-size:10px;text-transform:uppercase;letter-spacing:1px;font-weight:800;margin-bottom:5px}",
        ".lw-stat-value{display:block;color:#ffb5d8;font-size:25px;line-height:1.1;font-weight:900;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}",
        ".lw-progress{height:8px;overflow:hidden;border-radius:99px;background:rgba(255,255,255,.1)}",
        ".lw-progress-fill{height:100%;width:0;border-radius:99px;background:linear-gradient(90deg,#d65b9d,#ffb2d8);transition:width .18s ease}",
        ".lw-lock{padding:10px 12px;border-radius:9px;border:1px solid #63334f;background:#211421;color:#ffc6e1;font-size:11px;font-weight:800}",
        ".lw-lock-active{border-color:#a44d78;background:#35182b;color:#ff9fca}",
        ".lw-actions{display:grid;grid-template-columns:1fr 1fr;gap:9px}",
        ".lw-button{border:1px solid #874568;border-radius:9px;padding:11px 12px;background:#512541;color:#fff0f8;font:inherit;font-size:12px;font-weight:800;cursor:pointer}",
        ".lw-button:hover:not(:disabled){background:#703455;border-color:#ff9bcc}",
        ".lw-button-secondary{background:#211421;border-color:#63334f;color:#ffc6e1}",
        ".lw-button:disabled{opacity:.42;cursor:not-allowed}",
        ".lw-status{min-height:18px;margin:0;color:#ffb5d8;font-size:11px;line-height:1.45}",
        ".lw-note{margin:0;color:#927f8c;font-size:10px;line-height:1.55}",
        "@media(max-width:420px){.lw-actions{grid-template-columns:1fr}}"
      ].join("");

      const shell = make("div", "pc-words");
      const target = make("div", "pc-control-target", "No Puppet selected.");
      const compose = make("section", "lw-card");
      compose.append(
        make("div", "lw-heading", "Word allowance"),
        make("p", "lw-intro", "Set how many words the Puppet may send in chat. Regular messages, whispers, and spoken /me, /action or /do text are counted once. When the allowance reaches zero, Puppet Client automatically activates Sedate's existing Block outgoing communication restriction.")
      );

      const field = make("label", "lw-field");
      field.appendChild(make("span", "lw-label", "Words allowed"));
      const input = make("input", "lw-input");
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
      const setButton = make("button", "lw-button", "Set word allowance");
      setButton.type = "button";
      const clearButton = make("button", "lw-button lw-button-secondary", "Clear word count");
      clearButton.type = "button";
      actions.append(setButton, clearButton);

      const status = make("p", "lw-status", "Choose a verified Puppet bond to begin.");
      const note = make("p", "lw-note", "Regular chat, whisper text and spoken /me, /action or /do text are counted; utility commands and Puppet Client's hidden control traffic are not. A manual Sedate communication lock remains independent and is not removed when the word counter is cleared.");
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
          : "No Puppet selected. Choose one on Dashboard.";
        renderPeer(peer);
        updateButtons();

        if (!peer) {
          status.textContent = "Choose a Puppet to configure Words.";
        } else if (peer.bonded) {
          status.textContent = currentWords?.enabled
            ? (currentWords.locked || currentWords.remaining === 0
              ? "Word allowance exhausted. Sedate's automatic communication lock is active."
              : currentWords.remaining + " words remaining.")
            : "Ready to set a word allowance.";
        } else {
          status.textContent = "The Puppet bond is not verified.";
        }
      }

      function setAllowance() {
        const peer = context.getSelectedParticipant();
        const limit = validLimit();
        if (!peer?.bonded) {
          status.textContent = "Select a verified Puppet bond on Dashboard first.";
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
          status.textContent = "Select a verified Puppet bond on Dashboard first.";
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
          } else {
            status.textContent = "Puppet could not update Words: " +
              (message.error?.message || message.status || "unknown error");
          }
        }
      });

      loadFor(context.getSelectedParticipant());

      // Match the established controls' lightweight fallback refresh. This
      // uses only the stable context API, so Words still mounts with an older
      // cached Control-Panel.js. It also picks up changing word metadata.
      const refreshTimer = setInterval(() => {
        const peer = context.getSelectedParticipant();
        const peerId = peer?.id || null;
        const online = !!peer?.bonded;

        if (peerId !== selectedId || online !== selectedBonded) {
          loadFor(peer);
          return;
        }

        if (peer) {
          renderPeer(peer);
          updateButtons();
        }
      }, 1000);

      return () => {
        clearInterval(refreshTimer);
        offSelection?.();
        offResponse?.();
        style.remove();
      };
    }
  });

  console.info("[Puppet Client Words] browser interface control registered.");
})();