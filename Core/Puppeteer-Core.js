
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
    const Controls = ROOT.PuppetClientControls || null;
    const lastControlRequests = new Map();
    const lastControlSyncAt = new Map();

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
    let controlsRestricted = false;
    let authorizeParticipant = typeof options.authorizeParticipant === "function"
      ? options.authorizeParticipant : () => false;
    let requestSequence = 0;

    let panel;
    let bubble;
    let workspaceHost;
    let navHost;
    let navHome;
    let dashboard;
    let restrictionNotice;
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

    // Consensual restriction: the Puppet's own client enforces this locally.
    // Ordinary Dom controls stop sending commands; Tethering and Safeword stay.
    function setControlsRestricted(value) {
      const nextRestricted = value === true;
      const changed = controlsRestricted !== nextRestricted;
      controlsRestricted = nextRestricted;
      if (restrictionNotice) {
        restrictionNotice.hidden = !controlsRestricted;
      }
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
        cancelPendingForPeer(id, "BOND_REVOKED");
        clearActionGate("release:" + id);
        clearActionGate("transfer:" + id);
        notifyStatus({ ...previous, bonded: false, lastResponse: "Relationship no longer verified" });
      }
      participants.clear();
      for (const item of next.values()) {
        participants.set(item.id, item);
        notifyStatus({ ...item, metadata: { ...item.metadata } });
      }
      // Fetch the Puppet's authoritative control records when it becomes
      // reachable. Repeated notifications are throttled; state exchange is
      // revision-aware and never overwrites a newer requested revision.
      for (const item of next.values()) {
        syncControlsForParticipant(item.id);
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
        // An automatic Puppet-side timer expiry advances the authoritative
        // control record to a disabled tombstone revision. Fetch the snapshot
        // immediately so the next user command uses a newer revision and a
        // delayed command cannot reapply blindness after expiry.
        if (metadata.blindnessTimer && metadata.blindnessTimer.status === "expired") {
          syncControlsForParticipant(sender, true);
        }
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
      if (request.controlRevision != null &&
          (packet.controlRevision == null ||
            Number(packet.controlRevision) !== Number(request.controlRevision))) return;
      if (request.timer) clearTimeout(request.timer);
      pending.delete(requestId);
      if (request.controlSync) {
        applyControlSnapshot(sender, packet.result);
      } else if (request.persistent) {
        requestedControlCompleted(request, sender, packet);
      }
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
      controlsRestricted = false;
      if (restrictionNotice) restrictionNotice.hidden = true;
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

    function cloneData(value) {
      try { return value == null ? value : JSON.parse(JSON.stringify(value)); }
      catch { return null; }
    }

    function nextRequestId() {
      return `${puppeteerId}:${Date.now().toString(36)}:${++requestSequence}`;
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
      if (controlsRestricted) {
        throw new Error("Your Puppeteer has restricted your controls. Safeword and Tethering remain available.");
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
      const targetId = String(participantId);
      rememberControlledPeer(targetId);

      const spec = Controls ? Controls.classifyCommand(normalizedCommand) : null;
      const requestId = nextRequestId();
      const packet = {
        kind: "command",
        to: targetId,
        requestId,
        feature: normalizedFeature,
        command: normalizedCommand,
        payload
      };
      const session = ROOT.PuppetBondSession;
      let requestedRecord = null;
      let store = null;
      let queued = false;

      if (spec && spec.persistent) {
        store = activeAccountStore();
        if (!Controls || !store || typeof store.saveRequestedControl !== "function") {
          throw new Error("The account control store is unavailable; the change was not sent.");
        }
        const relation = Controls.requestedRelationshipFor(store, targetId);
        if (!relation.ok) {
          throw new Error("A saved mutually verified tether is required before changing a control.");
        }
        const existing = store.getRequestedControl(targetId, spec.controlId);
        const sameLineage = !!(existing && existing.relationshipId === relation.relationshipId);
        const revision = sameLineage ? existing.revision + 1 : 1;
        const effectivePayload = spec.action === "clear" ? {} : cloneData(payload);
        const enabled = Controls.effectiveEnabled(spec.controlId, effectivePayload, spec.action);
        requestedRecord = Controls.createRecord({
          controlId: spec.controlId,
          enabled,
          puppetAccountId: targetId,
          puppeteerAccountId: puppeteerId,
          relationshipId: relation.relationshipId,
          revision,
          updatedAt: Date.now(),
          updatedBy: puppeteerId,
          source: "puppeteer",
          status: "pending",
          payload: effectivePayload,
          applied: false,
          appliedAt: null,
          lastError: null,
          operationId: requestId
        });
        // Persist the requested revision before any network attempt. A UI
        // change is never treated as saved merely because it was clicked.
        store.saveRequestedControl(requestedRecord);
        packet.controlId = spec.controlId;
        packet.controlRevision = revision;
        packet.operationId = requestId;

        // A newer change for the same control supersedes the older queued
        // request; the old journal entry is removed because revisions are
        // monotonic and the stale request can never win on the Puppet.
        const key = targetId + ":" + spec.controlId;
        const previousId = lastControlRequests.get(key);
        if (previousId && previousId !== requestId) {
          const old = pending.get(previousId);
          if (old) {
            if (old.timer) clearTimeout(old.timer);
            pending.delete(previousId);
          }
          try { session?.cancelControlCommand?.(previousId, targetId); } catch {}
        }
        lastControlRequests.set(key, requestId);

        if (session && typeof session.queueControlCommand === "function") {
          const queuedId = session.queueControlCommand({ requestId, puppetId: targetId, packet });
          if (!queuedId) {
            try {
              store.saveRequestedControl({
                ...requestedRecord, status: "failed", applied: false,
                lastError: "The control change could not be queued durably."
              });
            } catch {}
            throw new Error("The control change could not be queued durably.");
          }
          queued = true;
        }
      }

      const timer = setTimeout(() => {
        const request = pending.get(requestId);
        if (!request) return;
        request.timer = null;
        const synthetic = {
          protocol: PROTOCOL, version: MESSAGE_VERSION, kind: "response",
          from: request.packet.to, to: puppeteerId, requestId,
          feature: request.packet.feature, command: request.packet.command,
          status: "timeout", result: null,
          error: {
            code: "TIMEOUT",
            message: request.persistent
              ? "Saved and queued. The Puppet has not confirmed yet; delivery will retry automatically."
              : "No response before the request timed out."
          }
        };
        if (request.controlId) {
          synthetic.controlId = request.controlId;
          synthetic.controlRevision = request.controlRevision;
        }
        if (request.persistent) {
          // Keep the pending entry: a journal retry may still deliver and
          // confirm this exact revision later.
          request.timedOut = true;
          emitResponse(synthetic);
        } else {
          pending.delete(requestId);
          emitResponse(synthetic);
        }
      }, requestTimeoutMs);

      pending.set(requestId, {
        timer,
        packet,
        requestId,
        persistent: !!(spec && spec.persistent),
        controlId: requestedRecord ? requestedRecord.controlId : null,
        controlRevision: requestedRecord ? requestedRecord.revision : null,
        relationshipId: requestedRecord ? requestedRecord.relationshipId : null,
        queued
      });

      if (!sendPacket(packet)) {
        if (queued) {
          // Leave the pending entry and durable journal in place. The timeout
          // path will report the honest pending status if no confirmation arrives.
          emitResponse({
            protocol: PROTOCOL, version: MESSAGE_VERSION, kind: "response",
            from: targetId, to: puppeteerId, requestId,
            feature: normalizedFeature, command: normalizedCommand,
            status: "queued", result: null,
            controlId: requestedRecord?.controlId,
            controlRevision: requestedRecord?.revision,
            error: {
              code: "QUEUED",
              message: "Saved and queued for automatic delivery when the Puppet is reachable."
            }
          });
        } else {
          clearTimeout(timer);
          pending.delete(requestId);
          if (store && requestedRecord) {
            try {
              store.saveRequestedControl({
                ...requestedRecord, status: "failed", applied: false,
                lastError: "Transport could not send the command."
              });
            } catch {}
          }
          throw new Error("Transport could not send the command.");
        }
      }

      return requestId;
    }

    function requestedControlCompleted(request, sender, packet) {
      const session = ROOT.PuppetBondSession;
      try { session?.acknowledgeControlCommand?.(request.requestId, sender); } catch {}
      const store = activeAccountStore();
      if (!store || !Controls || !request.controlId) return;
      const current = store.getRequestedControl(sender, request.controlId);
      // A stale response must not overwrite a newer requested revision.
      if (!current || current.revision !== request.controlRevision ||
          current.operationId !== request.requestId) return;
      const ok = packet.status === "ok";
      const nowMs = Date.now();
      const next = {
        ...current,
        status: ok ? "confirmed" : "failed",
        applied: ok && current.enabled === true,
        appliedAt: ok && current.enabled === true ? nowMs : null,
        lastError: ok ? null : String(packet.error?.message || packet.status || "The Puppet rejected the change.").slice(0, 240)
      };
      try { store.saveRequestedControl(next); }
      catch (error) { console.warn("[Puppet Client] Could not record control result.", error); }
      try {
        store.appendControlHistory({
          id: "ch-resp-" + String(request.requestId).slice(0, 180),
          ts: nowMs,
          controlId: current.controlId,
          puppet: sender,
          puppeteer: puppeteerId,
          relationshipId: current.relationshipId,
          revision: current.revision,
          enabled: current.enabled,
          action: current.enabled ? "set" : "clear",
          status: next.status,
          operationId: current.operationId
        });
      } catch (error) {
        console.warn("[Puppet Client] Could not record control response history.", error);
      }
    }

    function applyControlSnapshot(sender, result) {
      const store = activeAccountStore();
      if (!store || !Controls || !result || !Array.isArray(result.controls)) return false;
      const relation = Controls.requestedRelationshipFor(store, sender);
      if (!relation.ok) return false;
      if (result.relationshipId && result.relationshipId !== relation.relationshipId) return false;
      let changed = false;
      for (const remote of result.controls) {
        if (!remote || !Controls.classifyCommand(remote.controlId + ".set", {
          controlId: remote.controlId, action: "set"
        })) continue;
        if (!Number.isSafeInteger(remote.revision) || remote.revision < 0) continue;
        if (remote.relationshipId && remote.relationshipId !== relation.relationshipId) continue;
        const existing = store.getRequestedControl(sender, remote.controlId);
        if (existing && existing.relationshipId === relation.relationshipId &&
            existing.revision > remote.revision) {
          // The Puppet is behind this Puppet's saved revision. The requested
          // record remains authoritative and the next user action or resync
          // will carry the newer revision.
          continue;
        }
        let next;
        try {
          next = Controls.createRecord({
            controlId: remote.controlId,
            enabled: remote.enabled === true,
            puppetAccountId: sender,
            puppeteerAccountId: puppeteerId,
            relationshipId: relation.relationshipId,
            revision: remote.revision,
            updatedAt: Number.isFinite(remote.updatedAt) ? remote.updatedAt : Date.now(),
            updatedBy: sender,
            source: "puppeteer",
            status: "confirmed",
            payload: cloneData(remote.payload) || {},
            applied: remote.applied === true,
            appliedAt: Number.isFinite(remote.appliedAt) ? remote.appliedAt : null,
            lastError: null,
            operationId: typeof remote.operationId === "string" ? remote.operationId :
              (existing && existing.operationId) || "sync-" + remote.controlId
          });
        } catch { continue; }
        if (existing && JSON.stringify(existing) === JSON.stringify(next)) continue;
        try {
          store.saveRequestedControl(next);
          changed = true;
        } catch (error) {
          // Same-revision divergence keeps the local record and reports it
          // through diagnostics rather than silently overwriting newer data.
          console.warn("[Puppet Client] Control snapshot could not be merged for " +
            remote.controlId + ":", error);
        }
      }
      if (changed) {
        notifyStatus({ ...(participants.get(String(sender)) || { id: String(sender), bonded: true }), metadata: {} });
      }
      return changed;
    }

    function syncControlsForParticipant(participantId, force = false) {
      if (stopped || !transport || !Controls) return false;
      const targetId = String(participantId);
      const peer = participants.get(targetId);
      if (!peer || !peer.bonded || !participantIsAuthorized(targetId)) return false;
      const current = Date.now();
      if (!force && current - (lastControlSyncAt.get(targetId) || 0) < 10000) return false;
      lastControlSyncAt.set(targetId, current);
      const requestId = nextRequestId();
      const packet = {
        kind: "command", to: targetId, requestId,
        feature: "control-sync", command: "controlState.get", payload: {}
      };
      const timer = setTimeout(() => {
        const request = pending.get(requestId);
        if (!request) return;
        pending.delete(requestId);
        emitResponse({
          protocol: PROTOCOL, version: MESSAGE_VERSION, kind: "response",
          from: targetId, to: puppeteerId, requestId,
          feature: "control-sync", command: "controlState.get",
          status: "timeout", result: null,
          error: { code: "TIMEOUT", message: "No control-state snapshot arrived." }
        });
      }, requestTimeoutMs);
      pending.set(requestId, { timer, packet, requestId, controlSync: true });
      if (!sendPacket(packet)) {
        clearTimeout(timer);
        pending.delete(requestId);
        return false;
      }
      return true;
    }

    function cancelPendingForPeer(peerRaw, reason = "RELATIONSHIP_ENDED") {
      const peer = String(peerRaw || "");
      if (!peer) return false;
      for (const [key, id] of [...lastControlRequests]) {
        if (key.startsWith(peer + ":")) {
          try { ROOT.PuppetBondSession?.cancelControlCommand?.(id, peer); } catch {}
          lastControlRequests.delete(key);
        }
      }
      for (const [requestId, request] of [...pending]) {
        if (String(request.packet.to) !== peer) continue;
        if (request.timer) clearTimeout(request.timer);
        pending.delete(requestId);
        if (request.persistent) {
          try { ROOT.PuppetBondSession?.cancelControlCommand?.(requestId, peer); } catch {}
        }
        emitResponse({
          protocol: PROTOCOL, version: MESSAGE_VERSION, kind: "response",
          from: peer, to: puppeteerId, requestId,
          feature: request.packet.feature, command: request.packet.command,
          status: "error", result: null,
          error: { code: reason, message: "The tether ended; this control change was not confirmed." },
          controlId: request.controlId || undefined,
          controlRevision: request.controlRevision || undefined
        });
      }
      lastControlSyncAt.delete(peer);
      return true;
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
        let settings = store.getControlSettings(featureId, participantId);
        // The shared requested record is authoritative over legacy desired
        // form snapshots. All controls use their own id, never one shared key.
        const requested = typeof store.getRequestedControl === "function"
          ? store.getRequestedControl(participantId, featureId) : null;
        if (requested) {
          settings = {
            ...settings,
            state: cloneData(requested.payload),
            controlStatus: requested.status,
            controlRevision: requested.revision,
            controlApplied: requested.applied === true,
            controlError: requested.lastError || null
          };
        }
        return settings;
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
      const settings = store.getControlSettings(featureId, participantId);
      settings[key] = value;
      store.setControlSettings(featureId, participantId, settings);
      return value;
    }

    function controlStateFor(controlId, participantId = selectedId) {
      const store = activeAccountStore();
      if (!store || !participantId || typeof store.getRequestedControl !== "function") return null;
      try { return store.getRequestedControl(participantId, String(controlId)); }
      catch { return null; }
    }

    function controlStatusFor(controlId, participantId = selectedId) {
      const record = controlStateFor(controlId, participantId);
      if (!record) {
        return { status: "none", label: "Not set", enabled: false, revision: 0, applied: false, pending: false, error: null };
      }
      return {
        controlId: record.controlId,
        status: record.status,
        label: Controls ? Controls.statusLabel(record) : record.status,
        enabled: record.enabled === true,
        revision: record.revision,
        applied: record.applied === true,
        pending: record.status === "pending",
        failed: record.status === "failed",
        error: record.lastError || null
      };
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

        getControlSetting: (controlId, key, fallback, participantId = selectedId) => {
          const settings = readSettings(String(controlId), participantId);
          return own(settings, key) ? settings[key] : fallback;
        },

        setControlSetting: (controlId, key, value, participantId = selectedId) =>
          writeSetting(String(controlId), key, value, participantId),

        getControlState: (controlId, participantId = selectedId) =>
          controlStateFor(controlId, participantId),

        getControlStatus: (controlId, participantId = selectedId) =>
          controlStatusFor(controlId, participantId),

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

        getLibrary: libraryId => {
          const store = activeAccountStore();
          if (!store || typeof store.getControlLibrary !== "function") return null;
          try {
            return store.getControlLibrary(libraryId ? String(libraryId) : featureId);
          } catch (error) {
            console.warn("[Puppet Client] Could not read saved control library.", error);
            return null;
          }
        },

        setLibrary: (value, libraryId) => {
          const store = activeAccountStore();
          if (!store || typeof store.setControlLibrary !== "function") {
            throw new Error("The current account store is unavailable; the saved list was not changed.");
          }
          store.setControlLibrary(libraryId ? String(libraryId) : featureId, value);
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
      const active = features.get(target);
      if (active && typeof active.activate === "function") {
        try { active.activate(); }
        catch (error) { console.error("[Puppet Client] Feature activation hook failed:", error); }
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
        unmount: null,
        activate: typeof definition.activate === "function" ? definition.activate : null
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
      if (summary.className !== undefined) {
        summary.className = "pc-pill " + (total ? "pc-pill--accent" : "pc-pill--muted");
      }
      list.replaceChildren();
      if (!total) {
        const empty = text("div", undefined, "pc-empty");
        empty.append(
          text("strong", "No Puppets yet"),
          text("span", "Open the Tethering tab to send a tether request. Verified Puppets appear here.")
        );
        list.appendChild(empty);
      }
      for (const peer of [...participants.values()].sort((a, b) =>
        String(a.label || a.id).localeCompare(String(b.label || b.id))
      )) {
        const selected = selectedId === peer.id;
        const card = text("article", undefined, `pc-peer${selected ? " selected" : ""}`);
        const row = text("div", undefined, "pc-peer-row");
        const identity = text("div", undefined, "pc-peer-identity");
        identity.append(
          text("strong", peer.label || peer.id, "pc-peer-name"),
          text("p", `Player ID ${peer.id} · ${peer.lastResponse || "Mutually verified tether"}`, "pc-peer-meta")
        );
        row.append(identity, text("span", peer.bonded ? "ACTIVE" : "RELEASED", "pc-pill " + (peer.bonded ? "pc-pill--ok" : "pc-pill--muted")));
        card.appendChild(row);
        const controls = text("div", undefined, "pc-peer-actions");
        const select = text("button", selected ? "Selected" : "View Puppet", "pc-button " + (selected ? "" : "pc-button--primary"));
        select.type = "button";
        if (selected) select.setAttribute("aria-pressed", "true");
        select.disabled = domBlocked || !peer.bonded || !participantIsAuthorized(peer.id);
        select.title = selected ? "This is the current target" : "Select " + (peer.label || peer.id) + " as the current target";
        select.addEventListener("click", () => {
          setSelected(peer.id);
          renderDashboard();
          updateSelectionLabel();
        });
        const swap = text("button", "Transfer Control", "pc-button");
        swap.type = "button";
        swap.title = "Transfer control of " + (peer.label || peer.id) + " to another player (3 second confirm)";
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
        const release = text("button", "Release", "pc-button pc-button--danger");
        release.type = "button";
        release.title = "Release " + (peer.label || peer.id) + " (3 second confirm)";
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
      const meta = panel?.querySelector("[data-target-meta]");
      const state = panel?.querySelector("[data-target-state]");
      if (!label) return;

      const peer = selectedId
        ? participants.get(selectedId)
        : null;

      label.textContent = peer
        ? (peer.label || peer.id)
        : "No Puppet selected";
      if (meta) {
        meta.textContent = peer
          ? `Player ID ${peer.id} · ${peer.bonded ? "Verified connection" : "Tether not verified"}`
          : "Press Open Control in Tethering to choose a Puppet.";
      }
      if (state) {
        state.textContent = peer ? (peer.bonded ? "Connected" : "Not verified") : "No target";
        state.className = "pc-pill " + (peer ? (peer.bonded ? "pc-pill--ok" : "pc-pill--warn") : "pc-pill--muted");
      }
    }

    function updateConnectionStatus() {
      if (!statusLine) return;

      statusLine.textContent = transport
        ? "PUPPET/1 transport ready · tethered Puppet list"
        : "No transport connected";
      if (statusLine.dataset) statusLine.dataset.state = transport ? "ok" : "warn";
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
        // Opening the full panel is the first user need for the deferred UI
        // bundle (branding image and control workspaces). It is never needed
        // for core startup, health or Puppet-side execution.
        try {
          const load = ROOT.PuppetClientRuntime && ROOT.PuppetClientRuntime.loadOptionalBundles;
          if (typeof load === "function") {
            const pending = load();
            if (pending && typeof pending.catch === "function") pending.catch(() => {});
          }
        } catch {}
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

    function brandingSource() {
      // Prefer the full deferred branding asset once runtime-3 has loaded. The
      // small eager logo in runtime-1 is available before panel creation so the
      // minimised control never shows the placeholder P first.
      const candidates = [ROOT.PuppetClientBranding, ROOT.PuppetClientLogo];
      for (const branding of candidates) {
        if (branding && typeof branding.dataUri === "string" &&
            branding.dataUri.startsWith("data:image/png;base64,")) {
          return branding.dataUri;
        }
      }
      return "";
    }

    function applyBrandingImages() {
      const src = brandingSource();
      if (!src) return false;
      const scope = document.body || document;
      const images = scope && typeof scope.querySelectorAll === "function"
        ? [...scope.querySelectorAll("img[data-pc-brand-logo]")] : [];
      for (const img of images) {
        if (img.src !== src) img.src = src;
        img.hidden = false;
        if (img.dataset) img.dataset.brandFailed = "";
        const parent = img.parentElement || img.parent;
        const fallback = parent && typeof parent.querySelector === "function"
          ? parent.querySelector(".pc-brand-fallback") : null;
        if (fallback) fallback.hidden = true;
      }
      return images.length > 0;
    }
    ROOT.PuppetClientApplyBranding = applyBrandingImages;

    function createLogoImage(alt) {
      const img = document.createElement("img");
      img.className = "pc-brand-logo";
      img.alt = String(alt || "Puppet Client logo");
      img.draggable = false;
      img.decoding = "async";
      if (img.dataset) img.dataset.pcBrandLogo = "";
      img.setAttribute?.("data-pc-brand-logo", "");
      const src = brandingSource();
      if (src) {
        img.src = src;
        img.hidden = false;
      } else {
        img.hidden = true;
      }
      // The logo is the primary visual. The P fallback is only revealed when
      // the real image fails to load.
      img.addEventListener("error", () => {
        img.hidden = true;
        if (img.dataset) img.dataset.brandFailed = "true";
        const parent = img.parentElement || img.parent;
        const fallback = parent && typeof parent.querySelector === "function"
          ? parent.querySelector(".pc-brand-fallback") : null;
        if (fallback) fallback.hidden = false;
      });
      return img;
    }

    function buildUI() {
      const style = text("style");
      style.id = "pc-core-style";

      style.textContent = `
      /* Shared design tokens and component styles for the whole Puppet Client UI.
       * Tokens live on the panel, bubble and standalone popup so every screen
       * and dialog shares one visual language without touching game CSS. */
      :is(#pc-puppeteer,#pc-bubble,.pc-tether-popup,.pc-error-badge){
        --pc-bg:#0b090e;--pc-bg-sidebar:#0e0b12;--pc-bg-header:#0f0c13;
        --pc-surface-1:#131018;--pc-surface-2:#19141f;--pc-surface-3:#201927;
        --pc-surface-hover:#241b2c;--pc-surface-active:#2d1c2d;
        --pc-border:#2b2233;--pc-border-strong:#392d42;--pc-border-accent:#7d4568;
        --pc-accent:#ef6dab;--pc-accent-hover:#ff88c0;--pc-accent-text:#ffc9e3;
        --pc-accent-soft:#ffd9ec;--pc-accent-ink:#2a0e1d;
        --pc-text:#f4eef6;--pc-text-2:#c8bdce;--pc-text-3:#948a9d;
        --pc-success:#6fd6a3;--pc-success-bg:#172a22;--pc-success-border:#2f5a47;
        --pc-warning:#edbe77;--pc-warning-bg:#2c2216;--pc-warning-border:#5e4728;
        --pc-danger:#f08a9b;--pc-danger-bg:#32171e;--pc-danger-border:#6f3040;
        --pc-info:#9ab7e8;--pc-info-bg:#161f2e;--pc-info-border:#32496e;
        --pc-radius-sm:6px;--pc-radius-md:10px;--pc-radius-lg:14px;--pc-radius-pill:999px;
        --pc-space-1:4px;--pc-space-2:8px;--pc-space-3:12px;--pc-space-4:16px;--pc-space-5:20px;
        --pc-control-h:32px;--pc-control-h-sm:28px;
        --pc-font:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
        --pc-shadow-panel:0 18px 48px rgba(0,0,0,.55);
        --pc-shadow-dialog:0 20px 60px rgba(0,0,0,.65);
        --pc-ring:0 0 0 2px rgba(239,109,171,.35);
        --pc-ease:120ms ease;
      }
      #pc-puppeteer{position:fixed;z-index:${PANEL_Z};left:50%;top:10vh;transform:translateX(-50%);width:min(780px,94vw);height:min(760px,84vh);min-height:380px;display:flex;flex-direction:column;overflow:hidden;background:var(--pc-bg);color:var(--pc-text);border:1px solid var(--pc-border-strong);border-radius:var(--pc-radius-lg);box-shadow:inset 0 1px 0 rgba(255,255,255,.03),var(--pc-shadow-panel);font:13px/1.45 var(--pc-font)}
      #pc-puppeteer[hidden],#pc-bubble[hidden],:is(#pc-puppeteer,.pc-tether-popup) [hidden]{display:none!important}
      :is(#pc-puppeteer,.pc-tether-popup) *{box-sizing:border-box}
      :is(#pc-puppeteer,.pc-tether-popup) :is(button,input,select,textarea):focus-visible{outline:none;box-shadow:var(--pc-ring);border-color:var(--pc-accent)}
      :is(#pc-puppeteer,.pc-tether-popup) :is(button,details,summary){ -webkit-tap-highlight-color:transparent }
      :is(#pc-puppeteer,.pc-tether-popup) :is(input,textarea)::placeholder{color:var(--pc-text-3);opacity:.9}
      :is(#pc-puppeteer,.pc-tether-popup) *{scrollbar-width:thin;scrollbar-color:var(--pc-border-accent) transparent}
      :is(#pc-puppeteer,.pc-tether-popup) ::-webkit-scrollbar{width:8px;height:8px}
      :is(#pc-puppeteer,.pc-tether-popup) ::-webkit-scrollbar-thumb{background:var(--pc-border-accent);border-radius:99px}
      :is(#pc-puppeteer,.pc-tether-popup) ::-webkit-scrollbar-track{background:transparent}

      /* Panel shell */
      #pc-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 14px;background:var(--pc-bg-header);border-bottom:1px solid var(--pc-border);cursor:move;touch-action:none;user-select:none}
      #pc-head .pc-brand-wrap{display:flex;align-items:center;gap:10px;min-width:0}
      .pc-brand-mark{flex:0 0 auto;width:28px;height:28px;display:grid;place-items:center;overflow:hidden;border-radius:8px;background:var(--pc-surface-active);border:1px solid var(--pc-border-accent);color:var(--pc-accent-soft);font-size:13px;font-weight:800;letter-spacing:0}
      .pc-brand-mark img{width:100%;height:100%;object-fit:contain;display:block}
      #pc-brand{font-size:12px;font-weight:700;letter-spacing:.08em;color:var(--pc-text);line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      #pc-subtitle{font-size:10px;font-weight:500;letter-spacing:.06em;color:var(--pc-text-3);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      #pc-main{min-height:0;flex:1;display:grid;grid-template-columns:172px minmax(0,1fr)}
      #pc-nav{padding:12px 10px;background:var(--pc-bg-sidebar);border-right:1px solid var(--pc-border);overflow:auto;display:flex;flex-direction:column;gap:2px}
      .pc-nav-label{padding:2px 9px 6px;font-size:9px;font-weight:700;letter-spacing:.11em;text-transform:uppercase;color:var(--pc-text-3)}
      .pc-nav-button{width:100%;text-align:left;background:transparent;color:var(--pc-text-2);border:1px solid transparent;border-radius:var(--pc-radius-sm);padding:8px 10px;margin:0;cursor:pointer;font:600 12px/1.2 var(--pc-font);transition:background var(--pc-ease),color var(--pc-ease),border-color var(--pc-ease)}
      .pc-nav-button:hover{color:var(--pc-text);background:var(--pc-surface-2)}
      .pc-nav-button.active{color:var(--pc-accent-soft);background:var(--pc-surface-active);border-color:var(--pc-border-accent);box-shadow:inset 2px 0 0 var(--pc-accent)}
      .pc-nav-button:focus-visible{outline:none;box-shadow:var(--pc-ring)}
      #pc-stage{min-width:0;overflow:auto;padding:18px 18px 20px}
      .pc-workspace{display:block;min-width:0}
      .pc-workspace[hidden]{display:none}
      #pc-footer{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 14px;background:var(--pc-bg-sidebar);border-top:1px solid var(--pc-border)}
      .pc-status{display:inline-flex;align-items:center;gap:6px;color:var(--pc-text-3);font-size:10.5px;line-height:1.3;min-width:0}
      .pc-status::before{content:"";flex:0 0 auto;width:6px;height:6px;border-radius:50%;background:var(--pc-text-3)}
      .pc-status[data-state="ok"]::before{background:var(--pc-success);box-shadow:0 0 0 2px var(--pc-success-bg)}
      .pc-status[data-state="warn"]::before{background:var(--pc-warning)}
      .pc-status[data-state="error"]::before{background:var(--pc-danger)}

      /* Typography */
      .pc-kicker{font-size:9.5px;font-weight:700;letter-spacing:.11em;text-transform:uppercase;color:var(--pc-accent)}
      .pc-title{font-size:20px;font-weight:700;letter-spacing:-.01em;color:var(--pc-text);margin:0;line-height:1.25}
      .pc-section-title{font-size:13px;font-weight:700;color:var(--pc-text);margin:0;line-height:1.3}
      .pc-card-title{font-size:12.5px;font-weight:700;color:var(--pc-text);margin:0;line-height:1.3}
      .pc-muted{color:var(--pc-text-3);font-size:11.5px;line-height:1.5;margin:5px 0 0}
      .pc-label{font-size:11px;font-weight:600;color:var(--pc-text-2)}
      .pc-value{color:var(--pc-accent-text);font-weight:700;font-variant-numeric:tabular-nums}
      .pc-page-head{display:flex;flex-direction:column;gap:3px;margin-bottom:14px}
      .pc-page-sub{color:var(--pc-text-3);font-size:11.5px;line-height:1.5;margin:0}

      /* Cards */
      .pc-card{background:var(--pc-surface-1);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);padding:14px;margin-bottom:10px;min-width:0}
      .pc-card:last-child{margin-bottom:0}
      .pc-card--nested{background:var(--pc-surface-2);border-color:var(--pc-border);border-radius:8px;padding:11px}
      .pc-card--accent{border-color:var(--pc-border-accent);background:var(--pc-surface-2)}
      .pc-card--compact{padding:11px 14px}
      .pc-card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px}
      .pc-target-card{position:relative;overflow:hidden}
      .pc-target-card::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--pc-accent)}
      .pc-target-top{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:6px}
      .pc-target-name{font-size:23px;font-weight:700;letter-spacing:-.01em;line-height:1.2;color:var(--pc-text);overflow-wrap:anywhere}
      .pc-target-meta{font-size:11.5px;line-height:1.5;color:var(--pc-text-2);margin:5px 0 0;overflow-wrap:anywhere}
      .pc-connection{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
      .pc-connection .pc-card-title{margin:0}
      .pc-peer{background:var(--pc-surface-2);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);padding:12px;margin:0 0 8px;transition:border-color var(--pc-ease),background var(--pc-ease)}
      .pc-peer:last-child{margin-bottom:0}
      .pc-peer:hover{border-color:var(--pc-border-strong)}
      .pc-peer.selected{border-color:var(--pc-border-accent);background:var(--pc-surface-active)}
      .pc-peer-row{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}
      .pc-peer-identity{min-width:0;display:grid;gap:3px}
      .pc-peer-name{font-size:14px;font-weight:700;color:var(--pc-text);overflow-wrap:anywhere;line-height:1.3}
      .pc-peer-meta{font-size:11px;color:var(--pc-text-3);margin:0;line-height:1.45;overflow-wrap:anywhere}
      .pc-peer-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
      .pc-online{color:var(--pc-success);font-size:10px;font-weight:700}
      .pc-offline{color:var(--pc-text-3);font-size:10px;font-weight:700}

      /* Buttons: secondary by default, primary for the main action, danger for destructive actions. */
      :is(#pc-puppeteer,.pc-tether-popup) .pc-button{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:var(--pc-control-h);padding:0 12px;border:1px solid var(--pc-border-strong);border-radius:var(--pc-radius-sm);background:var(--pc-surface-2);color:var(--pc-text);font:600 12px/1 var(--pc-font);cursor:pointer;white-space:nowrap;transition:background var(--pc-ease),border-color var(--pc-ease),color var(--pc-ease),box-shadow var(--pc-ease)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-button:hover:not(:disabled){background:var(--pc-surface-hover);border-color:var(--pc-border-accent);color:var(--pc-accent-soft)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-button:active:not(:disabled){background:var(--pc-surface-active)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-button:focus-visible{outline:none;box-shadow:var(--pc-ring);border-color:var(--pc-accent)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-button:disabled{opacity:.4;cursor:not-allowed}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-button--primary{background:var(--pc-accent);border-color:var(--pc-accent);color:var(--pc-accent-ink)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-button--primary:hover:not(:disabled){background:var(--pc-accent-hover);border-color:var(--pc-accent-hover);color:var(--pc-accent-ink)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-button--danger{background:var(--pc-danger-bg);border-color:var(--pc-danger-border);color:var(--pc-danger)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-button--danger:hover:not(:disabled){background:#431e28;border-color:#a04a5d;color:#ffc2cc}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-button--ghost{background:transparent;border-color:transparent;color:var(--pc-text-2)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-button--ghost:hover:not(:disabled){background:var(--pc-surface-2);color:var(--pc-text)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-button--compact{min-height:var(--pc-control-h-sm);padding:0 9px;font-size:11px}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-button--icon{width:30px;min-height:30px;padding:0;background:transparent;border-color:transparent;color:var(--pc-text-3);font-size:16px;line-height:1}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-button--icon:hover:not(:disabled){background:var(--pc-surface-2);color:var(--pc-accent-soft)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-button[aria-pressed="true"]{background:var(--pc-surface-active);border-color:var(--pc-border-accent);color:var(--pc-accent-soft)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-button--primary[aria-pressed="true"]{background:var(--pc-accent);color:var(--pc-accent-ink);border-color:var(--pc-accent)}

      /* Inputs, selects, textareas, ranges and checkboxes */
      :is(#pc-puppeteer,.pc-tether-popup) :is(.pc-input,.pc-select,.pc-textarea){width:100%;min-height:var(--pc-control-h);padding:7px 10px;background:var(--pc-bg-sidebar);color:var(--pc-text);border:1px solid var(--pc-border-strong);border-radius:var(--pc-radius-sm);font:12px/1.4 var(--pc-font);outline:none;transition:border-color var(--pc-ease),box-shadow var(--pc-ease);min-width:0}
      :is(#pc-puppeteer,.pc-tether-popup) :is(.pc-input,.pc-select,.pc-textarea):focus{border-color:var(--pc-accent);box-shadow:var(--pc-ring);outline:none}
      :is(#pc-puppeteer,.pc-tether-popup) :is(.pc-input,.pc-select,.pc-textarea):disabled{opacity:.45;cursor:not-allowed}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-textarea{min-height:72px;resize:vertical;line-height:1.45}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-select{appearance:none;-webkit-appearance:none;padding-right:26px;background-image:linear-gradient(45deg,transparent 50%,var(--pc-text-3) 50%),linear-gradient(135deg,var(--pc-text-3) 50%,transparent 50%);background-position:calc(100% - 14px) 13px,calc(100% - 9px) 13px;background-size:5px 5px,5px 5px;background-repeat:no-repeat}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-field{display:grid;gap:5px;min-width:0}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-field-label{font-size:11px;font-weight:600;color:var(--pc-text-2)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-toggle{appearance:none;-webkit-appearance:none;flex:0 0 auto;width:32px;height:18px;border-radius:99px;background:var(--pc-surface-3);border:1px solid var(--pc-border-strong);position:relative;cursor:pointer;margin:0;transition:background var(--pc-ease),border-color var(--pc-ease)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-toggle::after{content:"";position:absolute;left:2px;top:2px;width:12px;height:12px;border-radius:50%;background:var(--pc-text-3);transition:transform var(--pc-ease),background var(--pc-ease)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-toggle:checked{background:var(--pc-accent);border-color:var(--pc-accent)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-toggle:checked::after{transform:translateX(14px);background:var(--pc-accent-ink)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-toggle:disabled{opacity:.42;cursor:not-allowed}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-toggle:focus-visible{outline:none;box-shadow:var(--pc-ring)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-range{-webkit-appearance:none;appearance:none;width:100%;height:18px;background:transparent;cursor:pointer;margin:0}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-range::-webkit-slider-runnable-track{height:4px;border-radius:99px;background:var(--pc-surface-active)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-range::-webkit-slider-thumb{-webkit-appearance:none;width:14px;height:14px;margin-top:-5px;border-radius:50%;background:var(--pc-accent);border:2px solid var(--pc-bg);box-shadow:0 0 0 1px var(--pc-accent)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-range::-moz-range-track{height:4px;border-radius:99px;background:var(--pc-surface-active)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-range::-moz-range-thumb{width:12px;height:12px;border-radius:50%;background:var(--pc-accent);border:2px solid var(--pc-bg)}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-range:focus-visible{outline:none;box-shadow:var(--pc-ring);border-radius:99px}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-range:disabled{opacity:.42;cursor:not-allowed}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-value-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-value-text{font-size:10.5px;color:var(--pc-accent-text);font-weight:600;font-variant-numeric:tabular-nums}

      /* Status pills */
      :is(#pc-puppeteer,.pc-tether-popup) .pc-pill{display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:var(--pc-radius-pill);border:1px solid var(--pc-border-strong);background:var(--pc-surface-2);color:var(--pc-text-2);font-size:10px;font-weight:700;letter-spacing:.02em;line-height:1.2;white-space:nowrap}
      :is(#pc-puppeteer,.pc-tether-popup) .pc-pill::before{content:"";width:5px;height:5px;border-radius:50%;background:currentColor;flex:0 0 auto}
      .pc-pill--ok{color:var(--pc-success);background:var(--pc-success-bg);border-color:var(--pc-success-border)}
      .pc-pill--warn{color:var(--pc-warning);background:var(--pc-warning-bg);border-color:var(--pc-warning-border)}
      .pc-pill--danger{color:var(--pc-danger);background:var(--pc-danger-bg);border-color:var(--pc-danger-border)}
      .pc-pill--accent{color:var(--pc-accent-text);background:var(--pc-surface-active);border-color:var(--pc-border-accent)}
      .pc-pill--muted{color:var(--pc-text-3);background:var(--pc-surface-1);border-color:var(--pc-border)}

      /* Notices and feedback */
      :is(#pc-puppeteer,.pc-tether-popup) .pc-notice{display:flex;align-items:flex-start;gap:8px;padding:9px 11px;border-radius:var(--pc-radius-sm);border:1px solid var(--pc-info-border);background:var(--pc-info-bg);color:var(--pc-text);font-size:11.5px;line-height:1.45}
      .pc-notice--success{border-color:var(--pc-success-border);background:var(--pc-success-bg)}
      .pc-notice--warning{border-color:var(--pc-warning-border);background:var(--pc-warning-bg)}
      .pc-notice--error{border-color:var(--pc-danger-border);background:var(--pc-danger-bg);color:#ffd6dc}
      .pc-notice--error::first-letter{color:var(--pc-danger)}
      .pc-feedback{font-size:11.5px;line-height:1.45;min-height:17px;margin:0;color:var(--pc-text-3)}
      .pc-feedback--ok{color:var(--pc-success)}
      .pc-feedback--warn{color:var(--pc-warning)}
      .pc-feedback--error{color:var(--pc-danger)}

      /* Empty states */
      .pc-empty{display:grid;gap:4px;padding:14px;border:1px dashed var(--pc-border-strong);border-radius:8px;background:var(--pc-bg-sidebar);color:var(--pc-text-2);font-size:11.5px;line-height:1.5}
      .pc-empty strong{color:var(--pc-text);font-size:12px;font-weight:600}
      .pc-empty span{color:var(--pc-text-3)}
      .pc-restriction-notice{margin:0 0 10px;flex:0 0 auto}

      /* Floating restore bubble */
      #pc-bubble{position:fixed;z-index:${PANEL_Z + 1};right:24px;bottom:24px;width:42px;height:42px;border-radius:12px;display:grid;place-items:center;overflow:hidden;padding:0;background:var(--pc-surface-2);border:1px solid var(--pc-border-accent);color:var(--pc-accent-text);font:700 16px var(--pc-font);box-shadow:0 8px 24px rgba(0,0,0,.5);cursor:grab;touch-action:none;user-select:none;transition:background var(--pc-ease),border-color var(--pc-ease),transform var(--pc-ease)}
      #pc-bubble img{width:100%;height:100%;object-fit:contain;display:block;pointer-events:none}
      #pc-bubble:hover{background:var(--pc-surface-active);border-color:var(--pc-accent)}
      #pc-bubble:focus-visible{outline:none;box-shadow:var(--pc-ring)}

      /* Feature workspace helpers shared by all control screens */
      .pc-feature{display:grid;gap:10px;min-width:0}
      .pc-feature-card{display:grid;gap:10px;padding:13px;background:var(--pc-surface-1);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);min-width:0}
      .pc-feature-head{display:grid;gap:3px;min-width:0}
      .pc-feature-kicker{font-size:9.5px;font-weight:700;letter-spacing:.09em;text-transform:uppercase;color:var(--pc-accent)}
      .pc-feature-title{font-size:13px;font-weight:700;color:var(--pc-text);line-height:1.3;margin:0}
      .pc-feature-desc{font-size:10.5px;line-height:1.5;color:var(--pc-text-3);margin:0}
      .pc-feature-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
      .pc-feature-actions .pc-button{min-height:34px}
      .pc-feature-status{font-size:11px;line-height:1.5;color:var(--pc-text-2);min-height:17px;margin:0}
      .pc-feature-note{font-size:10px;line-height:1.55;color:var(--pc-text-3);margin:0}

      /* Narrow windows: move navigation to a horizontal strip so the workspace keeps its width. */
      @media (max-width:560px){
        #pc-puppeteer{top:6vh;width:96vw;height:min(780px,88vh)}
        #pc-head{padding:9px 12px}
        #pc-subtitle{display:none}
        #pc-main{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr)}
        #pc-nav{flex-direction:row;align-items:center;gap:4px;padding:7px 10px;border-right:0;border-bottom:1px solid var(--pc-border);overflow-x:auto;overflow-y:hidden}
        .pc-nav-label{display:none}
        .pc-nav-button{width:auto;flex:0 0 auto;white-space:nowrap;padding:7px 10px}
        .pc-nav-button.active{box-shadow:inset 0 -2px 0 var(--pc-accent)}
        #pc-stage{padding:13px 12px 16px}
        #pc-footer{padding:6px 12px}
        .pc-page-head{margin-bottom:12px}
        .pc-target-name,.pc-control-target-name{font-size:20px}
      }
      @media (max-width:380px){
        .pc-title,.pc-control-heading,.pc-control-detail-title,.pc-tether-heading{font-size:18px}
        .pc-peer-actions .pc-button,.pc-tether-actions .pc-button{flex:1 1 auto}
      }

      @media (prefers-reduced-motion:reduce){
        :is(#pc-puppeteer,.pc-tether-popup) *,#pc-bubble{transition-duration:.001ms!important;animation-duration:.001ms!important}
      }
      `;

      document.head.appendChild(style);

      panel = text("div");
      panel.id = "pc-puppeteer";
      panel.tabIndex = -1;

      const header = text("header");
      header.id = "pc-head";

      const brand = document.createElement("div");
      brand.className = "pc-brand-wrap";

      const brandMark = text("span", "", "pc-brand-mark");
      const brandFallback = text("span", "P", "pc-brand-fallback");
      const brandLogo = createLogoImage("Puppet Client logo");
      if (brandingSource()) brandFallback.hidden = true;
      brandMark.append(brandFallback, brandLogo);

      brand.append(
        brandMark,
        (() => {
          const copy = document.createElement("div");
          copy.append(
            text("div", options.title || "PUPPET CLIENT · PUPPETEER", ""),
            text("div", options.subtitle || "MODULAR CLIENT FRAMEWORK", "")
          );
          copy.firstChild.id = "pc-brand";
          copy.lastChild.id = "pc-subtitle";
          return copy;
        })()
      );

      const minimize = text("button", "—", "pc-button pc-button--icon");
      minimize.type = "button";
      minimize.title = "Minimize";
      minimize.setAttribute("aria-label", "Minimize Puppet Client");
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

      navHost.appendChild(text("div", "Workspace", "pc-nav-label"));
      navHost.appendChild(home);

      const stage = text("div");
      stage.id = "pc-stage";

      dashboard = text("section", undefined, "pc-workspace");
      dashboard.setAttribute("aria-label", "Dashboard");

      const pageHead = text("div", undefined, "pc-page-head");
      pageHead.append(
        text("div", "Overview", "pc-kicker"),
        text("h1", "Dashboard", "pc-title"),
        text("p", "Mutually verified Puppet tethers and selection.", "pc-page-sub")
      );
      dashboard.appendChild(pageHead);

      const selection = text("div", undefined, "pc-card pc-card--accent pc-target-card");
      const targetTop = text("div", undefined, "pc-target-top");
      targetTop.appendChild(text("div", "Current target", "pc-kicker"));
      const targetState = text("span", "No target", "pc-pill pc-pill--muted");
      targetState.dataset.targetState = "";
      targetTop.appendChild(targetState);
      const targetName = text("div", "No Puppet selected", "pc-target-name");
      targetName.dataset.selection = "";
      const targetMeta = text("p", "Press Open Control in Tethering to choose a Puppet.", "pc-target-meta");
      targetMeta.dataset.targetMeta = "";
      selection.append(targetTop, targetName, targetMeta);
      dashboard.appendChild(selection);

      const connection = text("div", undefined, "pc-card pc-card--compact pc-connection");
      connection.appendChild(text("div", "Connection", "pc-card-title"));
      statusLine = text("p", "No transport connected", "pc-status");
      statusLine.dataset.connectionStatus = "";
      connection.appendChild(statusLine);
      dashboard.appendChild(connection);

      const participantsCard = text("div", undefined, "pc-card");
      const participantsHead = text("div", undefined, "pc-card-head");
      participantsHead.appendChild(text("div", "Tethered Puppets", "pc-section-title"));
      const summary = text(
        "span",
        "0 tethered Puppets",
        "pc-pill pc-pill--muted"
      );
      summary.dataset.summary = "";
      participantsHead.appendChild(summary);
      participantsCard.appendChild(participantsHead);

      const list = text("div");
      list.dataset.participants = "";
      participantsCard.appendChild(list);

      dashboard.appendChild(participantsCard);

      restrictionNotice = text("div",
        "Controls restricted by your Puppeteer. Ordinary controls are unavailable. Safeword is controlled separately in Tethering.",
        "pc-notice pc-notice--warning pc-restriction-notice");
      restrictionNotice.id = "pc-restriction-notice";
      restrictionNotice.hidden = true;
      restrictionNotice.setAttribute("role", "status");

      workspaceHost = stage;
      stage.append(restrictionNotice, dashboard);
      main.append(navHost, stage);

      const footer = document.createElement("div");
      footer.id = "pc-footer";
      const footerStatus = text("span", "Ready", "pc-status");
      footerStatus.dataset.state = "ok";
      footer.append(footerStatus);

      panel.append(header, main, footer);

      bubble = text("button", "P");
      bubble.id = "pc-bubble";
      bubble.type = "button";
      bubble.title = "Restore Puppet Client";
      bubble.setAttribute("aria-label", "Restore Puppet Client window");
      bubble.textContent = "";
      const bubbleFallback = text("span", "P", "pc-brand-fallback");
      if (brandingSource()) bubbleFallback.hidden = true;
      bubble.append(bubbleFallback, createLogoImage("Puppet Client logo"));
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
      controlsRestricted = false;
      if (restrictionNotice) restrictionNotice.hidden = true;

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
      syncControlsForParticipant,
      cancelPendingForPeer,
      getControlStatus: controlStatusFor,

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
      setControlsRestricted,
      isControlsRestricted: () => controlsRestricted,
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
