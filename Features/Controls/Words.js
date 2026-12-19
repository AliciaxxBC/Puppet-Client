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
      style.textContent = `
      .pc-words{display:grid;gap:10px;min-width:0}
      .lw-card{display:grid;gap:10px;min-width:0}
      .lw-field{display:grid;gap:5px;min-width:0}
      .lw-label{font-size:11px;font-weight:600;color:var(--pc-text-2)}
      .lw-input{font-size:14px;font-weight:600}
      .lw-stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
      .lw-stat{padding:11px 10px;background:var(--pc-surface-2);border:1px solid var(--pc-border);border-radius:8px;text-align:center;min-width:0}
      .lw-stat-label{display:block;color:var(--pc-text-3);font-size:9.5px;text-transform:uppercase;letter-spacing:.09em;font-weight:700;margin-bottom:4px}
      .lw-stat-value{display:block;color:var(--pc-accent-text);font-size:23px;line-height:1.1;font-weight:700;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
      .lw-progress{height:6px;overflow:hidden;border-radius:99px;background:var(--pc-surface-active)}
      .lw-progress-fill{height:100%;width:0;border-radius:99px;background:var(--pc-accent);transition:width .18s ease}
      .lw-lock{padding:9px 11px;border-radius:8px;border:1px solid var(--pc-border);background:var(--pc-surface-2);color:var(--pc-text-2);font-size:10.5px;font-weight:600;line-height:1.45}
      .lw-lock-active{border-color:var(--pc-warning-border);background:var(--pc-warning-bg);color:var(--pc-warning)}
      .lw-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
      .lw-actions .pc-button{min-height:34px}
      @media(max-width:420px){.lw-actions{grid-template-columns:1fr}}
      `;

      const shell = make("div", "pc-feature pc-words");
      const target = make("div", "pc-control-target", "No Puppet selected.");
      const compose = make("section", "pc-feature-card lw-card");
      const composeHead = make("div", "pc-feature-head");
      composeHead.append(
        make("div", "pc-feature-kicker", "Chat limit"),
        make("h2", "pc-feature-title", "Word allowance"),
        make("p", "pc-feature-desc", "Set how many words the Puppet may send in chat. Regular messages, whispers, and spoken /me, /action or /do text are counted once. When the allowance reaches zero, Puppet Client automatically activates Sedate's existing Block outgoing communication restriction.")
      );
      compose.append(composeHead);

      const field = make("label", "lw-field");
      field.appendChild(make("span", "lw-label", "Words allowed"));
      const input = make("input", "pc-input lw-input");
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
      const setButton = make("button", "pc-button pc-button--primary", "Set word allowance");
      setButton.type = "button";
      const clearButton = make("button", "pc-button", "Clear word count");
      clearButton.type = "button";
      actions.append(setButton, clearButton);

      const status = make("p", "pc-feature-status lw-status", "Choose a verified Puppet tether to begin.");
      const note = make("p", "pc-feature-note lw-note", "Regular chat, whisper text and spoken /me, /action or /do text are counted; utility commands and Puppet Client's hidden control traffic are not. A manual Sedate communication lock remains independent and is not removed when the word counter is cleared.");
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
          : "No Puppet selected. Choose one on Dashboard or press Open Control in Tethering.";
        renderPeer(peer);
        updateButtons();

        if (!peer) {
          status.textContent = "Choose a Puppet to configure Words.";
        } else if (peer.bonded) {
          if (!currentWords) {
            const info = context.getControlStatus?.("words", peer.id);
            if (info && info.status === "pending") {
              status.textContent = "Saved locally — pending delivery to the Puppet.";
              return;
            }
            if (info && info.status === "failed") {
              status.textContent = "Last Words change failed: " + (info.error || "not applied") + ".";
              return;
            }
          }
          status.textContent = currentWords?.enabled
            ? (currentWords.locked || currentWords.remaining === 0
              ? "Word allowance exhausted. Sedate's automatic communication lock is active."
              : currentWords.remaining + " words remaining.")
            : (context.getControlStatus?.("words", peer.id)?.label || "Saved on Puppet — disabled") + ".";
        } else {
          status.textContent = "The Puppet tether is not verified.";
        }
      }

      function setAllowance() {
        const peer = context.getSelectedParticipant();
        const limit = validLimit();
        if (!peer?.bonded) {
          status.textContent = "Select a verified Puppet tether on Dashboard first.";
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
          status.textContent = "Select a verified Puppet tether on Dashboard first.";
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
          } else if (["queued", "pending", "timeout"].includes(message.status)) {
            status.textContent = "Saved locally — pending delivery. Waiting for Puppet confirmation; delivery retries automatically.";
          } else {
            status.textContent = "Puppet could not update Words: " +
              (message.error?.message || message.status || "unknown error");
          }
        }
      });

      loadFor(context.getSelectedParticipant());

      const offStatus = context.onParticipantStatus(peer => {
        const peerId = peer?.id || null;
        if (peerId !== selectedId) return;
        if (!!peer?.bonded !== selectedBonded) {
          loadFor(peer);
          return;
        }
        if (peer) {
          renderPeer(peer);
          updateButtons();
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

  console.info("[Puppet Client Words] browser interface control registered.");
})();