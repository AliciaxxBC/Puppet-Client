/* Lucy Sedate control: per-listener restriction settings and DOM workspace. */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.LucyControlPanel) {
    console.error("[Lucy Sedate] Control panel is not loaded.");
    return;
  }

  ROOT.LucyControlPanel.registerControl({
    id: "sedate",
    title: "Sedate",
    description: "Manage movement, interaction and communication restrictions for the selected listener.",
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

      const shell = make("div", "lucy-sedate");
      const target = make("div", "lucy-control-target", "No listener selected.");
      const status = make("p", "lucy-control-state", "Choose a listener to configure Sedate.");
      const feedback = make("div", "lucy-sedate-feedback");
      feedback.append(
        make("span", "lucy-sedate-feedback-label", "Blocked-action feedback"),
        make("span", "lucy-sedate-feedback-message", "(lucy forbids talking sweetie:3) · (lucy forbids escaping sweetie:3) · (lucy forbids tying others sweetie:3)")
      );

      const controls = {};

      function createSection(title, subtitle, entries, open = true) {
        const section = make("details", "lucy-sedate-section");
        section.open = open;

        const summary = make("summary", "lucy-sedate-section-summary");
        const heading = make("span", "lucy-sedate-section-title", title);
        const description = make("span", "lucy-sedate-section-subtitle", subtitle);
        summary.append(heading, description);
        section.appendChild(summary);

        const grid = make("div", "lucy-sedate-grid");
        for (const entry of entries) {
          const card = make("label", "lucy-sedate-card");
          const copy = make("span", "lucy-sedate-card-copy");
          copy.append(
            make("span", "lucy-sedate-card-title", entry.title),
            make("span", "lucy-sedate-card-description", entry.description)
          );

          const toggle = make("input", "lucy-sedate-toggle");
          toggle.type = "checkbox";
          toggle.checked = state[entry.key];
          toggle.addEventListener("change", () => {
            state[entry.key] = toggle.checked;
            update();
            sendState(context.getSelectedParticipant(), true);
          });

          controls[entry.key] = toggle;

          const switchWrap = make("span", "lucy-sedate-switch");
          switchWrap.appendChild(toggle);
          card.append(copy, switchWrap);
          grid.appendChild(card);
        }

        section.appendChild(grid);
        return section;
      }

      const style = make("style");
      style.textContent = `
        .lucy-sedate{display:grid;gap:12px}
        .lucy-sedate-header{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:2px 0}
        .lucy-sedate-kicker{font-size:10px;font-weight:800;letter-spacing:1.5px;color:#ed8abb}
        .lucy-sedate-pill{font-size:10px;color:#ffc6e1;background:#291522;border:1px solid #70415b;border-radius:20px;padding:4px 8px;white-space:nowrap}
        .lucy-sedate-intro{font-size:12px;line-height:1.55;color:#bba5b3;margin:0 0 2px}
        .lucy-sedate-section{background:#140f16;border:1px solid #4d2a41;border-radius:11px;overflow:hidden}
        .lucy-sedate-section[open]{border-color:#70415b}
        .lucy-sedate-section-summary{list-style:none;cursor:pointer;display:flex;flex-direction:column;gap:4px;padding:12px 13px;position:relative}
        .lucy-sedate-section-summary::-webkit-details-marker{display:none}
        .lucy-sedate-section-summary:after{content:"＋";position:absolute;right:13px;top:12px;color:#ed8abb;font-size:15px;font-weight:700}
        .lucy-sedate-section[open]>.lucy-sedate-section-summary:after{content:"−"}
        .lucy-sedate-section-title{font-size:13px;font-weight:800;color:#ff9bcc;padding-right:24px}
        .lucy-sedate-section-subtitle{font-size:11px;color:#a9909e;padding-right:24px;line-height:1.4}
        .lucy-sedate-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:0 10px 10px}
        .lucy-sedate-card{min-width:0;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px;background:#1b141e;border:1px solid #503047;border-radius:9px;cursor:pointer}
        .lucy-sedate-card:hover{border-color:#a95782;background:#211621}
        .lucy-sedate-card-copy{display:grid;gap:4px;min-width:0}
        .lucy-sedate-card-title{font-size:12px;font-weight:800;color:#f8e6f0}
        .lucy-sedate-card-description{font-size:10px;line-height:1.45;color:#ae9aa8}
        .lucy-sedate-switch{flex:0 0 auto;display:flex;align-items:center}
        .lucy-sedate-toggle{appearance:none;-webkit-appearance:none;width:34px;height:19px;border-radius:20px;background:#51424f;border:1px solid #796477;position:relative;cursor:pointer;transition:background .15s,border-color .15s;margin:0}
        .lucy-sedate-toggle:before{content:"";position:absolute;width:13px;height:13px;left:2px;top:2px;border-radius:50%;background:#e8dbe3;transition:transform .15s}
        .lucy-sedate-toggle:checked{background:#d85b9b;border-color:#ff9bcc}
        .lucy-sedate-toggle:checked:before{transform:translateX(15px);background:#fff}
        .lucy-sedate-toggle:disabled{opacity:.4;cursor:not-allowed}
        .lucy-sedate-feedback{display:grid;gap:5px;padding:10px 12px;background:#211421;border:1px solid #63334f;border-radius:9px}
        .lucy-sedate-feedback-label{font-size:10px;text-transform:uppercase;letter-spacing:1px;color:#a9909e;font-weight:800}
        .lucy-sedate-feedback-message{font-size:12px;color:#ffb5d8;font-weight:700}
        .lucy-sedate-note{font-size:10px;color:#917e8b;line-height:1.5;margin:0}
        @media(max-width:460px){.lucy-sedate-grid{grid-template-columns:1fr}.lucy-sedate-card{padding:10px}}
      `;

      const header = make("div", "lucy-sedate-header");
      header.append(
        make("span", "lucy-sedate-kicker", "LISTENER RESTRICTIONS"),
        make("span", "lucy-sedate-pill", "Expandable controls")
      );

      shell.append(
        header,
        make("p", "lucy-sedate-intro", "Configure restrictions for the selected listener. Each category can be expanded or collapsed, and each restriction can be controlled independently."),
        target,
        createSection("Movement & escape", "Control the listener's ability to remove restraints or escape.", [
          {
            key: "blockSelfEscape",
            title: "Block removal & escape",
            description: "Prevents Remove, Struggle, Dismount and Escape actions on the listener's own character."
          }
        ]),
        createSection("Interactions", "Control item use against other people in the room.", [
          {
            key: "blockTyingOthers",
            title: "Forbid tying others",
            description: "Prevents the listener from using items on other characters."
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
        make("p", "lucy-sedate-note", "Changes are applied on the listener's client. Lucy's private hidden control messages remain available so the DOM and SUB can stay connected."),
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
          : "No listener selected. Select one on Dashboard.";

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
            ? "Restoring saved Sedate settings on listener…"
            : "Applying current Sedate settings…";
        } else {
          status.textContent = peer
            ? "The Puppet bond is not verified. Settings will apply when connected."
            : "Choose a listener to configure Sedate.";
        }
      }

      const offSelection = context.onSelectionChange(peer => loadFor(peer, true));
      const offResponse = context.onResponse(message => {
        if (message.command !== "sedate.set" ||
            String(message.from) !== String(selectedId)) return;

        if (message.status === "ok") {
          status.textContent = "Sedate restrictions applied on listener.";
        } else {
          status.textContent = "Listener could not apply Sedate settings: " +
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

  console.info("[Lucy Sedate] DOM control registered.");
})();
