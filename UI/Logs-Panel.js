/* Puppet Client Logs tab: shared, read-only DOM/SUB activity history.
 * The section lives inside the existing Puppet Client panel. It only reads
 * the validated activity log and Session snapshot; it never sends actions,
 * changes permissions or alters any tether state.
 */
(() => {
  "use strict";
  const ROOT = window;
  const STYLE_ID = "pc-logs-style";
  const puppeteer = ROOT.PuppetClientPuppeteer;
  const mountedControllers = new Set();

  function memberNumber(value) {
    if (typeof value !== "string" && typeof value !== "number") return null;
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
  }

  function make(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined && value !== null) node.textContent = String(value);
    return node;
  }

  if (!puppeteer || typeof puppeteer.registerFeature !== "function") {
    console.error("[Puppet Client Logs] Puppeteer panel is unavailable.");
    return;
  }

  function currentSession() {
    return ROOT.PuppetBondSession || null;
  }

  function ownIdNow(session) {
    return memberNumber(session?.memberNumber || ROOT.Player?.MemberNumber);
  }

  function readSnapshot(session) {
    if (!session) return null;
    try {
      if (typeof session.getUiSnapshot === "function") return session.getUiSnapshot();
    } catch {}
    try {
      if (typeof session.getLocalRecord === "function") {
        return {
          record: session.getLocalRecord(),
          verifiedPeers: typeof session.getVerifiedPeers === "function" ? session.getVerifiedPeers() : [],
          peerConnections: typeof session.getPeerConnections === "function" ? session.getPeerConnections() : {},
          syncingPeers: [],
          names: {},
          activityLog: typeof session.getActivityLog === "function" ? session.getActivityLog() : []
        };
      }
    } catch {}
    return null;
  }

  function readActivityLog(session, snapshot) {
    if (session && typeof session.getActivityLog === "function") {
      try {
        const value = session.getActivityLog();
        return { entries: Array.isArray(value) ? value : [], error: false };
      } catch {
        return { entries: [], error: true };
      }
    }
    return {
      entries: Array.isArray(snapshot?.activityLog) ? snapshot.activityLog : [],
      error: false
    };
  }

  function formatTimestamp(ts) {
    const date = new Date(Number(ts));
    if (!Number.isFinite(date.getTime())) return "Unknown time";
    try {
      return date.toLocaleString();
    } catch {
      return date.toISOString();
    }
  }

  function isoTimestamp(ts) {
    const date = new Date(Number(ts));
    return Number.isFinite(date.getTime()) ? date.toISOString() : "";
  }

  function mount(api, workspace) {
    let stopped = false;
    let selectedKey = "";
    let boundSession = null;
    let changeOff = null;
    let selectionOff = null;
    let statusOff = null;

    const style = make("style");
    style.id = STYLE_ID;
    style.textContent = `
      .pc-logs{display:grid;gap:13px;align-content:start;min-width:0}
      .pc-logs-head{display:flex;flex-direction:column;gap:3px;min-width:0}
      .pc-logs-heading{font-size:21px;font-weight:700;letter-spacing:-.018em;color:var(--pc-text);margin:0;line-height:1.22}
      .pc-logs-intro{color:var(--pc-text-3);font-size:12px;line-height:1.5;margin:0;max-width:64ch}
      .pc-logs-controls{display:grid;gap:6px;min-width:0}
      .pc-logs-controls.pc-card{padding:10px 12px;margin:0;background:var(--pc-sheen),var(--pc-well-bg);border-color:var(--pc-border);box-shadow:var(--pc-shadow-inset)}
      .pc-logs-participant.pc-card{padding:11px 13px 11px 15px;margin:0;background:var(--pc-sheen),radial-gradient(120% 170% at 0% 0%,rgba(var(--pc-accent-rgb),.09),transparent 62%),var(--pc-card-bg);border-color:var(--pc-border);box-shadow:inset 3px 0 0 var(--pc-border-strong),inset 0 1px 0 var(--pc-highlight),var(--pc-shadow-card)}
      .pc-logs-label{font-size:11px;font-weight:600;letter-spacing:.055em;text-transform:uppercase;color:var(--pc-text-3);line-height:1.35}
      .pc-logs-select{width:100%;font-weight:600}
      .pc-logs-participant{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;min-width:0}
      .pc-logs-participant-info{display:grid;gap:2px;min-width:0}
      .pc-logs-participant-name{font-size:14px;font-weight:600;letter-spacing:-.006em;color:var(--pc-text);overflow-wrap:anywhere;line-height:1.35}
      .pc-logs-participant-meta{font-size:12px;color:var(--pc-text-2);line-height:1.45;margin:0;overflow-wrap:anywhere}
      .pc-logs-connection{font-size:12px;line-height:1.5;color:var(--pc-text-2);margin:0;padding:9px 12px 9px 14px;background:var(--pc-well-bg);border:1px solid var(--pc-border);border-left:3px solid var(--pc-border-strong);border-radius:var(--pc-radius-sm);box-shadow:var(--pc-shadow-inset);overflow-wrap:anywhere}
      .pc-logs-body{display:grid;gap:10px;min-width:0}
      .pc-logs-list{display:grid;gap:0;min-width:0;background:var(--pc-sheen),var(--pc-card-bg-quiet);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);box-shadow:var(--pc-shadow-card);overflow:hidden}
      .pc-logs-entry{position:relative;display:grid;gap:6px;padding:13px 14px 13px 17px;background:transparent;border:0;border-top:1px solid var(--pc-border-soft);border-radius:0;box-shadow:none;min-width:0;transition:background-color var(--pc-ease)}
      .pc-logs-entry:first-child{border-top:0}
      .pc-logs-entry:hover{background:rgba(var(--pc-soft-rgb),.028)}
      .pc-logs-entry::before{content:"";position:absolute;left:0;top:11px;bottom:11px;width:3px;border-radius:0 3px 3px 0;background:linear-gradient(180deg,var(--pc-border-strong),var(--pc-border))}
      .pc-logs-entry:has(.pc-pill--danger){background:linear-gradient(90deg,rgba(var(--pc-danger-rgb),.055),transparent 48%)}
      .pc-logs-entry:has(.pc-pill--danger):hover{background:linear-gradient(90deg,rgba(var(--pc-danger-rgb),.085),rgba(var(--pc-soft-rgb),.02) 54%)}
      .pc-logs-entry:has(.pc-pill--danger)::before{background:linear-gradient(180deg,var(--pc-danger-soft),var(--pc-danger))}
      .pc-logs-entry:has(.pc-pill--warn)::before{background:linear-gradient(180deg,var(--pc-warning),var(--pc-warning-border))}
      .pc-logs-entry:has(.pc-pill--muted)::before{background:linear-gradient(180deg,var(--pc-border-strong),var(--pc-border))}
      .pc-logs-entry-top{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
      .pc-logs-time{font-size:11.5px;color:var(--pc-text-3);font-variant-numeric:tabular-nums;letter-spacing:.01em;white-space:nowrap;line-height:1.3}
      .pc-logs-desc{font-size:13px;font-weight:600;letter-spacing:-.005em;color:var(--pc-text);line-height:1.5;margin:0;overflow-wrap:anywhere}
      .pc-logs-entry-details{display:grid;gap:3px;padding-top:7px;border-top:1px solid var(--pc-border-soft);min-width:0}
      .pc-logs-meta{font-size:12px;color:var(--pc-text-2);line-height:1.55;margin:0;overflow-wrap:anywhere}
      .pc-logs-tether{font-size:11.5px;color:var(--pc-text-3);line-height:1.5;margin:0;overflow-wrap:anywhere}
      .pc-logs-notice{margin:0}
      .pc-logs-notice[hidden]{display:none}
      .pc-logs-empty{margin:0;padding:22px 18px;background:radial-gradient(120% 140% at 0% 0%,rgba(var(--pc-accent-rgb),.06),transparent 60%),var(--pc-well-bg);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);box-shadow:var(--pc-shadow-inset)}
      @media(max-width:460px){
        .pc-logs{gap:10px}
        .pc-logs-entry{padding:11px 12px 11px 15px}
        .pc-logs-participant{align-items:flex-start}
        .pc-logs-time{white-space:normal}
      }
      @media(prefers-reduced-motion:reduce){.pc-logs-entry{transition:none}}
    `;

    const root = make("div", "pc-logs");
    const header = make("div", "pc-logs-head");
    header.append(
      make("div", "pc-kicker", "Activity"),
      make("h1", "pc-logs-heading", "Logs"),
      make("p", "pc-logs-intro",
        "Shared tether activity for both sides. Logs are observational and read-only.")
    );
    const notice = make("div", "pc-notice pc-notice--error pc-logs-notice");
    notice.hidden = true;
    notice.setAttribute("role", "alert");
    const controls = make("div", "pc-logs-controls");
    const body = make("div", "pc-logs-body");
    root.append(header, notice, controls, body);
    workspace.append(style, root);

    function bindSession() {
      const current = currentSession();
      if (current === boundSession) return;
      try { changeOff?.(); } catch {}
      changeOff = null;
      boundSession = current;
      if (current && typeof current.subscribeChanges === "function") {
        try {
          changeOff = current.subscribeChanges(() => {
            if (!stopped) render();
          });
        } catch {}
      }
    }

    function resolveName(peerId, snapshot, fallbackName) {
      const id = memberNumber(peerId);
      if (!id) return "Unknown participant";
      const names = snapshot?.names && typeof snapshot.names === "object" ? snapshot.names : {};
      if (names[id]) return String(names[id]);
      const characters = Array.isArray(ROOT.ChatRoomCharacter) ? ROOT.ChatRoomCharacter : [];
      const character = characters.find(item => String(Number(item?.MemberNumber)) === id);
      if (character) {
        const name = String(character.Nickname || character.Name || "").trim();
        if (name) return name;
      }
      if (fallbackName) return String(fallbackName);
      return "Player " + id;
    }

    function playerText(peerId, snapshot) {
      const id = memberNumber(peerId);
      if (!id) return "Unknown participant";
      return resolveName(id, snapshot) + " (" + id + ")";
    }

    function statusFor(peerId, current, snapshot) {
      if (!current) return { text: "Former tether", kind: "muted" };
      const connection = snapshot?.peerConnections && snapshot.peerConnections[String(peerId)];
      if (connection && connection.state === "connected") return { text: "Connected", kind: "ok" };
      if (connection && connection.state === "reconnecting") return { text: "Reconnecting", kind: "warn" };
      if (connection && connection.state === "unavailable") return { text: "Temporarily unreachable", kind: "muted" };
      const verified = new Set((snapshot?.verifiedPeers || []).map(String));
      const syncing = new Set((snapshot?.syncingPeers || []).map(String));
      if (verified.has(String(peerId))) return { text: "Connected", kind: "ok" };
      if (syncing.has(String(peerId))) return { text: "Connecting", kind: "warn" };
      return { text: "Offline", kind: "muted" };
    }

    function buildOptions(own, snapshot, entries) {
      const options = [];
      const seen = new Set();
      const record = snapshot?.record || null;
      const add = (role, peerId, current, fallbackName) => {
        const id = memberNumber(peerId);
        if (!id || id === own) return;
        const key = role + ":" + id;
        if (seen.has(key)) return;
        seen.add(key);
        const name = resolveName(id, snapshot, fallbackName);
        options.push({
          key,
          role,
          peerId: id,
          puppeteer: role === "puppet" ? own : id,
          puppet: role === "puppet" ? id : own,
          current,
          name,
          label: name + " · " + (role === "puppet" ? "Your Puppet" : "Your Puppeteer"),
          status: statusFor(id, current, snapshot)
        });
      };

      // Current DOM children are listed first, then the current Puppeteer.
      for (const child of Array.isArray(record?.children) ? record.children : []) {
        add("puppet", child && child.memberNumber, true, child && child.name);
      }
      if (record?.parent) {
        add("puppeteer", record.parent.memberNumber, true, record.parent.name);
      }

      // Historical participants that still have saved logs stay viewable, but
      // each option filters strictly by its own puppeteer/puppet pair.
      const ordered = [...entries].sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0));
      for (const entry of ordered) {
        if (!entry) continue;
        if (String(entry.puppeteer) === own && String(entry.puppet) !== own) {
          add("puppet", entry.puppet, false, "");
        } else if (String(entry.puppet) === own && String(entry.puppeteer) !== own) {
          add("puppeteer", entry.puppeteer, false, "");
        }
      }
      return options;
    }

    function renderParticipant(selected, options) {
      controls.replaceChildren();
      if (!selected) return;
      if (options.length > 1) {
        const label = make("label", "pc-logs-label", "Select participant");
        const select = make("select", "pc-select pc-logs-select");
        select.setAttribute("aria-label", "Select participant");
        for (const option of options) {
          const node = make("option", "", option.label + " · " + option.status.text);
          node.value = option.key;
          select.appendChild(node);
        }
        select.value = selected.key;
        select.addEventListener("change", () => {
          selectedKey = String(select.value || "");
          render();
        });
        const wrap = make("div", "pc-card pc-card--compact pc-logs-controls");
        wrap.append(label, select);
        controls.appendChild(wrap);
        return;
      }
      const card = make("div", "pc-card pc-card--compact pc-logs-participant");
      const info = make("div", "pc-logs-participant-info");
      info.append(
        make("div", "pc-logs-participant-name", selected.name + " (" + selected.peerId + ")"),
        make("p", "pc-logs-participant-meta",
          (selected.role === "puppet" ? "Your Puppet" : "Your Puppeteer") + " · Player ID " + selected.peerId)
      );
      const pill = make("span", "pc-pill pc-pill--" + selected.status.kind, selected.status.text);
      card.append(info, pill);
      controls.appendChild(card);
    }

    function renderEntry(entry, snapshot, Log) {
      const article = make("article", "pc-logs-entry");
      const top = make("div", "pc-logs-entry-top");
      const tone = entry.outcome === "denied"
        ? "pc-pill--danger"
        : "pc-pill--muted";
      const category = make("span", "pc-pill " + tone,
        Log ? Log.categoryLabel(entry.category) : "Activity");
      const time = make("time", "pc-logs-time", formatTimestamp(entry.ts));
      time.dateTime = isoTimestamp(entry.ts);
      time.title = isoTimestamp(entry.ts) || "Activity timestamp";
      top.append(category, time);
      const description = make("p", "pc-logs-desc",
        Log ? Log.describe(entry, id => resolveName(id, snapshot)) : "Activity recorded");
      const outcome = Log && typeof Log.outcomeLabel === "function"
        ? Log.outcomeLabel(entry.outcome) : "Completed";
      const details = make("div", "pc-logs-entry-details");
      details.append(
        make("p", "pc-logs-meta",
          "Initiator: " + playerText(entry.actor, snapshot) +
          " · Affected: " + playerText(entry.subject, snapshot) +
          " · Outcome: " + outcome),
        make("p", "pc-logs-tether",
          "Tether: " + playerText(entry.puppeteer, snapshot) + " ↔ " + playerText(entry.puppet, snapshot))
      );
      article.append(top, description, details);
      return article;
    }

    function emptyState(title, detail) {
      const empty = make("div", "pc-empty pc-logs-empty");
      empty.append(make("strong", "", title), make("span", "", detail));
      return empty;
    }

    function render() {
      if (stopped) return;
      bindSession();
      const session = currentSession();
      const snapshot = readSnapshot(session);
      const own = ownIdNow(session);
      const Log = ROOT.PuppetClientActivityLog || null;
      const loaded = readActivityLog(session, snapshot);
      const entries = loaded.entries;

      if (loaded.error) {
        notice.hidden = false;
        notice.textContent = "Logs could not be read. Try again when account storage is available.";
      } else {
        notice.hidden = true;
        notice.textContent = "";
      }

      if (!session || !own || !snapshot) {
        controls.replaceChildren();
        body.replaceChildren(
          emptyState("Waiting for account connection",
            "Logs appear after login.")
        );
        return;
      }

      const options = buildOptions(own, snapshot, entries);
      const preferred = ROOT.PuppetClientPuppeteer?.getSelectedParticipant?.();
      const preferredId = preferred && preferred.id != null ? String(preferred.id) : "";
      if (!options.some(option => option.key === selectedKey)) {
        const preferredOption = preferredId && options.find(option =>
          option.role === "puppet" && option.peerId === preferredId);
        const chosen = preferredOption ||
          options.find(option => option.current && option.status.kind === "ok") ||
          options.find(option => option.current) || options[0] || null;
        selectedKey = chosen ? chosen.key : "";
      }
      const selected = options.find(option => option.key === selectedKey) || null;
      renderParticipant(selected, options);

      if (!selected) {
        body.replaceChildren(
          emptyState("No tether activity yet",
            "Tether with another player to start a shared history.")
        );
        return;
      }

      const seen = new Set();
      const visible = entries.filter(entry => {
        if (!entry || seen.has(entry.id)) return false;
        seen.add(entry.id);
        if (Log && typeof Log.matchesPair === "function") {
          return Log.matchesPair(entry, selected.puppeteer, selected.puppet);
        }
        return String(entry.puppeteer) === String(selected.puppeteer) &&
          String(entry.puppet) === String(selected.puppet);
      }).sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0) ||
        (String(a.id) < String(b.id) ? 1 : String(a.id) > String(b.id) ? -1 : 0));

      const nodes = [];
      if (selected.current && selected.status.kind !== "ok") {
        nodes.push(make("p", "pc-logs-connection",
          selected.status.kind === "warn"
            ? "Connecting to this participant. Saved history is shown until verification completes."
            : "This participant is offline. Saved history is shown and syncs after reconnecting."));
      } else if (!selected.current) {
        nodes.push(make("p", "pc-logs-connection",
          "This tether has ended. Its history stays available as a read-only record."));
      }
      if (visible.length) {
        const list = make("div", "pc-logs-list");
        for (const entry of visible) list.appendChild(renderEntry(entry, snapshot, Log));
        nodes.push(list);
      } else {
        nodes.push(emptyState("No activity for this participant yet",
          "Tether changes, permissions, Safeword and control actions appear here."));
      }
      body.replaceChildren(...nodes);
    }

    selectionOff = ROOT.PuppetClientPuppeteer?.onSelectionChange?.(() => {
      if (!stopped) render();
    });
    statusOff = ROOT.PuppetClientPuppeteer?.onParticipantStatus?.(() => {
      if (!stopped) render();
    });
    bindSession();
    render();

    const controller = {
      featureId: "logs",
      refresh() {
        bindSession();
        render();
      },
      stop() {
        if (stopped) return;
        stopped = true;
        try { changeOff?.(); } catch {}
        changeOff = null;
        boundSession = null;
        try { selectionOff?.(); } catch {}
        selectionOff = null;
        try { statusOff?.(); } catch {}
        statusOff = null;
        style.remove();
        root.remove();
      }
    };
    mountedControllers.add(controller);
    return () => {
      mountedControllers.delete(controller);
      controller.stop();
    };
  }

  const registered = puppeteer.registerFeature({
    id: "logs",
    title: "Logs",
    mount
  });

  ROOT.PuppetClientLogs = Object.freeze({
    featureId: "logs",
    refresh() {
      for (const controller of [...mountedControllers]) controller.refresh();
    },
    stop() {
      try { registered(); } catch {}
      for (const controller of [...mountedControllers]) controller.stop();
      mountedControllers.clear();
      if (ROOT.PuppetClientLogs) {
        try { delete ROOT.PuppetClientLogs; } catch {}
      }
    }
  });

  console.info("[Puppet Client Logs] Logs tab registered in the Puppet Client panel.");
})();
