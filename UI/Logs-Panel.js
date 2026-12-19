/* Puppet Client Logs tab: shared, read-only DOM/SUB activity history.
 * The section lives inside the existing Puppet Client panel. It only reads
 * the validated activity log and Session snapshot; it never sends actions,
 * changes permissions, changes Safemode or alters any tether state.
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
      .pc-logs{display:grid;gap:10px;min-width:0}
      .pc-logs-head{display:flex;flex-direction:column;gap:3px}
      .pc-logs-heading{font-size:20px;font-weight:700;letter-spacing:-.01em;color:var(--pc-text);margin:0;line-height:1.25}
      .pc-logs-intro{color:var(--pc-text-3);font-size:11.5px;line-height:1.5;margin:0}
      .pc-logs-controls{display:grid;gap:6px;min-width:0}
      .pc-logs-label{font-size:11px;font-weight:600;color:var(--pc-text-2)}
      .pc-logs-participant{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;min-width:0}
      .pc-logs-participant-info{display:grid;gap:2px;min-width:0}
      .pc-logs-participant-name{font-size:13px;font-weight:700;color:var(--pc-text);overflow-wrap:anywhere;line-height:1.35}
      .pc-logs-participant-meta{font-size:11px;color:var(--pc-text-2);line-height:1.5;margin:0;overflow-wrap:anywhere}
      .pc-logs-connection{font-size:11px;line-height:1.5;color:var(--pc-text-3);margin:0}
      .pc-logs-body{display:grid;gap:8px;min-width:0}
      .pc-logs-list{display:grid;gap:8px;min-width:0}
      .pc-logs-entry{display:grid;gap:5px;padding:11px 12px;background:var(--pc-surface-1);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);min-width:0}
      .pc-logs-entry-top{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
      .pc-logs-time{font-size:10px;color:var(--pc-text-3);font-variant-numeric:tabular-nums;white-space:nowrap}
      .pc-logs-desc{font-size:12.5px;font-weight:600;color:var(--pc-text);line-height:1.45;margin:0;overflow-wrap:anywhere}
      .pc-logs-meta{font-size:10.5px;color:var(--pc-text-2);line-height:1.5;margin:0;overflow-wrap:anywhere}
      .pc-logs-tether{font-size:10px;color:var(--pc-text-3);line-height:1.45;margin:0;overflow-wrap:anywhere}
      .pc-logs-notice{margin:0}
      .pc-logs-notice[hidden]{display:none}
      .pc-logs-count{padding:0}
      .pc-logs-empty{margin:0}
      @media(max-width:460px){
        .pc-logs-entry{padding:10px 11px}
        .pc-logs-participant{align-items:flex-start}
      }
    `;

    const root = make("div", "pc-logs");
    const header = make("div", "pc-logs-head");
    header.append(
      make("div", "pc-kicker", "Activity"),
      make("h1", "pc-logs-heading", "Logs"),
      make("p", "pc-logs-intro",
        "Shared tether activity for both sides of a relationship. Logs are observational and never change permissions, Safemode, Safeword or controls.")
    );
    const notice = make("div", "pc-notice pc-notice--error pc-logs-notice");
    notice.hidden = true;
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
        : entry.category === "safety"
          ? "pc-pill--warn"
          : entry.category === "control" || entry.category === "permission"
            ? "pc-pill--accent"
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
      const meta = make("p", "pc-logs-meta",
        "Initiator: " + playerText(entry.actor, snapshot) +
        " · Affected: " + playerText(entry.subject, snapshot) +
        " · Outcome: " + outcome);
      const tether = make("p", "pc-logs-tether",
        "Tether: " + playerText(entry.puppeteer, snapshot) + " ↔ " + playerText(entry.puppet, snapshot));
      article.append(top, description, meta, tether);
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
        notice.textContent = "Logs could not be read from account storage. Retry after the account store is available.";
      } else {
        notice.hidden = true;
        notice.textContent = "";
      }

      if (!session || !own || !snapshot) {
        controls.replaceChildren();
        body.replaceChildren(
          emptyState("Waiting for account connection",
            "Logs appear after login when Puppet Client has loaded the account store.")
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
            "Tether with another player and shared events will appear here for both sides.")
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
            ? "Connecting to this participant. Saved history is shown while verification completes."
            : "This participant is offline. Saved history is shown and new events sync when they reconnect."));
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
          "Tether changes, permissions, Safemode, Safeword and control actions will appear here."));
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
