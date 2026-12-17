/* Lucy DOM Core: generic controller UI, feature registry and transport protocol.
 * Load before DOM-Features.js. No platform-specific APIs are used here.
 */
(() => {
  "use strict";

  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const PROTOCOL = "LUCY/1";
  const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

  function createMemoryTransportPair() {
    const endpoints = [0, 1].map(side => {
      const listeners = new Set();
      let closed = false;
      return {
        send(packet) {
          if (closed) return false;
          const other = endpoints[1 - side];
          if (!other || other.closed) return false;
          const copy = JSON.parse(JSON.stringify(packet));
          queueMicrotask(() => {
            if (!other.closed) for (const listener of [...other.listeners]) listener(copy);
          });
          return true;
        },
        subscribe(listener) {
          if (typeof listener !== "function") throw new TypeError("Transport listener must be a function.");
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        close() { closed = true; listeners.clear(); },
        get closed() { return closed; }
      };
    });
    return { controller: endpoints[0], listener: endpoints[1] };
  }

  function create(options = {}) {
    const controllerId = String(options.id || `controller-${Math.random().toString(36).slice(2, 9)}`);
    const features = new Map();
    const participants = new Map();
    const responseListeners = new Set();
    const statusListeners = new Set();
    const selectionListeners = new Set();
    const pending = new Map();
    let selectedId = null;
    let transport = null;
    let unsubscribeTransport = null;
    let heartbeatTimer = null;
    let stopped = false;
    let requestSequence = 0;
    let panel, bubble, workspaceHost, navHost, dashboard, statusLine;
    let minimized = false;
    let activeFeature = "dashboard";
    let dragCleanup = [];

    const safeCall = (fn, value) => { try { fn(value); } catch (error) { console.error("[Lucy] Listener error", error); } };
    const notifyStatus = participant => { for (const fn of [...statusListeners]) safeCall(fn, participant); };
    const idFor = value => String(value);
    const text = (tag, value, className) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (value !== undefined) node.textContent = String(value);
      return node;
    };

    function participantSnapshot() {
      return [...participants.values()].map(item => ({ ...item }));
    }

    function updateParticipant(id, patch = {}) {
      const key = idFor(id);
      if (!key || key === "undefined") throw new TypeError("Participant id is required.");
      const previous = participants.get(key) || { id: key, online: false, lastSeen: 0, metadata: {} };
      const next = { ...previous, ...patch, id: key, metadata: { ...previous.metadata, ...(patch.metadata || {}) } };
      participants.set(key, next);
      notifyStatus({ ...next });
      renderDashboard();
      return { ...next };
    }

    function setParticipantStatus(id, online, patch = {}) {
      const peer = updateParticipant(id, { ...patch, online: Boolean(online), lastSeen: Date.now() });
      if (!peer.online && selectedId === peer.id) setSelected(null);
      return peer;
    }

    function setSelected(id) {
      const key = id == null ? null : String(id);
      if (key === selectedId) return;
      selectedId = key;
      const selected = key ? { ...(participants.get(key) || {}) } : null;
      for (const fn of [...selectionListeners]) safeCall(fn, selected);
      renderDashboard();
    }

    function emitResponse(message) {
      const record = { ...message, receivedAt: Date.now() };
      if (record.requestId && pending.has(record.requestId)) {
        clearTimeout(pending.get(record.requestId).timer);
        pending.delete(record.requestId);
      }
      for (const fn of [...responseListeners]) safeCall(fn, record);
      const peer = participants.get(String(record.from));
      if (peer) updateParticipant(peer.id, { lastResponse: record.result?.message || record.error?.message || record.status || "Response received", lastSeen: Date.now(), online: true });
    }

    function receive(packet) {
      if (!packet || packet.protocol !== PROTOCOL || typeof packet.kind !== "string") return;
      if (packet.to && String(packet.to) !== controllerId) return;
      if (packet.kind === "hello" || packet.kind === "presence") {
        if (!packet.from || String(packet.from) === controllerId) return;
        updateParticipant(packet.from, { online: true, lastSeen: Date.now(), label: packet.label || String(packet.from), metadata: packet.metadata || {} });
        if (packet.kind === "hello") sendPacket({ kind: "presence", to: String(packet.from), label: options.label || "Lucy Controller", metadata: { role: "controller" } });
      } else if (packet.kind === "goodbye") {
        if (packet.from) setParticipantStatus(packet.from, false, { lastResponse: "Disconnected" });
      } else if (packet.kind === "response") {
        if (!packet.requestId || !pending.has(String(packet.requestId)) || !participants.has(String(packet.from))) return;
        setParticipantStatus(packet.from, true);
        emitResponse(packet);
      }
    }

    function sendPacket(fields) {
      if (stopped || !transport || typeof transport.send !== "function") return false;
      try { return transport.send({ protocol: PROTOCOL, from: controllerId, sentAt: Date.now(), ...fields }); }
      catch (error) { console.error("[Lucy] Transport send failed", error); return false; }
    }

    function setTransport(nextTransport) {
      if (unsubscribeTransport) unsubscribeTransport();
      transport = nextTransport || null;
      unsubscribeTransport = null;
      if (transport) {
        if (typeof transport.subscribe !== "function" || typeof transport.send !== "function") throw new TypeError("Transport must provide send(packet) and subscribe(handler).");
        unsubscribeTransport = transport.subscribe(receive);
        sendPacket({ kind: "hello", label: options.label || "Lucy Controller", metadata: { role: "controller" } });
        for (const peer of participants.values()) sendPacket({ kind: "presence", to: peer.id, label: options.label || "Lucy Controller", metadata: { role: "controller" } });
      }
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      heartbeatTimer = transport ? setInterval(() => sendPacket({ kind: "presence", label: options.label || "Lucy Controller", metadata: { role: "controller" } }), options.heartbeatMs || 10000) : null;
      updateConnectionStatus();
    }

    function updateConnectionStatus() {
      if (statusLine) statusLine.textContent = transport ? "Transport ready · waiting for listeners" : "No transport connected";
    }

    function sendCommand(command, payload = {}, participantId = selectedId, featureId = "") {
      if (!participantId) throw new Error("Select a participant before sending a command.");
      const peer = participants.get(String(participantId));
      if (!peer || !peer.online) throw new Error("The selected participant is offline.");
      if (typeof command !== "string" || !command.trim()) throw new TypeError("Command name is required.");
      const requestId = `${controllerId}:${Date.now().toString(36)}:${++requestSequence}`;
      const packet = { kind: "command", to: String(participantId), requestId, feature: String(featureId || ""), command: command.trim(), payload };
      const timer = setTimeout(() => {
        pending.delete(requestId);
        emitResponse({ protocol: PROTOCOL, kind: "response", from: String(participantId), to: controllerId, requestId, feature: packet.feature, command: packet.command, status: "timeout", error: { code: "TIMEOUT", message: "No response before the request timed out." } });
      }, options.requestTimeoutMs || 15000);
      pending.set(requestId, { timer, packet });
      if (!sendPacket(packet)) {
        clearTimeout(timer);
        pending.delete(requestId);
        throw new Error("Transport could not send the command.");
      }
      return requestId;
    }

    function createWorkspace(featureId) {
      const key = String(featureId);
      const entry = features.get(key);
      if (!entry) throw new Error(`Unknown feature: ${key}`);
      return entry.workspace;
    }

    function readSettings(featureId, participantId = selectedId) {
      if (!participantId) return {};
      try { return JSON.parse(localStorage.getItem(`lucy.settings.${featureId}.${participantId}`) || "{}"); }
      catch { return {}; }
    }

    function writeSetting(featureId, key, value, participantId = selectedId) {
      if (!participantId) throw new Error("Select a participant to save per-participant settings.");
      const data = readSettings(featureId, participantId);
      data[key] = value;
      try { localStorage.setItem(`lucy.settings.${featureId}.${participantId}`, JSON.stringify(data)); }
      catch { /* Settings remain available to the caller for this session. */ }
      return value;
    }

    function featureApi(featureId) {
      return Object.freeze({
        featureId,
        getSelectedParticipant: () => selectedId ? { ...(participants.get(selectedId) || {}) } : null,
        getParticipants: participantSnapshot,
        sendCommand: (command, payload, participantId) => sendCommand(command, payload, participantId, featureId),
        onResponse: callback => onResponse(message => { if (message.feature === featureId) callback(message); }),
        onSelectionChange,
        updateParticipant,
        setParticipantStatus,
        createWorkspace,
        getSetting: (key, fallback, participantId = selectedId) => {
          const settings = readSettings(featureId, participantId);
          return own(settings, key) ? settings[key] : fallback;
        },
        setSetting: (key, value, participantId = selectedId) => writeSetting(featureId, key, value, participantId),
        setStatus: message => { if (statusLine) statusLine.textContent = String(message); }
      });
    }

    function onResponse(callback) {
      if (typeof callback !== "function") throw new TypeError("Response listener must be a function.");
      responseListeners.add(callback);
      return () => responseListeners.delete(callback);
    }

    function onParticipantStatus(callback) {
      if (typeof callback !== "function") throw new TypeError("Status listener must be a function.");
      statusListeners.add(callback);
      return () => statusListeners.delete(callback);
    }

    function onSelectionChange(callback) {
      if (typeof callback !== "function") throw new TypeError("Selection listener must be a function.");
      selectionListeners.add(callback);
      return () => selectionListeners.delete(callback);
    }

    function activateFeature(id) {
      activeFeature = id;
      for (const button of navHost.querySelectorAll("button[data-feature]")) button.classList.toggle("active", button.dataset.feature === id);
      dashboard.hidden = id !== "dashboard";
      for (const feature of features.values()) feature.workspace.hidden = feature.id !== id;
    }

    function registerFeature(definition) {
      if (!definition || typeof definition.id !== "string" || !/^[a-z0-9][a-z0-9._-]*$/i.test(definition.id)) throw new TypeError("Feature id must use letters, numbers, dot, underscore or hyphen.");
      if (features.has(definition.id)) throw new Error(`Feature already registered: ${definition.id}`);
      if (typeof definition.mount !== "function") throw new TypeError("Feature must provide mount(api, workspace).");
      const workspace = text("section", undefined, "lucy-workspace");
      workspace.id = `lucy-workspace-${definition.id}`;
      workspace.setAttribute("aria-label", definition.title || definition.id);
      const nav = text("button", definition.title || definition.id, "lucy-nav-button");
      nav.type = "button";
      nav.dataset.feature = definition.id;
      nav.addEventListener("click", () => activateFeature(definition.id));
      workspaceHost.appendChild(workspace);
      navHost.appendChild(nav);
      const entry = { id: definition.id, title: definition.title || definition.id, workspace, nav, unmount: null };
      features.set(definition.id, entry);
      try {
        const result = definition.mount(featureApi(definition.id), workspace);
        if (typeof result === "function") entry.unmount = result;
        else if (result && typeof result.unmount === "function") entry.unmount = () => result.unmount();
      } catch (error) {
        features.delete(definition.id); nav.remove(); workspace.remove();
        throw error;
      }
      workspace.hidden = activeFeature !== definition.id;
      return () => unregisterFeature(definition.id);
    }

    function unregisterFeature(id) {
      const entry = features.get(String(id));
      if (!entry) return false;
      try { entry.unmount?.(); } catch (error) { console.error("[Lucy] Feature cleanup failed", error); }
      entry.nav.remove(); entry.workspace.remove(); features.delete(String(id));
      if (activeFeature === String(id)) activateFeature("dashboard");
      return true;
    }

    function renderDashboard() {
      if (!dashboard) return;
      const total = participants.size;
      const online = [...participants.values()].filter(item => item.online).length;
      const summary = dashboard.querySelector("[data-summary]");
      summary.textContent = `${online} online · ${total} discovered`;
      const list = dashboard.querySelector("[data-participants]");
      list.replaceChildren();
      if (!participants.size) list.appendChild(text("p", "No listeners discovered yet. Connect a transport or start the local demo.", "lucy-muted"));
      for (const peer of [...participants.values()].sort((a, b) => Number(b.online) - Number(a.online) || b.lastSeen - a.lastSeen)) {
        const card = text("article", undefined, `lucy-peer${selectedId === peer.id ? " selected" : ""}`);
        const row = text("div", undefined, "lucy-peer-row");
        const name = text("strong", peer.label || peer.id);
        const badge = text("span", peer.online ? "ONLINE" : "OFFLINE", peer.online ? "lucy-online" : "lucy-offline");
        row.append(name, badge);
        card.appendChild(row);
        card.appendChild(text("p", `ID ${peer.id} · ${peer.lastResponse || "Ready"}`, "lucy-muted"));
        const select = text("button", selectedId === peer.id ? "Selected" : "Select", "lucy-button");
        select.type = "button"; select.disabled = !peer.online;
        select.addEventListener("click", () => { setSelected(peer.id); renderDashboard(); updateSelectionLabel(); });
        card.appendChild(select); list.appendChild(card);
      }
      updateSelectionLabel();
    }

    function updateSelectionLabel() {
      const label = panel?.querySelector("[data-selection]");
      if (!label) return;
      const peer = selectedId ? participants.get(selectedId) : null;
      label.textContent = peer ? `${peer.label || peer.id} · ${peer.online ? "connected" : "offline"}` : "No participant selected";
    }

    function setMinimized(value) {
      minimized = Boolean(value);
      panel.hidden = minimized;
      bubble.hidden = !minimized;
      if (!minimized) panel.focus({ preventScroll: true });
    }

    function makeDraggable(handle, target, clickAction) {
      let pointer = null, originX = 0, originY = 0, left = 0, top = 0, moved = false;
      const down = event => {
        if (event.button !== 0 || (event.target.closest("button") && target !== handle)) return;
        pointer = event.pointerId; moved = false;
        const rect = target.getBoundingClientRect(); originX = event.clientX; originY = event.clientY; left = rect.left; top = rect.top;
        handle.setPointerCapture(pointer); event.preventDefault();
      };
      const move = event => {
        if (pointer !== event.pointerId) return;
        const dx = event.clientX - originX, dy = event.clientY - originY;
        moved ||= Math.abs(dx) + Math.abs(dy) > 4;
        if (!moved) return;
        target.style.left = `${Math.max(0, Math.min(innerWidth - target.offsetWidth, left + dx))}px`;
        target.style.top = `${Math.max(0, Math.min(innerHeight - target.offsetHeight, top + dy))}px`;
        target.style.right = "auto"; target.style.bottom = "auto"; target.style.transform = "none";
      };
      const up = event => { if (pointer !== event.pointerId) return; pointer = null; if (!moved) clickAction?.(); };
      const cancel = () => { pointer = null; };
      handle.addEventListener("pointerdown", down); handle.addEventListener("pointermove", move); handle.addEventListener("pointerup", up); handle.addEventListener("pointercancel", cancel);
      dragCleanup.push(() => { handle.removeEventListener("pointerdown", down); handle.removeEventListener("pointermove", move); handle.removeEventListener("pointerup", up); handle.removeEventListener("pointercancel", cancel); });
    }

    function buildUI() {
      const style = text("style");
      style.id = "lucy-core-style";
      style.textContent = `
        #lucy-controller{position:fixed;z-index:2147483000;left:50%;top:10vh;transform:translateX(-50%);width:min(760px,94vw);height:min(760px,82vh);min-height:360px;display:flex;flex-direction:column;overflow:hidden;background:#0b080c;color:#f8eaf2;border:1px solid #e85a9e;border-radius:16px;box-shadow:0 12px 50px #000b,0 0 28px #e85a9e33;font:14px/1.45 system-ui,Segoe UI,sans-serif}
        #lucy-controller[hidden],#lucy-bubble[hidden]{display:none}#lucy-controller *{box-sizing:border-box}#lucy-head{display:flex;align-items:center;justify-content:space-between;padding:13px 16px;background:#160e16;border-bottom:1px solid #48243a;cursor:move;touch-action:none;user-select:none}#lucy-brand{font-weight:800;letter-spacing:2px;color:#ff8fc6}#lucy-subtitle{font-size:11px;color:#a9909e}#lucy-main{min-height:0;flex:1;display:grid;grid-template-columns:170px 1fr}#lucy-nav{padding:12px 9px;background:#100b11;border-right:1px solid #382132;overflow:auto}.lucy-nav-button{width:100%;text-align:left;background:transparent;color:#cbb6c3;border:1px solid transparent;border-radius:8px;padding:9px 10px;margin:2px 0;cursor:pointer}.lucy-nav-button:hover,.lucy-nav-button.active{color:#ffd2e8;background:#2a1423;border-color:#824365}.lucy-nav-button.active{box-shadow:inset 2px 0 #ff77ba}#lucy-stage{min-width:0;overflow:auto;padding:17px;scrollbar-color:#884365 #120d12}.lucy-workspace[hidden]{display:none}.lucy-card{background:#151017;border:1px solid #48273b;border-radius:12px;padding:14px;margin-bottom:12px}.lucy-title{font-size:18px;color:#ff9bcc;margin:0 0 8px}.lucy-muted{color:#bba5b3;font-size:12px;margin:5px 0}.lucy-status{color:#ffb5d8;font-size:11px;padding:8px 14px;border-top:1px solid #382132}.lucy-peer{background:#1b121b;border:1px solid #48273b;border-radius:10px;padding:12px;margin:8px 0}.lucy-peer.selected{border-color:#f47cb6;background:#271522}.lucy-peer-row{display:flex;justify-content:space-between;align-items:center;gap:8px}.lucy-online{color:#ff8fc6;font-size:10px;font-weight:800}.lucy-offline{color:#92818b;font-size:10px;font-weight:800}.lucy-button{background:#291522;color:#ffc1df;border:1px solid #985075;border-radius:7px;padding:8px 11px;cursor:pointer;font-weight:700}.lucy-button:hover:not(:disabled){background:#451b33;border-color:#ff8fc6}.lucy-button:disabled{opacity:.45;cursor:not-allowed}.lucy-field{display:grid;gap:6px;margin:12px 0}.lucy-field input,.lucy-field textarea{background:#100c11;color:#ffe4f1;border:1px solid #68415a;border-radius:7px;padding:8px}.lucy-result{white-space:pre-wrap;overflow-wrap:anywhere;color:#f7d8e8;background:#100b11;border-radius:7px;padding:10px;min-height:38px}#lucy-bubble{position:fixed;z-index:2147483001;right:26px;bottom:26px;width:58px;height:58px;border-radius:50%;display:grid;place-items:center;background:#100b11;border:2px solid #f47cb6;color:#ff8fc6;font:bold 27px system-ui;box-shadow:0 0 22px #ef6da555;cursor:grab;touch-action:none;user-select:none}@media(max-width:560px){#lucy-main{grid-template-columns:112px 1fr}#lucy-stage{padding:10px}#lucy-head{padding:10px}}
      `;
      document.head.appendChild(style);
      panel = text("div"); panel.id = "lucy-controller"; panel.tabIndex = -1;
      const header = text("header"); header.id = "lucy-head";
      const brand = document.createElement("div"); brand.append(text("div", options.title || "LUCY · CONTROLLER", "")); brand.firstChild.id = "lucy-brand"; brand.appendChild(text("div", options.subtitle || "MODULAR CLIENT FRAMEWORK", "")); brand.lastChild.id = "lucy-subtitle";
      const minimize = text("button", "—", "lucy-button"); minimize.type = "button"; minimize.title = "Minimize"; minimize.addEventListener("click", () => setMinimized(true)); header.append(brand, minimize);
      const main = text("div"); main.id = "lucy-main";
      navHost = text("nav"); navHost.id = "lucy-nav"; navHost.setAttribute("aria-label", "Feature navigation");
      const home = text("button", "Dashboard", "lucy-nav-button active"); home.type = "button"; home.dataset.feature = "dashboard"; home.addEventListener("click", () => activateFeature("dashboard")); navHost.appendChild(home);
      const stage = text("div"); stage.id = "lucy-stage";
      dashboard = text("section", undefined, "lucy-workspace"); dashboard.setAttribute("aria-label", "Dashboard");
      dashboard.appendChild(text("h1", "Dashboard", "lucy-title"));
      dashboard.appendChild(text("p", "Connection overview and participant selection.", "lucy-muted"));
      const connection = text("div", undefined, "lucy-card"); connection.appendChild(text("strong", "Connection")); statusLine = text("p", "No transport connected", "lucy-muted"); statusLine.dataset.connectionStatus = ""; connection.appendChild(statusLine); dashboard.appendChild(connection);
      const selection = text("div", undefined, "lucy-card"); selection.appendChild(text("strong", "Selected participant")); selection.appendChild(text("p", "No participant selected", "lucy-muted")); selection.lastChild.dataset.selection = ""; dashboard.appendChild(selection);
      const participantsCard = text("div", undefined, "lucy-card"); participantsCard.appendChild(text("strong", "Participants", "lucy-title")); const summary = text("p", "0 online · 0 discovered", "lucy-muted"); summary.dataset.summary = ""; participantsCard.appendChild(summary); const list = text("div"); list.dataset.participants = ""; participantsCard.appendChild(list); dashboard.appendChild(participantsCard);
      workspaceHost = stage; stage.appendChild(dashboard); main.append(navHost, stage);
      panel.append(header, main, text("div", "Ready", "lucy-status"));
      bubble = text("button", "L"); bubble.id = "lucy-bubble"; bubble.type = "button"; bubble.title = "Restore Lucy"; bubble.setAttribute("aria-label", "Restore Lucy window"); bubble.hidden = true;
      document.body.append(panel, bubble);
      makeDraggable(header, panel); makeDraggable(bubble, bubble, () => setMinimized(false));
      renderDashboard(); updateConnectionStatus();
    }

    function stop() {
      if (stopped) return;
      for (const item of participants.values()) sendPacket({ kind: "goodbye", to: item.id });
      stopped = true;
      if (unsubscribeTransport) unsubscribeTransport();
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      for (const request of pending.values()) clearTimeout(request.timer);
      pending.clear();
      for (const entry of [...features.values()]) unregisterFeature(entry.id);
      dragCleanup.forEach(fn => fn()); dragCleanup = [];
      panel?.remove(); bubble?.remove(); document.getElementById("lucy-core-style")?.remove();
      responseListeners.clear(); statusListeners.clear(); selectionListeners.clear();
      if (ROOT.LucyDOM === api) delete ROOT.LucyDOM;
    }

    const api = Object.freeze({
      id: controllerId,
      protocol: PROTOCOL,
      registerFeature,
      unregisterFeature,
      getSelectedParticipant: () => selectedId ? { ...(participants.get(selectedId) || {}) } : null,
      getParticipants: participantSnapshot,
      selectParticipant: id => { const key = String(id); const item = participants.get(key); if (!item || !item.online) return false; setSelected(key); renderDashboard(); return true; },
      sendCommand: (command, payload, participantId) => sendCommand(command, payload, participantId),
      onResponse,
      onParticipantStatus,
      onSelectionChange,
      updateParticipant,
      setParticipantStatus,
      createWorkspace,
      attachTransport: setTransport,
      getTransport: () => transport,
      minimize: () => setMinimized(true),
      restore: () => setMinimized(false),
      stop,
      getFeatureIds: () => [...features.keys()]
    });

    if (typeof document !== "undefined") buildUI();
    if (options.transport) setTransport(options.transport);
    return api;
  }

  ROOT.LucyDOMCore = Object.freeze({ create, createMemoryTransportPair, protocol: PROTOCOL });
  if (typeof document !== "undefined" && !ROOT.LucyDOM) ROOT.LucyDOM = create();
})();
