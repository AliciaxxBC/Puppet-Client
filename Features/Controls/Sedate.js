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

      const shell = make("div", "pc-sedate");
      const target = make("div", "pc-control-target", "No Puppet selected.");
      const status = make("p", "pc-control-state", "Choose a Puppet to configure Sedate.");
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

          const toggle = make("input", "pc-sedate-toggle");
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
        .pc-sedate{display:grid;gap:12px}
        .pc-sedate-header{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:2px 0}
        .pc-sedate-kicker{font-size:10px;font-weight:800;letter-spacing:1.5px;color:#ed8abb}
        .pc-sedate-pill{font-size:10px;color:#ffc6e1;background:#291522;border:1px solid #70415b;border-radius:20px;padding:4px 8px;white-space:nowrap}
        .pc-sedate-intro{font-size:12px;line-height:1.55;color:#bba5b3;margin:0 0 2px}
        .pc-sedate-section{background:#140f16;border:1px solid #4d2a41;border-radius:11px;overflow:hidden}
        .pc-sedate-section[open]{border-color:#70415b}
        .pc-sedate-section-summary{list-style:none;cursor:pointer;display:flex;flex-direction:column;gap:4px;padding:12px 13px;position:relative}
        .pc-sedate-section-summary::-webkit-details-marker{display:none}
        .pc-sedate-section-summary:after{content:"＋";position:absolute;right:13px;top:12px;color:#ed8abb;font-size:15px;font-weight:700}
        .pc-sedate-section[open]>.pc-sedate-section-summary:after{content:"−"}
        .pc-sedate-section-title{font-size:13px;font-weight:800;color:#ff9bcc;padding-right:24px}
        .pc-sedate-section-subtitle{font-size:11px;color:#a9909e;padding-right:24px;line-height:1.4}
        .pc-sedate-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:0 10px 10px}
        .pc-sedate-card{min-width:0;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px;background:#1b141e;border:1px solid #503047;border-radius:9px;cursor:pointer}
        .pc-sedate-card:hover{border-color:#a95782;background:#211621}
        .pc-sedate-card-copy{display:grid;gap:4px;min-width:0}
        .pc-sedate-card-title{font-size:12px;font-weight:800;color:#f8e6f0}
        .pc-sedate-card-description{font-size:10px;line-height:1.45;color:#ae9aa8}
        .pc-sedate-switch{flex:0 0 auto;display:flex;align-items:center}
        .pc-sedate-toggle{appearance:none;-webkit-appearance:none;width:34px;height:19px;border-radius:20px;background:#51424f;border:1px solid #796477;position:relative;cursor:pointer;transition:background .15s,border-color .15s;margin:0}
        .pc-sedate-toggle:before{content:"";position:absolute;width:13px;height:13px;left:2px;top:2px;border-radius:50%;background:#e8dbe3;transition:transform .15s}
        .pc-sedate-toggle:checked{background:#d85b9b;border-color:#ff9bcc}
        .pc-sedate-toggle:checked:before{transform:translateX(15px);background:#fff}
        .pc-sedate-toggle:disabled{opacity:.4;cursor:not-allowed}
        .pc-sedate-feedback{display:grid;gap:5px;padding:10px 12px;background:#211421;border:1px solid #63334f;border-radius:9px}
        .pc-sedate-feedback-label{font-size:10px;text-transform:uppercase;letter-spacing:1px;color:#a9909e;font-weight:800}
        .pc-sedate-feedback-message{font-size:12px;color:#ffb5d8;font-weight:700}
        .pc-sedate-note{font-size:10px;color:#917e8b;line-height:1.5;margin:0}
        @media(max-width:460px){.pc-sedate-grid{grid-template-columns:1fr}.pc-sedate-card{padding:10px}}
      `;

      const header = make("div", "pc-sedate-header");
      header.append(
        make("span", "pc-sedate-kicker", "Puppet RESTRICTIONS"),
        make("span", "pc-sedate-pill", "Expandable controls")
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
          : "No Puppet selected. Select one on Dashboard.";

        const disabled = !peer || !peer.bonded;
        for (const toggle of Object.values(controls)) toggle.disabled = disabled;
      }

      function sendState(peer, save) {
        if (!peer || !peer.bonded) {
          status.textContent = "Select a verified Puppet bond on Dashboard first.";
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
          sendState(peer, false);
          status.textContent = applySaved && saved
            ? "Restoring saved Sedate settings on Puppet…"
            : "Applying current Sedate settings…";
        } else {
          status.textContent = peer
            ? "The Puppet bond is not verified. Settings will apply when connected."
            : "Choose a Puppet to configure Sedate.";
        }
      }

      const offSelection = context.onSelectionChange(peer => loadFor(peer, true));
      const offResponse = context.onResponse(message => {
        if (message.command !== "sedate.set" ||
            String(message.from) !== String(selectedId)) return;

        if (message.status === "ok") {
          status.textContent = "Sedate restrictions applied on Puppet.";
        } else {
          status.textContent = "Puppet could not apply Sedate settings: " +
            (message.error?.message || message.status || "unknown error");
        }
      });

      loadFor(context.getSelectedParticipant(), true);
      const pollTimer = setInterval(() => {
        const peer = context.getSelectedParticipant();
        const online = !!peer?.bonded;
        if ((peer?.id || null) !== selectedId || online !== lastBonded) {
          loadFor(peer, true);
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

  console.info("[Puppet Client Sedate] browser interface control registered.");
})();
