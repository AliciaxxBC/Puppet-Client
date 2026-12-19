
/* Puppet Client Puppeteer UI Core: Puppeteer role UI, feature registry and transport protocol.
 * Load before Puppeteer UI-Features.js. No platform-specific APIs are used here.
 */
(() => {
  "use strict";

  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const LAYER_API = ROOT.PuppetClientLayers || {};
  const PANEL_Z = Number(LAYER_API.PANEL) || 2147483300;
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
              for (const puppet of [...other.listeners]) {
                try {
                  puppet(copy);
                } catch (error) {
                  console.error("[Puppet Client Puppeteer] Memory transport puppet error:", error);
                }
              }
            }
          });

          return true;
        },

        subscribe(puppet) {
          if (typeof puppet !== "function") {
            throw new TypeError("Transport puppet must be a function.");
          }

          listeners.add(puppet);
          return () => listeners.delete(puppet);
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
      puppeteer: endpoints[0],
      puppet: endpoints[1]
    };
  }

  function create(options = {}) {
    let puppeteerId = String(
      options.id || `puppeteer-${Math.random().toString(36).slice(2, 9)}`
    );

    const features = new Map();
    const participants = new Map();
    const responseListeners = new Set();
    const statusListeners = new Set();
    const selectionListeners = new Set();
    const pending = new Map();

    const requestTimeoutMs = Math.max(
      1000,
      Number(options.requestTimeoutMs) || 15000
    );

    let selectedId = null;
    let rememberedPeerId = null;
    const actionGates = new Map();
    let gateTickTimer = null;
    let transport = null;
    let unsubscribeTransport = null;
    let stopped = false;
    let sealed = false;
    let locallyBlocked = false;
    let domBlocked = false;
    let authorizeParticipant = typeof options.authorizeParticipant === "function"
      ? options.authorizeParticipant : () => false;
    let requestSequence = 0;

    let panel;
    let bubble;
    let workspaceHost;
    let navHost;
    let navHome;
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
        console.error("[Puppet Client Puppeteer] Puppet error:", error);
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
      restoreRememberedSelection();
      renderDashboard();
      return true;
    }

    function setSealed(value) {
      const nextSealed = value === true;
      const changed = sealed !== nextSealed;
      sealed = nextSealed;
      if (sealed) {
        // A seal is the only state that hides both the panel and its bubble.
        minimized = true;
        selectedId = null;
        clearAllActionGates();
        if (panel) panel.hidden = true;
        if (bubble) bubble.hidden = true;
        renderDashboard();
        return true;
      }
      // Unseal by restoring the normal minimised bubble only on the actual
      // sealed -> unsealed transition. Repeated account saves must not keep
      // collapsing a panel the player has deliberately opened.
      if (changed) setMinimized(true);
      restoreRememberedSelection();
      renderDashboard();
      return false;
    }

    function setDomBlocked(value) {
      const nextBlocked = value === true;
      const changed = domBlocked !== nextBlocked;
      domBlocked = nextBlocked;
      if (domBlocked) {
        if (selectedId !== null) setSelected(null);
        clearAllActionGates();
        for (const request of pending.values()) clearTimeout(request.timer);
        pending.clear();
      } else {
        restoreRememberedSelection();
      }
      applyDomBlockVisibility();
      renderDashboard();
      return changed;
    }

    // A Dom Client block removes all Dom-side navigation and workspaces.
    // Only the Puppet-side Tethering tab stays visible until the block clears.
    function applyDomBlockVisibility() {
      if (!dashboard) return;
      if (domBlocked) {
        let active = activeFeature;
        const tether = features.get("tethering");
        if (tether) {
          active = "tethering";
        } else if (active !== "tethering") {
          active = "dashboard";
        }
        activeFeature = active;
        if (navHost) {
          for (const button of navHost.querySelectorAll("button[data-feature]")) {
            const featureId = button.dataset.feature;
            button.hidden = featureId !== "tethering";
            button.classList.toggle("active", featureId === active);
          }
        }
        dashboard.hidden = true;
        for (const feature of features.values()) {
          if (feature.id === "tethering") {
            feature.nav.hidden = false;
            feature.workspace.hidden = false;
          } else {
            feature.nav.hidden = true;
            feature.workspace.hidden = true;
          }
        }
        return;
      }
      if (navHome) navHome.hidden = false;
      if (navHost) {
        for (const button of navHost.querySelectorAll("button[data-feature]")) {
          button.hidden = false;
          button.classList.toggle("active", button.dataset.feature === activeFeature);
        }
      }
      dashboard.hidden = activeFeature !== "dashboard";
      for (const feature of features.values()) {
        feature.nav.hidden = false;
        feature.workspace.hidden = feature.id !== activeFeature;
      }
    }

    function setBlocked(value) {
      const nextBlocked = value === true;
      const changed = locallyBlocked !== nextBlocked;
      locallyBlocked = nextBlocked;
      if (locallyBlocked) {
        minimized = true;
        selectedId = null;
        clearAllActionGates();
        if (panel) panel.hidden = true;
        if (bubble) bubble.hidden = true;
        renderDashboard();
        return true;
      }
      if (changed) setMinimized(true);
      restoreRememberedSelection();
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

    function syncBondedParticipants(records) {
      if (!Array.isArray(records)) throw new TypeError("Bonded Puppet records must be an array.");
      const next = new Map();
      for (const record of records) {
        if (!record || typeof record !== "object") continue;
        const numericId = Number(record.memberNumber ?? record.id);
        if (!Number.isSafeInteger(numericId) || numericId <= 0) continue;
        const id = String(numericId);
        if (!participantIsAuthorized(id)) continue;
        const previous = participants.get(id);
        const label = String(record.name || record.label || previous?.label || id).trim().slice(0, 80) || id;
        next.set(id, {
          id, label, bonded: true,
          lastResponse: previous?.lastResponse || "Mutually verified tether",
          metadata: { ...(previous?.metadata || {}), role: "puppet" }
        });
      }
      for (const [id, previous] of participants) {
        if (next.has(id)) continue;
        for (const [requestId, request] of pending) {
          if (String(request.packet.to) !== id) continue;
          clearTimeout(request.timer);
          pending.delete(requestId);
          emitResponse({
            protocol: PROTOCOL, version: MESSAGE_VERSION, kind: "response",
            from: id, to: puppeteerId, requestId,
            feature: request.packet.feature, command: request.packet.command,
            status: "error", result: null,
            error: { code: "BOND_REVOKED", message: "The mutually verified Puppet tether no longer exists." }
          });
        }
        clearActionGate("release:" + id);
        clearActionGate("transfer:" + id);
        notifyStatus({ ...previous, bonded: false, lastResponse: "Relationship no longer verified" });
      }
      participants.clear();
      for (const item of next.values()) {
        participants.set(item.id, item);
        notifyStatus({ ...item, metadata: { ...item.metadata } });
      }
      if (selectedId && !participants.has(selectedId)) setSelected(null);
      restoreRememberedSelection();
      renderDashboard();
      return participantSnapshot();
    }

    function updateParticipant(id, patch = {}) {
      const key = idFor(id);

      if (!key || key === "undefined" || key === "null") {
        throw new TypeError("Participant id is required.");
      }

      const previous = participants.get(key) || {
        id: key,
        bonded: false,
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

    function setSelected(id, options = {}) {
      const key = id == null ? null : String(id);

      if (key === selectedId) return;

      selectedId = key;
      if (key && options.remember !== false) rememberControlledPeer(key);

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
            "Response received"
        });
      }
    }

    function receive(packet) {
      if (stopped || !packet || packet.protocol !== PROTOCOL ||
          packet.version !== MESSAGE_VERSION ||
          (packet.kind !== "response" && packet.kind !== "presence")) return;
      if (packet.to && String(packet.to) !== puppeteerId) return;
      const sender = String(packet.from || "");
      if (!sender || sender === puppeteerId || sender === "undefined") return;
      if (!participantIsAuthorized(sender)) {
        participants.delete(sender);
        if (selectedId === sender) setSelected(null);
        renderDashboard();
        return;
      }
      if (packet.kind === "presence") {
        if (!participants.has(sender)) return;
        const metadata = packet.metadata;
        if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return;
        updateParticipant(sender, { metadata: { ...metadata } });
        return;
      }
      const requestId = packet.requestId == null ? "" : String(packet.requestId);
      if (!requestId) return;
      const request = pending.get(requestId);
      if (!request || String(request.packet.to) !== sender) return;
      if (String(packet.to || "") !== puppeteerId ||
          String(packet.feature || "") !== request.packet.feature ||
          String(packet.command || "") !== request.packet.command ||
          !participants.has(sender)) return;
      clearTimeout(request.timer);
      pending.delete(requestId);
      emitResponse(packet);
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
          from: puppeteerId,
          sentAt: Date.now()
        });
      } catch (error) {
        console.error("[Puppet Client Puppeteer] Transport send failed:", error);
        return false;
      }
    }

    function setIdentity(nextId) {
      const value = String(nextId ?? "").trim();
      if (!/^[1-9][0-9]*$/.test(value)) {
        throw new TypeError("Puppeteer identity must be a positive Bondage Club member number.");
      }
      if (transport) {
        throw new Error("Puppeteer identity cannot change while its transport is attached.");
      }
      if (puppeteerId === value) return false;
      puppeteerId = value;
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
        throw new Error("Cannot attach a transport to a stopped Puppet Client Puppeteer.");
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

      if (unsubscribeTransport) {
        try {
          unsubscribeTransport();
        } catch (error) {
          console.warn("[Puppet Client Puppeteer] Previous transport cleanup failed:", error);
        }
      }

      transport = nextTransport || null;
      unsubscribeTransport = nextUnsubscribe;

      updateConnectionStatus();
      return true;
    }

    function sendCommand(
      command,
      payload = {},
      participantId = selectedId,
      featureId = ""
    ) {
      if (locallyBlocked) {
        throw new Error("Block Puppeteer is enabled on this account.");
      }
      if (domBlocked) {
        throw new Error("Your Puppeteer has blocked your Dom Client.");
      }
      if (sealed) {
        throw new Error("Puppeteer controls are sealed on this account.");
      }
      if (!participantId) {
        throw new Error("Select a Puppet before sending a command.");
      }
      if (!participantIsAuthorized(participantId)) {
        throw new Error("Control is allowed only for a verified Puppet tether.");
      }

      const peer = participants.get(String(participantId));
      if (!peer || !peer.bonded || !participantIsAuthorized(participantId)) {
        throw new Error("Control is allowed only for a mutually verified Puppet tether.");
      }

      if (typeof command !== "string" || !command.trim()) {
        throw new TypeError("Command name is required.");
      }

      const normalizedCommand = command.trim();
      const normalizedFeature = String(featureId || "");
      rememberControlledPeer(participantId);

      const requestId =
        `${puppeteerId}:${Date.now().toString(36)}:${++requestSequence}`;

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
          to: puppeteerId,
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

    function activeAccountStore() {
      const store = ROOT.PuppetClientAccountStore;
      const member = Number(ROOT.Player?.MemberNumber);
      return store && Number.isSafeInteger(member) && member > 0 &&
        store.memberNumber === String(member) ? store : null;
    }

    function readRememberedPeer() {
      const store = activeAccountStore();
      try {
        const stored = store && typeof store.getLastControlledPeer === "function"
          ? store.getLastControlledPeer() : null;
        if (stored) return String(stored);
      } catch (error) {
        console.warn("[Puppet Client] Could not read the last controlled participant.", error);
      }
      return rememberedPeerId;
    }

    function rememberControlledPeer(id) {
      const key = id == null ? null : String(id);
      if (!key) return;
      rememberedPeerId = key;
      const store = activeAccountStore();
      try {
        if (store && typeof store.setLastControlledPeer === "function") {
          store.setLastControlledPeer(key);
        }
      } catch (error) {
        console.warn("[Puppet Client] Could not persist the last controlled participant.", error);
      }
    }

    function restoreRememberedSelection() {
      if (stopped || sealed || locallyBlocked || domBlocked) return false;
      if (selectedId && participants.has(selectedId) && participantIsAuthorized(selectedId)) {
        return true;
      }
      const candidate = readRememberedPeer();
      if (!candidate) return false;
      const item = participants.get(candidate);
      if (!item || !item.bonded || !participantIsAuthorized(candidate)) return false;
      setSelected(candidate, { remember: false });
      return true;
    }

    function clearActionGate(key) {
      const gate = actionGates.get(key);
      if (!gate) return;
      if (gate.timer) clearTimeout(gate.timer);
      actionGates.delete(key);
    }

    function clearAllActionGates() {
      for (const key of [...actionGates.keys()]) clearActionGate(key);
      if (gateTickTimer) {
        clearTimeout(gateTickTimer);
        gateTickTimer = null;
      }
    }

    function paintActionGate(gate, button) {
      gate.button = button;
      if (!button) return;
      const remaining = gate.readyAt - Date.now();
      if (remaining > 0) {
        button.disabled = true;
        button.textContent = gate.label + " (" + Math.ceil(remaining / 1000) + ")";
      } else {
        button.disabled = !!gate.baseDisabled;
        button.textContent = gate.readyLabel;
      }
    }

    function tickActionGates() {
      gateTickTimer = null;
      if (stopped) return;
      let waiting = false;
      const nowMs = Date.now();
      for (const [key, gate] of [...actionGates]) {
        if (nowMs - gate.startedAt > 60000) {
          clearActionGate(key);
          if (gate.button) {
            gate.button.disabled = !!gate.baseDisabled;
            gate.button.textContent = gate.label;
          }
          continue;
        }
        if (gate.readyAt > nowMs) waiting = true;
        paintActionGate(gate, gate.button);
      }
      if (waiting) gateTickTimer = setTimeout(tickActionGates, 200);
    }

    function bindConfirmButton(button, kind, peerId, label, readyLabel, baseDisabled, run) {
      const key = kind + ":" + String(peerId);
      const existing = actionGates.get(key);
      if (existing) {
        existing.label = label;
        existing.readyLabel = readyLabel;
        existing.baseDisabled = baseDisabled;
        existing.run = run;
        paintActionGate(existing, button);
      } else {
        button.textContent = label;
        button.disabled = !!baseDisabled;
      }
      button.addEventListener("click", () => {
        if (button.disabled || stopped) return;
        const nowMs = Date.now();
        const gate = actionGates.get(key);
        if (!gate) {
          const next = {
            startedAt: nowMs, readyAt: nowMs + 3000,
            label, readyLabel, button, baseDisabled, run
          };
          actionGates.set(key, next);
          paintActionGate(next, button);
          if (!gateTickTimer) gateTickTimer = setTimeout(tickActionGates, 200);
          return;
        }
        if (nowMs < gate.readyAt) return;
        clearActionGate(key);
        gate.run(gate.startedAt);
      });
    }

    function readSettings(featureId, participantId = selectedId) {
      const store = activeAccountStore();
      if (!store || !participantId) return {};
      try {
        return store.getControlSettings(featureId, participantId);
      } catch (error) {
        console.warn("[Puppet Client] Could not read saved control settings.", error);
        return {};
      }
    }

    function writeSetting(featureId, key, value, participantId = selectedId) {
      if (!participantId) {
        throw new Error("Select a participant before saving control settings.");
      }
      const store = activeAccountStore();
      if (!store || typeof store.setControlSettings !== "function") {
        throw new Error("The current account store is unavailable; control settings were not saved.");
      }
      const settings = readSettings(featureId, participantId);
      settings[key] = value;
      store.setControlSettings(featureId, participantId, settings);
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
            throw new TypeError("Response puppet must be a function.");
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
          createWorkspace,

        getSetting: (key, fallback, participantId = selectedId) => {
          const settings = readSettings(featureId, participantId);
          return own(settings, key) ? settings[key] : fallback;
        },

        setSetting: (key, value, participantId = selectedId) =>
          writeSetting(featureId, key, value, participantId),

        getLibrary: () => {
          const store = activeAccountStore();
          if (!store || typeof store.getControlLibrary !== "function") return null;
          try {
            return store.getControlLibrary(featureId);
          } catch (error) {
            console.warn("[Puppet Client] Could not read saved control library.", error);
            return null;
          }
        },

        setLibrary: value => {
          const store = activeAccountStore();
          if (!store || typeof store.setControlLibrary !== "function") {
            throw new Error("The current account store is unavailable; the saved list was not changed.");
          }
          store.setControlLibrary(featureId, value);
          return value;
        },

        setStatus: message => {
          if (statusLine) statusLine.textContent = String(message);
        }
      });
    }

    function onResponse(callback) {
      if (typeof callback !== "function") {
        throw new TypeError("Response puppet must be a function.");
      }

      responseListeners.add(callback);
      return () => responseListeners.delete(callback);
    }

    function onParticipantStatus(callback) {
      if (typeof callback !== "function") {
        throw new TypeError("Status puppet must be a function.");
      }

      statusListeners.add(callback);
      return () => statusListeners.delete(callback);
    }

    function onSelectionChange(callback) {
      if (typeof callback !== "function") {
        throw new TypeError("Selection puppet must be a function.");
      }

      selectionListeners.add(callback);
      return () => selectionListeners.delete(callback);
    }

    function activateFeature(id) {
      let target = id;
      if (domBlocked && target !== "tethering") {
        // Stale navigation references cannot reopen Dom-only views.
        target = features.has("tethering") ? "tethering" : "dashboard";
      }
      activeFeature = target;

      for (const button of navHost.querySelectorAll("button[data-feature]")) {
        button.classList.toggle(
          "active",
          button.dataset.feature === target
        );
      }

      dashboard.hidden = target !== "dashboard" || domBlocked;

      for (const feature of features.values()) {
        const domOnlyHidden = domBlocked && feature.id !== "tethering";
        feature.workspace.hidden = domOnlyHidden || feature.id !== target;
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

      const workspace = text("section", undefined, "pc-workspace");
      workspace.id = `pc-workspace-${definition.id}`;
      workspace.setAttribute(
        "aria-label",
        definition.title || definition.id
      );

      const nav = text(
        "button",
        definition.title || definition.id,
        "pc-nav-button"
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
      if (domBlocked && definition.id !== "tethering") {
        nav.hidden = true;
        workspace.hidden = true;
        applyDomBlockVisibility();
      }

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
        activateFeature(domBlocked ? "tethering" : "dashboard");
      }
      if (domBlocked) applyDomBlockVisibility();

      return true;
    }

    function renderDashboard() {
      if (!dashboard) return;
      const total = participants.size;
      const summary = dashboard.querySelector("[data-summary]");
      const list = dashboard.querySelector("[data-participants]");
      if (!summary || !list) return;
      if (domBlocked) {
        // The whole Dom dashboard is hidden while blocked. Clear stale rows
        // so no Dom controls remain in the DOM or through old references.
        summary.textContent = "Dom Client blocked by your Puppeteer";
        list.replaceChildren();
        if (selectedId !== null) setSelected(null);
        return;
      }
      summary.textContent = total + (total === 1 ? " tethered Puppet" : " tethered Puppets");
      list.replaceChildren();
      if (!total) list.appendChild(text(
        "p", "No mutually verified Puppet tethers yet. Open the Tethering tab to send a tether request.", "pc-muted"
      ));
      for (const peer of [...participants.values()].sort((a, b) =>
        String(a.label || a.id).localeCompare(String(b.label || b.id))
      )) {
        const card = text("article", undefined, `pc-peer${selectedId === peer.id ? " selected" : ""}`);
        const row = text("div", undefined, "pc-peer-row");
        const name = text("strong", peer.label || peer.id);
        row.append(name, text("span", peer.bonded ? "ACTIVE" : "RELEASED", "pc-online"));
        card.appendChild(row);
        card.appendChild(text("p", `User ID ${peer.id} · ${peer.lastResponse || "Last sync: mutually verified tether"}`, "pc-muted"));
        const controls = text("div", undefined, "pbd-actions");
        const select = text("button", selectedId === peer.id ? "Selected" : "View Puppet", "pc-button");
        select.type = "button";
        select.disabled = domBlocked || !peer.bonded || !participantIsAuthorized(peer.id);
        select.addEventListener("click", () => {
          setSelected(peer.id);
          renderDashboard();
          updateSelectionLabel();
        });
        const swap = text("button", "Transfer Control", "pc-button");
        swap.type = "button";
        const swapDisabled = domBlocked || !peer.bonded || !participantIsAuthorized(peer.id);
        bindConfirmButton(swap, "transfer", peer.id, "Transfer Control", "Confirm Transfer",
          swapDisabled, startedAt => {
            try {
              const result = ROOT.PuppetBondSession?.handleAction?.({
                type: "transfer", puppetMemberNumber: Number(peer.id), initiatedAt: startedAt
              });
              if (result && result.ok === false && statusLine) statusLine.textContent = result.message || "Transfer Control was rejected.";
            } catch (error) {
              console.warn("[Puppet Client] Transfer Control failed:", error);
            }
          });
        const release = text("button", "Release", "pc-button");
        release.type = "button";
        const releaseDisabled = domBlocked || !peer.bonded || !participantIsAuthorized(peer.id);
        bindConfirmButton(release, "release", peer.id, "Release", "Confirm Release",
          releaseDisabled, startedAt => {
            try {
              const result = ROOT.PuppetBondSession?.handleAction?.({
                type: "release", puppetMemberNumber: Number(peer.id), initiatedAt: startedAt
              });
              if (result && result.ok === false && statusLine) statusLine.textContent = result.message || "Release was rejected.";
            } catch (error) {
              console.warn("[Puppet Client] Release failed:", error);
            }
          });
        controls.append(select, swap, release);
        card.appendChild(controls);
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
        ? `${peer.label || peer.id} · mutually verified tether`
        : "No Puppet selected — press Open Control in Tethering";
    }

    function updateConnectionStatus() {
      if (!statusLine) return;

      statusLine.textContent = transport
        ? "PUPPET/1 transport ready · tethered Puppet list"
        : "No transport connected";
    }

    function setMinimized(value) {
      if (sealed || locallyBlocked) {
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
      style.id = "pc-core-style";

      style.textContent = `
        #pc-puppeteer{position:fixed;z-index:${PANEL_Z};left:50%;top:10vh;transform:translateX(-50%);width:min(760px,94vw);height:min(760px,82vh);min-height:360px;display:flex;flex-direction:column;overflow:hidden;background:#0b080c;color:#f8eaf2;border:1px solid #e85a9e;border-radius:16px;box-shadow:0 12px 50px #000b,0 0 28px #e85a9e33;font:14px/1.45 system-ui,Segoe UI,sans-serif}
        #pc-puppeteer[hidden],#pc-bubble[hidden],#pc-puppeteer [hidden]{display:none}#pc-puppeteer *{box-sizing:border-box}#pc-head{display:flex;align-items:center;justify-content:space-between;padding:13px 16px;background:#160e16;border-bottom:1px solid #48243a;cursor:move;touch-action:none;user-select:none}#pc-brand{font-weight:800;letter-spacing:2px;color:#ff8fc6}#pc-subtitle{font-size:11px;color:#a9909e}#pc-main{min-height:0;flex:1;display:grid;grid-template-columns:170px 1fr}#pc-nav{padding:12px 9px;background:#100b11;border-right:1px solid #382132;overflow:auto}.pc-nav-button{width:100%;text-align:left;background:transparent;color:#cbb6c3;border:1px solid transparent;border-radius:8px;padding:9px 10px;margin:2px 0;cursor:pointer}.pc-nav-button:hover,.pc-nav-button.active{color:#ffd2e8;background:#2a1423;border-color:#824365}.pc-nav-button.active{box-shadow:inset 2px 0 #ff77ba}#pc-stage{min-width:0;overflow:auto;padding:17px;scrollbar-color:#884365 #120d12}.pc-workspace[hidden]{display:none}.pc-card{background:#151017;border:1px solid #48273b;border-radius:12px;padding:14px;margin-bottom:12px}.pc-title{font-size:18px;color:#ff9bcc;margin:0 0 8px}.pc-muted{color:#bba5b3;font-size:12px;margin:5px 0}.pc-status{color:#ffb5d8;font-size:11px;padding:8px 14px;border-top:1px solid #382132}.pc-peer{background:#1b121b;border:1px solid #48273b;border-radius:10px;padding:12px;margin:8px 0}.pc-peer.selected{border-color:#f47cb6;background:#271522}.pc-peer-row{display:flex;justify-content:space-between;align-items:center;gap:8px}.pc-online{color:#ff8fc6;font-size:10px;font-weight:800}.pc-offline{color:#92818b;font-size:10px;font-weight:800}.pc-button{background:#291522;color:#ffc1df;border:1px solid #985075;border-radius:7px;padding:8px 11px;cursor:pointer;font-weight:700}.pc-button:hover:not(:disabled){background:#451b33;border-color:#ff8fc6}.pc-button:disabled{opacity:.45;cursor:not-allowed}.pc-field{display:grid;gap:6px;margin:12px 0}.pc-field input,.pc-field textarea{background:#100c11;color:#ffe4f1;border:1px solid #68415a;border-radius:7px;padding:8px}.pc-result{white-space:pre-wrap;overflow-wrap:anywhere;color:#f7d8e8;background:#100b11;border-radius:7px;padding:10px;min-height:38px}#pc-bubble{position:fixed;z-index:${PANEL_Z + 1};right:26px;bottom:26px;width:44px;height:44px;border-radius:50%;display:grid;place-items:center;background:#100b11;border:2px solid #f47cb6;color:#ff8fc6;font:bold 21px system-ui;box-shadow:0 0 22px #ef6da555;cursor:grab;touch-action:none;user-select:none}@media(max-width:560px){#pc-main{grid-template-columns:112px 1fr}#pc-stage{padding:10px}#pc-head{padding:10px}}
      `;

      document.head.appendChild(style);

      panel = text("div");
      panel.id = "pc-puppeteer";
      panel.tabIndex = -1;

      const header = text("header");
      header.id = "pc-head";

      const brand = document.createElement("div");

      brand.append(
        text("div", options.title || "PUPPET CLIENT · PUPPETEER", "")
      );

      brand.firstChild.id = "pc-brand";

      brand.appendChild(
        text("div", options.subtitle || "MODULAR CLIENT FRAMEWORK", "")
      );

      brand.lastChild.id = "pc-subtitle";

      const minimize = text("button", "—", "pc-button");
      minimize.type = "button";
      minimize.title = "Minimize";
      minimize.addEventListener("click", () => setMinimized(true));

      header.append(brand, minimize);

      const main = text("div");
      main.id = "pc-main";

      navHost = text("nav");
      navHost.id = "pc-nav";
      navHost.setAttribute("aria-label", "Feature navigation");

      const home = text(
        "button",
        "Dashboard",
        "pc-nav-button active"
      );

      home.type = "button";
      home.dataset.feature = "dashboard";
      home.addEventListener("click", () => {
        activateFeature("dashboard");
      });
      navHome = home;

      navHost.appendChild(home);

      const stage = text("div");
      stage.id = "pc-stage";

      dashboard = text("section", undefined, "pc-workspace");
      dashboard.setAttribute("aria-label", "Dashboard");

      dashboard.appendChild(
        text("h1", "Dashboard", "pc-title")
      );

      dashboard.appendChild(
        text(
          "p",
          "Mutually verified Puppet tethers and selection.",
          "pc-muted"
        )
      );

      const connection = text("div", undefined, "pc-card");
      connection.appendChild(text("strong", "Connection"));

      statusLine = text(
        "p",
        "No transport connected",
        "pc-muted"
      );

      statusLine.dataset.connectionStatus = "";
      connection.appendChild(statusLine);
      dashboard.appendChild(connection);

      const selection = text("div", undefined, "pc-card");
      selection.appendChild(text("strong", "Selected participant"));

      selection.appendChild(
        text("p", "No Puppet selected — press Open Control in Tethering", "pc-muted")
      );

      selection.lastChild.dataset.selection = "";
      dashboard.appendChild(selection);

      const participantsCard = text("div", undefined, "pc-card");

      participantsCard.appendChild(
        text("strong", "Tethered Puppets", "pc-title")
      );

      const summary = text(
        "p",
        "0 tethered Puppets",
        "pc-muted"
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
        text("div", "Ready", "pc-status")
      );

      bubble = text("button", "P");
      bubble.id = "pc-bubble";
      bubble.type = "button";
      bubble.title = "Restore Puppet Client";
      bubble.setAttribute("aria-label", "Restore Puppet Client window");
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
      console.info("[Puppet Client] Puppeteer panel created in minimised form.");
    }

    function stop() {
      if (stopped) return;

      stopped = true;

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
      clearAllActionGates();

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
      document.getElementById("pc-core-style")?.remove();

      responseListeners.clear();
      statusListeners.clear();
      selectionListeners.clear();

      participants.clear();
      selectedId = null;

      if (ROOT.PuppetClientPuppeteer === api) {
        delete ROOT.PuppetClientPuppeteer;
      }
    }

    const api = Object.freeze({
      get id() { return puppeteerId; },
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
      syncBondedParticipants,

      selectParticipant: id => {
        const key = String(id);
        const item = participants.get(key);

        if (domBlocked || !item || !item.bonded || !participantIsAuthorized(key)) return false;

        setSelected(key);
        renderDashboard();

        return true;
      },

      // Selects the exact eligible participant and opens the requested
      // workspace in one synchronous operation, so the target is set before
      // the Control view becomes visible.
      selectParticipantAndOpen: (id, featureId = "control") => {
        const key = String(id);
        const item = participants.get(key);
        const target = String(featureId || "control");

        if (stopped || sealed || locallyBlocked || domBlocked) return false;
        if (!item || !item.bonded || !participantIsAuthorized(key)) return false;
        if (target !== "dashboard" && !features.has(target)) return false;

        setSelected(key);
        renderDashboard();
        activateFeature(target);
        if (minimized) setMinimized(false);

        return true;
      },

      getActiveFeature: () => activeFeature,

      sendCommand: (command, payload, participantId) =>
        sendCommand(command, payload, participantId),

      onResponse,
      onParticipantStatus,
      onSelectionChange,

      updateParticipant,
      createWorkspace,

      attachTransport: setTransport,
      getTransport: () => transport,
      setIdentity,
      setAuthorization,
      setUiPositions,

      minimize: () => setMinimized(true),
      restore: () => { if (!sealed && !locallyBlocked) setMinimized(false); },
      setSealed,
      setDomBlocked,
      get domBlocked() { return domBlocked; },
      setBlocked,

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

  ROOT.PuppetClientPuppeteerCore = Object.freeze({
    create,
    createMemoryTransportPair,
    protocol: PROTOCOL
  });

  // Preserve the existing automatic puppeteer creation behavior.
  if (typeof document !== "undefined" && !ROOT.PuppetClientPuppeteer) {
    ROOT.PuppetClientPuppeteer = create();
  }
})();
