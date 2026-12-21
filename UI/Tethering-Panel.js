/* Puppet Client Tethering tab: the complete tethering interface inside the
 * existing Puppet Client panel, plus an independent centered request popup.
 * No Bondage Club profile hooks are used. All player text is written with
 * textContent only.
 */
(() => {
  "use strict";
  const ROOT = window;
  const STYLE_ID = "pc-tethering-style";
  const POPUP_STYLE_ID = "pc-tethering-popup-style";
  const LAYERS = ROOT.PuppetClientLayers || {};
  const POPUP_Z = Number(LAYERS.POPUP) || 2147483400;
  const puppeteer = ROOT.PuppetClientPuppeteer;

  function memberNumber(value) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
  }

  function make(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined && value !== null) node.textContent = String(value);
    return node;
  }

  function playerLabel(name, id) {
    return String(name || "Unknown player") + " · " + String(id || "Unknown ID");
  }

  if (!puppeteer || typeof puppeteer.registerFeature !== "function") {
    console.error("[Puppet Client Tethering] Puppeteer panel is unavailable.");
    return;
  }

  function currentSession() {
    return ROOT.PuppetBondSession || null;
  }

  function ownIdNow() {
    return memberNumber(currentSession()?.memberNumber || ROOT.Player?.MemberNumber);
  }

  function readSnapshot() {
    const current = currentSession();
    if (!current) {
      return {
        record: null, verifiedRecord: null, verifiedPeers: [], notice: null,
        domBlocked: false, requestsAllowed: true, pendingOutgoing: [],
        syncingPeers: [], names: {}, journal: [], journalHealth: null
      };
    }
    if (typeof current.getUiSnapshot === "function") return current.getUiSnapshot();
    return {
      record: typeof current.getLocalRecord === "function" ? current.getLocalRecord() : null,
      verifiedRecord: typeof current.getVerifiedRecord === "function" ? current.getVerifiedRecord() : null,
      verifiedPeers: typeof current.getVerifiedPeers === "function" ? current.getVerifiedPeers() : [],
      notice: null,
      domBlocked: typeof current.isDomBlocked === "function" ? current.isDomBlocked() : false,
      requestsAllowed: typeof current.isRequestsAllowed === "function" ? current.isRequestsAllowed() : true,
      pendingOutgoing: [], syncingPeers: [], names: {}, journal: [], journalHealth: null,
      peerConnections: typeof current.getPeerConnections === "function" ? current.getPeerConnections() : {}
    };
  }

  function roomPlayersList() {
    const own = ownIdNow();
    const seen = new Set();
    const list = [];
    const characters = Array.isArray(ROOT.ChatRoomCharacter) ? ROOT.ChatRoomCharacter : [];
    for (const character of characters) {
      const id = memberNumber(character && character.MemberNumber);
      if (!id || id === own || seen.has(id)) continue;
      seen.add(id);
      list.push({
        memberNumber: Number(id),
        name: String(character.Nickname || character.Name || "Unknown player").trim() || "Unknown player"
      });
    }
    list.sort((a, b) => a.name.localeCompare(b.name) || a.memberNumber - b.memberNumber);
    return list;
  }

  function nameForPlayer(id, fallbackRecord) {
    const peer = memberNumber(id);
    if (!peer) return "Unknown player";
    const fromRoom = roomPlayersList().find(player => String(player.memberNumber) === peer);
    if (fromRoom && fromRoom.name) return fromRoom.name;
    const names = readSnapshot()?.names || {};
    if (names[peer]) return String(names[peer]);
    if (fallbackRecord && fallbackRecord.name) return String(fallbackRecord.name);
    return "Player " + peer;
  }

  function currentPending(snapshot, own) {
    const record = snapshot?.record;
    const tx = record?.pendingTransaction;
    if (!tx || !tx.id || record.pendingTransactionId !== tx.id) return null;
    if (tx.phase === "completed" || tx.phase === "cancelled") return null;
    if (String(tx.requester) !== own && String(tx.target) !== own) return null;
    return tx;
  }

  function computePopupView(snapshot, own) {
    const tx = currentPending(snapshot, own);
    if (!tx) return null;
    if (Number.isFinite(tx.expiresAt) && tx.expiresAt <= Date.now()) return null;
    const acceptedBy = Array.isArray(tx.acceptedBy) ? tx.acceptedBy.map(String) : [];
    const confirmedBy = Array.isArray(tx.confirmedBy) ? tx.confirmedBy.map(String) : [];
    if (tx.phase === "requested" && String(tx.target) === own) {
      return { type: "request", tx };
    }
    if (tx.kind === "swap" && tx.phase === "accepting" && !acceptedBy.includes(own)) {
      return { type: "request", tx, accepting: true };
    }
    if ((tx.phase === "accepted" || tx.phase === "confirming") &&
        !confirmedBy.includes(own)) {
      if (tx.kind === "bond" && String(tx.target) !== own) return null;
      return { type: "confirm", tx };
    }
    return null;
  }

  function applyGate(button, label, readyAt, countdown, waitingText, readyText) {
    if (!button || !countdown) return;
    const ready = Number.isFinite(readyAt) ? readyAt : 0;
    const remaining = Math.max(0, ready - Date.now());
    if (remaining > 0) {
      const seconds = Math.ceil(remaining / 1000);
      button.disabled = true;
      button.textContent = label + " (" + seconds + ")";
      countdown.textContent = waitingText + " " + seconds + " seconds";
    } else {
      button.disabled = false;
      button.textContent = label;
      countdown.textContent = readyText;
    }
  }

  function popupRunAction(action) {
    const current = currentSession();
    if (!current || typeof current.handleAction !== "function") {
      return { ok: false, message: "The relationship service is not ready." };
    }
    try {
      const result = current.handleAction(action);
      if (result === false || (result && result.ok === false)) {
        return { ok: false, message: (result && result.message) || "The relationship engine rejected this action." };
      }
      return { ok: true, result: result || true };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  // Independent centered request popup. It is attached to the page body,
  // above the Puppet Client panel, and works while any menu or screen is open.
  function createPopupController() {
    let stopped = false;
    let boundSession = null;
    let changeOff = null;
    let tickTimer = null;
    let lastKey = "";
    let lastError = "";
    let refs = null;
    let styleNode = null;
    const root = make("div", "pc-tether-popup");
    root.id = "pc-tether-popup";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "Incoming tether request");
    root.hidden = true;

    function ensureStyleAndDom() {
      if (!styleNode) {
        styleNode = make("style");
        styleNode.id = POPUP_STYLE_ID;
        styleNode.textContent = `
          .pc-tether-popup{position:fixed;z-index:${POPUP_Z};left:50%;top:50%;transform:translate(-50%,-50%);width:min(360px,92vw);max-height:88vh;overflow:auto;box-sizing:border-box;background:var(--pc-surface-2);color:var(--pc-text);border:1px solid var(--pc-border-accent);border-radius:var(--pc-radius-lg);padding:18px;box-shadow:var(--pc-shadow-dialog);font:13px/1.45 var(--pc-font);animation:pc-pop-in 140ms ease-out}
          .pc-tether-popup[hidden]{display:none}
          .pc-tether-popup *{box-sizing:border-box}
          .pc-tether-popup .pc-kicker{margin-bottom:4px}
          .pc-tether-popup h2{font-size:16px;font-weight:700;letter-spacing:-.01em;color:var(--pc-text);margin:0 0 8px;line-height:1.3}
          .pc-tether-popup p{font-size:11.5px;color:var(--pc-text-2);margin:6px 0;line-height:1.5}
          .pc-tether-popup .pc-tether-name{font-size:14px;font-weight:700;color:var(--pc-text);overflow-wrap:anywhere;margin:2px 0 4px}
          .pc-tether-popup .pc-tether-countdown{font-size:11.5px;font-weight:600;color:var(--pc-warning);background:var(--pc-warning-bg);border:1px solid var(--pc-warning-border);border-radius:var(--pc-radius-sm);padding:7px 9px;margin:10px 0}
          .pc-tether-popup .pc-tether-actions{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0 0}
          .pc-tether-popup .pc-tether-actions .pc-button{flex:1 1 auto;min-height:36px}
          .pc-tether-popup .pc-tether-error{color:var(--pc-danger);font-size:11.5px;margin:8px 0 0}
          @keyframes pc-pop-in{from{opacity:0;transform:translate(-50%,-48%) scale(.98)}to{opacity:1;transform:translate(-50%,-50%) scale(1)}}
          @media (prefers-reduced-motion:reduce){.pc-tether-popup{animation:none}}
        `;
        (document.head || document.body).appendChild(styleNode);
        document.body.appendChild(root);
      }
      return root;
    }

    function bindSession() {
      const current = currentSession();
      if (current === boundSession) return;
      try { changeOff?.(); } catch {}
      changeOff = null;
      boundSession = current;
      if (current && typeof current.subscribeChanges === "function") {
        try {
          changeOff = current.subscribeChanges(() => { if (!stopped) render(); });
        } catch {}
      }
    }

    function rebuild(view, own, snapshot) {
      const tx = view.tx;
      const requesterId = String(tx.requester);
      const requesterName = nameForPlayer(requesterId, null);
      refs = { key: lastKey, yes: null, no: null, confirm: null, cancel: null, countdown: null, error: null };
      root.replaceChildren();
      if (view.type === "request") {
        root.appendChild(make("div", "pc-kicker", "Incoming request"));
        root.appendChild(make("h2", "", tx.kind === "swap" ? "Incoming Transfer Control Request" : "Incoming Tether Request"));
        root.appendChild(make("div", "pc-tether-name", playerLabel(requesterName, requesterId)));
        root.appendChild(make("p", "",
          tx.kind === "swap"
            ? requesterName + " (" + requesterId + ") currently controls you and requests Transfer Control. Accepting makes you the controller and makes them your Puppet. Declining keeps the current tether."
            : requesterName + " (" + requesterId + ") wants to become your sole Puppeteer."));
        root.appendChild(make("p", "",
          tx.kind === "swap"
            ? "Accept and Decline are available immediately. No countdown or second confirmation is needed."
            : "No is available immediately. Yes is available immediately and opens a separate confirmation step with a three-second countdown."));
        const countdown = make("div", "pc-tether-countdown", "");
        root.appendChild(countdown);
        const actions = make("div", "pc-tether-actions");
        if (!view.accepting) {
          const no = make("button", "pc-button", tx.kind === "swap" ? "Decline" : "No");
          no.type = "button";
          no.addEventListener("click", () => {
            const result = popupRunAction({ type: "decline", transactionId: tx.id });
            lastError = result.ok ? "" : result.message;
            render();
          });
          actions.appendChild(no);
          refs.no = no;
        }
        const yes = make("button", "pc-button pc-button--primary", tx.kind === "swap" ? "Accept" : "Yes");
        yes.type = "button";
        yes.addEventListener("click", () => {
          if (yes.disabled) return;
          const result = popupRunAction({ type: "accept", transactionId: tx.id });
          lastError = result.ok ? "" : result.message;
          render();
        });
        actions.appendChild(yes);
        root.appendChild(actions);
        refs.yes = yes;
        refs.countdown = countdown;
        root.appendChild(make("div", "pc-tether-error", ""));
        refs.error = root.children[root.children.length - 1];
      } else {
        root.appendChild(make("div", "pc-kicker", "Confirmation"));
        root.appendChild(make("h2", "", "Confirm Tether"));
        root.appendChild(make("p", "",
          requesterName + " (" + requesterId + ") will become your sole Puppeteer."));
        root.appendChild(make("p", "",
          "This is a separate confirmation screen. Confirm stays disabled for three seconds and needs a deliberate click. No automatic confirmation is possible."));
        const countdown = make("div", "pc-tether-countdown", "");
        root.appendChild(countdown);
        const actions = make("div", "pc-tether-actions");
        const confirm = make("button", "pc-button pc-button--primary", "Confirm");
        confirm.type = "button";
        confirm.addEventListener("click", () => {
          if (confirm.disabled) return;
          const result = popupRunAction({ type: "confirm", transactionId: tx.id });
          lastError = result.ok ? "" : result.message;
          render();
        });
        const cancel = make("button", "pc-button", "Cancel");
        cancel.type = "button";
        const confirmed = Array.isArray(tx.confirmedBy) && tx.confirmedBy.map(String).includes(own);
        cancel.disabled = !!confirmed;
        cancel.addEventListener("click", () => {
          const result = popupRunAction({ type: "cancel", transactionId: tx.id, reason: "USER_CANCELLED" });
          lastError = result.ok ? "" : result.message;
          render();
        });
        actions.append(confirm, cancel);
        root.appendChild(actions);
        refs.confirm = confirm;
        refs.cancel = cancel;
        refs.countdown = countdown;
        root.appendChild(make("div", "pc-tether-error", ""));
        refs.error = root.children[root.children.length - 1];
      }
    }

    function render() {
      if (stopped) return;
      bindSession();
      const snapshot = readSnapshot();
      const own = ownIdNow();
      const view = computePopupView(snapshot, own);
      if (!view) {
        root.hidden = true;
        lastKey = "";
        refs = null;
        lastError = "";
        if (root.children.length) root.replaceChildren();
        return;
      }
      ensureStyleAndDom();
      const tx = view.tx;
      const key = [view.type, tx.id, tx.phase, tx.kind, own].join("|");
      if (lastKey !== key || !refs) {
        lastKey = key;
        rebuild(view, own, snapshot);
      }
      root.hidden = false;
      if (refs.error) {
        refs.error.textContent = lastError || "";
        refs.error.hidden = !lastError;
      }
      if (view.type === "request") {
        // Yes / Accept and No / Decline are immediately available. Only the
        // separate bond Confirm screen has a three-second engine-enforced gate.
        if (refs.yes) {
          refs.yes.disabled = false;
          refs.yes.textContent = tx.kind === "swap" ? "Accept" : "Yes";
        }
        if (refs.countdown) {
          refs.countdown.textContent = tx.kind === "swap"
            ? "Accept or Decline now."
            : "Yes is available now. It opens the separate confirmation screen.";
        }
      } else {
        const readyAt = Number.isFinite(tx.confirmReadyAt) ? tx.confirmReadyAt : Date.now() + 3000;
        applyGate(refs.confirm, "Confirm", readyAt, refs.countdown,
          "Confirm available in",
          "You may now confirm. A separate click is required.");
      }
    }

    function start() {
      if (stopped) return;
      ensureStyleAndDom();
      bindSession();
      if (tickTimer === null) {
        const interval = typeof setInterval === "function" ? setInterval : null;
        if (interval) {
          tickTimer = interval(() => {
            if (!stopped) {
              bindSession();
              render();
            }
          }, 200);
        }
      }
      render();
    }

    function stop() {
      if (stopped) return;
      stopped = true;
      if (tickTimer !== null) {
        const clear = typeof clearInterval === "function" ? clearInterval : null;
        if (clear) clear(tickTimer);
        tickTimer = null;
      }
      try { changeOff?.(); } catch {}
      changeOff = null;
      boundSession = null;
      root.remove();
      styleNode?.remove();
      styleNode = null;
      refs = null;
    }

    return { start, stop, render };
  }

  let popupController = null;
  function ensurePopup() {
    if (!popupController) popupController = createPopupController();
    popupController.start();
    return popupController;
  }

  const mountedControllers = new Set();

  function mount(api, workspace) {
    let stopped = false;
    let snapshot = null;
    let feedback = null;
    let selectedTarget = "";
    let gates = [];
    let countdownTimer = null;
    let roomTimer = null;
    let roomSignature = "";
    let changeOff = null;
    let boundSession = null;
    const actionGates = new Map();
    let actionTickTimer = null;
    const controlButtons = new Map();
    let selectionUnsubscribe = null;

    function refreshControlButtons() {
      if (!controlButtons.size) return;
      const selected = ROOT.PuppetClientPuppeteer?.getSelectedParticipant?.();
      const selectedId = selected && selected.id != null ? String(selected.id) : null;
      for (const [peerId, button] of controlButtons) {
        const active = selectedId === peerId;
        const label = active ? "Open Control · Selected" : "Open Control";
        if (button.textContent !== label) button.textContent = label;
        button.setAttribute("aria-pressed", active ? "true" : "false");
      }
    }

    function bindSession() {
      const current = currentSession();
      if (current === boundSession) return;
      try { changeOff?.(); } catch {}
      changeOff = null;
      boundSession = current;
      if (current && typeof current.subscribeChanges === "function") {
        try {
          changeOff = current.subscribeChanges(() => {
            if (!stopped) {
              render();
              popupController?.render();
            }
          });
        } catch {}
      }
    }

    ensurePopup();
    selectionUnsubscribe = ROOT.PuppetClientPuppeteer?.onSelectionChange?.(() => {
      if (!stopped) refreshControlButtons();
    });

    const style = make("style");
    style.id = STYLE_ID;
    style.textContent = `
      .pc-tether{display:grid;gap:12px;min-width:0}
      .pc-tether-head{display:flex;flex-direction:column;gap:3px}
      .pc-tether-heading{font-size:20px;font-weight:700;letter-spacing:-.01em;color:var(--pc-text);margin:0;line-height:1.25}
      .pc-tether-intro{color:var(--pc-text-3);font-size:11.5px;line-height:1.5;margin:0}
      .pc-tether-notice{margin:0}
      .pc-tether-notice.error{border-color:var(--pc-danger-border);background:var(--pc-danger-bg);color:#ffd6dc}
      .pc-tether-notice[hidden]{display:none}
      .pc-tether-main{display:grid;gap:10px;min-width:0}
      .pc-tether-section{background:var(--pc-surface-1);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);padding:13px;min-width:0}
      .pc-tether-section h3{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:700;color:var(--pc-text);letter-spacing:0;margin:0 0 8px;line-height:1.3}
      .pc-tether-section h3::before{content:"";flex:0 0 auto;width:3px;height:11px;border-radius:2px;background:var(--pc-accent)}
      .pc-tether-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start;gap:7px 10px;padding:10px 0;border-top:1px solid var(--pc-border)}
      .pc-tether-section > .pc-tether-row:first-of-type{border-top:0;padding-top:0}
      .pc-tether-row .pc-tether-actions{grid-column:1 / -1;margin-top:2px}
      .pc-tether-name{font-size:13.5px;font-weight:700;color:var(--pc-text);overflow-wrap:anywhere;line-height:1.35}
      .pc-tether-meta{font-size:11px;color:var(--pc-text-2);line-height:1.5;margin:4px 0 0;overflow-wrap:anywhere}
      .pc-tether-actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:8px}
      .pc-tether-status{font-size:10px}
      .pc-tether-empty{display:block;font-size:11.5px;color:var(--pc-text-2);line-height:1.5;padding:11px 12px;border:1px dashed var(--pc-border-strong);border-radius:8px;background:var(--pc-bg-sidebar);margin:6px 0 0}
      .pc-tether-countdown{font-size:11.5px;font-weight:600;color:var(--pc-warning);background:var(--pc-warning-bg);border:1px solid var(--pc-warning-border);border-radius:var(--pc-radius-sm);padding:7px 9px;margin:8px 0;line-height:1.4}
      .pc-tether-select{margin:4px 0 8px}
      .pc-tether-safety{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px}
      .pc-tether-perm-wrap{display:inline-flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0}
      .pc-tether-perm-toggle.locked{opacity:.55;border-color:var(--pc-border-strong);background:var(--pc-surface-1);color:var(--pc-text-3);cursor:not-allowed}
      .pc-tether-perm-state{font-size:9.5px}
      .pc-tether-restriction-note{margin-top:8px}
      .pc-tether-restriction-error{color:var(--pc-danger)}
      .pc-tether-safeword-block{opacity:.52;filter:grayscale(.35);border-color:var(--pc-border-strong);background:var(--pc-surface-1);color:var(--pc-text-3);cursor:not-allowed}
      .pc-restrict-toggle[aria-pressed="true"]{border-color:var(--pc-border-accent);background:var(--pc-surface-active);color:var(--pc-accent-soft)}
      .pc-safeword-toggle[aria-pressed="true"]{border-color:var(--pc-border-accent);background:var(--pc-surface-active);color:var(--pc-accent-soft)}
      .pc-tether-sub{margin-top:10px;padding:10px 11px;background:var(--pc-surface-2);border:1px solid var(--pc-border);border-radius:8px}
      .pc-tether-sub h3{font-size:10px;font-weight:700;letter-spacing:.09em;text-transform:uppercase;color:var(--pc-text-3);margin:0 0 5px}
      .pc-tether-sub h3::before{display:none}
      .pc-tether-sub .pc-tether-actions{margin-top:8px}
      .pc-tether-actions .pc-button[aria-pressed="true"]{border-color:var(--pc-border-accent);background:var(--pc-surface-active);color:var(--pc-accent-soft)}
      @media(max-width:460px){.pc-tether-row{grid-template-columns:1fr}.pc-tether-actions .pc-button{flex:1 1 auto}}
    `;

    const root = make("div", "pc-tether");
    const header = make("div", "pc-tether-head");
    header.append(
      make("div", "pc-kicker", "Relationships"),
      make("h1", "pc-tether-heading", "Tethering"),
      make("p", "pc-tether-intro",
        "Your tether status, Puppets, Puppeteer, consent requests and safety controls. All actions are checked by the relationship engine.")
    );
    const notice = make("div", "pc-tether-notice");
    notice.hidden = true;
    const mainView = make("div", "pc-tether-main");
    root.append(header, notice, mainView);
    workspace.append(style, root);

    function roomPlayers() {
      return roomPlayersList();
    }

    function currentRoomSignature() {
      return roomPlayers().map(p => p.memberNumber + ":" + p.name).join("|");
    }

    function setFeedback(title, message, isError = false) {
      feedback = { title: String(title || "Tethering"), message: String(message || ""), isError: !!isError };
      render();
    }

    function act(action, successFeedback) {
      const current = currentSession();
      if (!current || typeof current.handleAction !== "function") {
        setFeedback("Not connected", "The account relationship service is not ready. Reconnect and try again.", true);
        return null;
      }
      let result;
      try {
        result = current.handleAction(action);
      } catch (error) {
        setFeedback("Action failed", error instanceof Error ? error.message : String(error), true);
        return null;
      }
      if (result === false || (result && result.ok === false)) {
        setFeedback("Action rejected", (result && result.message) || "The relationship engine rejected this action.", true);
        return null;
      }
      if (successFeedback) feedback = successFeedback;
      api.setStatus && api.setStatus(typeof result === "object" && result && result.message ? result.message : "Tethering action completed.");
      render();
      popupController?.render();
      return result || true;
    }

    function stopCountdown() {
      if (countdownTimer !== null) {
        clearTimeout(countdownTimer);
        countdownTimer = null;
      }
      gates = [];
    }

    function tickCountdown() {
      if (stopped) return;
      let pending = false;
      let changed = false;
      for (const gate of gates) {
        if (!gate.button || !gate.label) continue;
        const remaining = Math.max(0, gate.readyAt - Date.now());
        if (remaining > 0) {
          pending = true;
          const seconds = Math.ceil(remaining / 1000);
          const text = gate.label + " (" + seconds + ")";
          if (gate.button.textContent !== text) gate.button.textContent = text;
          if (gate.countdown && gate.countdown.textContent !== gate.waitingText + " " + seconds + " seconds") {
            gate.countdown.textContent = gate.waitingText + " " + seconds + " seconds";
          }
          gate.button.disabled = true;
        } else {
          const text = gate.label;
          if (gate.button.textContent !== text) gate.button.textContent = text;
          if (gate.countdown && gate.countdown.textContent !== gate.readyText) {
            gate.countdown.textContent = gate.readyText;
          }
          if (gate.button.disabled) {
            gate.button.disabled = false;
            changed = true;
          }
        }
      }
      if (pending) {
        countdownTimer = setTimeout(tickCountdown, 250);
      } else {
        countdownTimer = null;
        if (changed) render();
      }
    }

    function registerGate(gate) {
      gates.push(gate);
    }

    function startCountdown() {
      if (countdownTimer !== null) clearTimeout(countdownTimer);
      countdownTimer = null;
      tickCountdown();
    }

    function clearPanelActionGates() {
      actionGates.clear();
      if (actionTickTimer !== null) {
        clearInterval(actionTickTimer);
        actionTickTimer = null;
      }
    }

    function prunePanelActionGates(record, pending) {
      const ids = new Set((record?.children || []).map(child => String(child.memberNumber)));
      for (const key of [...actionGates.keys()]) {
        const id = key.slice(key.indexOf(":") + 1);
        if (pending || !ids.has(id)) actionGates.delete(key);
      }
      if (!actionGates.size && actionTickTimer !== null) {
        clearInterval(actionTickTimer);
        actionTickTimer = null;
      }
    }

    function ensurePanelActionTicker() {
      if (actionTickTimer !== null || stopped) return;
      actionTickTimer = setInterval(() => {
        if (stopped) return;
        const nowMs = Date.now();
        let waiting = false;
        for (const [key, gate] of [...actionGates]) {
          if (nowMs - gate.startedAt > 60000) {
            actionGates.delete(key);
            continue;
          }
          if (gate.readyAt > nowMs) waiting = true;
        }
        render();
        if (!waiting && actionTickTimer !== null) {
          clearInterval(actionTickTimer);
          actionTickTimer = null;
        }
      }, 250);
    }

    function bindPanelConfirmButton(button, kind, puppetId, label, readyLabel, baseDisabled, run) {
      const key = kind + ":" + String(puppetId);
      button.type = "button";
      const gate = actionGates.get(key);
      if (gate) {
        const remaining = gate.readyAt - Date.now();
        if (remaining > 0) {
          button.disabled = true;
          button.textContent = label + " (" + Math.ceil(remaining / 1000) + ")";
        } else {
          button.disabled = !!baseDisabled;
          button.textContent = readyLabel;
        }
      } else {
        button.disabled = !!baseDisabled;
        button.textContent = label;
      }
      button.addEventListener("click", () => {
        if (stopped || button.disabled) return;
        const nowMs = Date.now();
        const current = actionGates.get(key);
        if (!current) {
          actionGates.set(key, {
            startedAt: nowMs, readyAt: nowMs + 3000, label, readyLabel
          });
          render();
          ensurePanelActionTicker();
          return;
        }
        if (nowMs < current.readyAt) return;
        if (nowMs - current.startedAt > 60000) {
          actionGates.delete(key);
          render();
          return;
        }
        actionGates.delete(key);
        run(current.startedAt);
      });
      return button;
    }

    function section(title) {
      const node = make("section", "pc-tether-section");
      if (title) node.appendChild(make("h3", "", title));
      return node;
    }

    function statusBadge(text, kind = "") {
      const tone = kind === "ok" ? "pc-pill--ok" : kind === "pending" ? "pc-pill--warn" : kind === "offline" ? "pc-pill--muted" : "pc-pill--muted";
      return make("span", "pc-pill pc-tether-status " + tone, text);
    }

    function connectionFor(id) {
      const peer = memberNumber(id);
      // Transport health is separate from tether existence. A confirmed
      // relationship stays shown as a saved tether while its channel recovers.
      const connection = snapshot?.peerConnections && snapshot.peerConnections[peer];
      if (connection && connection.state === "connected") return { text: "Connected", kind: "ok" };
      if (connection && connection.state === "reconnecting") return { text: "Reconnecting", kind: "pending" };
      if (connection && connection.state === "unavailable") return { text: "Temporarily unreachable", kind: "pending" };
      const verified = (snapshot?.verifiedPeers || []).map(String).includes(peer);
      if (verified) return { text: "Connected", kind: "ok" };
      const syncing = (snapshot?.syncingPeers || []).map(String).includes(peer);
      if (syncing) return { text: "Reconnecting", kind: "pending" };
      const inRoom = roomPlayers().some(player => String(player.memberNumber) === peer);
      if (inRoom) return { text: "Awaiting verification", kind: "pending" };
      return { text: "Offline", kind: "offline" };
    }

    function relationshipMeta(id, roleLabel) {
      const conn = connectionFor(id);
      return {
        conn,
        text: (conn.text === "Connected" ? "Active tether" : "Saved relationship") + " · " + roleLabel
      };
    }

    function addRow(container, info, badge, actions) {
      const row = make("div", "pc-tether-row");
      row.appendChild(info);
      if (badge) row.appendChild(badge);
      else row.appendChild(make("span"));
      if (actions) row.appendChild(actions);
      container.appendChild(row);
    }

    function renderSafetySection(hasParent) {
      const safety = section("Safety");
      safety.appendChild(make("p", "pc-tether-meta",
        "Safeword is an emergency escape. It clears your tether and Dom Client block immediately, even if your Puppeteer is offline. Its button can only be consensually blocked by your Puppeteer while you allow it."));
      const actions = make("div", "pc-tether-safety");
      const safewordBlockActive = snapshot?.safewordBlockActive === true ||
        snapshot?.record?.safewordBlock?.active === true;
      const safeword = make("button",
        "pc-button pc-button--danger" + (safewordBlockActive ? " pc-tether-safeword-block" : ""),
        "Safeword");
      safeword.type = "button";
      safeword.disabled = !hasParent || safewordBlockActive;
      safeword.title = safewordBlockActive
        ? "Your Puppeteer currently has your Safeword button blocked. They must release the block first. The underlying emergency release path stays intact."
        : !hasParent
          ? "Safeword is available while tethered to a Puppeteer."
          : "Emergency release from your current Puppeteer tether";
      safeword.addEventListener("click", () => {
        if (safeword.disabled) return;
        act({ type: "safeword" }, {
          title: "Safeword used",
          message: "Your tether and Dom Client block were cleared locally. The other client will reconcile the release when it is online.",
          isError: false
        });
      });
      actions.appendChild(safeword);

      const safewordBlockPermissionOn = safewordBlockActive === true ||
        snapshot?.safewordBlockPermission === true ||
        snapshot?.record?.allowSafewordBlock === true;
      const safewordBlockState = String(snapshot?.safewordBlockState || "");
      const safewordBlockPermissionPending = safewordBlockState === "permission-pending";
      const safewordBlockFailed = safewordBlockState === "block-failed";
      const safewordBlockError = snapshot?.safewordBlockError || null;
      const safewordPermissionWrap = make("div", "pc-tether-perm-wrap");
      const safewordPermissionToggle = make("button",
        "pc-button pc-tether-perm-toggle" + (safewordBlockActive ? " locked" : ""),
        "Allow Puppeteer to block Safeword");
      safewordPermissionToggle.type = "button";
      safewordPermissionToggle.id = "pc-tether-safeword-block-permission";
      safewordPermissionToggle.setAttribute("role", "switch");
      safewordPermissionToggle.setAttribute("aria-pressed", safewordBlockPermissionOn ? "true" : "false");
      safewordPermissionToggle.setAttribute("aria-checked", safewordBlockPermissionOn ? "true" : "false");
      safewordPermissionToggle.disabled = !hasParent || safewordBlockActive;
      safewordPermissionToggle.title = safewordBlockActive
        ? "Your Puppeteer currently has your Safeword button blocked. They must release the block before you can change this permission."
        : !hasParent
          ? "Available while tethered to a Puppeteer."
          : safewordBlockPermissionOn
            ? "Your Puppeteer can ask to block your Safeword button. The emergency release mechanism stays intact."
            : "Allow your Puppeteer to ask to block your Safeword button while the consensual block is active.";
      safewordPermissionToggle.addEventListener("click", () => {
        if (safewordPermissionToggle.disabled || safewordBlockActive) return;
        const next = !safewordBlockPermissionOn;
        act({ type: "safewordBlockPermission", enabled: next }, {
          title: next ? "Safeword block permission enabled" : "Safeword block permission disabled",
          message: next
            ? "Waiting for your Puppeteer to confirm. Your Puppeteer can ask to block your Safeword button; the emergency release mechanism stays intact."
            : "Your Puppeteer can no longer block your Safeword button.",
          isError: false
        });
      });
      const safewordPermissionStatePill = make("span",
        "pc-pill pc-tether-perm-state " + (safewordBlockPermissionOn ? "pc-pill--accent" : "pc-pill--muted"),
        safewordBlockPermissionOn ? "ON" : "OFF");
      safewordPermissionWrap.append(safewordPermissionToggle, safewordPermissionStatePill);
      if (safewordBlockActive) {
        const lockPill = make("span", "pc-pill pc-pill--warn pc-tether-perm-lock", "Locked");
        lockPill.title = "Your Puppeteer currently has your Safeword button blocked. They must release the block before you can change this permission.";
        safewordPermissionWrap.appendChild(lockPill);
      } else if (safewordBlockPermissionPending) {
        safewordPermissionWrap.appendChild(make("span", "pc-pill pc-pill--warn pc-tether-perm-state", "Pending confirmation"));
      }
      actions.appendChild(safewordPermissionWrap);

      const restrictionActive = snapshot?.restrictionActive === true ||
        snapshot?.record?.controlRestriction?.active === true;
      const permissionOn = snapshot?.restrictionPermission === true ||
        snapshot?.record?.allowControlRestriction === true;
      const restrictionState = String(snapshot?.restrictionState || "");
      const permissionPending = restrictionState === "permission-pending";
      const restrictionFailed = restrictionState === "restriction-failed";
      const restrictionError = snapshot?.restrictionError || null;

      const permissionWrap = make("div", "pc-tether-perm-wrap");
      const permissionToggle = make("button",
        "pc-button pc-tether-perm-toggle" + (restrictionActive ? " locked" : ""),
        "Allow Puppeteer to restrict controls");
      permissionToggle.type = "button";
      permissionToggle.id = "pc-tether-restriction-permission";
      permissionToggle.setAttribute("role", "switch");
      permissionToggle.setAttribute("aria-pressed", permissionOn ? "true" : "false");
      permissionToggle.setAttribute("aria-checked", permissionOn ? "true" : "false");
      permissionToggle.disabled = !hasParent || restrictionActive;
      permissionToggle.title = restrictionActive
        ? "Restrictions are currently active. Your Puppeteer must release them before you can change this permission."
        : !hasParent
          ? "Available while tethered to a Puppeteer."
          : permissionOn
            ? "Your Puppeteer can ask to restrict your ordinary controls. Safeword is controlled separately."
            : "Allow your Puppeteer to ask to restrict your ordinary controls. Safeword is controlled separately.";
      permissionToggle.addEventListener("click", () => {
        if (permissionToggle.disabled || restrictionActive) return;
        const next = !permissionOn;
        act({ type: "restrictionPermission", enabled: next }, {
          title: next ? "Permission enabled" : "Permission disabled",
          message: next
            ? "Waiting for your Puppeteer to confirm. Your Puppeteer can ask to restrict ordinary controls; Safeword has its own separate permission."
            : "Your Puppeteer can no longer restrict your controls.",
          isError: false
        });
      });
      const permissionStatePill = make("span",
        "pc-pill pc-tether-perm-state " + (permissionOn ? "pc-pill--accent" : "pc-pill--muted"),
        permissionOn ? "ON" : "OFF");
      permissionWrap.append(permissionToggle, permissionStatePill);
      if (restrictionActive) {
        const lockPill = make("span", "pc-pill pc-pill--warn pc-tether-perm-lock", "Locked");
        lockPill.title = "Restrictions are currently active. Your Puppeteer must release them before you can change this permission.";
        permissionWrap.appendChild(lockPill);
      } else if (permissionPending) {
        permissionWrap.appendChild(make("span", "pc-pill pc-pill--warn pc-tether-perm-state", "Pending confirmation"));
      }
      actions.appendChild(permissionWrap);
      safety.appendChild(actions);
      if (safewordBlockActive) {
        safety.appendChild(make("p", "pc-tether-meta pc-tether-restriction-note",
          "Your Safeword button is blocked by your Puppeteer. The underlying emergency release mechanism remains intact. Your Puppeteer must release the block before you can change this permission."));
      } else if (safewordBlockPermissionPending) {
        safety.appendChild(make("p", "pc-tether-meta pc-tether-restriction-note",
          "Waiting for your Puppeteer to confirm the Safeword block permission."));
      } else if (safewordBlockFailed && safewordBlockError) {
        safety.appendChild(make("p", "pc-tether-meta pc-tether-restriction-note pc-tether-restriction-error",
          "Safeword block failed: " + safewordBlockError));
      }
      if (safewordBlockActive && safewordBlockError) {
        safety.appendChild(make("p", "pc-tether-meta pc-tether-restriction-note pc-tether-restriction-error",
          "Safeword block change failed: " + safewordBlockError));
      }
      if (restrictionActive) {
        safety.appendChild(make("p", "pc-tether-meta pc-tether-restriction-note",
          "Restrictions are active. Ordinary controls are restricted; Safeword has its own separate permission."));
      } else if (permissionPending) {
        safety.appendChild(make("p", "pc-tether-meta pc-tether-restriction-note",
          "Waiting for your Puppeteer to confirm the permission change."));
      } else if (restrictionFailed && restrictionError) {
        safety.appendChild(make("p", "pc-tether-meta pc-tether-restriction-note pc-tether-restriction-error",
          "Restriction failed: " + restrictionError));
      }
      return safety;
    }

    function renderMain() {
      const current = currentSession();
      const own = ownIdNow();
      const record = snapshot?.record || null;
      const pending = currentPending(snapshot, own);
      const players = roomPlayers();
      const blocked = !!snapshot?.domBlocked || !!record?.domBlocked;
      const ownName = String(ROOT.Player?.Nickname || ROOT.Player?.Name || "Player");
      mainView.replaceChildren();
      controlButtons.clear();

      // Your relationship status.
      const status = section("Your Relationship Status");
      const roleBits = [];
      if (record?.parent) roleBits.push("Puppet");
      if ((record?.children || []).length) roleBits.push("Puppeteer");
      const statusInfo = make("div");
      statusInfo.append(
        make("div", "pc-tether-name", playerLabel(ownName, own)),
        make("p", "pc-tether-meta",
          "Role: " + (roleBits.length ? roleBits.join(" and ") : "Not tethered") +
          " · Tether requests: " + (snapshot?.requestsAllowed === false ? "Disabled" : "Enabled"))
      );
      if (blocked) {
        statusInfo.appendChild(make("p", "pc-tether-meta",
          "Your Puppeteer has blocked your Dom Client. Dom-side controls are removed. Your Puppet-side interface stays available; Safeword has its own separate permission."));
      }
      if (record?.parent) {
        const parentId = String(record.parent.memberNumber);
        const parentMeta = relationshipMeta(parentId, "Puppeteer");
        statusInfo.appendChild(make("p", "pc-tether-meta",
          "Your Puppeteer: " + parentMeta.conn.text));
      }
      if ((record?.children || []).length) {
        const connected = (record.children || []).filter(child =>
          connectionFor(child.memberNumber).kind === "ok"
        ).length;
        statusInfo.appendChild(make("p", "pc-tether-meta",
          "Your Puppets: " + record.children.length + " (" + connected + " connected)"));
      }
      if (!record?.parent && !(record?.children || []).length) {
        statusInfo.appendChild(make("p", "pc-tether-empty", "You are not tethered to a Puppeteer."));
      }
      if (record?.seal) {
        statusInfo.appendChild(make("p", "pc-tether-meta",
          "Puppeteer access is currently restricted for this tether."));
      }
      const statusJournal = Array.isArray(snapshot?.journal) ? snapshot.journal : [];
      const statusHealth = snapshot?.journalHealth;
      if (statusJournal.length || (statusHealth && statusHealth.healthy === false)) {
        statusInfo.appendChild(make("p", "pc-tether-meta",
          statusHealth && statusHealth.healthy === false
            ? "Synchronisation error: " + statusJournal.length + " relationship event" +
              (statusJournal.length === 1 ? " is" : "s are") +
              " pending beyond the soft limit. No event was deleted; they are retried automatically."
            : statusJournal.length + " relationship event" +
              (statusJournal.length === 1 ? " is" : "s are") +
              " waiting for confirmation. They are saved and retried automatically."));
      }
      status.appendChild(statusInfo);
      mainView.appendChild(status);

      // Your Puppeteer section (always Puppet-side).
      const puppeteerSection = section("Your Puppeteer");
      if (record?.parent) {
        const parentId = String(record.parent.memberNumber);
        const parentName = nameForPlayer(parentId, record.parent);
        const meta = relationshipMeta(parentId, "Puppeteer");
        const info = make("div");
        info.append(
          make("div", "pc-tether-name", playerLabel(parentName, parentId)),
          make("p", "pc-tether-meta", meta.text),
          make("p", "pc-tether-meta",
            "This player controls your Puppet Client. Only your Puppeteer can Release this tether. Safeword is your emergency escape.")
        );
        addRow(puppeteerSection, info, statusBadge(meta.conn.text, meta.conn.kind));
      } else {
        puppeteerSection.appendChild(make("p", "pc-tether-empty", "You are not tethered to a Puppeteer."));
      }
      mainView.appendChild(puppeteerSection);

      if (blocked) {
        // Only Puppet-side status, Puppeteer information and emergency safety remain.
        mainView.appendChild(renderSafetySection(!!record?.parent));
        return;
      }

      // Incoming request is shown in the centered popup; no duplicate controls here.
      if (pending && (String(pending.target) === own && pending.phase === "requested" ||
          (pending.kind === "swap" && pending.phase === "accepting" &&
            !(pending.acceptedBy || []).map(String).includes(own)))) {
        const incoming = section("Incoming Request");
        const requesterId = String(pending.requester);
        incoming.appendChild(make("p", "pc-tether-meta",
          "A request from " + playerLabel(nameForPlayer(requesterId, null), requesterId) +
          " is open in the center popup."));
        mainView.appendChild(incoming);
      } else if (pending) {
        const otherId = String(pending.requester) === own ? String(pending.target) : String(pending.requester);
        const card = section("Pending Transaction");
        card.appendChild(make("div", "pc-tether-name",
          (pending.kind === "swap" ? "Transfer Control" : "Tether Request") + " with " +
          playerLabel(nameForPlayer(otherId, null), otherId)));
        card.appendChild(make("p", "pc-tether-meta", "Phase: " + String(pending.phase || "pending")));
        card.appendChild(make("p", "pc-tether-meta",
          "No relationship change is active until both accounts complete the two-sided commit. You can cancel this transaction at any time."));
        const actions = make("div", "pc-tether-actions");
        const cancel = make("button", "pc-button", "Cancel Transaction");
        cancel.type = "button";
        cancel.addEventListener("click", () => {
          act({ type: "cancel", transactionId: pending.id, reason: "USER_CANCELLED" },
            { title: "Transaction cancelled", message: "No new tether or swap is active.", isError: false });
        });
        actions.appendChild(cancel);
        card.appendChild(actions);
        mainView.appendChild(card);
      }

      // Your Puppets.
      const puppetsSection = section("Your Puppets");
      puppetsSection.appendChild(make("p", "pc-tether-meta",
        "Block Dom Client (also called Block Puppeteer) stops this Puppet from using Dom-side controls. It is allowed only while that Puppet has no Puppets of their own."));
      const puppets = Array.isArray(record?.children) ? record.children : [];
      const world = typeof current?.getWorld === "function" ? current.getWorld() : null;
      if (!puppets.length) {
        puppetsSection.appendChild(make("p", "pc-tether-empty",
          "You do not currently have any Puppets. Saved Puppets appear here immediately after Puppet Client is re-enabled."));
      }
      for (const puppet of puppets) {
        const puppetId = String(puppet.memberNumber);
        const name = nameForPlayer(puppetId, puppet);
        const meta = relationshipMeta(puppetId, "Puppet");
        const info = make("div");
        info.append(
          make("div", "pc-tether-name", playerLabel(name, puppetId)),
          make("p", "pc-tether-meta", meta.text)
        );
        const peerRecord = world?.accounts?.[puppetId] || null;
        const peerRestriction = snapshot?.restrictionPeers?.[puppetId] || null;
        const peerRestrictionState = peerRestriction?.state ? String(peerRestriction.state) : "";
        const restrictionAllowed = peerRestriction && peerRestriction.allowed !== undefined
          ? peerRestriction.allowed === true
          : peerRecord?.allowControlRestriction === true;
        const restrictionActive = (peerRecord?.controlRestriction &&
          peerRecord.controlRestriction.active === true) || peerRestriction?.active === true;
        const restrictionPending = peerRestriction?.pending === true ||
          peerRestrictionState === "restriction-pending" ||
          peerRestrictionState === "restriction-releasing";
        const restrictionFailed = peerRestrictionState === "restriction-failed";
        const restrictionError = peerRestriction?.error || null;
        const peerSafewordBlock = snapshot?.safewordBlockPeers?.[puppetId] || null;
        const peerSafewordState = peerSafewordBlock?.state ? String(peerSafewordBlock.state) : "";
        const safewordBlockAllowed = peerSafewordBlock && peerSafewordBlock.allowed !== undefined
          ? peerSafewordBlock.allowed === true
          : peerRecord?.allowSafewordBlock === true;
        const safewordBlockActive = (peerRecord?.safewordBlock &&
          peerRecord.safewordBlock.active === true) || peerSafewordBlock?.active === true;
        const safewordBlockPending = peerSafewordBlock?.pending === true ||
          peerSafewordState === "block-pending" ||
          peerSafewordState === "block-releasing";
        const safewordBlockFailed = peerSafewordState === "block-failed";
        const safewordBlockError = peerSafewordBlock?.error || null;
        const blockedBy = peerRecord?.domBlocked?.by ? String(peerRecord.domBlocked.by) : null;
        const ownPuppets = Array.isArray(peerRecord?.children) ? peerRecord.children.length : 0;
        const blockCheck = typeof current?.canBlockDom === "function"
          ? current.canBlockDom(puppetId)
          : { ok: false, message: "Block eligibility is unavailable." };
        if (blockedBy === own) {
          info.appendChild(make("p", "pc-tether-meta", "Dom Client blocked by you (Block Puppeteer active). The Puppet keeps their Puppet-side controls; Safeword is controlled separately."));
        } else if (blockedBy) {
          info.appendChild(make("p", "pc-tether-meta", "Dom Client blocked by another relation."));
        } else if (ownPuppets > 0) {
          info.appendChild(make("p", "pc-tether-meta",
            "Dom Client cannot be blocked: this Puppet controls " + ownPuppets + " of their own. Their Dom Client stays enabled."));
        }
        if (restrictionPending) {
          info.appendChild(make("p", "pc-tether-meta",
            peerRestrictionState === "restriction-releasing"
              ? "Waiting for the Puppet to confirm release…"
              : "Waiting for the Puppet to confirm…"));
        } else if (restrictionActive) {
          info.appendChild(make("p", "pc-tether-meta",
            "Controls restricted by you. Safeword is controlled by its own separate permission."));
        } else if (restrictionFailed && restrictionError) {
          info.appendChild(make("p", "pc-tether-meta pc-tether-restriction-error",
            "Restriction failed: " + restrictionError));
        } else if (restrictionAllowed) {
          info.appendChild(make("p", "pc-tether-meta", "This Puppet allows control restrictions."));
        } else {
          info.appendChild(make("p", "pc-tether-meta", "This Puppet has not allowed control restrictions."));
        }
        if (restrictionError && restrictionActive && !restrictionPending) {
          info.appendChild(make("p", "pc-tether-meta pc-tether-restriction-error",
            "Restriction failed: " + restrictionError));
        }
        if (safewordBlockPending) {
          info.appendChild(make("p", "pc-tether-meta",
            peerSafewordState === "block-releasing"
              ? "Waiting for the Puppet to confirm the Safeword block release…"
              : "Waiting for the Puppet to confirm the Safeword block…"));
        } else if (safewordBlockActive) {
          info.appendChild(make("p", "pc-tether-meta",
            "Safeword blocked by you. The Puppet's permission toggle is locked ON until you release the block."));
        } else if (safewordBlockFailed && safewordBlockError) {
          info.appendChild(make("p", "pc-tether-meta pc-tether-restriction-error",
            "Safeword block failed: " + safewordBlockError));
        } else if (safewordBlockAllowed) {
          info.appendChild(make("p", "pc-tether-meta", "This Puppet allows you to block their Safeword button."));
        } else {
          info.appendChild(make("p", "pc-tether-meta", "This Puppet has not allowed you to block their Safeword button."));
        }
        if (safewordBlockError && safewordBlockActive && !safewordBlockPending) {
          info.appendChild(make("p", "pc-tether-meta pc-tether-restriction-error",
            "Safeword block release failed: " + safewordBlockError));
        }
        const actions = make("div", "pc-tether-actions");
        const connected = meta.conn.text === "Connected";
        const view = make("button", "pc-button pc-button--primary", "Open Control");
        view.type = "button";
        const selectable = (ROOT.PuppetClientPuppeteer?.getParticipants?.() || [])
          .some(item => String(item.id) === puppetId && item.bonded);
        view.disabled = !connected || !selectable;
        view.title = view.disabled
          ? "Connect and verify this Puppet before opening Control."
          : "Select " + playerLabel(name, puppetId) + " as the active Puppet and open the Control tab.";
        view.addEventListener("click", () => {
          const puppeteer = ROOT.PuppetClientPuppeteer;
          if (!puppeteer || typeof puppeteer.selectParticipantAndOpen !== "function") {
            setFeedback("Control unavailable", "The Control workspace is not ready. Reload Puppet Client and try again.", true);
            return;
          }
          const opened = puppeteer.selectParticipantAndOpen(puppetId, "control");
          if (!opened) {
            api.setStatus && api.setStatus("Could not open Control for " + playerLabel(name, puppetId) + ".");
            setFeedback("Player not eligible", playerLabel(name, puppetId) +
              " is no longer connected, verified or eligible for control. Refresh and try again.", true);
            return;
          }
          api.setStatus && api.setStatus("Selected " + playerLabel(name, puppetId) + " and opened the Control tab.");
          setFeedback("Control opened", playerLabel(name, puppetId) + " is selected. Use the Control tab to manage them.", false);
        });
        controlButtons.set(puppetId, view);
        actions.appendChild(view);

        const restrict = make("button", "pc-button pc-restrict-toggle", "Restrict Puppet Controls");
        restrict.type = "button";
        restrict.id = "pc-tether-restrict-" + puppetId;
        restrict.setAttribute("aria-pressed", restrictionActive ? "true" : "false");
        restrict.disabled = !connected || !!pending || restrictionPending ||
          (!restrictionAllowed && !restrictionActive);
        restrict.title = !connected
          ? "Connect and verify this Puppet first."
          : !!pending
            ? "Finish the pending relationship transaction first."
            : restrictionPending
              ? "Waiting for the Puppet to confirm."
              : restrictionActive
                ? "Release the active control restrictions. The Puppet's permission toggle unlocks after release."
                : !restrictionAllowed
                  ? "This Puppet has not allowed control restrictions."
                  : "Ask this Puppet's client to restrict their ordinary controls. Safeword is controlled separately.";
        restrict.addEventListener("click", () => {
          if (restrict.disabled) return;
          const next = !restrictionActive;
          act({
            type: "restrictPuppetControls",
            puppetMemberNumber: Number(puppetId),
            enabled: next
          }, {
            title: next ? "Restriction requested" : "Release requested",
            message: "Waiting for " + playerLabel(name, puppetId) +
              " to apply and confirm. The toggle changes only after confirmation.",
            isError: false
          });
        });
        actions.appendChild(restrict);

        const blockSafeword = make("button", "pc-button pc-safeword-toggle", "Block Safeword");
        blockSafeword.type = "button";
        blockSafeword.id = "pc-tether-block-safeword-" + puppetId;
        blockSafeword.setAttribute("aria-pressed", safewordBlockActive ? "true" : "false");
        blockSafeword.disabled = !connected || !!pending || safewordBlockPending ||
          (!safewordBlockAllowed && !safewordBlockActive);
        blockSafeword.title = !connected
          ? "Connect and verify this Puppet first."
          : !!pending
            ? "Finish the pending relationship transaction first."
            : safewordBlockPending
              ? "Waiting for the Puppet to confirm."
              : safewordBlockActive
                ? "Release the Safeword block. The Puppet's permission toggle unlocks after release."
                : !safewordBlockAllowed
                  ? "This Puppet has not allowed you to block their Safeword button."
                  : "Block this Puppet's Safeword button. The underlying emergency release path stays intact, and the Puppet's permission toggle locks ON until release.";
        blockSafeword.addEventListener("click", () => {
          if (blockSafeword.disabled) return;
          const next = !safewordBlockActive;
          act({
            type: "blockPuppetSafeword",
            puppetMemberNumber: Number(puppetId),
            enabled: next
          }, {
            title: next ? "Safeword block requested" : "Safeword block release requested",
            message: "Waiting for " + playerLabel(name, puppetId) +
              " to apply and confirm. The toggle changes only after confirmation.",
            isError: false
          });
        });
        actions.appendChild(blockSafeword);

        const transfer = make("button", "pc-button", "Transfer Control");
        transfer.type = "button";
        const transferDisabled = !connected || !!pending;
        bindPanelConfirmButton(transfer, "transfer", puppetId,
          "Transfer Control", "Confirm Transfer", transferDisabled, startedAt => {
            const result = act({ type: "transfer", puppetMemberNumber: Number(puppetId), initiatedAt: startedAt });
            if (result) {
              setFeedback("Transfer Control requested",
                "Your current tether stays active until the receiving Puppet chooses Accept or Decline. Accept transfers control immediately after the two-account commit.", false);
            }
          });
        actions.appendChild(transfer);

        const release = make("button", "pc-button pc-button--danger", "Release");
        release.type = "button";
        release.title = "Release " + playerLabel(name, puppetId) + " (3 second confirm)";
        const releaseDisabled = !connected || !!pending;
        bindPanelConfirmButton(release, "release", puppetId,
          "Release", "Confirm Release", releaseDisabled, startedAt => {
            act({ type: "release", puppetMemberNumber: Number(puppetId), initiatedAt: startedAt },
              { title: "Tether released", message: "Released " + playerLabel(name, puppetId) + ". The Puppet does not need to accept. Unrelated relationships and settings are kept.", isError: false });
          });

        const block = make("button", "pc-button" + (blockedBy === own ? "" : " pc-button--danger"), blockedBy === own ? "Unblock Dom Client" : "Block Dom Client");
        block.type = "button";
        if (blockedBy === own) {
          block.addEventListener("click", () => {
            act({ type: "dom-unblock", puppetMemberNumber: Number(puppetId) },
              { title: "Dom Client unblocked", message: "Dom Client access is restored for " + playerLabel(name, puppetId) + ". Saved settings and relationships are kept.", isError: false });
          });
        } else {
          block.disabled = !!blockedBy || !blockCheck.ok || !connected;
          block.title = blockedBy ? "Already blocked by another relation." :
            (!blockCheck.ok ? blockCheck.message : "Block this Puppet's Dom Client (Block Puppeteer). Allowed only while they have no Puppets of their own.");
          block.addEventListener("click", () => {
            act({ type: "dom-block", puppetMemberNumber: Number(puppetId) },
              { title: "Dom Client blocked", message: "Dom-side controls are removed for " + playerLabel(name, puppetId) + " immediately. Their Puppet-side controls stay available; Safeword has its own separate permission.", isError: false });
          });
        }
        actions.append(block, release);

        addRow(puppetsSection, info, statusBadge(meta.conn.text, meta.conn.kind), actions);
      }
      mainView.appendChild(puppetsSection);

      // Manage Tethers.
      const manageSection = section("Manage Tethers");
      manageSection.appendChild(make("p", "pc-tether-meta",
        "Choose a player in your current room. Request Tether asks to become their sole Puppeteer. Both players must stay in the same room to send and answer."));
      if (!players.length) {
        manageSection.appendChild(make("p", "pc-tether-empty",
          "No other players are in this room right now."));
      } else {
        const select = make("select", "pc-select pc-tether-select");
        select.setAttribute("aria-label", "Select a player in this room");
        const placeholder = make("option", "", "Select a player…");
        placeholder.value = "";
        select.appendChild(placeholder);
        for (const player of players) {
          const option = make("option", "", playerLabel(player.name, player.memberNumber));
          option.value = String(player.memberNumber);
          select.appendChild(option);
        }
        if (selectedTarget && !players.some(player => String(player.memberNumber) === selectedTarget)) {
          selectedTarget = "";
        }
        select.value = selectedTarget;
        select.addEventListener("change", () => {
          selectedTarget = String(select.value || "");
          render();
        });
        manageSection.appendChild(select);
        const actions = make("div", "pc-tether-actions");
        const request = make("button", "pc-button pc-button--primary", "Request Tether");
        request.type = "button";
        request.disabled = !selectedTarget || !!pending;
        request.addEventListener("click", () => {
          const player = players.find(item => String(item.memberNumber) === selectedTarget);
          if (!player) return;
          const result = act({
            type: "request",
            targetMemberNumber: player.memberNumber,
            targetName: player.name
          });
          if (result) {
            setFeedback("Tether request sent",
              "Request sent to " + playerLabel(player.name, player.memberNumber) +
              ". No tether exists until they click Yes and then Confirm on the separate three-second-gated screen.", false);
          }
        });
        actions.appendChild(request);
        manageSection.appendChild(actions);
        if (selectedTarget) {
          const selectedPlayer = players.find(player => String(player.memberNumber) === selectedTarget);
          const selectedName = selectedPlayer?.name || ("Player " + selectedTarget);
          const management = make("div", "pc-tether-sub");
          management.appendChild(make("h3", "", "Selected Player Management"));
          management.appendChild(make("div", "pc-tether-name", playerLabel(selectedName, selectedTarget)));
          management.appendChild(make("p", "pc-tether-meta",
            "Block Requests stops new tether requests from " + selectedName +
            ". It does not release a tether, block a Dom Client or change current control."));
          const blockedMembers = (record?.blockedMembers || []).map(String);
          const isBlocked = blockedMembers.includes(selectedTarget);
          const toggle = make("button", "pc-button" + (isBlocked ? "" : " pc-button--danger"), isBlocked ? "Unblock Requests" : "Block Requests");
          toggle.type = "button";
          toggle.addEventListener("click", () => {
            act({ type: isBlocked ? "unblock" : "block", memberNumber: Number(selectedTarget) },
              { title: isBlocked ? "Requests unblocked" : "Requests blocked",
                message: isBlocked ? "This player can request a tether again." : "Requests from this player are blocked on your account. No tether or Dom Client change was made.",
                isError: false });
          });
          management.appendChild(toggle);
          manageSection.appendChild(management);
        }
      }
      mainView.appendChild(manageSection);

      // Preferences: hidden entirely while the player has an active Puppeteer.
      if (!record?.parent) {
        const preferences = section("Preferences");
        preferences.appendChild(make("p", "pc-tether-meta",
          "Allow other players to send you tether requests. Your saved preference is kept when you become tethered and restored when you are free again."));
        const actions = make("div", "pc-tether-actions");
        const allow = make("button", "pc-button",
          snapshot?.requestsAllowed === false ? "Enable Tether Requests" : "Disable Tether Requests");
        allow.type = "button";
        allow.addEventListener("click", () => {
          const next = snapshot?.requestsAllowed === false;
          act({ type: "allowRequests", enabled: next }, {
            title: "Allow Tether Requests",
            message: next ? "Tether requests are now enabled." : "Tether requests are now disabled. Pending incoming requests were cancelled.",
            isError: false
          });
        });
        actions.appendChild(allow);
        preferences.appendChild(actions);
        mainView.appendChild(preferences);
      }

      // Safety: always separate and always available while tethered.
      mainView.appendChild(renderSafetySection(!!record?.parent));
      refreshControlButtons();
    }

    function render() {
      if (stopped) return;
      stopCountdown();
      snapshot = readSnapshot();
      const own = ownIdNow();
      const record = snapshot?.record || null;
      const pending = currentPending(snapshot, own);

      if (feedback) {
        notice.hidden = false;
        notice.className = "pc-notice pc-tether-notice" + (feedback.isError ? " pc-notice--error" : " pc-notice--success");
        notice.textContent = feedback.title + ": " + feedback.message;
      } else if (snapshot?.notice && snapshot.notice.message) {
        notice.hidden = false;
        notice.className = "pc-notice pc-tether-notice" + (snapshot.notice.isError ? " pc-notice--error" : " pc-notice--success");
        notice.textContent = snapshot.notice.title + ": " + snapshot.notice.message;
      } else {
        notice.hidden = true;
        notice.textContent = "";
      }

      prunePanelActionGates(record, pending);
      mainView.hidden = false;
      renderMain();
      startCountdown();
    }

    bindSession();
    roomSignature = currentRoomSignature();
    roomTimer = setInterval(() => {
      if (stopped) return;
      bindSession();
      const next = currentRoomSignature();
      if (next !== roomSignature) {
        roomSignature = next;
        render();
        popupController?.render();
      }
    }, 2000);

    render();
    const apiState = {
      featureId: "tethering",
      hasActionHandler: () => typeof currentSession()?.handleAction === "function",
      getSnapshot: () => readSnapshot(),
      refresh() {
        bindSession();
        render();
        popupController?.render();
      },
      stop() {
        if (stopped) return;
        stopped = true;
        stopCountdown();
        clearPanelActionGates();
        try { selectionUnsubscribe?.(); } catch {}
        selectionUnsubscribe = null;
        controlButtons.clear();
        if (roomTimer !== null) {
          clearInterval(roomTimer);
          roomTimer = null;
        }
        try { changeOff?.(); } catch {}
        changeOff = null;
        boundSession = null;
        style.remove();
        root.remove();
      }
    };
    mountedControllers.add(apiState);
    return () => {
      mountedControllers.delete(apiState);
      apiState.stop();
      if (mountedControllers.size === 0 && popupController) {
        popupController.stop();
        popupController = null;
      }
    };
  }

  const registered = puppeteer.registerFeature({
    id: "tethering",
    title: "Tethering",
    mount
  });

  ROOT.PuppetClientTethering = Object.freeze({
    featureId: "tethering",
    refresh() {
      bindCurrentPopup();
      for (const controller of [...mountedControllers]) controller.refresh();
    },
    stop() {
      try { registered(); } catch {}
      if (popupController) {
        popupController.stop();
        popupController = null;
      }
      if (ROOT.PuppetClientTethering) {
        try { delete ROOT.PuppetClientTethering; } catch {}
      }
    }
  });

  function bindCurrentPopup() {
    if (popupController) popupController.start();
  }

  console.info("[Puppet Client Tethering] Tethering tab and request popup registered in the Puppet Client panel.");
})();
