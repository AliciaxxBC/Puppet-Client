
/* Lucy DOM Core: generic controller UI, feature registry and transport protocol.
 * Load before DOM-Features.js. No platform-specific APIs are used here.
 */
(() => {
  "use strict";

  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const PROTOCOL = "PUPPET/1";
  const MESSAGE_VERSION = 1;
  const own = (value, key) =>
    Object.prototype.hasOwnProperty.call(value, key);

  function createMemoryTransportPair() {
    const endpoints = [0, 1].map(side => {
      const listeners = new Set();
      let closed = false;

      return {
        send(packet) {
          if (closed) return false;

          const other = endpoints[1 - side];
          if (!other || other.closed) return false;

          let copy;
          try {
            copy = JSON.parse(JSON.stringify(packet));
          } catch {
            return false;
          }

          queueMicrotask(() => {
            if (!other.closed) {
              for (const listener of [...other.listeners]) {
                try {
                  listener(copy);
                } catch (error) {
                  console.error("[Puppet Client Puppeteer] Memory transport listener error:", error);
                }
              }
            }
          });

          return true;
        },

        subscribe(listener) {
          if (typeof listener !== "function") {
            throw new TypeError("Transport listener must be a function.");
          }

          listeners.add(listener);
          return () => listeners.delete(listener);
        },

        close() {
          closed = true;
          listeners.clear();
        },

        get closed() {
          return closed;
        }
      };
    });

    return {
      controller: endpoints[0],
      listener: endpoints[1]
    };
  }

  function create(options = {}) {
    let controllerId = String(
      options.id || `controller-${Math.random().toString(36).slice(2, 9)}`
    );

    const features = new Map();
    const participants = new Map();
    const responseListeners = new Set();
    const statusListeners = new Set();
    const selectionListeners = new Set();
    const pending = new Map();

    const heartbeatMs = Math.max(
      1000,
      Number(options.heartbeatMs) || 10000
    );

    const participantTimeoutMs = Math.max(
      heartbeatMs * 2,
      Number(options.participantTimeoutMs) || 35000
    );

    const requestTimeoutMs = Math.max(
      1000,
      Number(options.requestTimeoutMs) || 15000
    );

    let selectedId = null;
    let transport = null;
    let unsubscribeTransport = null;
    let heartbeatTimer = null;
    let stopped = false;
    let sealed = false;
    let authorizeParticipant = typeof options.authorizeParticipant === "function"
      ? options.authorizeParticipant : () => false;
    let requestSequence = 0;

    let panel;
    let bubble;
    let workspaceHost;
    let navHost;
    let dashboard;
    let statusLine;

    let minimized = false;
    let activeFeature = "dashboard";
    let dragCleanup = [];

    const UI_POSITION_KEY = "puppetclient.ui.positions.v1";
    function readUiPositions() {
      try {
        const saved = JSON.parse(localStorage.getItem(UI_POSITION_KEY) || "{}");
        const valid = value => value && Number.isFinite(value.left) && Number.isFinite(value.top)
          ? { left:value.left, top:value.top }
          : null;
        return { panel:valid(saved.panel), bubble:valid(saved.bubble) };
      } catch {
        return { panel:null, bubble:null };
      }
    }
    const uiPositions = readUiPositions();

    function saveUiPosition(kind,target) {
      const rect=target.getBoundingClientRect();
      uiPositions[kind]={left:Math.round(rect.left),top:Math.round(rect.top)};
      const store = ROOT.PuppetClientAccountStore;
      try {
        if (store && typeof store.setPanelPositions === "function") {
          store.setPanelPositions(uiPositions);
        } else {
          localStorage.setItem(UI_POSITION_KEY,JSON.stringify(uiPositions));
        }
      } catch (error) {
        console.warn("[Puppet Client] Could not persist panel position:", error);
      }
    }

    function setUiPositions(value) {
      const valid = item => item && Number.isFinite(item.left) && Number.isFinite(item.top)
        ? { left:item.left, top:item.top } : null;
      uiPositions.panel = valid(value && value.panel);
      uiPositions.bubble = valid(value && value.bubble);
      if (panel && uiPositions.panel) restoreUiPosition("panel", panel);
      if (bubble && uiPositions.bubble) restoreUiPosition("bubble", bubble);
      return true;
    }

    function restoreUiPosition(kind,target) {
      const saved=uiPositions[kind];
      if(!saved)return;
      const width=target.offsetWidth||(kind==="bubble"?44:760);
      const height=target.offsetHeight||(kind==="bubble"?44:360);
      const left=Math.max(0,Math.min(innerWidth-width,saved.left));
      const top=Math.max(0,Math.min(innerHeight-height,saved.top));
      target.style.left=left+"px";
      target.style.top=top+"px";
      target.style.right="auto";
      target.style.bottom="auto";
      target.style.transform="none";
    }

    const safeCall = (fn, value) => {
      try {
        fn(value);
      } catch (error) {
        console.error("[Puppet Client Puppeteer] Listener error:", error);
      }
    };

    const notifyStatus = participant => {
      for (const fn of [...statusListeners]) {
        safeCall(fn, participant);
      }
    };

    const idFor = value => String(value);

    function participantIsAuthorized(memberNumber) {
      try { return authorizeParticipant(String(memberNumber)) === true; }
      catch (error) {
        console.warn("[Puppet Client] Puppet authorization check failed closed.", error);
        return false;
      }
    }

    function setAuthorization(callback) {
      if (typeof callback !== "function") {
        throw new TypeError("Participant authorisation must be a function.");
      }
      authorizeParticipant = callback;
      for (const id of [...participants.keys()]) {
        if (!participantIsAuthorized(id)) {
          participants.delete(id);
          if (selectedId === id) setSelected(null);
        }
      }
      renderDashboard();
      return true;
    }

    function setSealed(value) {
      sealed = value === true;
      if (sealed) {
        selectedId = null;
        if (panel) panel.hidden = true;
        if (bubble) bubble.hidden = true;
        renderDashboard();
        return true;
      }
      setMinimized(true);
      renderDashboard();
      return false;
    }

    const text = (tag, value, className) => {
      const node = document.createElement(tag);

      if (className) node.className = className;
      if (value !== undefined) node.textContent = String(value);

      return node;
    };

    function participantSnapshot() {
      return [...participants.values()].map(item => ({
        ...item,
        metadata: { ...item.metadata }
      }));
    }

    function updateParticipant(id, patch = {}) {
      const key = idFor(id);

      if (!key || key === "undefined" || key === "null") {
        throw new TypeError("Participant id is required.");
      }

      const previous = participants.get(key) || {
        id: key,
        online: false,
        lastSeen: 0,
        metadata: {}
      };

      const next = {
        ...previous,
        ...patch,
        id: key,
        metadata: {
          ...previous.metadata,
          ...(patch.metadata || {})
        }
      };

      participants.set(key, next);
      notifyStatus({ ...next, metadata: { ...next.metadata } });
      renderDashboard();

      return { ...next, metadata: { ...next.metadata } };
    }

    function setParticipantStatus(id, online, patch = {}) {
      const isOnline = Boolean(online);

      const statusPatch = {
        ...patch,
        online: isOnline
      };

      // Only a real online update refreshes the last-seen timestamp.
      if (isOnline) {
        statusPatch.lastSeen = Date.now();
      }

      const peer = updateParticipant(id, statusPatch);

      if (!peer.online && selectedId === peer.id) {
        setSelected(null);
      }

      return peer;
    }

    function setSelected(id) {
      const key = id == null ? null : String(id);

      if (key === selectedId) return;

      selectedId = key;

      const selected = key
        ? participants.has(key)
          ? {
              ...participants.get(key),
              metadata: { ...participants.get(key).metadata }
            }
          : null
        : null;

      for (const fn of [...selectionListeners]) {
        safeCall(fn, selected);
      }

      renderDashboard();
    }

    function emitResponse(message) {
      const record = {
        ...message,
        receivedAt: Date.now()
      };

      for (const fn of [...responseListeners]) {
        safeCall(fn, record);
      }

      const peer = participants.get(String(record.from));

      if (peer) {
        updateParticipant(peer.id, {
          lastResponse:
            record.result?.message ||
            record.error?.message ||
            record.status ||
            "Response received",
          lastSeen: Date.now(),
          online: true
        });
      }
    }

    function receive(packet) {
      if (
        stopped ||
        !packet ||
        packet.protocol !== PROTOCOL ||
        packet.version !== MESSAGE_VERSION ||
        typeof packet.kind !== "string"
      ) {
        return;
      }

      if (packet.to && String(packet.to) !== controllerId) {
        return;
      }

      const sender = String(packet.from || "");

      if (!sender || sender === controllerId || sender === "undefined") {
        return;
      }

      if (packet.kind === "hello" || packet.kind === "presence") {
        // A server-authenticated Puppet is still ignored unless the local bond authorises it.
        if (packet.metadata?.role !== "puppet" || !participantIsAuthorized(sender)) return;

        updateParticipant(sender, {
          online: true,
          lastSeen: Date.now(),
          label: packet.label || sender,
          metadata: packet.metadata || {}
        });

        if (packet.kind === "hello") {
          sendPacket({
            kind: "presence",
            to: sender,
            label: options.label || "Puppeteer",
            metadata: { role: "puppeteer" }
          });
        }

        return;
      }

      if (packet.kind === "goodbye") {
        // Ignore goodbye packets from unknown senders.
        if (!participants.has(sender)) return;

        setParticipantStatus(sender, false, {
          lastResponse: "Disconnected"
        });

        return;
      }

      if (packet.kind === "response") {
        if (!participantIsAuthorized(sender)) {
          participants.delete(sender);
          if (selectedId === sender) setSelected(null);
          renderDashboard();
          return;
        }
        const requestId =
          packet.requestId == null ? "" : String(packet.requestId);

        if (!requestId) return;

        const request = pending.get(requestId);
        if (!request) return;

        // A response must match the exact participant and request.
        if (String(request.packet.to) !== sender) return;
        if (String(packet.to || "") !== controllerId) return;
        if (String(packet.feature || "") !== request.packet.feature) return;
        if (String(packet.command || "") !== request.packet.command) return;

        if (!participants.has(sender)) return;

        clearTimeout(request.timer);
        pending.delete(requestId);

        setParticipantStatus(sender, true);
        emitResponse(packet);
      }
    }

    function sendPacket(fields) {
      if (stopped || !transport || typeof transport.send !== "function") {
        return false;
      }

      try {
        // Core-owned identity and protocol fields cannot be overridden.
        return transport.send({
          ...fields,
          protocol: PROTOCOL,
          version: MESSAGE_VERSION,
          from: controllerId,
          sentAt: Date.now()
        });
      } catch (error) {
        console.error("[Puppet Client Puppeteer] Transport send failed:", error);
        return false;
      }
    }

    function stopHeartbeat() {
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    }

    function startHeartbeat() {
      stopHeartbeat();

      if (stopped || !transport) return;

      heartbeatTimer = setInterval(() => {
        if (stopped || !transport) return;

        const cutoff = Date.now() - participantTimeoutMs;

        for (const peer of [...participants.values()]) {
          if (!participantIsAuthorized(peer.id)) {
            participants.delete(peer.id);
            if (selectedId === peer.id) setSelected(null);
            notifyStatus({ ...peer, online: false, lastResponse: "Relationship no longer verified" });
          } else if (peer.online && peer.lastSeen < cutoff) {
            setParticipantStatus(peer.id, false, {
              lastResponse: "Heartbeat lost"
            });
          }
        }
        renderDashboard();

        sendPacket({
          kind: "presence",
          label: options.label || "Puppeteer",
          metadata: { role: "puppeteer" }
        });
      }, heartbeatMs);
    }

    function setIdentity(nextId) {
      const value = String(nextId ?? "").trim();
      if (!/^[1-9][0-9]*$/.test(value)) {
        throw new TypeError("Controller identity must be a positive Bondage Club member number.");
      }
      if (transport) {
        throw new Error("Controller identity cannot change while its transport is attached.");
      }
      if (controllerId === value) return false;
      controllerId = value;
      for (const request of pending.values()) clearTimeout(request.timer);
      pending.clear();
      if (selectedId !== null) setSelected(null);
      participants.clear();
      renderDashboard();
      updateConnectionStatus();
      return true;
    }

    function setTransport(nextTransport) {
      if (stopped) {
        throw new Error("Cannot attach a transport to a stopped Lucy controller.");
      }

      // Validate the replacement before changing the current connection.
      if (nextTransport !== null && nextTransport !== undefined) {
        if (
          typeof nextTransport.send !== "function" ||
          typeof nextTransport.subscribe !== "function"
        ) {
          throw new TypeError(
            "Transport must provide send(packet) and subscribe(handler)."
          );
        }
      }

      let nextUnsubscribe = null;

      // Subscribe first so a failed replacement leaves the old one intact.
      if (nextTransport) {
        nextUnsubscribe = nextTransport.subscribe(receive);

        if (typeof nextUnsubscribe !== "function") {
          throw new TypeError(
            "Transport subscribe(handler) must return an unsubscribe function."
          );
        }
      }

      stopHeartbeat();

      if (unsubscribeTransport) {
        try {
          unsubscribeTransport();
        } catch (error) {
          console.warn("[Puppet Client Puppeteer] Previous transport cleanup failed:", error);
        }
      }

      transport = nextTransport || null;
      unsubscribeTransport = nextUnsubscribe;

      if (transport) {
        sendPacket({
          kind: "hello",
          label: options.label || "Puppeteer",
          metadata: { role: "puppeteer" }
        });

        for (const peer of participants.values()) {
          if (!peer.online) continue;

          sendPacket({
            kind: "presence",
            to: peer.id,
            label: options.label || "Puppeteer",
            metadata: { role: "puppeteer" }
          });
        }

        startHeartbeat();
      }

      updateConnectionStatus();
      return true;
    }

    function sendCommand(
      command,
      payload = {},
      participantId = selectedId,
      featureId = ""
    ) {
      if (sealed) {
        throw new Error("Puppeteer controls are sealed on this account.");
      }
      if (!participantId) {
        throw new Error("Select a Puppet before sending a command.");
      }
      if (!participantIsAuthorized(participantId)) {
        throw new Error("Control is allowed only for a verified Puppet bond.");
      }

      const peer = participants.get(String(participantId));

      if (!peer || !peer.online) {
        throw new Error("The selected participant is offline.");
      }

      if (typeof command !== "string" || !command.trim()) {
        throw new TypeError("Command name is required.");
      }

      const normalizedCommand = command.trim();
      const normalizedFeature = String(featureId || "");

      const requestId =
        `${controllerId}:${Date.now().toString(36)}:${++requestSequence}`;

      const packet = {
        kind: "command",
        to: String(participantId),
        requestId,
        feature: normalizedFeature,
        command: normalizedCommand,
        payload
      };

      const timer = setTimeout(() => {
        const request = pending.get(requestId);

        if (!request) return;

        pending.delete(requestId);

        emitResponse({
          protocol: PROTOCOL,
          kind: "response",
          from: String(participantId),
          to: controllerId,
          requestId,
          feature: normalizedFeature,
          command: normalizedCommand,
          status: "timeout",
          result: null,
          error: {
            code: "TIMEOUT",
            message: "No response before the request timed out."
          }
        });
      }, requestTimeoutMs);

      pending.set(requestId, {
        timer,
        packet
      });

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

      if (!entry) {
        throw new Error(`Unknown feature: ${key}`);
      }

      return entry.workspace;
    }

    function readSettings(featureId, participantId = selectedId) {
      if (!participantId) return {};

      try {
        return JSON.parse(
          localStorage.getItem(
            `puppetclient.settings.${featureId}.${participantId}`
          ) || "{}"
        );
      } catch {
        return {};
      }
    }

    function writeSetting(
      featureId,
      key,
      value,
      participantId = selectedId
    ) {
      if (!participantId) {
        throw new Error(
          "Select a participant to save per-participant settings."
        );
      }

      const data = readSettings(featureId, participantId);
      data[key] = value;

      try {
        localStorage.setItem(
          `puppetclient.settings.${featureId}.${participantId}`,
          JSON.stringify(data)
        );
      } catch {
        // Settings remain available to the caller for this session.
      }

      return value;
    }

    function featureApi(featureId) {
      return Object.freeze({
        featureId,

        getSelectedParticipant: () =>
          selectedId && participants.has(selectedId)
            ? {
                ...participants.get(selectedId),
                metadata: { ...participants.get(selectedId).metadata }
              }
            : null,

        getParticipants: participantSnapshot,

        sendCommand: (command, payload, participantId) =>
          sendCommand(command, payload, participantId, featureId),

        onResponse: callback => {
          if (typeof callback !== "function") {
            throw new TypeError("Response listener must be a function.");
          }

          return onResponse(message => {
            if (message.feature === featureId) {
              callback(message);
            }
          });
        },

        onSelectionChange,

        onParticipantStatus,

        updateParticipant,
        setParticipantStatus,
        createWorkspace,

        getSetting: (key, fallback, participantId = selectedId) => {
          const settings = readSettings(featureId, participantId);
          return own(settings, key) ? settings[key] : fallback;
        },

        setSetting: (key, value, participantId = selectedId) =>
          writeSetting(featureId, key, value, participantId),

        setStatus: message => {
          if (statusLine) statusLine.textContent = String(message);
        }
      });
    }

    function onResponse(callback) {
      if (typeof callback !== "function") {
        throw new TypeError("Response listener must be a function.");
      }

      responseListeners.add(callback);
      return () => responseListeners.delete(callback);
    }

    function onParticipantStatus(callback) {
      if (typeof callback !== "function") {
        throw new TypeError("Status listener must be a function.");
      }

      statusListeners.add(callback);
      return () => statusListeners.delete(callback);
    }

    function onSelectionChange(callback) {
      if (typeof callback !== "function") {
        throw new TypeError("Selection listener must be a function.");
      }

      selectionListeners.add(callback);
      return () => selectionListeners.delete(callback);
    }

    function activateFeature(id) {
      activeFeature = id;

      for (const button of navHost.querySelectorAll("button[data-feature]")) {
        button.classList.toggle(
          "active",
          button.dataset.feature === id
        );
      }

      dashboard.hidden = id !== "dashboard";

      for (const feature of features.values()) {
        feature.workspace.hidden = feature.id !== id;
      }
    }

    function registerFeature(definition) {
      if (
        !definition ||
        typeof definition.id !== "string" ||
        !/^[a-z0-9][a-z0-9._-]*$/i.test(definition.id)
      ) {
        throw new TypeError(
          "Feature id must use letters, numbers, dot, underscore or hyphen."
        );
      }

      if (features.has(definition.id)) {
        throw new Error(`Feature already registered: ${definition.id}`);
      }

      if (typeof definition.mount !== "function") {
        throw new TypeError("Feature must provide mount(api, workspace).");
      }

      const workspace = text("section", undefined, "lucy-workspace");
      workspace.id = `lucy-workspace-${definition.id}`;
      workspace.setAttribute(
        "aria-label",
        definition.title || definition.id
      );

      const nav = text(
        "button",
        definition.title || definition.id,
        "lucy-nav-button"
      );

      nav.type = "button";
      nav.dataset.feature = definition.id;
      nav.addEventListener("click", () => {
        activateFeature(definition.id);
      });

      workspaceHost.appendChild(workspace);
      navHost.appendChild(nav);

      const entry = {
        id: definition.id,
        title: definition.title || definition.id,
        workspace,
        nav,
        unmount: null
      };

      features.set(definition.id, entry);

      try {
        const result = definition.mount(
          featureApi(definition.id),
          workspace
        );

        if (typeof result === "function") {
          entry.unmount = result;
        } else if (result && typeof result.unmount === "function") {
          entry.unmount = () => result.unmount();
        }
      } catch (error) {
        features.delete(definition.id);
        nav.remove();
        workspace.remove();
        throw error;
      }

      workspace.hidden = activeFeature !== definition.id;

      return () => unregisterFeature(definition.id);
    }

    function unregisterFeature(id) {
      const key = String(id);
      const entry = features.get(key);

      if (!entry) return false;

      try {
        entry.unmount?.();
      } catch (error) {
        console.error("[Puppet Client Puppeteer] Feature cleanup failed:", error);
      }

      entry.nav.remove();
      entry.workspace.remove();
      features.delete(key);

      if (activeFeature === key) {
        activateFeature("dashboard");
      }

      return true;
    }

    function renderDashboard() {
      if (!dashboard) return;

      const total = participants.size;
      const online = [...participants.values()].filter(
        item => item.online
      ).length;

      const summary = dashboard.querySelector("[data-summary]");
      const list = dashboard.querySelector("[data-participants]");

      if (!summary || !list) return;

      summary.textContent = `${online} online · ${total} discovered`;
      list.replaceChildren();

      if (!participants.size) {
        list.appendChild(
          text(
            "p",
            "No listeners discovered yet. Connect a transport or start the local demo.",
            "lucy-muted"
          )
        );
      }

      for (
        const peer of [...participants.values()].sort(
          (a, b) =>
            Number(b.online) - Number(a.online) ||
            b.lastSeen - a.lastSeen
        )
      ) {
        const card = text(
          "article",
          undefined,
          `lucy-peer${selectedId === peer.id ? " selected" : ""}`
        );

        const row = text("div", undefined, "lucy-peer-row");
        const name = text("strong", peer.label || peer.id);

        const badge = text(
          "span",
          peer.online ? "ONLINE" : "OFFLINE",
          peer.online ? "lucy-online" : "lucy-offline"
        );

        row.append(name, badge);
        card.appendChild(row);

        card.appendChild(
          text(
            "p",
            `ID ${peer.id} · ${peer.lastResponse || "Ready"}`,
            "lucy-muted"
          )
        );

        const select = text(
          "button",
          selectedId === peer.id ? "Selected" : "Select",
          "lucy-button"
        );

        select.type = "button";
        select.disabled = !peer.online;

        select.addEventListener("click", () => {
          setSelected(peer.id);
          renderDashboard();
          updateSelectionLabel();
        });

        card.appendChild(select);
        list.appendChild(card);
      }

      updateSelectionLabel();
    }

    function updateSelectionLabel() {
      const label = panel?.querySelector("[data-selection]");
      if (!label) return;

      const peer = selectedId
        ? participants.get(selectedId)
        : null;

      label.textContent = peer
        ? `${peer.label || peer.id} · ${peer.online ? "connected" : "offline"}`
        : "No participant selected";
    }

    function updateConnectionStatus() {
      if (!statusLine) return;

      statusLine.textContent = transport
        ? "Transport ready · waiting for listeners"
        : "No transport connected";
    }

    function setMinimized(value) {
      if (sealed) {
        minimized = true;
        if (panel) panel.hidden = true;
        if (bubble) bubble.hidden = true;
        return;
      }
      minimized = Boolean(value);
      panel.hidden = minimized;
      bubble.hidden = !minimized;

      if (!minimized) {
        panel.focus({ preventScroll: true });
      }
    }

    function makeDraggable(handle, target, clickAction) {
      let pointer = null;
      let originX = 0;
      let originY = 0;
      let left = 0;
      let top = 0;
      let moved = false;

      const down = event => {
        if (
          event.button !== 0 ||
          (event.target.closest("button") && target !== handle)
        ) {
          return;
        }

        pointer = event.pointerId;
        moved = false;

        const rect = target.getBoundingClientRect();

        originX = event.clientX;
        originY = event.clientY;
        left = rect.left;
        top = rect.top;

        handle.setPointerCapture(pointer);
        event.preventDefault();
      };

      const move = event => {
        if (pointer !== event.pointerId) return;

        const dx = event.clientX - originX;
        const dy = event.clientY - originY;

        moved ||= Math.abs(dx) + Math.abs(dy) > 4;

        if (!moved) return;

        target.style.left =
          `${Math.max(0, Math.min(innerWidth - target.offsetWidth, left + dx))}px`;

        target.style.top =
          `${Math.max(0, Math.min(innerHeight - target.offsetHeight, top + dy))}px`;

        target.style.right = "auto";
        target.style.bottom = "auto";
        target.style.transform = "none";
      };

      const up = event => {
        if (pointer !== event.pointerId) return;

        pointer = null;

        if (!moved) {
          clickAction?.();
        } else {
          saveUiPosition(target === panel ? "panel" : "bubble", target);
        }
      };

      const cancel = () => {
        pointer = null;
      };

      handle.addEventListener("pointerdown", down);
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", cancel);

      dragCleanup.push(() => {
        handle.removeEventListener("pointerdown", down);
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", cancel);
      });
    }

    function buildUI() {
      const style = text("style");
      style.id = "lucy-core-style";

      style.textContent = `
        #lucy-controller{position:fixed;z-index:2147483000;left:50%;top:10vh;transform:translateX(-50%);width:min(760px,94vw);height:min(760px,82vh);min-height:360px;display:flex;flex-direction:column;overflow:hidden;background:#0b080c;color:#f8eaf2;border:1px solid #e85a9e;border-radius:16px;box-shadow:0 12px 50px #000b,0 0 28px #e85a9e33;font:14px/1.45 system-ui,Segoe UI,sans-serif}
        #lucy-controller[hidden],#lucy-bubble[hidden]{display:none}#lucy-controller *{box-sizing:border-box}#lucy-head{display:flex;align-items:center;justify-content:space-between;padding:13px 16px;background:#160e16;border-bottom:1px solid #48243a;cursor:move;touch-action:none;user-select:none}#lucy-brand{font-weight:800;letter-spacing:2px;color:#ff8fc6}#lucy-subtitle{font-size:11px;color:#a9909e}#lucy-main{min-height:0;flex:1;display:grid;grid-template-columns:170px 1fr}#lucy-nav{padding:12px 9px;background:#100b11;border-right:1px solid #382132;overflow:auto}.lucy-nav-button{width:100%;text-align:left;background:transparent;color:#cbb6c3;border:1px solid transparent;border-radius:8px;padding:9px 10px;margin:2px 0;cursor:pointer}.lucy-nav-button:hover,.lucy-nav-button.active{color:#ffd2e8;background:#2a1423;border-color:#824365}.lucy-nav-button.active{box-shadow:inset 2px 0 #ff77ba}#lucy-stage{min-width:0;overflow:auto;padding:17px;scrollbar-color:#884365 #120d12}.lucy-workspace[hidden]{display:none}.lucy-card{background:#151017;border:1px solid #48273b;border-radius:12px;padding:14px;margin-bottom:12px}.lucy-title{font-size:18px;color:#ff9bcc;margin:0 0 8px}.lucy-muted{color:#bba5b3;font-size:12px;margin:5px 0}.lucy-status{color:#ffb5d8;font-size:11px;padding:8px 14px;border-top:1px solid #382132}.lucy-peer{background:#1b121b;border:1px solid #48273b;border-radius:10px;padding:12px;margin:8px 0}.lucy-peer.selected{border-color:#f47cb6;background:#271522}.lucy-peer-row{display:flex;justify-content:space-between;align-items:center;gap:8px}.lucy-online{color:#ff8fc6;font-size:10px;font-weight:800}.lucy-offline{color:#92818b;font-size:10px;font-weight:800}.lucy-button{background:#291522;color:#ffc1df;border:1px solid #985075;border-radius:7px;padding:8px 11px;cursor:pointer;font-weight:700}.lucy-button:hover:not(:disabled){background:#451b33;border-color:#ff8fc6}.lucy-button:disabled{opacity:.45;cursor:not-allowed}.lucy-field{display:grid;gap:6px;margin:12px 0}.lucy-field input,.lucy-field textarea{background:#100c11;color:#ffe4f1;border:1px solid #68415a;border-radius:7px;padding:8px}.lucy-result{white-space:pre-wrap;overflow-wrap:anywhere;color:#f7d8e8;background:#100b11;border-radius:7px;padding:10px;min-height:38px}#lucy-bubble{position:fixed;z-index:2147483001;right:26px;bottom:26px;width:44px;height:44px;border-radius:50%;display:grid;place-items:center;background:#100b11;border:2px solid #f47cb6;color:#ff8fc6;font:bold 21px system-ui;box-shadow:0 0 22px #ef6da555;cursor:grab;touch-action:none;user-select:none}@media(max-width:560px){#lucy-main{grid-template-columns:112px 1fr}#lucy-stage{padding:10px}#lucy-head{padding:10px}}
      `;

      document.head.appendChild(style);

      panel = text("div");
      panel.id = "lucy-controller";
      panel.tabIndex = -1;

      const header = text("header");
      header.id = "lucy-head";

      const brand = document.createElement("div");

      brand.append(
        text("div", options.title || "LUCY · CONTROLLER", "")
      );

      brand.firstChild.id = "lucy-brand";

      brand.appendChild(
        text("div", options.subtitle || "MODULAR CLIENT FRAMEWORK", "")
      );

      brand.lastChild.id = "lucy-subtitle";

      const minimize = text("button", "—", "lucy-button");
      minimize.type = "button";
      minimize.title = "Minimize";
      minimize.addEventListener("click", () => setMinimized(true));

      header.append(brand, minimize);

      const main = text("div");
      main.id = "lucy-main";

      navHost = text("nav");
      navHost.id = "lucy-nav";
      navHost.setAttribute("aria-label", "Feature navigation");

      const home = text(
        "button",
        "Dashboard",
        "lucy-nav-button active"
      );

      home.type = "button";
      home.dataset.feature = "dashboard";
      home.addEventListener("click", () => {
        activateFeature("dashboard");
      });

      navHost.appendChild(home);

      const stage = text("div");
      stage.id = "lucy-stage";

      dashboard = text("section", undefined, "lucy-workspace");
      dashboard.setAttribute("aria-label", "Dashboard");

      dashboard.appendChild(
        text("h1", "Dashboard", "lucy-title")
      );

      dashboard.appendChild(
        text(
          "p",
          "Connection overview and participant selection.",
          "lucy-muted"
        )
      );

      const connection = text("div", undefined, "lucy-card");
      connection.appendChild(text("strong", "Connection"));

      statusLine = text(
        "p",
        "No transport connected",
        "lucy-muted"
      );

      statusLine.dataset.connectionStatus = "";
      connection.appendChild(statusLine);
      dashboard.appendChild(connection);

      const selection = text("div", undefined, "lucy-card");
      selection.appendChild(text("strong", "Selected participant"));

      selection.appendChild(
        text("p", "No participant selected", "lucy-muted")
      );

      selection.lastChild.dataset.selection = "";
      dashboard.appendChild(selection);

      const participantsCard = text("div", undefined, "lucy-card");

      participantsCard.appendChild(
        text("strong", "Participants", "lucy-title")
      );

      const summary = text(
        "p",
        "0 online · 0 discovered",
        "lucy-muted"
      );

      summary.dataset.summary = "";
      participantsCard.appendChild(summary);

      const list = text("div");
      list.dataset.participants = "";
      participantsCard.appendChild(list);

      dashboard.appendChild(participantsCard);

      workspaceHost = stage;
      stage.appendChild(dashboard);
      main.append(navHost, stage);

      panel.append(
        header,
        main,
        text("div", "Ready", "lucy-status")
      );

      bubble = text("button", "L");
      bubble.id = "lucy-bubble";
      bubble.type = "button";
      bubble.title = "Restore Lucy";
      bubble.setAttribute("aria-label", "Restore Lucy window");
      bubble.hidden = true;

      document.body.append(panel, bubble);

      // Restore both independent drag positions, but always begin minimised.
      restoreUiPosition("panel", panel);
      restoreUiPosition("bubble", bubble);

      makeDraggable(header, panel);
      makeDraggable(bubble, bubble, () => setMinimized(false));

      renderDashboard();
      updateConnectionStatus();
      setMinimized(true);
    }

    function stop() {
      if (stopped) return;

      // Notify connected listeners before disabling outgoing messages.
      for (const item of participants.values()) {
        if (item.online) {
          sendPacket({
            kind: "goodbye",
            to: item.id,
            metadata: { role: "puppeteer" }
          });
        }
      }

      stopped = true;

      stopHeartbeat();

      if (unsubscribeTransport) {
        try {
          unsubscribeTransport();
        } catch (error) {
          console.warn("[Puppet Client Puppeteer] Transport cleanup failed:", error);
        }
      }

      unsubscribeTransport = null;
      transport = null;

      for (const request of pending.values()) {
        clearTimeout(request.timer);
      }

      pending.clear();

      for (const entry of [...features.values()]) {
        unregisterFeature(entry.id);
      }

      for (const cleanup of dragCleanup) {
        try {
          cleanup();
        } catch (error) {
          console.warn("[Puppet Client Puppeteer] UI cleanup failed:", error);
        }
      }

      dragCleanup = [];

      panel?.remove();
      bubble?.remove();
      document.getElementById("lucy-core-style")?.remove();

      responseListeners.clear();
      statusListeners.clear();
      selectionListeners.clear();

      participants.clear();
      selectedId = null;

      if (ROOT.LucyDOM === api) {
        delete ROOT.LucyDOM;
      }
    }

    const api = Object.freeze({
      get id() { return controllerId; },
      protocol: PROTOCOL,

      registerFeature,
      unregisterFeature,

      getSelectedParticipant: () =>
        selectedId && participants.has(selectedId)
          ? {
              ...participants.get(selectedId),
              metadata: { ...participants.get(selectedId).metadata }
            }
          : null,

      getParticipants: participantSnapshot,

      selectParticipant: id => {
        const key = String(id);
        const item = participants.get(key);

        if (!item || !item.online || !participantIsAuthorized(key)) return false;

        setSelected(key);
        renderDashboard();

        return true;
      },

      sendCommand: (command, payload, participantId) =>
        sendCommand(command, payload, participantId),

      onResponse,
      onParticipantStatus,
      onSelectionChange,

      updateParticipant,
      setParticipantStatus,
      createWorkspace,

      attachTransport: setTransport,
      getTransport: () => transport,
      setIdentity,
      setAuthorization,
      setUiPositions,

      minimize: () => setMinimized(true),
      restore: () => { if (!sealed) setMinimized(false); },
      setSealed,

      stop,

      getFeatureIds: () => [...features.keys()]
    });

    if (typeof document !== "undefined") {
      buildUI();
    }

    if (options.transport) {
      setTransport(options.transport);
    }

    return api;
  }

  ROOT.LucyDOMCore = Object.freeze({
    create,
    createMemoryTransportPair,
    protocol: PROTOCOL
  });

  // Preserve the existing automatic controller creation behavior.
  if (typeof document !== "undefined" && !ROOT.LucyDOM) {
    ROOT.LucyDOM = create();
  }
})();
