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
    description: "Manage movement, interaction and communication restrictions for the selected Puppet.",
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

      const shell = make("div", "pc-feature pc-sedate");
      const target = make("div", "pc-control-target", "No Puppet selected.");
      const status = make("p", "pc-feature-status pc-control-state", "Choose a Puppet to configure Sedate.");
      const feedback = make("div", "pc-sedate-feedback");
      feedback.append(
        make("span", "pc-sedate-feedback-label", "Blocked-action feedback"),
        make("span", "pc-sedate-feedback-message", "(Puppet Client forbids talking sweetie:3) · (Puppet Client forbids escaping sweetie:3) · (Puppet Client forbids tying others sweetie:3)")
      );

      const controls = {};

      function createSection(title, subtitle, entries, open = true) {
        const section = make("details", "pc-sedate-section");
        section.open = open;

        const summary = make("summary", "pc-sedate-section-summary");
        const heading = make("span", "pc-sedate-section-title", title);
        const description = make("span", "pc-sedate-section-subtitle", subtitle);
        summary.append(heading, description);
        section.appendChild(summary);

        const grid = make("div", "pc-sedate-grid");
        for (const entry of entries) {
          const card = make("label", "pc-sedate-card");
          const copy = make("span", "pc-sedate-card-copy");
          copy.append(
            make("span", "pc-sedate-card-title", entry.title),
            make("span", "pc-sedate-card-description", entry.description)
          );

          const toggle = make("input", "pc-toggle pc-sedate-toggle");
          toggle.type = "checkbox";
          toggle.checked = state[entry.key];
          toggle.addEventListener("change", () => {
            state[entry.key] = toggle.checked;
            update();
            sendState(context.getSelectedParticipant(), true);
          });

          controls[entry.key] = toggle;

          const switchWrap = make("span", "pc-sedate-switch");
          switchWrap.appendChild(toggle);
          card.append(copy, switchWrap);
          grid.appendChild(card);
        }

        section.appendChild(grid);
        return section;
      }

      const style = make("style");
      style.textContent = `
        .pc-sedate{display:grid;gap:10px;min-width:0}
        .pc-sedate-header{display:flex;align-items:center;justify-content:space-between;gap:10px}
        .pc-sedate-kicker{font-size:9.5px;font-weight:700;letter-spacing:.11em;color:var(--pc-accent);text-transform:uppercase}
        .pc-sedate-pill{font-size:10px}
        .pc-sedate-intro{font-size:11px;line-height:1.5;color:var(--pc-text-3);margin:0}
        .pc-sedate-section{background:var(--pc-surface-1);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);overflow:hidden;min-width:0}
        .pc-sedate-section[open]{border-color:var(--pc-border-strong)}
        .pc-sedate-section-summary{list-style:none;cursor:pointer;display:flex;flex-direction:column;gap:3px;padding:11px 13px;position:relative;background:transparent;transition:background var(--pc-ease)}
        .pc-sedate-section-summary::-webkit-details-marker{display:none}
        .pc-sedate-section-summary:hover{background:var(--pc-surface-2)}
        .pc-sedate-section-summary:focus-visible{outline:none;box-shadow:var(--pc-ring);border-radius:var(--pc-radius-md)}
        .pc-sedate-section-summary:after{content:"+";position:absolute;right:13px;top:10px;color:var(--pc-text-3);font-size:15px;font-weight:600;line-height:1}
        .pc-sedate-section[open]>.pc-sedate-section-summary:after{content:"−";color:var(--pc-accent-text)}
        .pc-sedate-section-title{font-size:12.5px;font-weight:700;color:var(--pc-text);padding-right:24px;line-height:1.3}
        .pc-sedate-section-subtitle{font-size:10.5px;color:var(--pc-text-3);padding-right:24px;line-height:1.45}
        .pc-sedate-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:0 11px 11px}
        .pc-sedate-card{min-width:0;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 11px;background:var(--pc-surface-2);border:1px solid var(--pc-border);border-radius:8px;cursor:pointer;transition:background var(--pc-ease),border-color var(--pc-ease)}
        .pc-sedate-card:hover{border-color:var(--pc-border-accent);background:var(--pc-surface-hover)}
        .pc-sedate-card-copy{display:grid;gap:3px;min-width:0}
        .pc-sedate-card-title{font-size:12px;font-weight:700;color:var(--pc-text);line-height:1.35}
        .pc-sedate-card-description{font-size:10.5px;line-height:1.45;color:var(--pc-text-3)}
        .pc-sedate-switch{flex:0 0 auto;display:flex;align-items:center}
        .pc-sedate-feedback{display:grid;gap:4px;padding:9px 11px;background:var(--pc-surface-2);border:1px solid var(--pc-border);border-left:2px solid var(--pc-border-accent);border-radius:8px}
        .pc-sedate-feedback-label{font-size:9.5px;text-transform:uppercase;letter-spacing:.09em;color:var(--pc-text-3);font-weight:700}
        .pc-sedate-feedback-message{font-size:11px;color:var(--pc-text);font-weight:600;line-height:1.45}
        .pc-sedate-note{font-size:10px;color:var(--pc-text-3);line-height:1.55;margin:0}
        @media(max-width:460px){.pc-sedate-grid{grid-template-columns:1fr}.pc-sedate-card{padding:9px 10px}}
      `;

      const header = make("div", "pc-sedate-header");
      header.append(
        make("span", "pc-sedate-kicker", "Puppet RESTRICTIONS"),
        make("span", "pc-pill pc-pill--muted pc-sedate-pill", "Expandable controls")
      );

      shell.append(
        header,
        make("p", "pc-sedate-intro", "Configure restrictions for the selected Puppet. Each category can be expanded or collapsed, and each restriction can be controlled independently."),
        target,
        createSection("Movement & escape", "Control the Puppet's ability to remove restraints or escape.", [
          {
            key: "blockSelfEscape",
            title: "Block removal & escape",
            description: "Prevents Remove, Struggle, Dismount and Escape actions on the Puppet's own character."
          }
        ]),
        createSection("Interactions", "Control item use against other people in the room.", [
          {
            key: "blockTyingOthers",
            title: "Forbid tying others",
            description: "Prevents the Puppet from using items on other characters."
          }
        ]),
        createSection("Communication", "Restrict outgoing messages across the available chat channels.", [
          {
            key: "blockCommunication",
            title: "Block outgoing communication",
            description: "Blocks public chat, whispers, emotes, OOC, typed commands and outgoing beeps."
          }
        ]),
        feedback,
        make("p", "pc-sedate-note", "Changes are applied on the Puppet's client. Puppet Client's private hidden control messages remain available so the browser interface and Puppet can stay connected."),
        status
      );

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

        const peer = context.getSelectedParticipant();
        target.textContent = peer
          ? "Controlling: " + (peer.label || peer.id) + " · ID " + peer.id
          : "No Puppet selected. Choose one on Dashboard or press Open Control in Tethering.";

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

        status.textContent = "Sending Sedate settings…";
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
            ? "No saved Sedate state on this Puppet yet."
            : info.status === "pending"
              ? "Saved locally — pending delivery to the Puppet."
              : info.status === "failed"
                ? "Last Sedate change failed: " + (info.error || "not applied") + "."
                : info.label + " · revision " + info.revision + ".";
        } else {
          status.textContent = peer
            ? "The Puppet tether is not verified. Settings will apply when connected."
            : "Choose a Puppet to configure Sedate.";
        }
      }

      const offSelection = context.onSelectionChange(peer => loadFor(peer, true));
      const offResponse = context.onResponse(message => {
        if (message.command !== "sedate.set" ||
            String(message.from) !== String(selectedId)) return;

        if (message.status === "ok") {
          status.textContent = "Sedate restrictions saved and confirmed on Puppet.";
        } else if (["queued", "pending", "timeout"].includes(message.status)) {
          status.textContent = "Saved locally — pending delivery. Waiting for Puppet confirmation; delivery retries automatically.";
        } else {
          status.textContent = "Puppet could not apply Sedate settings: " +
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
