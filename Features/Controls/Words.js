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
    description: "Set and monitor the Puppet's chat word allowance.",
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
      .pc-words{display:grid;gap:12px;min-width:0}
      .pc-words .pc-feature-head{padding-bottom:10px;border-bottom:1px solid var(--pc-border-soft)}
      .lw-card{gap:12px}
      .lw-field{display:grid;gap:7px;min-width:0}
      .lw-label{font-size:11px;font-weight:600;letter-spacing:.07em;text-transform:uppercase;color:var(--pc-text-3)}
      .pc-words .lw-input{font-size:16px;font-weight:700;font-variant-numeric:tabular-nums;background:var(--pc-well-bg);box-shadow:var(--pc-shadow-inset)}
      #pc-puppeteer .pc-words .lw-input:hover:not(:disabled){border-color:var(--pc-border-accent)}
      .lw-hint{font-size:11.5px;line-height:1.45;color:var(--pc-text-3)}
      .lw-stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
      .lw-stat{position:relative;overflow:hidden;padding:13px 14px 12px;background:radial-gradient(120% 160% at 0% 0%,rgba(var(--pc-accent-rgb),.09),transparent 58%),linear-gradient(180deg,var(--pc-surface-2),var(--pc-surface-1) 76%);border:1px solid var(--pc-border);border-left:3px solid var(--pc-border-strong);border-radius:var(--pc-radius-md);box-shadow:inset 0 1px 0 var(--pc-highlight),var(--pc-shadow-card);min-width:0}
      .lw-stat:first-child{border-left-color:var(--pc-accent)}
      .lw-stat::after{content:"";position:absolute;inset:0 0 auto;height:1px;background:linear-gradient(90deg,transparent,var(--pc-highlight-strong),transparent);pointer-events:none}
      .lw-stat-label{display:block;color:var(--pc-text-3);font-size:10.5px;text-transform:uppercase;letter-spacing:.09em;font-weight:600;margin-bottom:5px}
      .lw-stat-value{display:block;color:var(--pc-text);font-size:28px;line-height:1.1;font-weight:700;letter-spacing:-.02em;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
      .lw-stat-value.lw-stat-remaining{color:var(--pc-accent-soft)}
      .lw-progress{height:8px;overflow:hidden;border-radius:99px;background:var(--pc-well);border:1px solid var(--pc-border-soft);box-shadow:var(--pc-shadow-inset)}
      .lw-progress-fill{height:100%;width:0;border-radius:99px;background:linear-gradient(90deg,var(--pc-accent-grad-to),var(--pc-accent-grad-from) 55%,var(--pc-accent-hover));box-shadow:inset 0 1px 0 var(--pc-highlight-strong);transition:width var(--pc-ease)}
      .lw-lock{display:flex;align-items:center;gap:9px;padding:10px 12px;border-radius:var(--pc-radius-sm);border:1px solid var(--pc-border);border-left:3px solid var(--pc-border-strong);background:var(--pc-card-bg-quiet);color:var(--pc-text-2);font-size:11.5px;font-weight:600;line-height:1.45;box-shadow:inset 0 1px 0 var(--pc-highlight)}
      .lw-lock::before{content:"";flex:0 0 auto;width:8px;height:8px;border-radius:50%;background:var(--pc-text-3);box-shadow:0 0 0 3px rgba(var(--pc-soft-rgb),.06)}
      .lw-lock-active{border-color:var(--pc-warning-border);border-left-color:var(--pc-warning);background:var(--pc-warning-bg);color:var(--pc-warning);box-shadow:inset 0 1px 0 var(--pc-highlight)}
      .lw-lock-active::before{background:var(--pc-warning);box-shadow:0 0 0 3px rgba(var(--pc-warning-rgb),.16)}
      .lw-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
      .lw-actions .pc-button{flex:1 1 140px}
      .lw-actions .pc-button--primary{flex:2 1 160px}
      .lw-actions .pc-button--ghost{flex:1 1 110px}
      #pc-puppeteer .pc-words .lw-input:disabled{opacity:1;color:var(--pc-text-disabled);-webkit-text-fill-color:var(--pc-text-disabled);background:var(--pc-surface-1);border-color:var(--pc-border);box-shadow:none;cursor:not-allowed}
      .lw-status{display:flex;align-items:center;margin:0;min-height:34px;padding:7px 10px;border:1px solid var(--pc-border-soft);border-radius:var(--pc-radius-sm);background:var(--pc-well-bg);font-size:12px;line-height:1.5;color:var(--pc-text-2);box-shadow:var(--pc-shadow-inset)}
      .lw-note{margin:0;padding-left:10px;border-left:2px solid var(--pc-border-soft);font-size:11.5px;line-height:1.5;color:var(--pc-text-3);max-width:62ch}
      @media(max-width:420px){.lw-stats{grid-template-columns:1fr}}
      @media(prefers-reduced-motion:reduce){.lw-progress-fill{transition:none}}
      `;

      const shell = make("div", "pc-feature pc-words");
      const target = make("div", "pc-control-target", "No Puppet selected.");
      const compose = make("section", "pc-feature-card lw-card");
      const composeHead = make("div", "pc-feature-head");
      composeHead.append(
        make("h2", "pc-feature-title", "Word allowance"),
        make("p", "pc-feature-desc", "Limit how many words the Puppet can send in chat.")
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
      field.append(input, make("span", "lw-hint", "Whole numbers from 0 to 1,000,000. At zero, outgoing communication locks automatically."));
      compose.appendChild(field);

      const stats = make("div", "lw-stats");
      const remainingCard = make("div", "lw-stat");
      const remainingLabel = make("span", "lw-stat-label", "Words remaining");
      const remainingValue = make("strong", "lw-stat-value lw-stat-remaining", "—");
      remainingCard.append(remainingLabel, remainingValue);
      const totalCard = make("div", "lw-stat");
      const totalLabel = make("span", "lw-stat-label", "Allowance");
      const totalValue = make("strong", "lw-stat-value", "—");
      totalCard.append(totalLabel, totalValue);
      stats.append(remainingCard, totalCard);

      const progress = make("div", "lw-progress");
      progress.setAttribute("aria-hidden", "true");
      const progressFill = make("div", "lw-progress-fill");
      progress.appendChild(progressFill);
      const lock = make("div", "lw-lock", "Communication lock: off");
      compose.append(stats, progress, lock);

      const actions = make("div", "lw-actions");
      const setButton = make("button", "pc-button pc-button--primary", "Set word allowance");
      setButton.type = "button";
      const clearButton = make("button", "pc-button pc-button--ghost", "Clear word count");
      clearButton.type = "button";
      actions.append(setButton, clearButton);

      const status = make("p", "pc-feature-status pc-control-state lw-status", "Choose a verified Puppet tether to begin.");
      status.setAttribute("aria-live", "polite");
      compose.append(actions, status);

      const note = make("p", "pc-feature-note lw-note", "Chat, whispers and spoken /me, /action or /do text count; utility commands and control messages do not. Clearing the counter does not remove a manual Sedate lock.");
      shell.append(target, compose, note);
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
          lock.textContent = "Communication lock: off";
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
          ? "Communication lock: on (Sedate)"
          : "Communication lock: off";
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
            ? "Word allowance used up. Sedate's communication lock is on."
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
          : "No Puppet selected.";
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
              ? "Word allowance used up. Sedate's communication lock is on."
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
