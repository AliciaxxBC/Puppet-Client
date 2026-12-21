/* Puppet Client orgasm permission popup: independent Puppeteer-side dialog
 * for the "Puppet Asks Puppeteer" workflow. It runs without the Orgasm
 * Controller workspace being open and never blocks the tether request popup.
 */
(() => {
  "use strict";

  const ROOT = window;
  const puppeteer = ROOT.PuppetClientPuppeteer || null;
  const LAYERS = ROOT.PuppetClientLayers || {};
  const POPUP_Z = Number(LAYERS.POPUP) || 2147483400;
  const STYLE_ID = "pc-orgasm-popup-style";
  const MAX_RESOLVED_IDS = 32;

  if (!puppeteer || typeof puppeteer.onParticipantStatus !== "function" ||
      typeof puppeteer.sendCommand !== "function") {
    console.error("[Puppet Client Orgasm Popup] Puppeteer core is unavailable.");
    return;
  }

  function make(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = String(value);
    return node;
  }

  function finiteNumber(value) {
    if (value === null || value === undefined || value === "") return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function formatRemaining(ms) {
    const totalSeconds = Math.max(0, Math.ceil((Number.isFinite(ms) ? ms : 0) / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return String(minutes).padStart(2, "0") + ":" + String(seconds).padStart(2, "0");
  }

  function participantId(peer) {
    if (!peer || peer.id === undefined || peer.id === null) return null;
    const id = String(peer.id).trim();
    return /^[1-9][0-9]*$/.test(id) ? id : null;
  }

  function pendingRequestFor(peer) {
    if (!peer || peer.bonded !== true) return null;
    const meta = peer.metadata && peer.metadata.orgasmController;
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
    const pending = meta.pending;
    if (!pending || typeof pending !== "object" || Array.isArray(pending)) return null;
    if (pending.status !== "awaiting-puppeteer") return null;
    const requestId = typeof pending.requestId === "string" ? pending.requestId : "";
    if (!/^[A-Za-z0-9._:-]{1,160}$/.test(requestId)) return null;
    const expiresAt = finiteNumber(pending.expiresAt);
    const id = participantId(peer);
    if (!id) return null;
    return {
      participantId: id,
      label: String(peer.label || ("Player " + id)),
      requestId,
      expiresAt: expiresAt === null ? null : Math.round(expiresAt),
      source: typeof pending.source === "string" ? pending.source : "manual"
    };
  }

  let stopped = false;
  let popupOpen = false;
  let previousFocus = null;
  let pageInert = false;
  let styleNode = null;
  let root = null;
  let nameNode = null;
  let copyNode = null;
  let countdownNode = null;
  let errorNode = null;
  let acceptButton = null;
  let denyButton = null;
  let countdownTimer = null;
  let lastKey = "";
  let current = null;
  let busy = false;
  let decisionRequestId = null;
  let decisionRecord = null;
  let errorText = "";
  let offStatus = null;
  let offResponse = null;
  let offSelection = null;
  const participants = new Map();
  const resolvedIds = [];
  let refreshQueued = false;

  function pruneResolved() {
    while (resolvedIds.length > MAX_RESOLVED_IDS) resolvedIds.shift();
  }

  function rememberResolved(requestId) {
    if (!requestId) return;
    if (!resolvedIds.includes(requestId)) resolvedIds.push(requestId);
    pruneResolved();
  }

  function isResolved(requestId) {
    return resolvedIds.includes(requestId);
  }

  function getDialogById(id) {
    try { return typeof document.getElementById === "function" ? document.getElementById(id) : null; } catch { return null; }
  }
  function isDialogOpen(el) { return !!(el && el.hidden !== true && el.isConnected !== false); }
  function otherOpenDialog() {
    const other = getDialogById("pc-tether-popup");
    return isDialogOpen(other) ? other : null;
  }
  function syncPageInert() {
    const anyOpen = isDialogOpen(root) || !!otherOpenDialog();
    if (!anyOpen && !pageInert) return;
    pageInert = anyOpen;
    for (const id of ["pc-puppeteer", "pc-bubble"]) {
      const el = getDialogById(id);
      if (!el) continue;
      try { el.inert = anyOpen; } catch {}
      try {
        if (anyOpen) {
          el.setAttribute("inert", "");
          el.setAttribute("aria-hidden", "true");
        } else if (typeof el.removeAttribute === "function") {
          el.removeAttribute("inert");
          el.removeAttribute("aria-hidden");
        }
      } catch {}
    }
  }
  function activeElementNow() {
    try { return typeof document !== "undefined" && document.activeElement ? document.activeElement : null; } catch { return null; }
  }
  function dialogFocusables() {
    if (!root || typeof root.querySelectorAll !== "function") return [];
    try {
      return Array.from(root.querySelectorAll("button:not([disabled]),[href],input:not([disabled]):not([type='hidden']),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])"))
        .filter(node => node.hidden !== true && node.getAttribute("aria-hidden") !== "true");
    } catch { return []; }
  }
  function onDialogKeydown(event) {
    if (!event || event.key !== "Tab") return;
    const nodes = dialogFocusables();
    if (!nodes.length) { try { event.preventDefault(); } catch {} return; }
    const index = nodes.indexOf(activeElementNow());
    if (event.shiftKey) {
      if (index <= 0) {
        try { event.preventDefault(); } catch {}
        try { nodes[nodes.length - 1].focus(); } catch {}
      }
    } else if (index === -1 || index === nodes.length - 1) {
      try { event.preventDefault(); } catch {}
      try { nodes[0].focus(); } catch {}
    }
  }
  function focusInsideRoot() {
    if (!root) return false;
    try {
      const active = activeElementNow();
      if (!active) return false;
      if (active === root) return true;
      if (typeof root.contains === "function") return root.contains(active);
    } catch {}
    return false;
  }
  function restoreFocusAfterClose(target) {
    const other = otherOpenDialog();
    if (other && typeof other.focus === "function") {
      try { other.focus({ preventScroll: true }); return; } catch {}
    }
    if (target && target.isConnected !== false && typeof target.focus === "function") {
      try { target.focus({ preventScroll: true }); } catch {}
    }
  }

  function ensureStyleAndDom() {
    if (root) return root;
    styleNode = make("style");
    styleNode.id = STYLE_ID;
    styleNode.textContent = `
      .pc-orgasm-popup{position:fixed;z-index:${POPUP_Z};left:50%;top:50%;transform:translate(-50%,-50%);width:min(380px,calc(100vw - 32px));max-height:88vh;overflow:auto;box-sizing:border-box;background:radial-gradient(115% 120% at 0% 0%,rgba(var(--pc-accent-rgb),.13),transparent 56%),linear-gradient(180deg,var(--pc-surface-elevated),var(--pc-surface-1) 78%);color:var(--pc-text);border:1px solid var(--pc-border-accent);border-radius:var(--pc-radius-lg);padding:22px;box-shadow:0 0 0 100vmax var(--pc-scrim),var(--pc-shadow-dialog),0 0 0 1px rgba(var(--pc-soft-rgb),.05),inset 0 1px 0 var(--pc-highlight-strong);font:13px/1.5 var(--pc-font);animation:pc-orgasm-pop-in 140ms cubic-bezier(.2,.6,.2,1)}
      .pc-orgasm-popup[hidden]{display:none}
      .pc-orgasm-popup:focus{outline:none}
      .pc-orgasm-popup.stacked{top:calc(50% + 170px);max-height:calc(50vh - 150px);width:min(352px,calc(100vw - 32px));box-shadow:var(--pc-shadow-dialog),0 0 0 1px rgba(var(--pc-soft-rgb),.05),inset 0 1px 0 var(--pc-highlight-strong)}
      .pc-orgasm-popup *{box-sizing:border-box}
      .pc-orgasm-popup .pc-kicker{margin-bottom:7px;color:var(--pc-accent-muted);letter-spacing:.095em}
      .pc-orgasm-popup h2{font-size:18px;font-weight:700;letter-spacing:-.018em;color:var(--pc-text);margin:0 0 8px;line-height:1.28}
      .pc-orgasm-popup p{font-size:12.5px;color:var(--pc-text-2);margin:8px 0 0;line-height:1.55}
      .pc-orgasm-popup .oc-popup-name{display:block;font-size:15px;font-weight:700;letter-spacing:-.008em;color:var(--pc-accent-soft);overflow-wrap:anywhere;margin:2px 0;line-height:1.35}
      .pc-orgasm-popup .oc-popup-countdown{font-size:12px;font-weight:600;color:var(--pc-warning);background:linear-gradient(180deg,rgba(var(--pc-warning-rgb),.10),var(--pc-warning-bg));border:1px solid var(--pc-warning-border);border-left:3px solid var(--pc-warning);border-radius:var(--pc-radius-sm);padding:9px 11px;margin:14px 0 0;line-height:1.45;font-variant-numeric:tabular-nums;box-shadow:inset 0 1px 0 var(--pc-highlight)}
      .pc-orgasm-popup .oc-popup-actions{display:flex;flex-wrap:wrap;gap:9px;margin:18px 0 0}
      #pc-orgasm-popup .oc-popup-actions .pc-button{flex:1 1 120px;min-height:38px;font-size:12.5px;letter-spacing:.005em}
      #pc-orgasm-popup .oc-popup-actions .pc-button--primary{font-weight:700}
      .pc-orgasm-popup .oc-popup-error{color:var(--pc-danger-soft);font-size:12px;line-height:1.5;margin:12px 0 0;padding-left:10px;border-left:2px solid var(--pc-danger-border);min-height:0}
      .pc-orgasm-popup .oc-popup-error:empty{display:none}
      @keyframes pc-orgasm-pop-in{from{opacity:0;transform:translate(-50%,-48%) scale(.98)}to{opacity:1;transform:translate(-50%,-50%) scale(1)}}
      @media(max-width:420px){.pc-orgasm-popup{padding:17px}.pc-orgasm-popup.stacked{top:calc(50% + 150px)}}
      @media(prefers-reduced-motion:reduce){.pc-orgasm-popup{animation:none}}
    `;
    (document.head || document.body).appendChild(styleNode);
    root = make("div", "pc-orgasm-popup");
    root.id = "pc-orgasm-popup";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "Orgasm permission request from your Puppet");
    root.setAttribute("aria-labelledby", "pc-orgasm-popup-title");
    root.setAttribute("aria-describedby", "pc-orgasm-popup-desc");
    root.tabIndex = -1;
    root.hidden = true;
    root.addEventListener("keydown", onDialogKeydown);

    root.appendChild(make("div", "pc-kicker", "Permission request"));
    const heading = make("h2", "", "Your Puppet Asks Permission");
    heading.id = "pc-orgasm-popup-title";
    root.appendChild(heading);
    nameNode = make("div", "oc-popup-name", "");
    root.appendChild(nameNode);
    copyNode = make("p", "", "Your Puppet wants to have an orgasm. Accept or Deny. Nothing happens unless you accept.");
    copyNode.id = "pc-orgasm-popup-desc";
    root.appendChild(copyNode);
    countdownNode = make("div", "oc-popup-countdown", "");
    root.appendChild(countdownNode);
    const actions = make("div", "oc-popup-actions");
    denyButton = make("button", "pc-button", "Deny");
    denyButton.type = "button";
    denyButton.addEventListener("click", () => sendDecision("deny"));
    acceptButton = make("button", "pc-button pc-button--primary", "Accept");
    acceptButton.type = "button";
    acceptButton.addEventListener("click", () => sendDecision("accept"));
    actions.append(denyButton, acceptButton);
    root.appendChild(actions);
    errorNode = make("div", "oc-popup-error", "");
    errorNode.setAttribute("role", "alert");
    root.appendChild(errorNode);
    document.body.appendChild(root);
    return root;
  }

  function updateStacking() {
    if (!root) return;
    let tetherVisible = false;
    try {
      const tether = document.getElementById("pc-tether-popup");
      tetherVisible = !!(tether && tether.hidden !== true);
    } catch {}
    root.className = "pc-orgasm-popup" + (tetherVisible ? " stacked" : "");
  }

  function setHidden(hidden) {
    if (!root) return;
    const next = hidden === true;
    if (next) {
      const wasOpen = popupOpen;
      popupOpen = false;
      root.hidden = true;
      syncPageInert();
      if (wasOpen) { restoreFocusAfterClose(previousFocus); previousFocus = null; }
      return;
    }
    if (!popupOpen) {
      popupOpen = true;
      previousFocus = activeElementNow();
    }
    root.hidden = false;
    syncPageInert();
    if (!focusInsideRoot() && typeof root.focus === "function") {
      try { root.focus({ preventScroll: true }); } catch {}
    }
  }

  function pickCandidate() {
    const now = Date.now();
    const candidates = [];
    for (const peer of participants.values()) {
      const request = pendingRequestFor(peer);
      if (!request) continue;
      if (isResolved(request.requestId)) continue;
      if (request.expiresAt !== null && request.expiresAt <= now) continue;
      candidates.push(request);
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => {
      const aExpires = a.expiresAt === null ? Number.MAX_SAFE_INTEGER : a.expiresAt;
      const bExpires = b.expiresAt === null ? Number.MAX_SAFE_INTEGER : b.expiresAt;
      return aExpires - bExpires || a.requestId.localeCompare(b.requestId);
    });
    return candidates[0];
  }

  function stopTicker() {
    if (countdownTimer !== null && typeof clearInterval === "function") {
      clearInterval(countdownTimer);
    }
    countdownTimer = null;
  }

  function render() {
    if (stopped) return;
    const candidate = pickCandidate();
    if (!candidate) {
      stopTicker();
      if (current) {
        current = null;
        busy = false;
        decisionRequestId = null;
        decisionRecord = null;
        errorText = "";
      }
      lastKey = "";
      setHidden(true);
      if (root && root.children.length) root.replaceChildren();
      return;
    }
    ensureStyleAndDom();
    startTicker();
    const key = [candidate.participantId, candidate.requestId, candidate.expiresAt, candidate.label].join("|");
    if (lastKey !== key || !current) {
      lastKey = key;
      // A new request starts with a clean decision state. The same request
      // keeps its busy/error state while a decision is in flight.
      if (!current || current.requestId !== candidate.requestId ||
          current.participantId !== candidate.participantId) {
        busy = false;
        decisionRequestId = null;
        decisionRecord = null;
        errorText = "";
      }
      current = candidate;
      nameNode.textContent = candidate.label + " · ID " + candidate.participantId;
      copyNode.textContent = "Your Puppet wants to have an orgasm. Accept or Deny. Nothing happens unless you accept.";
      refreshDecisionState();
    } else {
      current = candidate;
    }
    updateStacking();
    setHidden(false);
    if (errorNode) {
      errorNode.textContent = errorText || "";
      errorNode.hidden = !errorText;
    }
    const now = Date.now();
    const expired = candidate.expiresAt !== null && candidate.expiresAt <= now;
    if (expired) {
      rememberResolved(candidate.requestId);
      current = null;
      busy = false;
      lastKey = "";
      stopTicker();
      setHidden(true);
      if (root && root.children.length) root.replaceChildren();
      return;
    }
    if (countdownNode) {
      if (candidate.expiresAt !== null) {
        const remaining = candidate.expiresAt - now;
        countdownNode.textContent = busy
          ? "Sending your decision… Expires in " + formatRemaining(remaining)
          : "Expires in " + formatRemaining(remaining);
      } else {
        countdownNode.textContent = busy ? "Sending your decision…" : "Waiting for your decision.";
      }
    }
    refreshDecisionState();
  }

  function refreshDecisionState() {
    if (!acceptButton || !denyButton) return;
    const disabled = busy === true;
    acceptButton.disabled = disabled;
    denyButton.disabled = disabled;
    acceptButton.textContent = busy && decisionRecord && decisionRecord.decision === "accept" ? "Accepting…" : "Accept";
    denyButton.textContent = busy && decisionRecord && decisionRecord.decision === "deny" ? "Denying…" : "Deny";
  }

  function sendDecision(decision) {
    if (stopped || !current || busy) return;
    if (decision !== "accept" && decision !== "deny") return;
    if (current.expiresAt !== null && current.expiresAt <= Date.now()) {
      rememberResolved(current.requestId);
      render();
      return;
    }
    const target = current;
    busy = true;
    errorText = "";
    decisionRequestId = null;
    decisionRecord = {
      requestId: target.requestId,
      decision,
      participantId: target.participantId
    };
    refreshDecisionState();
    render();
    try {
      const requestId = puppeteer.sendCommand(
        "orgasmController.decide",
        { requestId: target.requestId, decision },
        target.participantId
      );
      decisionRequestId = String(requestId);
    } catch (error) {
      busy = false;
      decisionRequestId = null;
      errorText = "Could not send your decision: " +
        (error && error.message ? error.message : String(error));
      render();
    }
  }

  function handleResponse(message) {
    if (stopped || !message || !decisionRecord) return;
    if (String(message.command || "") !== "orgasmController.decide") return;
    if (String(message.from || "") !== String(decisionRecord.participantId)) return;
    if (decisionRequestId !== null && String(message.requestId || "") !== decisionRequestId) return;
    const status = message.status;
    if (status === "queued" || status === "pending") {
      errorText = "Decision saved — waiting for the Puppet to confirm.";
      render();
      return;
    }
    if (status === "timeout") {
      busy = false;
      decisionRequestId = null;
      errorText = "No confirmation from the Puppet. The request may have expired.";
      render();
      return;
    }
    const resolvedRequestId = decisionRecord.requestId;
    const resultStatus = message.result && typeof message.result === "object"
      ? String(message.result.status || "") : "";
    if (status === "ok" ||
        ["expired", "denied", "cancelled", "stale"].includes(resultStatus)) {
      rememberResolved(resolvedRequestId);
      busy = false;
      decisionRequestId = null;
      decisionRecord = null;
      errorText = "";
      if (current && current.requestId === resolvedRequestId) {
        current = null;
        lastKey = "";
      }
      render();
      return;
    }
    const code = message.error && message.error.code;
    const stale = ["STALE_REQUEST", "EXPIRED", "REQUEST_EXPIRED", "NOT_PENDING", "PERMISSION_DENIED"].includes(code);
    if (stale) {
      rememberResolved(resolvedRequestId);
      busy = false;
      decisionRequestId = null;
      decisionRecord = null;
      if (current && current.requestId === resolvedRequestId) {
        current = null;
        lastKey = "";
      }
      render();
      return;
    }
    busy = false;
    decisionRequestId = null;
    errorText = message.error && message.error.message
      ? String(message.error.message)
      : "The Puppet rejected the decision (" + String(status || "unknown error") + ").";
    render();
  }

  function updateParticipant(peer) {
    if (!peer || typeof peer !== "object") return;
    const id = participantId(peer);
    if (!id) return;
    if (peer.bonded !== true) {
      participants.delete(id);
    } else {
      const previous = participants.get(id) || { id, bonded: true, metadata: {} };
      participants.set(id, {
        ...previous,
        ...peer,
        id,
        bonded: true,
        metadata: peer.metadata && typeof peer.metadata === "object"
          ? { ...(previous.metadata || {}), ...peer.metadata }
          : (previous.metadata || {})
      });
    }
    if (current && current.participantId === id) {
      const stillPending = pickCandidate();
      if (!stillPending || stillPending.requestId !== current.requestId) {
        // The request finished, was revoked or expired. Clear in-flight state
        // so a late response for the old request cannot touch a new popup.
        if (busy) {
          busy = false;
          decisionRequestId = null;
          decisionRecord = null;
          errorText = "";
          lastKey = "";
          current = null;
        }
      }
    }
    render();
  }

  function scanAll() {
    if (stopped) return;
    let list = [];
    try {
      list = typeof puppeteer.getParticipants === "function" ? puppeteer.getParticipants() : [];
    } catch { list = []; }
    if (Array.isArray(list)) {
      for (const peer of list) {
        const id = participantId(peer);
        if (!id) continue;
        if (peer.bonded !== true) {
          participants.delete(id);
        } else {
          participants.set(id, {
            ...peer,
            id,
            bonded: true,
            metadata: peer.metadata && typeof peer.metadata === "object" ? { ...peer.metadata } : {}
          });
        }
      }
    }
    render();
  }

  function scheduleRefresh() {
    if (refreshQueued || stopped) return;
    refreshQueued = true;
    const run = () => {
      refreshQueued = false;
      if (!stopped) scanAll();
    };
    if (typeof queueMicrotask === "function") queueMicrotask(run);
    else Promise.resolve().then(run);
  }

  function startTicker() {
    if (stopped || countdownTimer !== null) return;
    const interval = typeof setInterval === "function" ? setInterval : null;
    if (!interval) return;
    countdownTimer = interval(() => {
      if (stopped) return;
      if (!current) return;
      if (current.expiresAt !== null && current.expiresAt <= Date.now()) {
        rememberResolved(current.requestId);
        current = null;
        busy = false;
        decisionRequestId = null;
        decisionRecord = null;
        errorText = "";
        lastKey = "";
        stopTicker();
        render();
        return;
      }
      updateStacking();
      render();
    }, 1000);
    if (countdownTimer && typeof countdownTimer.unref === "function") countdownTimer.unref();
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    try { offStatus && offStatus(); } catch {}
    try { offResponse && offResponse(); } catch {}
    try { offSelection && offSelection(); } catch {}
    offStatus = null;
    offResponse = null;
    offSelection = null;
    stopTicker();
    participants.clear();
    current = null;
    busy = false;
    decisionRequestId = null;
    decisionRecord = null;
    lastKey = "";
    const wasOpen = popupOpen;
    popupOpen = false;
    if (root) {
      try { root.removeEventListener("keydown", onDialogKeydown); } catch {}
      try { root.remove(); } catch {}
    }
    if (styleNode) { try { styleNode.remove(); } catch {} }
    root = null;
    styleNode = null;
    syncPageInert();
    if (wasOpen) { restoreFocusAfterClose(previousFocus); previousFocus = null; }
    nameNode = copyNode = countdownNode = errorNode = acceptButton = denyButton = null;
    if (ROOT.PuppetClientOrgasmPopup && ROOT.PuppetClientOrgasmPopup.stop === stop) {
      delete ROOT.PuppetClientOrgasmPopup;
    }
  }

  offStatus = typeof puppeteer.onParticipantStatus === "function"
    ? puppeteer.onParticipantStatus(peer => updateParticipant(peer))
    : null;
  offResponse = typeof puppeteer.onResponse === "function"
    ? puppeteer.onResponse(message => handleResponse(message))
    : null;
  offSelection = typeof puppeteer.onSelectionChange === "function"
    ? puppeteer.onSelectionChange(() => scheduleRefresh())
    : null;

  ROOT.PuppetClientOrgasmPopup = Object.freeze({
    stop,
    refresh: () => scanAll(),
    getCurrentRequestId: () => (current ? current.requestId : null),
    isVisible: () => !!(root && root.hidden !== true)
  });

  scanAll();
  if (typeof ROOT.addEventListener === "function") {
    try { ROOT.addEventListener("pagehide", stop, { once: true }); } catch {}
  }
  console.info("[Puppet Client Orgasm Popup] Permission popup ready.");
})();
