/* Puppet Client Sedate control: per-Puppet restriction settings and browser interface workspace. */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientControlPanel) {
    console.error("[Puppet Client Sedate] Control panel is not loaded.");
    return;
  }

  ROOT.PuppetClientControlPanel.registerControl({
    id: "sedate",
    title: "Sedate",
    description: "Restrict escape, tying others and outgoing chat.",
    keywords: [
      "sedate", "restrictions", "remove", "struggle", "escape",
      "tie", "items", "chat", "whisper", "emote", "silence"
    ],

    mount(context, workspace) {
      const state = {
        blockSelfEscape: false,
        blockTyingOthers: false,
        blockCommunication: false
      };

      let selectedId = null;
      let lastBonded = null;

      const make = (tag, className, value) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (value !== undefined) node.textContent = String(value);
        return node;
      };

      const style = make("style");
      style.textContent = `
        .pc-sedate{display:grid;gap:12px;min-width:0}
        .pc-sedate-card{gap:0}
        .pc-sedate-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;min-width:0;flex-wrap:wrap;padding-bottom:12px;border-bottom:1px solid var(--pc-border-soft)}
        .pc-sedate-heading{display:grid;gap:3px;min-width:0}
        .pc-sedate-pill{flex:0 0 auto;margin-top:1px}
        .pc-sedate-rows{display:grid;gap:8px;margin-top:14px}
        .pc-sedate-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 12px;border:1px solid var(--pc-border);border-radius:var(--pc-radius-sm);background:linear-gradient(180deg,var(--pc-surface-2),var(--pc-surface-1));box-shadow:inset 0 1px 0 var(--pc-highlight);cursor:pointer;min-width:0;transition:background var(--pc-ease),border-color var(--pc-ease),box-shadow var(--pc-ease)}
        .pc-sedate-row:not(:has(.pc-sedate-toggle:disabled)):hover{border-color:var(--pc-border-strong);background:linear-gradient(180deg,var(--pc-surface-3),var(--pc-surface-2));box-shadow:inset 0 1px 0 var(--pc-highlight),var(--pc-shadow-card)}
        .pc-sedate-row:focus-within{border-color:var(--pc-border-accent);background:var(--pc-accent-tint);box-shadow:var(--pc-ring),inset 3px 0 0 var(--pc-accent)}
        #pc-puppeteer .pc-sedate-row:focus-within .pc-toggle:focus-visible{box-shadow:none}
        .pc-sedate-row:has(.pc-sedate-toggle:checked){border-color:var(--pc-border-accent);background:linear-gradient(180deg,rgba(var(--pc-accent-rgb),.18),var(--pc-selected-to));box-shadow:inset 3px 0 0 var(--pc-accent),inset 0 1px 0 var(--pc-highlight-strong),var(--pc-shadow-card)}
        .pc-sedate-row:has(.pc-sedate-toggle:checked):hover:not(:has(.pc-sedate-toggle:disabled)){border-color:var(--pc-border-accent);background:linear-gradient(180deg,rgba(var(--pc-accent-rgb),.24),var(--pc-selected-to));box-shadow:inset 3px 0 0 var(--pc-accent),inset 0 1px 0 var(--pc-highlight-strong),var(--pc-shadow-raised)}
        .pc-sedate-row:has(.pc-sedate-toggle:checked) .pc-sedate-row-title{color:var(--pc-accent-soft)}
        .pc-sedate-row:has(.pc-sedate-toggle:checked) .pc-sedate-row-desc{color:var(--pc-text-2)}
        .pc-sedate-row:has(.pc-sedate-toggle:disabled){cursor:not-allowed;border-color:var(--pc-border);background:var(--pc-surface-1);box-shadow:none}
        .pc-sedate-row:has(.pc-sedate-toggle:disabled) .pc-sedate-row-title{color:var(--pc-text-disabled)}
        .pc-sedate-row:has(.pc-sedate-toggle:disabled) .pc-sedate-row-desc{color:var(--pc-text-disabled)}
        .pc-sedate-row:has(.pc-sedate-toggle:disabled):hover{background:var(--pc-surface-1);border-color:var(--pc-border);box-shadow:none}
        .pc-sedate-row-copy{display:grid;gap:2px;min-width:0}
        .pc-sedate-row-title{font-size:12.5px;font-weight:600;color:var(--pc-text);line-height:1.35;transition:color var(--pc-ease)}
        .pc-sedate-row-desc{font-size:11.5px;line-height:1.45;color:var(--pc-text-3);overflow-wrap:anywhere}
        .pc-sedate-switch{flex:0 0 auto;display:flex;align-items:center}
        .pc-sedate-feedback{margin-top:12px;padding:0 10px;border:1px solid var(--pc-border-soft);border-radius:var(--pc-radius-sm);background:var(--pc-well-bg);box-shadow:var(--pc-shadow-inset);min-width:0}
        .pc-sedate-feedback[open]{border-color:var(--pc-border);background:linear-gradient(180deg,var(--pc-well),var(--pc-surface-1))}
        .pc-sedate-feedback-label{cursor:pointer;list-style:none;display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11.5px;font-weight:600;color:var(--pc-text-2);min-height:34px;padding:2px;margin:0;border-radius:var(--pc-radius-sm);transition:background var(--pc-ease),color var(--pc-ease)}
        .pc-sedate-feedback-label::-webkit-details-marker{display:none}
        .pc-sedate-feedback-label::after{content:"+";display:grid;place-items:center;width:20px;height:20px;border-radius:50%;background:var(--pc-surface-2);border:1px solid var(--pc-border-soft);color:var(--pc-text-3);font-size:13px;font-weight:600;line-height:1}
        .pc-sedate-feedback[open] .pc-sedate-feedback-label::after{content:"−";color:var(--pc-accent-soft);border-color:var(--pc-border-accent);background:var(--pc-accent-tint)}
        .pc-sedate-feedback-label:hover{color:var(--pc-text)}
        .pc-sedate-feedback-label:active{color:var(--pc-accent-soft)}
        .pc-sedate-feedback-label:focus-visible{outline:none;box-shadow:var(--pc-ring)}
        .pc-sedate-feedback-message{font-size:11.5px;line-height:1.5;color:var(--pc-text-2);margin:0;padding:9px 2px 10px;border-top:1px solid var(--pc-border-soft);overflow-wrap:anywhere}
        .pc-sedate .pc-control-state{margin:0;min-height:18px;padding-left:10px;border-left:2px solid var(--pc-border-soft);font-size:12px;line-height:1.5;color:var(--pc-text-2)}
        .pc-sedate-note{font-size:11.5px;line-height:1.5;color:var(--pc-text-3);margin:0;padding:8px 10px;border:1px solid var(--pc-border-soft);border-radius:var(--pc-radius-sm);background:var(--pc-bg-panel-top);max-width:62ch}
        @media(max-width:420px){.pc-sedate-row{align-items:flex-start}}
        @media(prefers-reduced-motion:reduce){.pc-sedate-row,.pc-sedate-row-title,.pc-sedate-feedback-label{transition:none}}
      `;

      const shell = make("div", "pc-feature pc-sedate");
      const target = make("div", "pc-control-target", "No Puppet selected.");

      const card = make("section", "pc-feature-card pc-sedate-card");
      const header = make("div", "pc-sedate-head");
      const heading = make("div", "pc-sedate-heading");
      heading.append(
        make("h2", "pc-feature-title", "Restrictions"),
        make("p", "pc-feature-desc", "Stop escape attempts, tying others and outgoing messages.")
      );
      const activePill = make("span", "pc-pill pc-pill--muted pc-sedate-pill", "None active");
      header.append(heading, activePill);

      const controls = {};
      const rows = make("div", "pc-sedate-rows");
      const entries = [
        {
          key: "blockSelfEscape",
          title: "Block removal & escape",
          description: "Blocks Remove, Struggle, Dismount and Escape."
        },
        {
          key: "blockTyingOthers",
          title: "Forbid tying others",
          description: "Blocks using items on other characters."
        },
        {
          key: "blockCommunication",
          title: "Block outgoing communication",
          description: "Blocks public chat, whispers, emotes, OOC, typed commands and outgoing beeps."
        }
      ];
      for (const entry of entries) {
        const row = make("label", "pc-sedate-row");
        const copy = make("span", "pc-sedate-row-copy");
        copy.append(
          make("span", "pc-sedate-row-title", entry.title),
          make("span", "pc-sedate-row-desc", entry.description)
        );
        const toggle = make("input", "pc-toggle pc-sedate-toggle");
        toggle.type = "checkbox";
        toggle.checked = state[entry.key];
        toggle.setAttribute("aria-label", entry.title);
        toggle.addEventListener("change", () => {
          state[entry.key] = toggle.checked;
          update();
          sendState(context.getSelectedParticipant(), true);
        });
        controls[entry.key] = toggle;
        const switchWrap = make("span", "pc-sedate-switch");
        switchWrap.appendChild(toggle);
        row.append(copy, switchWrap);
        rows.appendChild(row);
      }

      const feedback = make("details", "pc-sedate-feedback");
      feedback.append(
        make("summary", "pc-sedate-feedback-label", "Blocked-action replies"),
        make("p", "pc-sedate-feedback-message",
          "Puppet Client forbids talking sweetie:3 · Puppet Client forbids escaping sweetie:3 · Puppet Client forbids tying others sweetie:3")
      );

      card.append(header, rows, feedback);
      const status = make("p", "pc-feature-status pc-control-state", "Choose a Puppet to configure restrictions.");
      status.setAttribute("aria-live", "polite");
      const note = make("p", "pc-sedate-note", "Restrictions apply on the Puppet's client. Private control messages stay enabled.");
      shell.append(target, card, status, note);
      workspace.append(style, shell);

      function normalise(value) {
        return {
          blockSelfEscape: value?.blockSelfEscape === true,
          blockTyingOthers: value?.blockTyingOthers === true,
          blockCommunication: value?.blockCommunication === true
        };
      }

      function update() {
        for (const key of Object.keys(controls)) {
          controls[key].checked = state[key];
        }

        const active = Object.values(state).filter(Boolean).length;
        activePill.textContent = active === 0 ? "None active" : active + " active";
        activePill.className = "pc-pill pc-sedate-pill " + (active ? "pc-pill--accent" : "pc-pill--muted");

        const peer = context.getSelectedParticipant();
        target.textContent = peer
          ? "Controlling: " + (peer.label || peer.id) + " · ID " + peer.id
          : "No Puppet selected.";

        const disabled = !peer || !peer.bonded;
        for (const toggle of Object.values(controls)) toggle.disabled = disabled;
      }

      function sendState(peer, save) {
        if (!peer || !peer.bonded) {
          status.textContent = "Select a verified Puppet tether on Dashboard first.";
          return;
        }

        const payload = { ...state };
        if (save) context.setSetting("state", payload, peer.id);

        status.textContent = "Sending restriction settings…";
        try {
          context.sendCommand("sedate.set", payload, peer.id);
        } catch (error) {
          status.textContent = "Could not send settings: " + (error.message || error);
        }
      }

      function loadFor(peer, applySaved) {
        selectedId = peer?.id || null;
        lastBonded = !!peer?.bonded;
        const saved = peer ? context.getSetting("state", null, peer.id) : null;
        Object.assign(state, normalise(saved));
        update();

        if (peer?.bonded) {
          const info = context.getControlStatus?.("sedate", peer.id);
          status.textContent = !info || info.status === "none"
            ? "No saved restriction settings yet."
            : info.status === "pending"
              ? "Saved locally — pending delivery to the Puppet."
              : info.status === "failed"
                ? "Last Sedate change failed: " + (info.error || "not applied") + "."
                : info.label + " · revision " + info.revision + ".";
        } else {
          status.textContent = peer
            ? "The Puppet tether is not verified. Settings will apply when connected."
            : "Choose a Puppet to configure restrictions.";
        }
      }

      const offSelection = context.onSelectionChange(peer => loadFor(peer, true));
      const offResponse = context.onResponse(message => {
        if (message.command !== "sedate.set" ||
            String(message.from) !== String(selectedId)) return;

        if (message.status === "ok") {
          status.textContent = "Restrictions saved and confirmed on Puppet."
        } else if (["queued", "pending", "timeout"].includes(message.status)) {
          status.textContent = "Saved locally — pending delivery. Waiting for Puppet confirmation; delivery retries automatically.";
        } else {
          status.textContent = "Puppet could not apply restrictions: " +
            (message.error?.message || message.status || "unknown error");
        }
      });

      loadFor(context.getSelectedParticipant(), true);
      const offStatus = context.onParticipantStatus(peer => {
        if (peer?.id === selectedId && !!peer.bonded !== lastBonded) {
          loadFor(peer, true);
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

  console.info("[Puppet Client Sedate] browser interface control registered.");
})();
