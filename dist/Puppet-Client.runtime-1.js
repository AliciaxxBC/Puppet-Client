
/* ===== Puppet Client source: Core/Storage.js ===== */
/* Puppet Client account storage.
 * ExtensionSettings is the canonical, server-synchronised account store.
 * No bond or Puppet feature state is stored as authoritative localStorage data.
 */
(() => {
  "use strict";
  const ROOT = window;
  const KEY = "PuppetClient";
  const VERSION = 1;
  const MAX_RECORD_CHARS = 200000;
  const LEGACY_KEY_PREFIX = String.fromCharCode(108, 117, 99, 121);

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function validMember(value) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
  }

  function emptyRelationship(memberNumber) {
    return {
      schemaVersion: 1,
      memberNumber,
      revision: 0,
      parent: null,
      children: [],
      seal: null,
      sealedPuppets: [],
      blocked: false,
      allowRequests: true,
      blockedMembers: [],
      cooldowns: {},
      pendingTransactionId: null,
      pendingTransaction: null,
      pendingBond: null,
      settings: {}
    };
  }

  function validRelationship(record, expectedMember) {
    return isObject(record) &&
      record.schemaVersion === 1 &&
      record.memberNumber === expectedMember &&
      Number.isSafeInteger(record.revision) && record.revision >= 0 &&
      (record.parent === null || isObject(record.parent)) &&
      Array.isArray(record.children) &&
      Array.isArray(record.sealedPuppets) &&
      (record.blocked === undefined || typeof record.blocked === "boolean") &&
      (record.allowRequests === undefined || typeof record.allowRequests === "boolean") &&
      Array.isArray(record.blockedMembers) &&
      isObject(record.cooldowns) &&
      isObject(record.settings);
  }

  function cleanPositions(value) {
    if (!isObject(value)) return null;
    const clean = {};
    for (const key of ["panel", "bubble"]) {
      const item = value[key];
      if (isObject(item) && Number.isFinite(item.left) && Number.isFinite(item.top)) {
        clean[key] = {
          left: Math.max(0, Math.min(100000, Math.round(item.left))),
          top: Math.max(0, Math.min(100000, Math.round(item.top)))
        };
      }
    }
    return Object.keys(clean).length ? clean : null;
  }

  function cleanTextOverlay(value) {
    if (!isObject(value)) return null;
    const fonts = ["system", "arial", "serif", "mono", "rounded"];
    const positions = [
      "top-left", "top-center", "top-right", "middle-left", "center",
      "middle-right", "bottom-left", "bottom-center", "bottom-right"
    ];
    const text = typeof value.text === "string" && Array.from(value.text).length <= 280
      ? value.text : "";
    const color = typeof value.color === "string" && /^#[0-9a-f]{6}$/i.test(value.color)
      ? value.color.toLowerCase() : "#ffffff";
    const font = fonts.includes(value.font) ? value.font : "system";
    const fontSize = Number.isFinite(value.fontSize)
      ? Math.max(1, Math.min(10, value.fontSize)) : 4;
    const position = positions.includes(value.position) ? value.position : "center";
    const offsetX = Number.isInteger(value.offsetX) ? Math.max(-20, Math.min(20, value.offsetX)) : 0;
    const offsetY = Number.isInteger(value.offsetY) ? Math.max(-20, Math.min(20, value.offsetY)) : 0;
    return {
      enabled: value.enabled === true && text.trim().length > 0,
      text, color, font, fontSize, position, offsetX, offsetY,
      revision: Number.isSafeInteger(value.revision) && value.revision >= 0 ? value.revision : 0
    };
  }

  function readLegacy(key) {
    try {
      const raw = ROOT.localStorage?.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (error) {
      console.warn("[Puppet Client Storage] A legacy local setting could not be read.", error);
      return null;
    }
  }

  function create(memberRaw) {
    const memberNumber = validMember(memberRaw);
    if (!memberNumber) throw new TypeError("A valid logged-in member number is required.");
    const player = ROOT.Player;
    if (!player || String(Number(player.MemberNumber)) !== memberNumber) {
      throw new Error("The current game account does not match the requested storage identity.");
    }
    if (!isObject(player.ExtensionSettings)) {
      throw new Error("Player.ExtensionSettings is unavailable; account storage cannot be safely initialised.");
    }

    const existing = player.ExtensionSettings[KEY];
    let data;
    if (existing === undefined || existing === null) {
      data = {
        schemaVersion: VERSION,
        memberNumber,
        revision: 0,
        relationship: emptyRelationship(memberNumber),
        peers: {},
        features: {},
        controlSettings: {},
        panelPositions: null,
        migrations: { textOverlay: false, panelPositions: false }
      };
    } else {
      if (!isObject(existing) || existing.schemaVersion !== VERSION ||
          existing.memberNumber !== memberNumber ||
          !validRelationship(existing.relationship, memberNumber) ||
          !isObject(existing.peers) || !isObject(existing.features) ||
          !isObject(existing.migrations)) {
        throw new Error("Saved Puppet Client account data is invalid or from an unsupported version. It was left untouched.");
      }
      data = clone(existing);
      data.controlSettings = isObject(data.controlSettings) ? data.controlSettings : {};
      data.panelPositions = cleanPositions(data.panelPositions);
    }

    let migrationChanged = false;
    // Older records have no Allow Tether Requests field: requests stay enabled.
    if (data.relationship.allowRequests === undefined) {
      data.relationship.allowRequests = true;
      migrationChanged = true;
    }
    if (existing != null && data.relationship.blocked === undefined) {
      data.relationship.blocked = false;
      migrationChanged = true;
    }
    if (!data.migrations.textOverlay && !data.features["text-overlay"]) {
      const oldOverlay = cleanTextOverlay(readLegacy(LEGACY_KEY_PREFIX + ".text-overlay.v1." + memberNumber));
      if (oldOverlay) {
        data.features["text-overlay"] = oldOverlay;
        data.migrations.textOverlay = true;
        migrationChanged = true;
      }
    }
    if (!data.migrations.panelPositions && !data.panelPositions) {
      const oldPositions = cleanPositions(readLegacy(LEGACY_KEY_PREFIX + ".ui.positions.v1"));
      if (oldPositions) {
        data.panelPositions = oldPositions;
        data.migrations.panelPositions = true;
        migrationChanged = true;
      }
    }

    function sync(next) {
      const serialized = JSON.stringify(next);
      if (serialized.length > MAX_RECORD_CHARS) {
        throw new RangeError("Puppet Client account data exceeds the safe storage limit.");
      }
      if (typeof ROOT.ServerPlayerExtensionSettingsSync !== "function") {
        throw new Error("ServerPlayerExtensionSettingsSync is unavailable; account data was not saved.");
      }
      const previous = player.ExtensionSettings[KEY];
      player.ExtensionSettings[KEY] = clone(next);
      try {
        ROOT.ServerPlayerExtensionSettingsSync(KEY, true);
      } catch (error) {
        if (previous === undefined) delete player.ExtensionSettings[KEY];
        else player.ExtensionSettings[KEY] = previous;
        throw new Error("Could not synchronise Puppet Client account data: " +
          (error && error.message ? error.message : String(error)));
      }
      data = clone(next);
      return true;
    }

    if (existing == null || migrationChanged) sync(data);

    function mutate(mutator) {
      const next = clone(data);
      mutator(next);
      next.revision = Number(next.revision || 0) + 1;
      sync(next);
      return clone(data);
    }

    const api = Object.freeze({
      memberNumber,
      key: KEY,
      getSnapshot: () => clone(data),
      getRelationshipRecord: () => clone(data.relationship),
      saveRelationshipRecord(record) {
        if (!validRelationship(record, memberNumber)) {
          throw new TypeError("Relationship snapshot does not belong to this account or has an invalid shape.");
        }
        mutate(next => { next.relationship = clone(record); });
        return true;
      },
      saveWorldRecords(ownRecord, peerRecords) {
        if (!validRelationship(ownRecord, memberNumber) || !Array.isArray(peerRecords)) {
          throw new TypeError("World snapshots are invalid or do not belong to this account.");
        }
        const peers = {};
        for (const record of peerRecords) {
          const peer = validMember(record && record.memberNumber);
          if (!peer || peer === memberNumber || !validRelationship(record, peer)) {
            throw new TypeError("A peer world snapshot has an invalid identity or shape.");
          }
          peers[peer] = clone(record);
        }
        mutate(next => {
          next.relationship = clone(ownRecord);
          next.peers = peers;
        });
        return true;
      },
      getPeerRecord(peerRaw) {
        const peer = validMember(peerRaw);
        return peer ? clone(data.peers[peer] || null) : null;
      },
      savePeerRecord(peerRaw, record) {
        const peer = validMember(peerRaw);
        if (!peer || peer === memberNumber || !validRelationship(record, peer)) {
          throw new TypeError("Peer snapshot has an invalid member number or account-record shape.");
        }
        mutate(next => { next.peers[peer] = clone(record); });
        return true;
      },
      removePeerRecord(peerRaw) {
        const peer = validMember(peerRaw);
        if (!peer || !data.peers[peer]) return false;
        mutate(next => { delete next.peers[peer]; });
        return true;
      },
      getAllRecords() {
        return [clone(data.relationship), ...Object.values(data.peers).map(clone)];
      },
      getFeatureState(featureId) {
        const key = String(featureId || "");
        return key ? clone(data.features[key] ?? null) : null;
      },
      setFeatureState(featureId, value) {
        const key = String(featureId || "");
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(key)) throw new TypeError("Invalid feature storage key.");
        const copy = clone(value);
        if (JSON.stringify(copy).length > 12000) throw new RangeError("Feature state is too large to save.");
        mutate(next => { next.features[key] = copy; });
        return true;
      },
      removeFeatureState(featureId) {
        const key = String(featureId || "");
        if (!key || !Object.prototype.hasOwnProperty.call(data.features, key)) return false;
        mutate(next => { delete next.features[key]; });
        return true;
      },
      getControlSettings(featureId, participantRaw) {
        const key = String(featureId || "");
        const participant = validMember(participantRaw);
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(key) || !participant || participant === memberNumber) return {};
        return clone(data.controlSettings?.[key]?.[participant] || {});
      },
      setControlSettings(featureId, participantRaw, settings) {
        const key = String(featureId || "");
        const participant = validMember(participantRaw);
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(key) || !participant || participant === memberNumber) {
          throw new TypeError("Control settings require a valid feature and a different participant account.");
        }
        const copy = clone(settings);
        if (!isObject(copy) || JSON.stringify(copy).length > 12000) {
          throw new TypeError("Control settings must be a small plain object.");
        }
        mutate(next => {
          if (!isObject(next.controlSettings)) next.controlSettings = {};
          if (!isObject(next.controlSettings[key])) next.controlSettings[key] = {};
          next.controlSettings[key][participant] = copy;
        });
        return true;
      },
      getPanelPositions: () => clone(data.panelPositions),
      setPanelPositions(value) {
        const positions = cleanPositions(value);
        mutate(next => { next.panelPositions = positions; });
        return true;
      },
      getMigrationStatus: () => clone(data.migrations),
      sync: () => sync(data)
    });
    return api;
  }

  ROOT.PuppetClientStorage = Object.freeze({ create, key: KEY, version: VERSION });
  console.info("[Puppet Client Storage] ExtensionSettings account store ready.");
})();

/* ===== Puppet Client source: Core/Puppeteer-Core.js ===== */

/* Puppet Client Puppeteer UI Core: Puppeteer role UI, feature registry and transport protocol.
 * Load before Puppeteer UI-Features.js. No platform-specific APIs are used here.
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
    let transport = null;
    let unsubscribeTransport = null;
    let stopped = false;
    let sealed = false;
    let locallyBlocked = false;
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
        if (panel) panel.hidden = true;
        if (bubble) bubble.hidden = true;
        renderDashboard();
        return true;
      }
      // Unseal by restoring the normal minimised bubble only on the actual
      // sealed -> unsealed transition. Repeated account saves must not keep
      // collapsing a panel the player has deliberately opened.
      if (changed) setMinimized(true);
      renderDashboard();
      return false;
    }

    function setBlocked(value) {
      const nextBlocked = value === true;
      const changed = locallyBlocked !== nextBlocked;
      locallyBlocked = nextBlocked;
      if (locallyBlocked) {
        minimized = true;
        selectedId = null;
        if (panel) panel.hidden = true;
        if (bubble) bubble.hidden = true;
        renderDashboard();
        return true;
      }
      if (changed) setMinimized(true);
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
        notifyStatus({ ...previous, bonded: false, lastResponse: "Relationship no longer verified" });
      }
      participants.clear();
      for (const item of next.values()) {
        participants.set(item.id, item);
        notifyStatus({ ...item, metadata: { ...item.metadata } });
      }
      if (selectedId && !participants.has(selectedId)) setSelected(null);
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
      const summary = dashboard.querySelector("[data-summary]");
      const list = dashboard.querySelector("[data-participants]");
      if (!summary || !list) return;
      summary.textContent = total + (total === 1 ? " tethered Puppet" : " tethered Puppets");
      list.replaceChildren();
      if (!total) list.appendChild(text(
        "p", "No mutually verified Puppet tethers yet. Send a tether request from a player's profile.", "pc-muted"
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
        select.disabled = !peer.bonded || !participantIsAuthorized(peer.id);
        select.addEventListener("click", () => {
          setSelected(peer.id);
          renderDashboard();
          updateSelectionLabel();
        });
        const swap = text("button", "Swap Control", "pc-button");
        swap.type = "button";
        swap.disabled = !peer.bonded || !participantIsAuthorized(peer.id);
        swap.addEventListener("click", () => {
          try {
            const result = ROOT.PuppetBondSession?.handleAction?.({
              type: "swap", puppetMemberNumber: Number(peer.id)
            });
            if (result && result.ok === false && statusLine) statusLine.textContent = result.message || "Swap Control was rejected.";
          } catch (error) {
            console.warn("[Puppet Client] Swap Control failed:", error);
          }
        });
        const release = text("button", "Release", "pc-button");
        release.type = "button";
        release.disabled = !peer.bonded || !participantIsAuthorized(peer.id);
        release.addEventListener("click", () => {
          try {
            const result = ROOT.PuppetBondSession?.handleAction?.({
              type: "release", puppetMemberNumber: Number(peer.id)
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
        ? `${peer.label || peer.id} · mutually verified bond`
        : "No Puppet selected";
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
        #pc-puppeteer{position:fixed;z-index:2147483000;left:50%;top:10vh;transform:translateX(-50%);width:min(760px,94vw);height:min(760px,82vh);min-height:360px;display:flex;flex-direction:column;overflow:hidden;background:#0b080c;color:#f8eaf2;border:1px solid #e85a9e;border-radius:16px;box-shadow:0 12px 50px #000b,0 0 28px #e85a9e33;font:14px/1.45 system-ui,Segoe UI,sans-serif}
        #pc-puppeteer[hidden],#pc-bubble[hidden]{display:none}#pc-puppeteer *{box-sizing:border-box}#pc-head{display:flex;align-items:center;justify-content:space-between;padding:13px 16px;background:#160e16;border-bottom:1px solid #48243a;cursor:move;touch-action:none;user-select:none}#pc-brand{font-weight:800;letter-spacing:2px;color:#ff8fc6}#pc-subtitle{font-size:11px;color:#a9909e}#pc-main{min-height:0;flex:1;display:grid;grid-template-columns:170px 1fr}#pc-nav{padding:12px 9px;background:#100b11;border-right:1px solid #382132;overflow:auto}.pc-nav-button{width:100%;text-align:left;background:transparent;color:#cbb6c3;border:1px solid transparent;border-radius:8px;padding:9px 10px;margin:2px 0;cursor:pointer}.pc-nav-button:hover,.pc-nav-button.active{color:#ffd2e8;background:#2a1423;border-color:#824365}.pc-nav-button.active{box-shadow:inset 2px 0 #ff77ba}#pc-stage{min-width:0;overflow:auto;padding:17px;scrollbar-color:#884365 #120d12}.pc-workspace[hidden]{display:none}.pc-card{background:#151017;border:1px solid #48273b;border-radius:12px;padding:14px;margin-bottom:12px}.pc-title{font-size:18px;color:#ff9bcc;margin:0 0 8px}.pc-muted{color:#bba5b3;font-size:12px;margin:5px 0}.pc-status{color:#ffb5d8;font-size:11px;padding:8px 14px;border-top:1px solid #382132}.pc-peer{background:#1b121b;border:1px solid #48273b;border-radius:10px;padding:12px;margin:8px 0}.pc-peer.selected{border-color:#f47cb6;background:#271522}.pc-peer-row{display:flex;justify-content:space-between;align-items:center;gap:8px}.pc-online{color:#ff8fc6;font-size:10px;font-weight:800}.pc-offline{color:#92818b;font-size:10px;font-weight:800}.pc-button{background:#291522;color:#ffc1df;border:1px solid #985075;border-radius:7px;padding:8px 11px;cursor:pointer;font-weight:700}.pc-button:hover:not(:disabled){background:#451b33;border-color:#ff8fc6}.pc-button:disabled{opacity:.45;cursor:not-allowed}.pc-field{display:grid;gap:6px;margin:12px 0}.pc-field input,.pc-field textarea{background:#100c11;color:#ffe4f1;border:1px solid #68415a;border-radius:7px;padding:8px}.pc-result{white-space:pre-wrap;overflow-wrap:anywhere;color:#f7d8e8;background:#100b11;border-radius:7px;padding:10px;min-height:38px}#pc-bubble{position:fixed;z-index:2147483001;right:26px;bottom:26px;width:44px;height:44px;border-radius:50%;display:grid;place-items:center;background:#100b11;border:2px solid #f47cb6;color:#ff8fc6;font:bold 21px system-ui;box-shadow:0 0 22px #ef6da555;cursor:grab;touch-action:none;user-select:none}@media(max-width:560px){#pc-main{grid-template-columns:112px 1fr}#pc-stage{padding:10px}#pc-head{padding:10px}}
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
        text("p", "No Puppet selected", "pc-muted")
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

        if (!item || !item.bonded || !participantIsAuthorized(key)) return false;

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
      createWorkspace,

      attachTransport: setTransport,
      getTransport: () => transport,
      setIdentity,
      setAuthorization,
      setUiPositions,

      minimize: () => setMinimized(true),
      restore: () => { if (!sealed && !locallyBlocked) setMinimized(false); },
      setSealed,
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

/* ===== Puppet Client source: Core/Puppet-Core.js ===== */


/* Puppet Client Puppet Core: generic puppet, command registry and request/response handling.
 * Load before the feature executor modules. Supply a transport implementing send/subscribe.
 */
(() => {
  "use strict";

  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const PROTOCOL = "PUPPET/1";
  const MESSAGE_VERSION = 1;

  function create(options = {}) {
    const puppetId = String(
      options.id || `puppet-${Math.random().toString(36).slice(2, 9)}`
    );

    const commands = new Map();
    const puppeteers = new Map();
    const presenceProviders = new Set();
    const responseCache = new Map();
    const inFlight = new Map();

    let transport = null;
    let unsubscribe = null;
    let active = true;
    const authorizePuppeteer = typeof options.authorizePuppeteer === "function"
      ? options.authorizePuppeteer : () => false;

    function puppeteerIsAuthorized(memberNumber) {
      try { return authorizePuppeteer(String(memberNumber)) === true; }
      catch (error) {
        console.warn("[Puppet Client] Puppeteer authorization check failed closed.", error);
        return false;
      }
    }

    function presenceSnapshot() {
      const merged = {};
      for (const provider of [...presenceProviders]) {
        try {
          const value = provider();
          if (value && typeof value === "object" && !Array.isArray(value)) {
            Object.assign(merged, value);
          }
        } catch (error) {
          console.warn("[Puppet Client Puppet] Presence provider failed.", error);
        }
      }
      return merged;
    }

    function announcePresence(metadata, targetRaw) {
      const target = String(targetRaw ?? "");
      if (!/^[1-9][0-9]*$/.test(target)) return false;
      if (!puppeteerIsAuthorized(target)) return false;
      const extra = metadata && typeof metadata === "object" && !Array.isArray(metadata)
        ? metadata : {};
      return send({
        kind: "presence",
        to: target,
        metadata: { ...presenceSnapshot(), ...extra }
      });
    }

    function registerPresenceProvider(provider) {
      if (typeof provider !== "function") {
        throw new TypeError("Presence provider must be a function.");
      }
      presenceProviders.add(provider);
      for (const id of puppeteers.keys()) announcePresence({}, id);
      return () => presenceProviders.delete(provider);
    }

    const responseCacheSize = Math.max(
      1,
      Math.floor(Number(options.responseCacheSize) || 100)
    );

    function send(fields) {
      if (!active || !transport) return false;

      try {
        return transport.send({
          ...fields,
          protocol: PROTOCOL,
          version: MESSAGE_VERSION,
          from: puppetId,
          sentAt: Date.now()
        });
      } catch (error) {
        console.warn("[Puppet Client Puppet] Transport send failed:", error);
        return false;
      }
    }

    function trimResponseCache() {
      while (responseCache.size > responseCacheSize) {
        const oldestKey = responseCache.keys().next().value;
        responseCache.delete(oldestKey);
      }
    }

    function createResponse(request, status, result, error) {
      return {
        protocol: PROTOCOL,
        version: MESSAGE_VERSION,
        kind: "response",
        from: puppetId,
        to: String(request.from),
        requestId: String(request.requestId),
        feature: request.feature || "",
        command: String(request.command || ""),
        status,
        result: result === undefined ? null : result,
        error: error || null
      };
    }

    function cacheAndSend(cacheKey, reply) {
      responseCache.set(cacheKey, reply);
      trimResponseCache();
      return send(reply);
    }

    async function executeCommand(packet, cacheKey) {
      const sender = String(packet.from);
      const requestId = String(packet.requestId);
      const command = String(packet.command || "");
      const feature = packet.feature || "";
      const handler = commands.get(command);
      const puppeteer = puppeteers.get(sender);

      if (!puppeteer) return;
      if (!puppeteerIsAuthorized(sender)) {
        puppeteers.delete(sender);
        return;
      }

      if (!handler) {
        const reply = createResponse(
          packet,
          "unsupported",
          null,
          {
            code: "UNKNOWN_COMMAND",
            message: `No handler is registered for '${command}'.`
          }
        );

        cacheAndSend(cacheKey, reply);
        return;
      }

      let responded = false;

      function respond(status, result, error) {
        if (responded || !active) return false;

        responded = true;

        const reply = createResponse(
          packet,
          status || "ok",
          result,
          error
        );

        cacheAndSend(cacheKey, reply);
        return true;
      }

      const context = Object.freeze({
        puppeteerId: sender,
        puppetId,
        feature,
        command,
        requestId,
        metadata: { ...puppeteer.metadata },
        respond
      });

      try {
        const value = await handler(packet.payload ?? {}, context);
        try {
          persistCommandState(command, packet.payload ?? {});
        } catch (error) {
          respond("error", null, {
            code: "PERSISTENCE_FAILED",
            message: "The command ran, but its settings could not be saved to the Puppet account."
          });
          console.error("[Puppet Client] Feature-state persistence failed.", error);
          return;
        }

        if (presenceProviders.size) {
          announcePresence({}, sender);
        }

        // A handler may respond manually. Do not send a second response.
        if (!responded) {
          respond("ok", value);
        }
      } catch (error) {
        // If the handler already responded, do not send another response.
        if (!responded) {
          respond(
            "error",
            null,
            {
              code: "EXECUTION_ERROR",
              message: error instanceof Error
                ? error.message
                : "Command execution failed."
            }
          );
        }
      }
    }

    async function runCommand(packet) {
      const requestId =
        typeof packet.requestId === "string" ||
        typeof packet.requestId === "number"
          ? String(packet.requestId)
          : "";

      if (!requestId) return;

      const sender = String(packet.from || "");
      if (!sender || !puppeteers.has(sender) || !puppeteerIsAuthorized(sender)) {
        if (sender) puppeteers.delete(sender);
        return;
      }

      const cacheKey = `${sender}:${requestId}`;

      // A completed request is answered from cache, not executed again.
      if (responseCache.has(cacheKey)) {
        send(responseCache.get(cacheKey));
        return;
      }

      // A request already being processed must not execute a second time.
      if (inFlight.has(cacheKey)) return;

      // Schedule execution after recording the in-flight request.
      const task = Promise.resolve().then(() =>
        executeCommand(packet, cacheKey)
      );

      inFlight.set(cacheKey, task);

      try {
        await task;
      } catch (error) {
        console.error("[Puppet Client Puppet] Unexpected command processing error:", error);
      } finally {
        if (inFlight.get(cacheKey) === task) {
          inFlight.delete(cacheKey);
        }
      }
    }

    function receive(packet) {
      if (!active || !packet || packet.protocol !== PROTOCOL ||
          packet.version !== MESSAGE_VERSION || packet.kind !== "command") return;
      if (packet.to && String(packet.to) !== puppetId) return;
      const sender = String(packet.from || "");
      if (!sender || sender === puppetId) return;
      if (!puppeteerIsAuthorized(sender)) {
        puppeteers.delete(sender);
        return;
      }
      puppeteers.set(sender, { id: sender, label: sender, metadata: {}, lastSeen: Date.now() });
      void runCommand(packet);
    }

    function attachTransport(nextTransport) {
      if (nextTransport !== null && nextTransport !== undefined) {
        if (typeof nextTransport.send !== "function" ||
            typeof nextTransport.subscribe !== "function") {
          throw new TypeError("Transport must provide send(packet) and subscribe(handler).");
        }
      }
      let nextUnsubscribe = null;
      if (nextTransport) {
        nextUnsubscribe = nextTransport.subscribe(receive);
        if (typeof nextUnsubscribe !== "function") {
          throw new TypeError("Transport subscribe(handler) must return an unsubscribe function.");
        }
      }
      if (unsubscribe) {
        try { unsubscribe(); }
        catch (error) { console.warn("[Puppet Client Puppet] Previous transport unsubscribe failed:", error); }
      }
      transport = nextTransport || null;
      unsubscribe = nextUnsubscribe;
      return true;
    }

    function registerCommand(name, handler, metadata = {}) {
      if (
        typeof name !== "string" ||
        !/^[a-z0-9][a-z0-9._-]*$/i.test(name)
      ) {
        throw new TypeError(
          "Command name must use letters, numbers, dot, underscore or hyphen."
        );
      }

      if (typeof handler !== "function") {
        throw new TypeError("Command handler must be a function.");
      }

      if (commands.has(name)) {
        throw new Error(`Command already registered: ${name}`);
      }

      commands.set(name, handler);

      return () => commands.delete(name);
    }

    function unregisterCommand(name) {
      return commands.delete(String(name));
    }

    function persistCommandState(command, payload) {
      const store = ROOT.PuppetClientAccountStore;
      if (!store) return;
      const featureId = String(command).split(".")[0];
      if (!featureId || featureId === "textOverlay") return;
      if (String(command).endsWith(".set")) {
        store.setFeatureState(featureId, {
          command: String(command),
          payload
        });
      } else if (String(command).endsWith(".clear")) {
        store.removeFeatureState(featureId);
      }
    }

    async function restorePersistedCommands() {
      const store = ROOT.PuppetClientAccountStore;
      if (!store || typeof store.getSnapshot !== "function") return [];
      const features = store.getSnapshot().features || {};
      const restored = [];
      for (const [featureId, saved] of Object.entries(features)) {
        if (featureId === "text-overlay" || !saved ||
            typeof saved.command !== "string" ||
            !commands.has(saved.command) ||
            !saved.command.endsWith(".set")) continue;
        const handler = commands.get(saved.command);
        const context = Object.freeze({
          puppeteerId: null,
          puppetId,
          feature: featureId,
          command: saved.command,
          requestId: "restore",
          metadata: {},
          isRestore: true,
          respond: () => false
        });
        try {
          await handler(clonePayload(saved.payload), context);
          restored.push(featureId);
        } catch (error) {
          console.warn("[Puppet Client] Could not restore Puppet feature state '" + featureId + "'.", error);
        }
      }
      return restored;
    }

    function clonePayload(value) {
      try { return JSON.parse(JSON.stringify(value)); }
      catch { return null; }
    }

    function stop() {
      if (!active) return;
      active = false;
      if (unsubscribe) {
        try { unsubscribe(); }
        catch (error) { console.warn("[Puppet Client Puppet] Transport unsubscribe failed:", error); }
      }
      unsubscribe = null;
      transport = null;
      commands.clear();
      puppeteers.clear();
      presenceProviders.clear();
      responseCache.clear();
      inFlight.clear();
      if (ROOT.PuppetClientPuppet === api) delete ROOT.PuppetClientPuppet;
    }

    const api = Object.freeze({
      id: puppetId,
      protocol: PROTOCOL,
      registerCommand,
      unregisterCommand,
      registerPresenceProvider,
      announce: announcePresence,
      getPresence: presenceSnapshot,
      getCommands: () => [...commands.keys()],
      getPuppeteers: () =>
        [...puppeteers.values()].map(item => ({
          ...item,
          metadata: { ...item.metadata }
        })),
      attachTransport,
      restorePersistedCommands,
      stop
    });

    if (options.transport) {
      attachTransport(options.transport);
    }

    return api;
  }

  ROOT.PuppetClientPuppetCore = Object.freeze({
    create,
    protocol: PROTOCOL
  });
})();

/* ===== Puppet Client source: Core/Transport.js ===== */
/* Puppet Client hidden room and account-beep transport.
 * Incoming identity always comes from the BC server envelope, never the packet body.
 */
(() => {
  "use strict";
  const ROOT = window;
  const PROTOCOL = "PUPPET/1";
  const MESSAGE_VERSION = 1;
  const ROOM_CONTENT = "PuppetClient";
  const BEEP_NAMESPACE = "PuppetClient";
  const listeners = new Set();
  const removers = [];
  let installed = false;
  let roomHookReady = false;
  let beepHookReady = false;

  function memberNumber(value) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
  }

  function dispatch(senderRaw, packet, channel) {
    const sender = memberNumber(senderRaw);
    if (!sender || !packet || typeof packet !== "object" || Array.isArray(packet) ||
        packet.protocol !== PROTOCOL || packet.version !== MESSAGE_VERSION) return;
    const receivedPacket = { ...packet };
    // These packet-body fields are never identity authorities. The transport
    // removes any claims and injects only the sender supplied by the game.
    delete receivedPacket.sender;
    receivedPacket.from = sender;
    const message = {
      sender,
      channel,
      packet: receivedPacket
    };
    for (const handler of [...listeners]) {
      try { handler(message); }
      catch (error) {
        console.error("[Puppet Client Transport] A message subscriber failed.", error);
      }
    }
  }

  function installHooks() {
    if (installed) return;
    const api = ROOT.PuppetClientModSDK && ROOT.PuppetClientModSDK.api;
    if (!api || typeof api.hookFunction !== "function") {
      console.error("[Puppet Client Transport] Mod SDK hook API is unavailable.");
      return;
    }
    installed = true;
    try {
      const remove = api.hookFunction("ChatRoomMessage", 100, (args, next) => {
        const data = args && args[0];
        const packet = data && data.Dictionary;
        if (data && data.Type === "Hidden" && data.Content === ROOM_CONTENT &&
            packet && packet.protocol === PROTOCOL && typeof data.Sender === "number") {
          dispatch(data.Sender, packet, "room");
          return;
        }
        return next(args);
      });
      if (typeof remove === "function") removers.push(remove);
      roomHookReady = true;
    } catch (error) {
      console.error("[Puppet Client Transport] Could not hook ChatRoomMessage.", error);
    }

    try {
      const remove = api.hookFunction("ServerAccountBeep", 100, (args, next) => {
        const data = args && args[0];
        const packet = data && data.Message && data.Message[BEEP_NAMESPACE];
        if (data && data.BeepType === "BCX" && packet &&
            packet.protocol === PROTOCOL && typeof data.MemberNumber === "number") {
          dispatch(data.MemberNumber, packet, "beep");
          return;
        }
        return next(args);
      });
      if (typeof remove === "function") removers.push(remove);
      beepHookReady = true;
    } catch (error) {
      console.warn("[Puppet Client Transport] Account-beep hook is unavailable; cross-room reconciliation cannot run.", error);
    }
  }

  function subscribe(handler, localId = null, rawEnvelope = false) {
    if (typeof handler !== "function") throw new TypeError("Transport subscriber must be a function.");
    const id = memberNumber(localId);
    const wrapped = message => {
      if (id && message.sender === id) return;
      if (id && message.packet.to != null && String(message.packet.to) !== id) return;
      handler(rawEnvelope ? message : message.packet);
    };
    listeners.add(wrapped);
    return () => listeners.delete(wrapped);
  }

  function packetBody(packet) {
    if (!packet || typeof packet !== "object" || Array.isArray(packet)) return null;
    const body = { ...packet };
    // Outbound packets do not claim a sender. Bondage Club supplies that on
    // delivery, and dispatch derives the receive-side identity from its envelope.
    delete body.from;
    delete body.sender;
    body.protocol = PROTOCOL;
    body.version = MESSAGE_VERSION;
    return body;
  }

  function sendRoom(packet, targetRaw = null) {
    if (typeof ROOT.ServerSend !== "function") return false;
    const body = packetBody(packet);
    if (!body) return false;
    const target = targetRaw == null ? null : Number(targetRaw);
    if (targetRaw != null && (!Number.isSafeInteger(target) || target <= 0)) return false;
    try {
      const outgoing = {
        Content: ROOM_CONTENT,
        Type: "Hidden",
        Dictionary: body
      };
      if (target !== null) outgoing.Target = target;
      ROOT.ServerSend("ChatRoomChat", outgoing);
      return true;
    } catch (error) {
      console.warn("[Puppet Client Transport] Hidden room send failed.", error);
      return false;
    }
  }

  function sendBeep(packet, targetRaw) {
    if (typeof ROOT.ServerSend !== "function") return false;
    const target = Number(targetRaw);
    if (!Number.isSafeInteger(target) || target <= 0) return false;
    const body = packetBody(packet);
    if (!body) return false;
    if (JSON.stringify(body).length > 900) {
      console.warn("[Puppet Client Transport] Account-beep packet is too large; send refused.");
      return false;
    }
    try {
      ROOT.ServerSend("AccountBeep", {
        MemberNumber: target,
        BeepType: "BCX",
        Message: { [BEEP_NAMESPACE]: body }
      });
      return true;
    } catch (error) {
      console.warn("[Puppet Client Transport] Account-beep send failed.", error);
      return false;
    }
  }

  function targetIsInRoom(targetId) {
    return Array.isArray(ROOT.ChatRoomCharacter) && ROOT.ChatRoomCharacter.some(character =>
      memberNumber(character && character.MemberNumber) === targetId
    );
  }

  function sendTargeted(packet, targetRaw) {
    const target = memberNumber(targetRaw);
    if (!target) return false;
    return targetIsInRoom(target) ? sendRoom(packet, target) : sendBeep(packet, target);
  }

  function create(options = {}) {
    installHooks();
    const localId = memberNumber(options.localId);
    const role = options.role === "puppeteer" || options.role === "puppet"
      ? options.role : null;
    let active = true;
    const subscriptions = new Set();
    return Object.freeze({
      protocol: PROTOCOL,
      version: MESSAGE_VERSION,
      role,
      send(packet) {
        if (!active || !packet || typeof packet !== "object") return false;
        return packet.to == null
          ? sendRoom(packet)
          : sendTargeted(packet, packet.to);
      },
      subscribe(handler) {
        if (!active) throw new Error("Transport is closed.");
        const unsubscribe = subscribe(handler, localId, false);
        subscriptions.add(unsubscribe);
        return () => {
          subscriptions.delete(unsubscribe);
          unsubscribe();
        };
      },
      close() {
        if (!active) return;
        active = false;
        for (const unsubscribe of subscriptions) unsubscribe();
        subscriptions.clear();
      }
    });
  }

  function createSession() {
    installHooks();
    let active = true;
    const subscriptions = new Set();
    return Object.freeze({
      protocol: PROTOCOL,
      version: MESSAGE_VERSION,
      sendRoom(packet, target) {
        return active && sendRoom(packet, target);
      },
      sendBeep(packet, target) {
        return active && sendBeep(packet, target);
      },
      subscribe(handler) {
        if (!active) throw new Error("Relationship transport is closed.");
        const unsubscribe = subscribe(handler, null, true);
        subscriptions.add(unsubscribe);
        return () => {
          subscriptions.delete(unsubscribe);
          unsubscribe();
        };
      },
      close() {
        if (!active) return;
        active = false;
        for (const unsubscribe of subscriptions) unsubscribe();
        subscriptions.clear();
      }
    });
  }

  const api = Object.freeze({
    protocol: PROTOCOL,
    version: MESSAGE_VERSION,
    create,
    createSession,
    sendRoom,
    sendBeep,
    status: () => ({ roomHookReady, beepHookReady, subscribers: listeners.size }),
    stop() {
      for (const remove of removers.splice(0)) {
        try { remove(); } catch {}
      }
      listeners.clear();
      installed = false;
      roomHookReady = false;
      beepHookReady = false;
    }
  });
  ROOT.PuppetClientTransport = api;
  installHooks();
  console.info("[Puppet Client Transport] PUPPET/1 room and account message hooks installed.");
})();

/* ===== Puppet Client source: Core/Bond-Engine.js ===== */
/* Puppet Client relationship engine.
 * Pure state transitions only: no Puppeteer UI, Bondage Club globals, network, timers or storage.
 * Every mutating operation returns a new JSON state plus an explicit result.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module && module.exports) module.exports = api;
  if (root) root.PuppetBondEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const VERSION = 1;
  const REQUEST_TTL_MS = 60_000;
  const ACCEPT_DELAY_MS = 5_000;
  const CONFIRM_DELAY_MS = 5_000;
  const REQUEST_COOLDOWN_MS = 15_000;

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function memberNumber(value) {
    if (typeof value === "number") {
      if (!Number.isSafeInteger(value) || value <= 0) return null;
      return String(value);
    }
    if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) return null;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? String(parsed) : null;
  }

  function validNow(value) {
    return Number.isFinite(value) && value >= 0;
  }

  function validTransactionId(value) {
    return typeof value === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
  }

  function newAccount(id) {
    return {
      schemaVersion: VERSION,
      memberNumber: id,
      revision: 0,
      parent: null,
      children: [],
      seal: null,
      sealedPuppets: [],
      blocked: false,
      allowRequests: true,
      blockedMembers: [],
      cooldowns: {},
      pendingTransactionId: null,
      pendingTransaction: null,
      pendingBond: null,
      settings: {}
    };
  }

  function createWorld(members = []) {
    const world = { schemaVersion: VERSION, accounts: {}, transactions: {} };
    for (const raw of members) {
      const id = memberNumber(raw);
      if (!id) throw new TypeError("Account member number must be a positive safe integer.");
      world.accounts[id] = newAccount(id);
    }
    return world;
  }

  function success(state, extra = {}) {
    return { ok: true, code: "OK", message: "", state, ...extra };
  }

  function failure(state, code, message) {
    return { ok: false, code, message, state };
  }

  function ensureAccount(state, id) {
    if (!state.accounts[id]) state.accounts[id] = newAccount(id);
    return state.accounts[id];
  }

  function account(state, rawId) {
    const id = memberNumber(rawId);
    return id ? state.accounts[id] || null : null;
  }

  function transaction(state, rawId) {
    const id = String(rawId || "");
    return id ? state.transactions[id] || null : null;
  }

  function pairEntry(parentRecord, childId) {
    if (!parentRecord || !Array.isArray(parentRecord.children)) return null;
    return parentRecord.children.find(item =>
      item && item.memberNumber === childId
    ) || null;
  }

  function activeBond(state, parentRaw, childRaw) {
    const parentId = memberNumber(parentRaw);
    const childId = memberNumber(childRaw);
    if (!parentId || !childId || parentId === childId) return false;
    const parent = state.accounts[parentId];
    const child = state.accounts[childId];
    if (!parent || !child || !child.parent || !pairEntry(parent, childId)) return false;
    const listed = pairEntry(parent, childId);
    return child.parent.memberNumber === parentId &&
      typeof child.parent.bondId === "string" &&
      child.parent.bondId.length > 0 &&
      listed.bondId === child.parent.bondId;
  }

  function activeChildren(state, parentRaw) {
    const parentId = memberNumber(parentRaw);
    const parent = parentId ? state.accounts[parentId] : null;
    if (!parent || !Array.isArray(parent.children)) return [];
    return parent.children
      .filter(item => item && activeBond(state, parentId, item.memberNumber))
      .map(item => item.memberNumber)
      .sort((a, b) => Number(a) - Number(b));
  }

  function graphError(state) {
    for (const [id, record] of Object.entries(state.accounts)) {
      if (!record || record.schemaVersion !== VERSION || record.memberNumber !== id) {
        return "ACCOUNT_RECORD_INVALID";
      }
      if (!Array.isArray(record.children) || !Array.isArray(record.blockedMembers) ||
          !Array.isArray(record.sealedPuppets) || typeof record.blocked !== "boolean") {
        return "ACCOUNT_RECORD_INVALID";
      }
      if (record.parent !== null) {
        const parentId = memberNumber(record.parent && record.parent.memberNumber);
        const parent = parentId ? state.accounts[parentId] : null;
        const listed = parent && pairEntry(parent, id);
        if (!parent || !listed || !record.parent.bondId ||
            listed.bondId !== record.parent.bondId) return "ONE_SIDED_PARENT";
      }
      for (const child of record.children) {
        const childId = memberNumber(child && child.memberNumber);
        const childRecord = childId ? state.accounts[childId] : null;
        if (!childRecord || !childRecord.parent ||
            childRecord.parent.memberNumber !== id ||
            childRecord.parent.bondId !== child.bondId) return "ONE_SIDED_CHILD";
      }
    }

    for (const id of Object.keys(state.accounts)) {
      const seen = new Set();
      let cursor = id;
      while (true) {
        if (seen.has(cursor)) return "RELATIONSHIP_CYCLE";
        seen.add(cursor);
        const current = state.accounts[cursor];
        if (!current || !current.parent) break;
        cursor = current.parent.memberNumber;
      }
    }
    return null;
  }

  // With parent -> child direction, adding requester -> target closes a cycle
  // exactly when target is already in requester's Puppeteer-parent chain.
  function findCycleEdges(state) {
    const edges = new Set();
    for (const start of Object.keys(state.accounts)) {
      const order = [];
      const positions = new Map();
      let cursor = start;
      while (cursor && state.accounts[cursor]) {
        if (positions.has(cursor)) {
          const cycleNodes = order.slice(positions.get(cursor));
          for (const childId of cycleNodes) {
            const parentId = state.accounts[childId]?.parent?.memberNumber;
            if (parentId) edges.add(String(parentId) + ":" + childId);
          }
          break;
        }
        positions.set(cursor, order.length);
        order.push(cursor);
        const record = state.accounts[cursor];
        if (!record.parent) break;
        cursor = memberNumber(record.parent.memberNumber);
      }
    }
    return [...edges];
  }

  function createsCycle(state, requesterId, targetId) {
    let cursor = requesterId;
    const seen = new Set();
    while (cursor) {
      if (cursor === targetId) return true;
      if (seen.has(cursor)) return true;
      seen.add(cursor);
      const current = state.accounts[cursor];
      if (!current || !current.parent) return false;
      cursor = current.parent.memberNumber;
    }
    return false;
  }

  function ancestryProblem(state, requesterId, targetId) {
    let cursor = requesterId;
    const seen = new Set();
    while (cursor) {
      if (cursor === targetId) return "CYCLE";
      if (seen.has(cursor)) return "RELATIONSHIP_CYCLE";
      seen.add(cursor);
      const current = state.accounts[cursor];
      if (!current) return "ANCESTRY_RECORD_MISSING";
      if (!current.parent) return null;
      const parentId = memberNumber(current.parent.memberNumber);
      if (!parentId) return "ANCESTRY_RECORD_INVALID";
      const parent = state.accounts[parentId];
      if (!parent) return "ANCESTRY_RECORD_MISSING";
      const listed = pairEntry(parent, cursor);
      if (!listed || listed.bondId !== current.parent.bondId) {
        return "ANCESTRY_RECORD_MISMATCH";
      }
      cursor = parentId;
    }
    return null;
  }

  function locked(record) {
    return !!(record && record.pendingTransactionId);
  }

  function revisionsMatch(state, tx) {
    const a = state.accounts[tx.requester];
    const b = state.accounts[tx.target];
    return !!a && !!b &&
      a.revision === tx.revisions[tx.requester] &&
      b.revision === tx.revisions[tx.target] &&
      a.pendingTransactionId === tx.id &&
      b.pendingTransactionId === tx.id;
  }

  function setPairLocks(state, tx, value) {
    for (const id of [tx.requester, tx.target]) {
      const record = state.accounts[id];
      if (!record) continue;
      if (value) {
        record.pendingTransactionId = tx.id;
        record.pendingTransaction = clone(tx);
      } else if (record.pendingTransactionId === tx.id) {
        record.pendingTransactionId = null;
        record.pendingTransaction = null;
        record.pendingBond = null;
      }
    }
  }

  function cancelMutable(state, tx, reason, now) {
    setPairLocks(state, tx, false);
    tx.phase = "cancelled";
    tx.cancelReason = reason;
    tx.cancelledAt = now;
  }

  function makeTransaction(state, kind, requesterId, targetId, now, id) {
    if (!validTransactionId(id) || state.transactions[id]) return null;
    const requester = state.accounts[requesterId];
    const target = state.accounts[targetId];
    const tx = {
      id,
      kind,
      requester: requesterId,
      target: targetId,
      bondId: "bond:" + id,
      phase: "requested",
      createdAt: now,
      expiresAt: now + REQUEST_TTL_MS,
      acceptReadyAt: kind === "bond" ? now + ACCEPT_DELAY_MS : now,
      confirmReadyAt: null,
      acceptedBy: [],
      confirmedBy: [],
      preparedBy: [],
      finalizedBy: [],
      cancelReason: null,
      revisions: {
        [requesterId]: requester.revision,
        [targetId]: target.revision
      },
      originalBond: kind === "swap" ? {
        puppeteer: requesterId,
        puppet: targetId,
        bondId: requester.children.find(x => x.memberNumber === targetId).bondId,
        puppeteerRevision: requester.revision,
        puppetRevision: target.revision,
        puppeteerSealedPuppetEntry: clone(requester.sealedPuppets.find(x => x.memberNumber === targetId) || null),
        puppetSeal: clone(target.seal)
      } : null
    };
    state.transactions[id] = tx;
    setPairLocks(state, tx, true);
    return tx;
  }

  function requestAllowed(state, requesterId, targetId, now) {
    const requester = state.accounts[requesterId];
    const target = state.accounts[targetId];
    if (!requester || !target) return failure(state, "ACCOUNT_MISSING", "Both account records are required.");
    if (requesterId === targetId) return failure(state, "SELF_BOND", "A player cannot control themselves.");
    if (requester.blocked || target.blocked) {
      return failure(state, "BLOCKED", "Block Puppeteer prevents new Puppet bonds.");
    }
    if (locked(requester) || locked(target)) return failure(state, "TRANSACTION_BUSY", "One player already has a pending relationship transaction.");
    if (requester.seal) return failure(state, "SEALED", "A sealed Puppet cannot use Puppeteer features.");
    if (target.seal) return failure(state, "TARGET_SEALED", "A sealed Puppet cannot become a Puppeteer.");
    const cooldown = Math.max(
      Number(requester.cooldowns[targetId] || 0),
      Number(target.cooldowns[requesterId] || 0)
    );
    if (cooldown > now) return failure(state, "COOLDOWN", "A request cooldown is still active.");
    if (target.blockedMembers.includes(requesterId)) return failure(state, "BLOCKED", "This player has blocked requests from you.");
    if (target.allowRequests === false) {
      return failure(state, "TARGET_REQUESTS_DISABLED", "This player is not accepting tether requests.");
    }
    return null;
  }

  function requestBond(world, requesterRaw, targetRaw, now, requestId) {
    const requesterId = memberNumber(requesterRaw);
    const targetId = memberNumber(targetRaw);
    if (!requesterId || !targetId || !validNow(now) || !validTransactionId(requestId)) {
      return failure(world, "INVALID_ARGUMENT", "Valid member numbers, request ID and timestamp are required.");
    }
    const state = clone(world);
    ensureAccount(state, requesterId);
    ensureAccount(state, targetId);

    const ancestryIssue = ancestryProblem(state, requesterId, targetId);
    if (ancestryIssue) {
      return failure(world, ancestryIssue, ancestryIssue === "CYCLE"
        ? "This bond would create a relationship loop."
        : "The Puppeteer's ancestry could not be verified. Reconcile before requesting.");

    }

    const allowed = requestAllowed(state, requesterId, targetId, now);
    if (allowed) return failure(world, allowed.code, allowed.message);

    const target = state.accounts[targetId];
    if (target.parent) return failure(world, "ALREADY_HAS_PUPPETEER", "This player already has a Puppeteer.");
    if (createsCycle(state, requesterId, targetId)) return failure(world, "CYCLE", "This bond would create a relationship loop.");
    if (state.transactions[requestId]) return failure(world, "DUPLICATE_REQUEST", "That request ID has already been used.");

    const cooldownUntil = now + REQUEST_COOLDOWN_MS;
    state.accounts[requesterId].cooldowns[targetId] = cooldownUntil;
    target.cooldowns[requesterId] = cooldownUntil;
    const tx = makeTransaction(state, "bond", requesterId, targetId, now, requestId);
    if (!tx) return failure(world, "DUPLICATE_REQUEST", "That request is already pending.");
    return success(state, { transaction: clone(tx) });
  }

  function requestSwap(world, puppeteerRaw, puppetRaw, now, requestId) {
    const puppeteerId = memberNumber(puppeteerRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!puppeteerId || !puppetId || !validNow(now) || !validTransactionId(requestId)) {
      return failure(world, "INVALID_ARGUMENT", "Valid member numbers, transaction ID and timestamp are required.");
    }
    const state = clone(world);
    const puppeteer = state.accounts[puppeteerId];
    const puppet = state.accounts[puppetId];
    if (!puppeteer || !puppet) return failure(world, "ACCOUNT_MISSING", "Both account records are required.");
    if (puppeteer.blocked || puppet.blocked) {
      return failure(world, "BLOCKED", "Block Puppeteer prevents swap requests.");
    }
    if (!activeBond(state, puppeteerId, puppetId)) return failure(world, "NOT_BONDED", "Only an existing Puppeteer can propose a swap with their Puppet.");
    if (puppeteer.seal) return failure(world, "SEALED", "A sealed Puppet cannot use Puppeteer features.");
    if (puppet.seal) return failure(world, "TARGET_SEALED", "The Puppet is sealed and cannot become a Puppeteer.");
    if (puppet.blockedMembers.includes(puppeteerId)) return failure(world, "BLOCKED", "This player has blocked swap requests from you.");
    const cooldown = Math.max(Number(puppeteer.cooldowns[puppetId] || 0), Number(puppet.cooldowns[puppeteerId] || 0));
    if (cooldown > now) return failure(world, "COOLDOWN", "A swap request cooldown is still active.");
    if (locked(puppeteer) || locked(puppet)) return failure(world, "TRANSACTION_BUSY", "One player already has a pending relationship transaction.");
    if (state.transactions[requestId]) return failure(world, "DUPLICATE_REQUEST", "That transaction ID has already been used.");
    if (puppeteer.parent) return failure(world, "TARGET_HAS_PUPPETEER", "The current Puppeteer already has another Puppeteer and cannot receive the swapped bond.");

    const projected = clone(state);
    removeBondMutable(projected, puppeteerId, puppetId);
    if (createsCycle(projected, puppetId, puppeteerId)) return failure(world, "CYCLE", "The swap would create a relationship loop.");

    const cooldownUntil = now + REQUEST_COOLDOWN_MS;
    puppeteer.cooldowns[puppetId] = cooldownUntil;
    puppet.cooldowns[puppeteerId] = cooldownUntil;
    const tx = makeTransaction(state, "swap", puppeteerId, puppetId, now, requestId);
    if (!tx) return failure(world, "DUPLICATE_REQUEST", "That transaction is already pending.");
    return success(state, { transaction: clone(tx) });
  }

  function getTransactionForActor(state, actorRaw, txId) {
    const actor = memberNumber(actorRaw);
    const tx = transaction(state, txId);
    if (!actor || !tx) return { error: "TRANSACTION_NOT_FOUND" };
    if (actor !== tx.requester && actor !== tx.target) return { error: "FORBIDDEN" };
    if (tx.phase === "cancelled" || tx.phase === "completed") return { error: "TRANSACTION_CLOSED" };
    return { actor, tx };
  }

  function acceptRequest(world, actorRaw, txId, now) {
    if (!validNow(now)) return failure(world, "INVALID_ARGUMENT", "A valid timestamp is required.");
    const state = clone(world);
    const found = getTransactionForActor(state, actorRaw, txId);
    if (found.error) return failure(world, found.error, "This player cannot accept that transaction.");
    const { actor, tx } = found;
    if (state.accounts[actor].blocked) {
      return failure(world, "BLOCKED", "Block Puppeteer prevents accepting requests.");
    }

    if (tx.kind === "bond") {
      if (actor !== tx.target || tx.phase !== "requested") {
        return failure(world, "FORBIDDEN", "Only the requested player can accept this request.");
      }
      if (now < tx.acceptReadyAt) {
        return failure(world, "ACCEPT_NOT_READY", "The five-second review delay has not finished. You can still decline now.");
      }
    } else {
      if (tx.phase !== "requested" && tx.phase !== "accepting") {
        return failure(world, "FORBIDDEN", "Both swap participants must accept before confirming.");
      }
    }

    if (now >= tx.expiresAt) {
      cancelMutable(state, tx, "EXPIRED", now);
      return success(state, { expired: true, transaction: clone(tx) });
    }
    if (!revisionsMatch(state, tx)) {
      cancelMutable(state, tx, "STALE_REVISION", now);
      return success(state, { cancelled: true, transaction: clone(tx) });
    }
    if (tx.acceptedBy.includes(actor)) {
      return failure(world, "ALREADY_ACCEPTED", "This player has already accepted.");
    }

    tx.acceptedBy.push(actor);
    tx.acceptedBy.sort((a, b) => Number(a) - Number(b));
    const requiredAcceptances = tx.kind === "swap" ? 2 : 1;
    if (tx.acceptedBy.length < requiredAcceptances) {
      tx.phase = "accepting";
      setPairLocks(state, tx, true);
      return success(state, {
        transaction: clone(tx),
        awaitingAcceptanceFrom: tx.requester
      });
    }

    tx.phase = "accepted";
    tx.acceptedAt = now;
    tx.confirmReadyAt = now + CONFIRM_DELAY_MS;
    tx.acceptedBy = [...new Set(tx.acceptedBy)];
    tx.expiresAt = now + REQUEST_TTL_MS;
    setPairLocks(state, tx, true);
    return success(state, { transaction: clone(tx), confirmReadyAt: tx.confirmReadyAt });
  }

  function declineRequest(world, actorRaw, txId, now) {
    if (!validNow(now)) return failure(world, "INVALID_ARGUMENT", "A valid timestamp is required.");
    const state = clone(world);
    const found = getTransactionForActor(state, actorRaw, txId);
    if (found.error) return failure(world, found.error, "This player cannot decline that transaction.");
    const { actor, tx } = found;
    if (actor !== tx.target || tx.phase !== "requested") return failure(world, "FORBIDDEN", "Only the requested player can decline this request.");
    cancelMutable(state, tx, "DECLINED", now);
    return success(state, { transaction: clone(tx) });
  }

  function confirmTransaction(world, actorRaw, txId, now) {
    if (!validNow(now)) return failure(world, "INVALID_ARGUMENT", "A valid timestamp is required.");
    const state = clone(world);
    const found = getTransactionForActor(state, actorRaw, txId);
    if (found.error) return failure(world, found.error, "This player cannot confirm that transaction.");
    const { actor, tx } = found;
    if (tx.phase !== "accepted" && tx.phase !== "confirming") {
      return failure(world, "NOT_ACCEPTED", "The required acceptance step is not complete.");
    }
    if (tx.kind === "bond" && actor !== tx.target) {
      return failure(world, "FORBIDDEN", "Only the requested player can confirm a new bond.");
    }
    if (now >= tx.expiresAt) {
      cancelMutable(state, tx, "EXPIRED", now);
      return success(state, { expired: true, transaction: clone(tx) });
    }
    if (now < tx.confirmReadyAt) {
      return failure(world, "CONFIRM_NOT_READY", "The five-second confirmation delay has not finished.");
    }
    if (tx.confirmedBy.includes(actor)) return failure(world, "ALREADY_CONFIRMED", "This player has already confirmed.");
    if (!revisionsMatch(state, tx)) {
      cancelMutable(state, tx, "STALE_REVISION", now);
      return success(state, { cancelled: true, transaction: clone(tx) });
    }
    tx.confirmedBy.push(actor);
    tx.confirmedBy.sort((a, b) => Number(a) - Number(b));
    tx.phase = tx.kind === "bond" || tx.confirmedBy.length === 2
      ? "confirmed" : "confirming";
    setPairLocks(state, tx, true);
    return success(state, { transaction: clone(tx) });
  }

  function validateTransactionGraph(state, tx) {
    if (tx.kind === "bond") {
      if (state.accounts[tx.target].parent) return "ALREADY_HAS_PUPPETEER";
      if (createsCycle(state, tx.requester, tx.target)) return "CYCLE";
      return null;
    }
    const original = tx.originalBond;
    if (!original || !activeBond(state, original.puppeteer, original.puppet)) return "ORIGINAL_BOND_MISSING";
    if (state.accounts[original.puppeteer].parent) return "TARGET_HAS_PUPPETEER";
    const projected = clone(state);
    removeBondMutable(projected, original.puppeteer, original.puppet);
    return createsCycle(projected, original.puppet, original.puppeteer) ? "CYCLE" : null;
  }

  function prepareTransaction(world, actorRaw, txId, now) {
    if (!validNow(now)) return failure(world, "INVALID_ARGUMENT", "A valid timestamp is required.");
    const state = clone(world);
    const found = getTransactionForActor(state, actorRaw, txId);
    if (found.error) return failure(world, found.error, "This player cannot prepare that transaction.");
    const { actor, tx } = found;
    if (tx.phase !== "confirmed" && tx.phase !== "preparing" && tx.phase !== "prepared") return failure(world, "CONFIRMATIONS_REQUIRED", "Both players must confirm before preparation.");
    if (now >= tx.expiresAt) {
      cancelMutable(state, tx, "EXPIRED", now);
      return success(state, { expired: true, transaction: clone(tx) });
    }
    if (!revisionsMatch(state, tx)) {
      cancelMutable(state, tx, "STALE_REVISION", now);
      return success(state, { cancelled: true, transaction: clone(tx) });
    }
    const invalid = validateTransactionGraph(state, tx);
    if (invalid) {
      cancelMutable(state, tx, invalid, now);
      return success(state, { cancelled: true, transaction: clone(tx) });
    }
    if (tx.preparedBy.includes(actor)) return failure(world, "ALREADY_PREPARED", "This account has already prepared the transaction.");
    tx.preparedBy.push(actor);
    tx.preparedBy.sort((a, b) => Number(a) - Number(b));
    state.accounts[actor].pendingBond = {
      transactionId: tx.id,
      bondId: tx.bondId,
      kind: tx.kind,
      peer: actor === tx.requester ? tx.target : tx.requester,
      phase: "prepared"
    };
    tx.phase = tx.preparedBy.length === 2 ? "prepared" : "preparing";
    setPairLocks(state, tx, true);
    return success(state, { transaction: clone(tx) });
  }

  function removeBondMutable(state, puppeteerId, puppetId) {
    const puppeteer = state.accounts[puppeteerId];
    const puppet = state.accounts[puppetId];
    if (!puppeteer || !puppet) return false;
    const before = puppeteer.children.length;
    puppeteer.children = puppeteer.children.filter(item => item.memberNumber !== puppetId);
    const hadParent = puppet.parent && puppet.parent.memberNumber === puppeteerId;
    if (hadParent) puppet.parent = null;
    const hadSeal = puppet.seal && puppet.seal.puppeteer === puppeteerId;
    if (hadSeal) puppet.seal = null;
    puppeteer.sealedPuppets = puppeteer.sealedPuppets.filter(item => item.memberNumber !== puppetId);
    return before !== puppeteer.children.length || !!hadParent || !!hadSeal;
  }

  function applyTransactionMutable(state, tx, now) {
    if (tx.kind === "bond") {
      const puppeteer = state.accounts[tx.requester];
      const puppet = state.accounts[tx.target];
      puppeteer.children.push({ memberNumber: tx.target, bondId: tx.bondId });
      puppet.parent = { memberNumber: tx.requester, bondId: tx.bondId };
      puppeteer.children.sort((a, b) => Number(a.memberNumber) - Number(b.memberNumber));
      puppeteer.revision += 1;
      puppet.revision += 1;
    } else {
      const puppeteerId = tx.originalBond.puppeteer;
      const puppetId = tx.originalBond.puppet;
      removeBondMutable(state, puppeteerId, puppetId);
      const newPuppeteer = state.accounts[puppetId];
      const newPuppet = state.accounts[puppeteerId];
      newPuppeteer.children.push({ memberNumber: puppeteerId, bondId: tx.bondId });
      newPuppet.parent = { memberNumber: puppetId, bondId: tx.bondId };
      newPuppeteer.children.sort((a, b) => Number(a.memberNumber) - Number(b.memberNumber));
      newPuppeteer.revision += 1;
      newPuppet.revision += 1;
    }
    setPairLocks(state, tx, false);
    tx.phase = "completed";
    tx.completedAt = now;
  }

  function finalizeTransaction(world, actorRaw, txId, now) {
    if (!validNow(now)) return failure(world, "INVALID_ARGUMENT", "A valid timestamp is required.");
    const state = clone(world);
    const found = getTransactionForActor(state, actorRaw, txId);
    if (found.error) return failure(world, found.error, "This player cannot finalize that transaction.");
    const { actor, tx } = found;
    if (tx.phase !== "prepared" && tx.phase !== "finalizing") return failure(world, "PREPARATION_REQUIRED", "Both accounts must prepare before finalization.");
    if (now >= tx.expiresAt) {
      cancelMutable(state, tx, "EXPIRED", now);
      return success(state, { expired: true, transaction: clone(tx) });
    }
    if (!revisionsMatch(state, tx)) {
      cancelMutable(state, tx, "STALE_REVISION", now);
      return success(state, { cancelled: true, transaction: clone(tx) });
    }
    if (tx.finalizedBy.includes(actor)) return failure(world, "ALREADY_FINALIZED", "This account has already finalized.");
    tx.finalizedBy.push(actor);
    tx.finalizedBy.sort((a, b) => Number(a) - Number(b));
    if (tx.finalizedBy.length === 2) {
      const invalid = validateTransactionGraph(state, tx);
      if (invalid) {
        cancelMutable(state, tx, invalid, now);
        return success(state, { cancelled: true, transaction: clone(tx) });
      }
      applyTransactionMutable(state, tx, now);
    } else {
      tx.phase = "finalizing";
      setPairLocks(state, tx, true);
    }
    return success(state, { transaction: clone(tx), active: tx.phase === "completed" });
  }

  function cancelTransaction(world, actorRaw, txId, now, reason = "CANCELLED") {
    if (!validNow(now)) return failure(world, "INVALID_ARGUMENT", "A valid timestamp is required.");
    const state = clone(world);
    const found = getTransactionForActor(state, actorRaw, txId);
    if (found.error) return failure(world, found.error, "This player cannot cancel that transaction.");
    cancelMutable(state, found.tx, String(reason), now);
    return success(state, { transaction: clone(found.tx) });
  }

  function expireTransactions(world, now) {
    if (!validNow(now)) return failure(world, "INVALID_ARGUMENT", "A valid timestamp is required.");
    const state = clone(world);
    const expired = [];
    for (const tx of Object.values(state.transactions)) {
      if (tx.phase !== "completed" && tx.phase !== "cancelled" && now >= tx.expiresAt) {
        cancelMutable(state, tx, "EXPIRED", now);
        expired.push(tx.id);
      }
    }
    return success(state, { expired });
  }

  function releaseBond(world, senderRaw, puppetRaw) {
    const sender = memberNumber(senderRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!sender || !puppetId) return failure(world, "INVALID_ARGUMENT", "Valid member numbers are required.");
    const state = clone(world);
    const parent = state.accounts[sender];
    const child = state.accounts[puppetId];
    if (!parent || !child) return failure(world, "ACCOUNT_MISSING", "Both account records are required.");
    if (locked(parent) || locked(child)) return failure(world, "TRANSACTION_BUSY", "A relationship transaction is pending.");
    if (parent.seal) return failure(world, "SEALED", "A sealed Puppet cannot use Puppeteer features.");
    if (!activeBond(state, sender, puppetId)) {
      return failure(world, "NOT_BONDED", "Only the current Puppeteer can release an active bond.");
    }
    const ancestryIssue = ancestryProblem(state, sender, puppetId);
    if (ancestryIssue) return failure(world, ancestryIssue, "The relationship ancestry is not verified; release is blocked until reconciliation.");
    removeBondMutable(state, sender, puppetId);
    parent.revision += 1;
    child.revision += 1;
    return success(state, { released: { puppeteer: sender, puppet: puppetId } });
  }

  function setLocalBlock(world, actorRaw, enabledRaw, now) {
    const actor = memberNumber(actorRaw);
    if (!actor || typeof enabledRaw !== "boolean" || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT", "A valid member number, boolean state and timestamp are required.");
    }
    const state = clone(world);
    const record = ensureAccount(state, actor);
    if (record.blocked === enabledRaw) return success(state, { blocked: enabledRaw });
    if (enabledRaw) {
      if (locked(record)) return failure(world, "TRANSACTION_BUSY", "Finish or cancel the pending transaction before enabling Block Puppeteer.");
      if (record.parent || activeChildren(state, actor).length > 0) {
        return failure(world, "CONNECTED", "Block Puppeteer can be enabled only when you have no active Puppet bonds.");
      }
      const liveTransaction = Object.values(state.transactions).some(tx =>
        tx && tx.phase !== "completed" && tx.phase !== "cancelled" &&
        (tx.requester === actor || tx.target === actor)
      );
      if (liveTransaction) return failure(world, "TRANSACTION_BUSY", "Finish or cancel the pending transaction before enabling Block Puppeteer.");
    }
    record.blocked = enabledRaw;
    record.revision += 1;
    return success(state, { blocked: enabledRaw });
  }

  function setAllowRequests(world, actorRaw, enabledRaw, now) {
    const actor = memberNumber(actorRaw);
    if (!actor || typeof enabledRaw !== "boolean" || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT", "A valid member number, boolean state and timestamp are required.");
    }
    const state = clone(world);
    const record = ensureAccount(state, actor);
    if (record.allowRequests === enabledRaw) {
      return success(state, { allowRequests: enabledRaw, cancelledTransactions: [] });
    }
    const cancelledTransactions = [];
    if (!enabledRaw) {
      // Disabling requests must never leave an incoming request that could be
      // accepted later. Fail closed and cancel every pending incoming bond.
      for (const tx of Object.values(state.transactions)) {
        if (!tx || tx.phase === "completed" || tx.phase === "cancelled") continue;
        if (tx.kind !== "bond" || tx.target !== actor) continue;
        cancelMutable(state, tx, "REQUESTS_DISABLED", now);
        cancelledTransactions.push(tx.id);
      }
    }
    record.allowRequests = enabledRaw;
    record.revision += 1;
    return success(state, { allowRequests: enabledRaw, cancelledTransactions });
  }

  function emergencyRelease(world, actorRaw, now) {
    const actor = memberNumber(actorRaw);
    if (!actor || !validNow(now)) return failure(world, "INVALID_ARGUMENT", "A valid member number and timestamp are required.");
    const state = clone(world);
    const record = state.accounts[actor];
    if (!record) return failure(world, "ACCOUNT_MISSING", "The account record is required.");
    const parentId = record.parent && memberNumber(record.parent.memberNumber);
    if (!parentId) {
      return failure(world, "NOT_BONDED", "No active Puppet bond can be released with the Safeword.");
    }
    const parent = state.accounts[parentId];
    if (parent) {
      removeBondMutable(state, parentId, actor);
    } else {
      record.parent = null;
      record.seal = null;
    }
    const cancelledTransactions = [];
    for (const tx of Object.values(state.transactions)) {
      if (!tx || tx.phase === "completed" || tx.phase === "cancelled") continue;
      if (tx.requester !== actor && tx.target !== actor) continue;
      cancelMutable(state, tx, "SAFEWORD", now);
      cancelledTransactions.push(tx.id);
    }
    record.pendingTransactionId = null;
    record.pendingTransaction = null;
    record.pendingBond = null;
    if (parent) parent.revision += 1;
    record.revision += 1;
    return success(state, {
      released: { puppeteer: parentId, puppet: actor },
      cancelledTransactions,
      emergency: true
    });
  }

  function sealPuppet(world, senderRaw, puppetRaw, now) {
    const sender = memberNumber(senderRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!sender || !puppetId || !validNow(now)) return failure(world, "INVALID_ARGUMENT", "Valid member numbers and timestamp are required.");
    const state = clone(world);
    const parent = state.accounts[sender];
    const child = state.accounts[puppetId];
    if (!parent || !child) return failure(world, "ACCOUNT_MISSING", "Both account records are required.");
    if (locked(parent) || locked(child)) return failure(world, "TRANSACTION_BUSY", "A relationship transaction is pending.");
    if (parent.seal) return failure(world, "SEALED", "A sealed Puppet cannot use Puppeteer features.");
    if (!activeBond(state, sender, puppetId)) return failure(world, "NOT_BONDED", "Only the Puppet's current Puppeteer can seal them.");
    const ancestryIssue = ancestryProblem(state, sender, puppetId);
    if (ancestryIssue) return failure(world, ancestryIssue, "The relationship ancestry is not verified; sealing is blocked until reconciliation.");
    if (parent.seal) return failure(world, "SEALED", "A sealed Puppet cannot use Puppeteer features.");
    if ((Array.isArray(child.children) && child.children.length > 0) ||
        activeChildren(state, puppetId).length > 0) {
      return failure(world, "PUPPET_HAS_PUPPETS", "This Puppet controls other players. Release those bonds before sealing them.");
    }
    if (child.seal && child.seal.puppeteer !== sender) return failure(world, "ALREADY_SEALED", "This Puppet is already sealed by another relationship.");
    child.seal = { puppeteer: sender, bondId: child.parent.bondId, createdAt: now };
    parent.sealedPuppets = parent.sealedPuppets.filter(item => item.memberNumber !== puppetId);
    parent.sealedPuppets.push({ memberNumber: puppetId, bondId: child.parent.bondId });
    parent.revision += 1;
    child.revision += 1;
    return success(state, { sealed: { puppeteer: sender, puppet: puppetId } });
  }

  function blockPlayer(world, actorRaw, blockedRaw, now) {
    const actor = memberNumber(actorRaw);
    const blocked = memberNumber(blockedRaw);
    if (!actor || !blocked || actor === blocked || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT", "Valid, different member numbers and timestamp are required.");
    }
    const state = clone(world);
    const record = ensureAccount(state, actor);
    const alreadyBlocked = record.blockedMembers.includes(blocked);
    const cancelledTransactions = [];

    // A block changes the account revision used by every outstanding
    // transaction. Abort transactions with this peer; refuse unrelated
    // in-flight work rather than leaving its pair locks stale.
    for (const tx of Object.values(state.transactions)) {
      if (tx.phase === "completed" || tx.phase === "cancelled") continue;
      const involvesActor = tx.requester === actor || tx.target === actor;
      if (!involvesActor) continue;
      const peer = tx.requester === actor ? tx.target : tx.requester;
      if (peer !== blocked) {
        return failure(world, "TRANSACTION_BUSY",
          "Cancel the other pending relationship transaction before changing your blocklist.");
      }
      cancelMutable(state, tx, "BLOCKED", now);
      cancelledTransactions.push({ transactionId: tx.id, peer });
    }

    if (!alreadyBlocked) {
      record.blockedMembers.push(blocked);
      record.blockedMembers.sort((a, b) => Number(a) - Number(b));
      record.revision += 1;
    }
    return success(state, {
      blockedMembers: [...record.blockedMembers],
      cancelledTransactions
    });
  }

  function unblockPlayer(world, actorRaw, blockedRaw) {
    const actor = memberNumber(actorRaw);
    const blocked = memberNumber(blockedRaw);
    if (!actor || !blocked || actor === blocked) {
      return failure(world, "INVALID_ARGUMENT", "Valid, different member numbers are required.");
    }
    const state = clone(world);
    const record = ensureAccount(state, actor);
    const previousLength = record.blockedMembers.length;
    if (record.pendingTransactionId &&
        record.blockedMembers.includes(blocked)) {
      return failure(world, "TRANSACTION_BUSY",
        "Cancel the pending relationship transaction before changing your blocklist.");
    }
    record.blockedMembers = record.blockedMembers.filter(id => id !== blocked);
    if (record.blockedMembers.length !== previousLength) record.revision += 1;
    return success(state, { blockedMembers: [...record.blockedMembers] });
  }

  function authorizeCommand(world, actualSenderRaw, puppetRaw) {
    const sender = memberNumber(actualSenderRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!sender || !puppetId) return failure(world, "INVALID_ARGUMENT", "Valid member numbers are required.");
    const puppeteer = world.accounts[sender];
    const puppet = world.accounts[puppetId];
    if (!puppeteer || !puppet) return failure(world, "ACCOUNT_MISSING", "Both account records are required.");
    if (puppeteer.seal) return failure(world, "SEALED", "A sealed Puppet cannot access Puppeteer features.");
    if (locked(puppeteer) || locked(puppet)) return failure(world, "TRANSACTION_BUSY", "Relationship verification is pending.");
    if (!activeBond(world, sender, puppetId)) return failure(world, "NOT_BONDED", "Commands are accepted only from the Puppet's verified Puppeteer.");
    const ancestryIssue = ancestryProblem(world, sender, puppetId);
    if (ancestryIssue) return failure(world, ancestryIssue, "The relationship ancestry is not verified; control is blocked until reconciliation.");
    return success(world, { authorized: true, puppeteer: sender, puppet: puppetId });
  }

  function isPuppet(world, rawId) {
    const id = memberNumber(rawId);
    const record = id ? world.accounts[id] : null;
    return !!(record && record.parent && activeBond(world, record.parent.memberNumber, id));
  }

  function isPuppeteer(world, rawId) {
    const id = memberNumber(rawId);
    return !!(id && activeChildren(world, id).length > 0);
  }

  function reconcilePair(world, parentRaw, childRaw) {
    const parentId = memberNumber(parentRaw);
    const childId = memberNumber(childRaw);
    if (!parentId || !childId || parentId === childId) return failure(world, "INVALID_ARGUMENT", "Valid different member numbers are required.");
    const state = clone(world);
    const parent = state.accounts[parentId];
    const child = state.accounts[childId];
    if (!parent || !child) return failure(world, "ACCOUNT_MISSING", "Both account records are required.");
    const listed = pairEntry(parent, childId);
    const parentSealEntry = parent.sealedPuppets.find(x => x.memberNumber === childId) || null;
    const pointsToParent = !!(child.parent && child.parent.memberNumber === parentId);
    const matched = pointsToParent && !!listed &&
      child.parent.bondId === listed.bondId;
    if (matched) {
      const sealListed = parent.sealedPuppets.some(x => x.memberNumber === childId && x.bondId === listed.bondId);
      const sealPresent = !!(child.seal && child.seal.puppeteer === parentId && child.seal.bondId === listed.bondId);
      if (sealListed !== sealPresent) {
        parent.sealedPuppets = parent.sealedPuppets.filter(x => x.memberNumber !== childId);
        child.seal = null;
        parent.revision += 1;
        child.revision += 1;
        return success(state, { status: "seal_mismatch_cleared" });
      }
      return success(state, { status: "matched" });
    }
    let changed = false;
    if (listed) {
      parent.children = parent.children.filter(x => x.memberNumber !== childId);
      changed = true;
    }
    if (parentSealEntry) {
      parent.sealedPuppets = parent.sealedPuppets.filter(x => x.memberNumber !== childId);
      changed = true;
    }
    if (pointsToParent) {
      child.parent = null;
      child.seal = null;
      changed = true;
    } else if (child.seal && child.seal.puppeteer === parentId) {
      child.seal = null;
      changed = true;
    }
    if (changed) {
      parent.revision += 1;
      child.revision += 1;
    }
    return success(state, { status: changed ? "one_sided_bond_cleared" : "no_relationship" });
  }

  function reconcileAll(world, now) {
    if (!validNow(now)) return failure(world, "INVALID_ARGUMENT", "A valid timestamp is required.");
    let state = clone(world);
    const pairs = new Set();
    for (const record of Object.values(state.accounts)) {
      if (record.parent) pairs.add(record.parent.memberNumber + ":" + record.memberNumber);
      for (const child of record.children || []) pairs.add(record.memberNumber + ":" + child.memberNumber);
      for (const sealed of record.sealedPuppets || []) pairs.add(record.memberNumber + ":" + sealed.memberNumber);
      // Include a child-side seal even when the Puppeteer's snapshot lost its
      // matching sealedPuppets entry. Otherwise the orphan seal could persist.
      if (record.seal && record.seal.puppeteer) {
        pairs.add(String(record.seal.puppeteer) + ":" + record.memberNumber);
      }
    }
    const cleared = [];
    for (const pair of pairs) {
      const [parentId, childId] = pair.split(":");
      const result = reconcilePair(state, parentId, childId);
      if (!result.ok) return failure(world, result.code, result.message);
      state = result.state;
      if (result.status === "one_sided_bond_cleared" || result.status === "seal_mismatch_cleared") cleared.push(pair);
    }
    const cyclesCleared = findCycleEdges(state);
    for (const pair of cyclesCleared) {
      const [parentId, childId] = pair.split(":");
      if (removeBondMutable(state, parentId, childId)) {
        state.accounts[parentId].revision += 1;
        state.accounts[childId].revision += 1;
      }
    }
    const cancelled = [];
    for (const tx of Object.values(state.transactions)) {
      if (tx.phase !== "completed" && tx.phase !== "cancelled") {
        cancelMutable(state, tx, "RECONNECT_RECONCILE", now);
        cancelled.push(tx.id);
      }
    }
    const orphanedLocks = [];
    for (const record of Object.values(state.accounts)) {
      if (record.pendingTransactionId || record.pendingTransaction) {
        orphanedLocks.push(record.memberNumber);
        record.pendingTransactionId = null;
        record.pendingTransaction = null;
        record.pendingBond = null;
        record.revision += 1;
      }
    }
    const consistencyIssue = graphError(state);
    if (consistencyIssue) return failure(state, "RECONCILE_INCOMPLETE", "Relationship reconciliation remains inconsistent: " + consistencyIssue);
    return success(state, { cleared, cyclesCleared, cancelled, orphanedLocks });
  }

  function receive(world, envelope, packet, now) {
    const sender = memberNumber(envelope && envelope.sender);
    if (!sender || !packet || typeof packet !== "object" || !validNow(now)) {
      return failure(world, "INVALID_ENVELOPE", "A valid server sender envelope, packet and timestamp are required.");
    }
    if (packet.version !== VERSION) {
      return failure(world, "BAD_VERSION", "The relationship message version is unsupported.");
    }
    // Sender and role fields inside the packet are deliberately ignored.
    switch (packet.kind) {
      case "request":
        return requestBond(world, sender, packet.target, now, packet.transactionId);
      case "swap":
        return requestSwap(world, sender, packet.puppet, now, packet.transactionId);
      case "accept":
        return acceptRequest(world, sender, packet.transactionId, now);
      case "decline":
        return declineRequest(world, sender, packet.transactionId, now);
      case "confirm":
        return confirmTransaction(world, sender, packet.transactionId, now);
      case "prepare":
        return prepareTransaction(world, sender, packet.transactionId, now);
      case "finalize":
        return finalizeTransaction(world, sender, packet.transactionId, now);
      case "cancel":
        return cancelTransaction(world, sender, packet.transactionId, now);
      case "release":
        return releaseBond(world, sender, packet.puppet);
      case "safeword":
        return emergencyRelease(world, sender, now);
      case "seal":
        return sealPuppet(world, sender, packet.puppet, now);
      default:
        return failure(world, "UNKNOWN_MESSAGE", "Unsupported relationship message.");
    }
  }

  function hydrateWorld(accountRecords) {
    if (!Array.isArray(accountRecords)) {
      return failure(createWorld(), "INVALID_RECORDS", "Account records must be an array.");
    }
    const state = { schemaVersion: VERSION, accounts: {}, transactions: {} };
    const conflicts = [];
    const orphanedLocks = [];

    for (const rawRecord of accountRecords) {
      if (!rawRecord || typeof rawRecord !== "object") {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record is not an object.");
      }
      const id = memberNumber(rawRecord.memberNumber);
      if (!id || rawRecord.schemaVersion !== VERSION) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid member number or schema version.");
      }
      if (state.accounts[id]) {
        return failure(state, "DUPLICATE_ACCOUNT_RECORD", "More than one snapshot was supplied for the same account.");
      }
      state.accounts[id] = clone(rawRecord);
      if (rawRecord.blocked === undefined) state.accounts[id].blocked = false;
      else if (typeof rawRecord.blocked !== "boolean") {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid Block Puppeteer value.");
      }
      if (rawRecord.allowRequests === undefined) state.accounts[id].allowRequests = true;
      else if (typeof rawRecord.allowRequests !== "boolean") {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid Allow Tether Requests value.");
      }
    }

    // Missing peer snapshots are represented by empty records so reconciliation
    // can fail closed and remove one-sided bonds/seals instead of getting stuck.
    for (const record of Object.values(state.accounts)) {
      if (record.parent) ensureAccount(state, record.parent.memberNumber);
      for (const child of record.children || []) ensureAccount(state, child.memberNumber);
      for (const sealed of record.sealedPuppets || []) ensureAccount(state, sealed.memberNumber);
      if (record.seal && record.seal.puppeteer) ensureAccount(state, record.seal.puppeteer);
      if (record.pendingTransaction && record.pendingTransaction.requester) {
        ensureAccount(state, record.pendingTransaction.requester);
        ensureAccount(state, record.pendingTransaction.target);
      }
    }

    for (const [id, record] of Object.entries(state.accounts)) {
      const transactionId = record.pendingTransactionId;
      const pending = record.pendingTransaction;
      if (!transactionId && !pending) continue;
      if (!transactionId || !pending || pending.id !== transactionId ||
          (pending.requester !== id && pending.target !== id)) {
        orphanedLocks.push(id);
        continue;
      }
      const existing = state.transactions[transactionId];
      if (!existing) {
        state.transactions[transactionId] = clone(pending);
      } else if (JSON.stringify(existing) !== JSON.stringify(pending)) {
        conflicts.push(transactionId);
      }
    }

    for (const id of conflicts) {
      const tx = state.transactions[id];
      if (tx) {
        tx.phase = "pending_record_mismatch";
        tx.cancelReason = "PENDING_RECORD_MISMATCH";
      }
    }
    return success(state, { conflicts, orphanedLocks });
  }

  function snapshot(world, rawId) {
    const id = memberNumber(rawId);
    return id && world.accounts[id] ? clone(world.accounts[id]) : null;
  }

  return Object.freeze({
    VERSION,
    REQUEST_TTL_MS,
    ACCEPT_DELAY_MS,
    CONFIRM_DELAY_MS,
    REQUEST_COOLDOWN_MS,
    createWorld,
    memberNumber,
    snapshot,
    activeBond,
    activeChildren,
    isPuppet,
    isPuppeteer,
    graphError,
    createsCycle,
    ancestryProblem,
    requestBond,
    requestSwap,
    acceptRequest,
    declineRequest,
    confirmTransaction,
    prepareTransaction,
    finalizeTransaction,
    cancelTransaction,
    expireTransactions,
    releaseBond,
    setAllowRequests,
    setLocalBlock,
    emergencyRelease,
    sealPuppet,
    blockPlayer,
    unblockPlayer,
    authorizeCommand,
    reconcilePair,
    reconcileAll,
    hydrateWorld,
    receive
  });
});

/* ===== Puppet Client source: UI/Bond-Dialogs.js ===== */
/* Puppet Client relationship dialogs.
 * All player-controlled values are written with textContent, never parsed as HTML.
 * The account/network service is connected later by the runtime and registers one action handler.
 */
(() => {
  "use strict";
  const ROOT = window;
  const KEY = "__PUPPET_BOND_DIALOGS__";
  const STYLE_ID = "puppet-bond-dialogs-style";
  const old = ROOT[KEY];
  if (old && typeof old.stop === "function") {
    try { old.stop(); } catch {}
  }

  let overlay = null;
  let panel = null;
  let body = null;
  let status = null;
  let countdownTimer = null;
  let keyHandler = null;
  let actionHandler = null;
  let safetyDock = null;
  let safewordButton = null;
  let unblockButton = null;
  let safetyState = { hasPuppetBond: false, locallyBlocked: false };

  const make = (tag, className, value) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined && value !== null) node.textContent = String(value);
    return node;
  };

  function stopCountdown() {
    if (countdownTimer !== null) {
      clearTimeout(countdownTimer);
      countdownTimer = null;
    }
  }

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = make("style");
    style.id = STYLE_ID;
    style.textContent = [
      "#puppet-bond-overlay{position:fixed;inset:0;z-index:2147483646;display:flex;align-items:center;justify-content:center;padding:18px;background:rgba(4,5,12,.78);font:15px/1.5 system-ui,Segoe UI,sans-serif;color:#f5f2ff}",
      "#puppet-bond-overlay[hidden]{display:none}",
      "#puppet-safety-dock{position:fixed;right:14px;bottom:14px;z-index:2147483645;display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}",
      "#puppet-safety-dock[hidden]{display:none}",
      "#puppet-bond-panel{width:min(820px,96vw);max-height:min(850px,92vh);overflow:auto;background:#111522;border:1px solid #6876a9;border-radius:16px;box-shadow:0 20px 70px #000b;padding:22px}",
      "#puppet-bond-panel *{box-sizing:border-box}",
      ".pbd-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;border-bottom:1px solid #343d5a;padding-bottom:14px;margin-bottom:16px}",
      ".pbd-title{font-size:23px;font-weight:800;letter-spacing:.3px;color:#e3ddff}",
      ".pbd-subtitle{color:#aab2cb;font-size:13px;margin-top:3px}",
      ".pbd-close{border:1px solid #59627c;background:#20283d;color:#eef0ff;border-radius:8px;padding:7px 12px;cursor:pointer}",
      ".pbd-section{border:1px solid #303a54;background:#171e30;border-radius:11px;padding:14px;margin:12px 0}",
      ".pbd-section h3{margin:0 0 9px;font-size:15px;color:#c9d4ff;letter-spacing:.4px}",
      ".pbd-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0;border-top:1px solid #29334b}",
      ".pbd-row:first-of-type{border-top:0}",
      ".pbd-name{font-weight:650;overflow-wrap:anywhere}",
      ".pbd-meta{font-size:12px;color:#9da8c5}",
      ".pbd-status{font-size:16px;font-weight:800;color:#d9d3ff;margin:4px 0}",
      ".pbd-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}",
      ".pbd-button{border:1px solid #6978a7;background:#27334f;color:#f6f4ff;border-radius:8px;padding:9px 13px;font:inherit;font-weight:700;cursor:pointer}",
      ".pbd-button:hover:not(:disabled){background:#35466b;border-color:#a6b6ee}",
      ".pbd-button.primary{background:#4b4d83;border-color:#a2a3e6}",
      ".pbd-button.danger{background:#492b42;border-color:#9c638d}",
      ".pbd-button:disabled{opacity:.42;cursor:not-allowed}",
      ".pbd-empty{color:#aab2cb;font-size:13px;padding:8px 0}",
      ".pbd-note{margin-top:12px;border-left:3px solid #7f8fca;padding:8px 11px;background:#1a2237;color:#c5cce4;font-size:13px;white-space:pre-wrap}",
      ".pbd-error{border-left-color:#d58d9f;color:#ffd9e2}",
      ".pbd-countdown{font-size:17px;font-weight:800;color:#d9d3ff;margin:12px 0}",
      ".pbd-footer{display:flex;justify-content:flex-end;gap:9px;margin-top:16px}",
      "@media(max-width:560px){#puppet-bond-panel{padding:14px}.pbd-row{align-items:flex-start;flex-direction:column}.pbd-title{font-size:19px}}"
    ].join("\n");
    (document.head || document.documentElement).appendChild(style);
  }

  function close() {
    stopCountdown();
    if (keyHandler) {
      ROOT.removeEventListener("keydown", keyHandler, true);
      keyHandler = null;
    }
    overlay?.remove();
    overlay = panel = body = status = null;
  }

  function openFrame(title, subtitle = "") {
    close();
    if (!document.body) return false;
    ensureStyle();
    overlay = make("div");
    overlay.id = "puppet-bond-overlay";
    panel = make("section");
    panel.id = "puppet-bond-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", title);
    const head = make("header", "pbd-head");
    const titleWrap = make("div");
    titleWrap.append(make("div", "pbd-title", title), make("div", "pbd-subtitle", subtitle));
    const closeButton = make("button", "pbd-close", "Close");
    closeButton.type = "button";
    closeButton.addEventListener("click", close);
    head.append(titleWrap, closeButton);
    body = make("div");
    status = make("div", "pbd-note");
    status.hidden = true;
    panel.append(head, body, status);
    overlay.appendChild(panel);
    overlay.addEventListener("click", event => {
      if (event.target === overlay) close();
    });
    document.body.appendChild(overlay);
    keyHandler = event => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    };
    ROOT.addEventListener("keydown", keyHandler, true);
    closeButton.focus({ preventScroll: true });
    return true;
  }

  function setStatus(message, isError = false) {
    if (!status) return;
    status.textContent = String(message || "");
    status.hidden = !message;
    status.classList.toggle("pbd-error", !!isError);
  }

  function sendAction(action) {
    if (typeof actionHandler !== "function") {
      setStatus("The relationship service is not connected. This action was not sent.", true);
      return false;
    }
    try {
      const result = actionHandler(Object.freeze({ ...action }));
      if (result && typeof result.then === "function") {
        result.then(value => {
          if (value && value.ok === false) setStatus(value.message || "The action was rejected.", true);
        }).catch(error => setStatus(error instanceof Error ? error.message : String(error), true));
        return true;
      }
      if (result === false || (result && result.ok === false)) {
        setStatus(result && result.message ? result.message : "The action was rejected.", true);
        return false;
      }
      return result === undefined ? true : result;
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), true);
      return false;
    }
  }

  function button(label, action, style = "", disabled = false) {
    const control = make("button", "pbd-button " + style, label);
    control.type = "button";
    control.disabled = !!disabled;
    if (action) control.addEventListener("click", action);
    return control;
  }

  function section(title) {
    const node = make("section", "pbd-section");
    node.appendChild(make("h3", "", title));
    body.appendChild(node);
    return node;
  }

  function memberLabel(name, number) {
    return String(name || "Unknown player") + " · " + String(number || "Unknown ID");
  }

  function normaliseRoomPlayers(values, ownMemberNumber) {
    if (!Array.isArray(values)) return [];
    const seen = new Set();
    return values.map(value => ({
      memberNumber: Number(value && value.memberNumber),
      name: String(value && (value.name || value.nickname) || "Unknown player")
    })).filter(value => {
      if (!Number.isSafeInteger(value.memberNumber) || value.memberNumber <= 0 ||
          value.memberNumber === Number(ownMemberNumber) || seen.has(value.memberNumber)) return false;
      seen.add(value.memberNumber);
      return true;
    }).sort((a, b) => a.name.localeCompare(b.name) || a.memberNumber - b.memberNumber);
  }

  function findPendingTransaction(record, ownId) {
    const tx = record?.pendingTransaction;
    if (!tx || !tx.id || record.pendingTransactionId !== tx.id ||
        String(tx.requester) !== String(ownId) && String(tx.target) !== String(ownId) ||
        tx.phase === "completed" || tx.phase === "cancelled") return null;
    return tx;
  }

  function reviewPendingTransaction(tx, ownId, players) {
    const requesterId = String(tx.requester);
    const targetId = String(tx.target);
    const otherId = requesterId === String(ownId) ? targetId : requesterId;
    const other = players.find(player => String(player.memberNumber) === otherId);
    const otherName = other?.name || "Player " + otherId;
    const kind = tx.kind === "swap" ? "swap" : "tether";
    const phase = String(tx.phase || "");
    const accepted = Array.isArray(tx.acceptedBy) &&
      tx.acceptedBy.map(String).includes(String(ownId));
    const confirmed = Array.isArray(tx.confirmedBy) &&
      tx.confirmedBy.map(String).includes(String(ownId));

    if (kind === "tether" && phase === "requested" && targetId === String(ownId)) {
      return showIncomingRequest({
        requesterName: otherName,
        requesterMemberNumber: Number(otherId),
        transactionId: tx.id,
        readyAt: tx.acceptReadyAt
      });
    }
    if (kind === "tether" && phase === "requested") {
      return showWaiting("Tether request pending",
        "Your request is waiting for the other player to Accept and then Confirm. No tether exists yet.", tx.id);
    }
    if (kind === "swap" && phase === "requested" && targetId === String(ownId)) {
      return showIncomingSwapRequest({
        requesterName: otherName,
        requesterMemberNumber: Number(otherId),
        transactionId: tx.id
      });
    }
    if (kind === "swap" && phase === "requested") {
      return showWaiting("Swap Control pending",
        "Your current tether remains active while the other player decides whether to Accept.", tx.id);
    }
    if (kind === "swap" && phase === "accepting" && !accepted) {
      return showSwapAcceptance({
        otherName, otherMemberNumber: Number(otherId), transactionId: tx.id
      });
    }
    if (kind === "tether" && (phase === "accepted" || phase === "confirming")) {
      if (requesterId === String(ownId)) {
        return showWaiting("Request accepted",
          "The target has accepted. They must wait five seconds on a separate confirmation screen and click Confirm; the two-account commit will then complete on both sides.",
          tx.id);
      }
      return confirmed
        ? showWaiting("Confirmation sent",
          "Your Confirm is recorded. The two-account commit is being completed.", tx.id)
        : showConfirm({
          transactionId: tx.id, kind, readyAt: tx.confirmReadyAt,
          otherName, otherMemberNumber: Number(otherId)
        });
    }
    if (kind === "swap" && (phase === "accepted" || phase === "confirming")) {
      if (confirmed) {
        return showWaiting("Swap Control confirmation sent",
          "Your Confirm has been recorded. Waiting for the other account.", tx.id);
      }
      return showConfirm({
        transactionId: tx.id, kind, readyAt: tx.confirmReadyAt,
        otherName, otherMemberNumber: Number(otherId)
      });
    }
    if (phase === "confirmed" || phase === "preparing" ||
        phase === "prepared" || phase === "finalizing") {
      const message = kind === "tether"
        ? (targetId === String(ownId)
          ? "Your Confirm is recorded. The two accounts are completing the tether commit."
          : "The target's Confirm is recorded. The two accounts are completing the tether commit.")
        : "Both players have confirmed. The two-sided account commit is being completed.";
      return showWaiting("Finalizing " + (kind === "swap" ? "Swap Control" : "Tether"), message, tx.id);
    }
    return showWaiting("Relationship transaction pending",
      "This transaction has not reached a completed state yet.", tx.id);
  }

  function showMenu(options = {}) {
    const ownId = Number(options.memberNumber);
    if (!openFrame("Puppeteer Control Centre", "Your tether status, Puppets and safety controls")) return false;
    const record = options.record && typeof options.record === "object" ? options.record : null;
    const players = normaliseRoomPlayers(options.roomPlayers, ownId);
    const pending = findPendingTransaction(record, ownId);
    const puppets = record && Array.isArray(record.children) ? record.children : [];
    const hasPuppeteer = !!(record && record.parent);
    const connected = hasPuppeteer || puppets.length > 0 || !!pending;
    const blocked = record?.blocked === true;
    const requestsAllowed = record?.allowRequests !== false;

    function refresh() {
      let fresh = record;
      try {
        fresh = ROOT.PuppetBondSession?.getVerifiedRecord?.() ||
          ROOT.PuppetBondSession?.getLocalRecord?.() || record;
      } catch {}
      showMenu({ ...options, record: fresh });
    }

    const identity = section("Your identity");
    identity.appendChild(make("div", "pbd-name", String(options.playerName || "Player")));
    identity.appendChild(make("div", "pbd-meta", "User ID " + (Number.isSafeInteger(ownId) ? ownId : "unavailable")));
    const roles = [];
    if (hasPuppeteer) roles.push("Puppet");
    if (puppets.length) roles.push("Puppeteer");
    identity.appendChild(make("div", "pbd-meta", "Role: " + (roles.length ? roles.join(" and ") : "Not tethered")));

    const overview = section("Your tether status");
    let statusText;
    if (blocked) statusText = "Block Puppeteer is enabled";
    else if (pending) statusText = "A relationship request is pending";
    else if (hasPuppeteer && puppets.length) statusText = "Both a Puppet and a Puppeteer";
    else if (hasPuppeteer) statusText = "Tethered as a Puppet";
    else if (puppets.length) statusText = "Acting as a Puppeteer";
    else statusText = "Not tethered";
    overview.appendChild(make("div", "pbd-status", statusText));
    overview.appendChild(make("div", "pbd-meta",
      "Tether requests: " + (requestsAllowed ? "Enabled" : "Disabled") +
      " · Block Puppeteer: " + (blocked ? "Enabled" : "Disabled")));

    const tetheredBy = section("TETHERED BY");
    if (hasPuppeteer) {
      tetheredBy.appendChild(make("div", "pbd-name",
        memberLabel(record.parent.name, record.parent.memberNumber)));
      tetheredBy.appendChild(make("div", "pbd-meta",
        "This player controls your Puppet Client. Only your Puppeteer can normally Release this tether. Your Safeword stays available for emergencies."));
    } else {
      tetheredBy.appendChild(make("div", "pbd-empty", "You are not tethered to a Puppeteer."));
    }

    if (pending) {
      const pendingSection = section("Pending transaction");
      const isSwap = pending.kind === "swap";
      const otherId = String(pending.requester) === String(ownId)
        ? pending.target : pending.requester;
      const other = players.find(player => String(player.memberNumber) === String(otherId));
      pendingSection.appendChild(make("div", "pbd-row",
        (isSwap ? "Swap Control" : "Tether Request") + " with " +
        memberLabel(other?.name || ("Player " + otherId), otherId) +
        " · " + String(pending.phase || "pending")));
      const pendingActions = make("div", "pbd-actions");
      pendingActions.append(
        button("Review / Continue", () => reviewPendingTransaction(pending, ownId, players),
          "primary", false),
        button("Cancel Transaction", () => {
          if (sendAction({ type: "cancel", transactionId: pending.id, reason: "USER_CANCELLED" }) !== false) {
            showMessage("Transaction cancelled",
              "The pending relationship transaction was cancelled. No new tether or swap is active.");
          }
        }, "danger", !actionHandler)
      );
      pendingSection.appendChild(pendingActions);
    }

    const puppetsSection = section("YOUR PUPPETS");
    if (!puppets.length) {
      puppetsSection.appendChild(make("div", "pbd-empty", "You do not currently have any verified Puppets."));
    } else {
      for (const puppet of puppets) {
        const row = make("div", "pbd-row");
        const info = make("div");
        info.append(
          make("div", "pbd-name", memberLabel(puppet.name, puppet.memberNumber)),
          make("div", "pbd-meta", "Verified tether · Puppet")
        );
        row.appendChild(info);
        const actions = make("div", "pbd-actions");
        actions.append(
          button("View", () => {
            showMessage("Puppet details", memberLabel(puppet.name, puppet.memberNumber) +
              "\nVerified tether · You are their Puppeteer.\nUse the controls to manage this Puppet individually.");
          }, "", false),
          button("Swap Control", () => {
            const result = sendAction({
              type: "swap", puppetMemberNumber: Number(puppet.memberNumber)
            });
            if (result !== false) {
              const txId = result?.result?.transaction?.id || null;
              showWaiting("Swap Control requested",
                "Your current tether remains active until both players Accept, wait five seconds, Confirm and complete the two-sided commit.",
                txId);
            }
          }, "", !actionHandler),
          button("Release", () => {
            const result = sendAction({
              type: "release", puppetMemberNumber: Number(puppet.memberNumber)
            });
            if (result !== false) {
              refresh();
              setStatus("Released " + memberLabel(puppet.name, puppet.memberNumber) + ".");
            }
          }, "danger", !actionHandler)
        );
        row.appendChild(actions);
        puppetsSection.appendChild(row);
      }
    }

    const preferences = section("Allow Tether Requests");
    preferences.appendChild(make("div", "pbd-status", requestsAllowed ? "Enabled" : "Disabled"));
    preferences.appendChild(make("p", "pbd-meta",
      "When disabled, other players cannot start new tether requests with you. Existing tethers are not changed. Turning this off does not hide the client."));
    preferences.appendChild(button(
      requestsAllowed ? "Disable Tether Requests" : "Enable Tether Requests",
      () => {
        const result = sendAction({ type: "allowRequests", enabled: !requestsAllowed });
        if (result !== false) {
          refresh();
          setStatus(requestsAllowed
            ? "Tether requests are now disabled. Pending incoming requests were cancelled."
            : "Tether requests are now enabled.");
        }
      }, "", !actionHandler));

    if (record?.seal) {
      overview.appendChild(make("div", "pbd-note",
        "Puppeteer access is currently blocked for this tether by your Puppeteer."));
    }

    const blockSection = section("Block Puppeteer");
    if (connected) {
      blockSection.appendChild(make("p", "pbd-meta",
        "Block Puppeteer can be enabled only when you have no active tethers and no pending transactions."));
    } else if (blocked) {
      blockSection.appendChild(make("p", "pbd-meta", "Block Puppeteer is enabled on this account."));
      blockSection.appendChild(button("Disable Block Puppeteer", () => {
        const result = sendAction({ type: "localBlock", enabled: false });
        if (result !== false) {
          showMessage("Block Puppeteer disabled", "The Puppet Client profile entry and panel are available again.");
        }
      }, "primary", !actionHandler));
    } else {
      blockSection.appendChild(make("p", "pbd-meta",
        "Hide the Puppet Client profile entry, panel and requests on this account. Only you can disable it with the persistent Unblock control."));
      blockSection.appendChild(button("Enable Block Puppeteer", () => {
        const result = sendAction({ type: "localBlock", enabled: true });
        if (result !== false) close();
      }, "danger", !actionHandler));
    }

    const requests = section("Request Tether in this room");
    requests.appendChild(make("p", "pbd-meta",
      "Open another player's profile and choose Puppet Client to request to become their Puppeteer. Both players must be in the same room."));
    if (!players.length) {
      requests.appendChild(make("div", "pbd-empty", "Join a chat room with other players to request a tether."));
    } else {
      for (const player of players) {
        const row = make("div", "pbd-row");
        row.appendChild(make("div", "", memberLabel(player.name, player.memberNumber)));
        const playerBlocked = (record?.blockedMembers || []).map(String).includes(String(player.memberNumber));
        const actions = make("div", "pbd-actions");
        actions.append(
          button(playerBlocked ? "Unblock Requests" : "Block Requests", () => {
            const result = sendAction({
              type: playerBlocked ? "unblock" : "block",
              memberNumber: player.memberNumber
            });
            if (result !== false) setStatus(playerBlocked
              ? "This player can request a tether again."
              : "Requests from this player are blocked on your account.");
          }, "", !actionHandler),
          button("Request Tether", () => {
            const result = sendAction({
              type: "request",
              targetMemberNumber: player.memberNumber,
              targetName: player.name
            });
            if (result !== false) setStatus("Request sent. No tether exists until the target waits five seconds, clicks Yes and then completes the separate Confirm screen.");
          }, "primary", !actionHandler)
        );
        row.appendChild(actions);
        requests.appendChild(row);
      }
    }

    if (!actionHandler) {
      setStatus("The account relationship session is not active. Reconnect before using relationship actions.", true);
    }
    return true;
  }

  function showPeerMenu(options = {}) {
    const ownId = Number(options.memberNumber);
    const targetId = Number(options.targetMemberNumber);
    const targetName = String(options.targetName || "Unknown player");
    if (!openFrame("Request Tether", "Ask to become this player's Puppeteer")) return false;
    if (!Number.isSafeInteger(targetId) || targetId <= 0 || targetId === ownId) {
      setStatus("This player profile cannot receive a tether request.", true);
      return true;
    }
    const record = options.record && typeof options.record === "object" ? options.record : null;
    if (record?.blocked) {
      setStatus("Block Puppeteer is enabled on your account. Disable it locally before sending requests.", true);
      return true;
    }
    const requestsAllowed = record?.allowRequests !== false;

    const details = section("Player");
    details.appendChild(make("div", "pbd-name", memberLabel(targetName, targetId)));
    details.appendChild(make("p", "",
      "Request Tether asks to become this player's Puppeteer. You are requesting to become their sole Puppeteer."));
    details.appendChild(make("p", "pbd-meta",
      "They become your Puppet only after they consent: they can decline immediately, the Yes button stays disabled for five seconds, and a separate Confirm screen has its own five-second countdown. A tether is created only after that two-account commit."));

    const playerBlocked = (record?.blockedMembers || []).map(String).includes(String(targetId));
    const actions = make("div", "pbd-actions");
    actions.append(
      button("Request Tether", () => {
        const result = sendAction({
          type: "request",
          targetMemberNumber: targetId,
          targetName
        });
        if (result !== false) {
          setStatus("Tether request sent to " + memberLabel(targetName, targetId) +
            ". No tether exists until they accept and confirm.");
        }
      }, "primary", !actionHandler),
      button(playerBlocked ? "Unblock Requests" : "Block Requests", () => {
        const result = sendAction({
          type: playerBlocked ? "unblock" : "block",
          memberNumber: targetId
        });
        if (result !== false) {
          showMessage(
            playerBlocked ? "Requests unblocked" : "Requests blocked",
            playerBlocked
              ? "This player can request a tether again."
              : "Requests from this player are blocked on your account."
          );
        }
      }, "", !actionHandler)
    );
    details.appendChild(actions);
    if (!requestsAllowed) {
      details.appendChild(make("p", "pbd-meta",
        "Your Allow Tether Requests setting is disabled. Enable it from your own Puppeteer Control Centre before requesting."));
    }

    const note = section("Requirements");
    note.appendChild(make("p", "pbd-meta",
      "Both players must be in the same room. A player cannot become their own Puppeteer, take over an existing tether, or create a circular chain. Your Safeword remains available after a tether is active."));
    if (!actionHandler) {
      setStatus("The account relationship session is not active. Reconnect before using relationship actions.", true);
    }
    return true;
  }

  function showIncomingRequest(data = {}) {
    const requesterId = Number(data.requesterMemberNumber);
    const requesterName = String(data.requesterName || "Unknown player");
    const txId = String(data.transactionId || "");
    const readyAt = Number.isFinite(data.readyAt) ? data.readyAt : Date.now() + 5000;
    if (!openFrame("Puppeteer Request", "A player wants to become your sole Puppeteer.")) return false;
    const details = section("Request details");
    details.appendChild(make("h3", "pbd-name", memberLabel(requesterName, requesterId)));
    details.appendChild(make("p", "",
      requesterName + " (" + requesterId + ") wants to become your sole Puppeteer."));
    details.appendChild(make("p", "",
      "Accepting establishes an exclusive Puppeteer/Puppet tether. Only continue if you agree."));
    details.appendChild(make("p", "pbd-meta",
      "No creates no tether. Yes becomes available after five seconds. Yes opens a separate confirmation screen with its own five-second countdown. No tether is created until you click Confirm there."));
    const countdown = make("div", "pbd-countdown", "");
    details.appendChild(countdown);
    const actions = make("div", "pbd-footer");
    let yesButton = null;
    const noButton = button("No", () => {
      if (sendAction({ type: "decline", transactionId: txId }) !== false) {
        showMessage("Request declined", "No tether has been created.");
      }
    }, "danger", !actionHandler);
    const tick = () => {
      const remaining = Math.max(0, readyAt - Date.now());
      if (remaining > 0) {
        const seconds = Math.ceil(remaining / 1000);
        countdown.textContent = "Yes available in " + seconds + " seconds";
        yesButton.disabled = true;
        yesButton.textContent = "Yes (" + seconds + ")";
        countdownTimer = setTimeout(tick, Math.min(1000, remaining));
      } else {
        stopCountdown();
        countdown.textContent = "You may now choose Yes or No. Yes does not create a tether by itself.";
        yesButton.disabled = !actionHandler;
        yesButton.textContent = "Yes";
      }
    };
    yesButton = button("Yes (5)", () => {
      if (yesButton.disabled) return;
      const result = sendAction({ type: "accept", transactionId: txId });
      if (result === false) return;
      const ready = result && Number.isFinite(result.confirmReadyAt)
        ? result.confirmReadyAt
        : result?.result?.transaction && Number.isFinite(result.result.transaction.confirmReadyAt)
          ? result.result.transaction.confirmReadyAt : null;
      if (ready !== null) {
        showConfirm({
          transactionId: txId, kind: "bond", readyAt: ready,
          otherName: requesterName, otherMemberNumber: requesterId
        });
      } else {
        showWaiting("Acceptance sent",
          "Your Accept was received. Wait five seconds, then click Confirm when the button becomes available.", txId);
      }
    }, "primary", true);
    actions.append(noButton, yesButton);
    details.appendChild(actions);
    tick();
    if (!actionHandler) setStatus("The relationship service is not connected. No action can be sent yet.", true);
    return true;
  }

  function showIncomingSwapRequest(data = {}) {
    const requesterId = Number(data.requesterMemberNumber);
    const requesterName = String(data.requesterName || "Unknown player");
    const txId = String(data.transactionId || "");
    if (!openFrame("Swap Control Request", "Your current Puppeteer proposes a control swap.")) return false;
    const details = section("Proposed swap");
    details.appendChild(make("p", "", requesterName + " (" + requesterId + ") wants to swap control with you."));
    details.appendChild(make("p", "", "If both players Accept and Confirm, " + requesterName + " will become your Puppet and you will become their Puppeteer."));
    details.appendChild(make("p", "pbd-meta",
      "The current tether remains in place unless both players Accept, wait five seconds, Confirm, and finish the two-sided commit."));
    const actions = make("div", "pbd-footer");
    actions.append(
      button("Decline", () => {
        if (sendAction({ type: "decline", transactionId: txId }) !== false) {
          showMessage("Swap declined", "Your original tether remains unchanged.");
        }
      }, "danger", !actionHandler),
      button("Accept", () => {
        if (sendAction({ type: "accept", transactionId: txId }) !== false) {
          showWaiting("Swap accepted", "Waiting for the other player to Accept. Your original tether remains active.", txId);
        }
      }, "primary", !actionHandler)
    );
    details.appendChild(actions);
    if (!actionHandler) setStatus("The relationship service is not connected. No action can be sent yet.", true);
    return true;
  }

  function showSwapAcceptance(data = {}) {
    const otherName = String(data.otherName || "Unknown player");
    const otherId = Number(data.otherMemberNumber);
    const txId = String(data.transactionId || "");
    if (!openFrame("Swap Control", "The other player has Accepted the proposed swap.")) return false;
    const details = section("Your acceptance is still required");
    details.appendChild(make("p", "", otherName + " (" + otherId + ") has Accepted. You must also Accept before either player can Confirm."));
    const actions = make("div", "pbd-footer");
    actions.append(
      button("Decline Swap", () => {
        if (sendAction({ type: "cancel", transactionId: txId, reason: "DECLINED" }) !== false) {
          showMessage("Swap declined", "Your original tether remains unchanged.");
        }
      }, "danger", !actionHandler),
      button("Accept Swap", () => {
        const result = sendAction({ type: "accept", transactionId: txId });
        if (result === false) return;
        if (result && Number.isFinite(result.confirmReadyAt)) {
          showConfirm({
            transactionId: txId, kind: "swap", readyAt: result.confirmReadyAt,
            otherName, otherMemberNumber: otherId
          });
        } else {
          showWaiting("Acceptance sent", "Waiting for both Accept actions before the five-second Confirm countdown.", txId);
        }
      }, "primary", !actionHandler)
    );
    details.appendChild(actions);
    return true;
  }

  function showConfirm(data = {}) {
    const txId = String(data.transactionId || "");
    const kind = data.kind === "swap" ? "swap" : "bond";
    const readyAt = Number.isFinite(data.readyAt) ? data.readyAt : Date.now() + 5000;
    if (!openFrame(
      kind === "swap" ? "Confirm Control Swap" : "Confirm Tether",
      "This is a separate, required confirmation."
    )) return false;
    const otherName = String(data.otherName || "the other player");
    const otherId = Number(data.otherMemberNumber);
    const details = section("Final confirmation");
    details.appendChild(make("p", "", kind === "swap"
      ? otherName + " (" + otherId + ") wants to swap control with you. If you confirm, " + otherName + " will become your Puppet and you will become their Puppeteer."
      : otherName + " (" + otherId + ") will become your sole Puppeteer."));
    if (kind === "bond") {
      details.appendChild(make("p", "",
        "Confirming creates an exclusive tether. Only your Puppeteer can normally Release you; your Safeword remains available for emergencies."));
    }
    details.appendChild(make("p", "pbd-meta",
      "The Confirm button stays disabled for five seconds. It will not activate automatically. A separate click is required."));
    const countdown = make("div", "pbd-countdown", "");
    const confirm = button("Confirm (5)", () => {
      if (confirm.disabled) return;
      const result = sendAction({ type: "confirm", transactionId: txId });
      if (result !== false) showWaiting("Confirmation sent", "Waiting for the other account and the two-sided commit. The tether is not active until that commit completes.", txId);
    }, "primary", true);
    const cancel = button("Cancel", () => {
      if (sendAction({ type: "cancel", transactionId: txId, reason: "USER_CANCELLED" }) !== false) {
        showWaiting("Cancelled", "The pending relationship transaction was cancelled. No new tether or swap is active.");
      }
    }, "danger", !actionHandler);
    details.append(countdown, confirm);
    const footer = make("div", "pbd-footer");
    footer.appendChild(cancel);
    details.appendChild(footer);
    const tick = () => {
      const remaining = Math.max(0, readyAt - Date.now());
      if (remaining > 0) {
        const seconds = Math.ceil(remaining / 1000);
        countdown.textContent = "Confirm available in " + seconds + " seconds";
        confirm.disabled = true;
        confirm.textContent = "Confirm (" + seconds + ")";
        countdownTimer = setTimeout(tick, Math.min(1000, remaining));
      } else {
        stopCountdown();
        countdown.textContent = "You may now confirm. A separate click is required.";
        confirm.disabled = !actionHandler;
        confirm.textContent = "Confirm";
      }
    };
    tick();
    return true;
  }

  function showWaiting(title, message, transactionId = null) {
    if (!openFrame(title || "Waiting", "No relationship becomes active until the two-sided protocol completes.")) return false;
    const details = section("Status");
    details.appendChild(make("p", "", message || "Waiting for the other player's response."));
    const footer = make("div", "pbd-footer");
    if (transactionId) {
      footer.appendChild(button("Cancel Transaction", () => {
        if (sendAction({ type: "cancel", transactionId, reason: "USER_CANCELLED" }) !== false) {
          showMessage("Cancelled", "The pending relationship transaction was cancelled. No new tether or swap is active.");
        }
      }, "danger", !actionHandler));
    }
    footer.appendChild(button("Close", close, ""));
    details.appendChild(footer);
    return true;
  }

  function showMessage(title, message, isError = false) {
    if (!openFrame(title || "Puppet Client", "")) return false;
    const details = section(title || "Status");
    details.appendChild(make("p", "", message || ""));
    details.appendChild(button("Close", close, ""));
    if (isError) setStatus(message, true);
    return true;
  }

  function ensureSafetyDock() {
    if (safetyDock || !document.body) return;
    ensureStyle();
    safetyDock = make("div");
    safetyDock.id = "puppet-safety-dock";
    safetyDock.setAttribute("role", "region");
    safetyDock.setAttribute("aria-label", "Puppet Client safety controls");
    safewordButton = button("Safeword", () => {
      const result = sendAction({ type: "safeword" });
      if (result === false) return;
      showMessage("Safeword used",
        "Your tether was cleared locally. The other client will reconcile the release when it is online.");
    }, "danger", true);
    safewordButton.title = "Emergency release from your current Puppeteer tether";
    unblockButton = button("Disable Block Puppeteer", () => {
      const result = sendAction({ type: "localBlock", enabled: false });
      if (result === false) return;
      syncSafety({ hasPuppetBond: safetyState.hasPuppetBond, locallyBlocked: false });
    }, "primary", true);
    unblockButton.title = "Turn off Block Puppeteer on this account";
    safetyDock.append(safewordButton, unblockButton);
    safetyDock.hidden = true;
    document.body.appendChild(safetyDock);
  }

  function syncSafety(options = {}) {
    safetyState = {
      hasPuppetBond: options.hasPuppetBond === true,
      locallyBlocked: options.locallyBlocked === true
    };
    if (safetyState.hasPuppetBond || safetyState.locallyBlocked) ensureSafetyDock();
    if (!safetyDock) return;
    safewordButton.hidden = !safetyState.hasPuppetBond;
    unblockButton.hidden = !safetyState.locallyBlocked;
    safewordButton.disabled = !actionHandler;
    unblockButton.disabled = !actionHandler;
    safetyDock.hidden = safewordButton.hidden && unblockButton.hidden;
  }

  const api = Object.freeze({
    showMenu,
    showPeerMenu,
    showIncomingRequest,
    showIncomingSwapRequest,
    showSwapAcceptance,
    showConfirm,
    showWaiting,
    showMessage,
    syncSafety,
    close,
    setActionHandler(handler) {
      if (handler !== null && typeof handler !== "function") {
        throw new TypeError("Tether dialog action handler must be a function or null.");
      }
      actionHandler = handler;
      if (safetyDock) syncSafety(safetyState);
    },
    hasActionHandler() {
      return typeof actionHandler === "function";
    },
    stop() {
      close();
      actionHandler = null;
      safetyDock?.remove();
      safetyDock = safewordButton = unblockButton = null;
      safetyState = { hasPuppetBond: false, locallyBlocked: false };
      document.getElementById(STYLE_ID)?.remove();
      if (ROOT[KEY] === api) delete ROOT[KEY];
    }
  });

  ROOT[KEY] = api;
  ROOT.PuppetBondDialogs = api;
  console.info("[Puppet Client] Relationship dialogs ready.");
})();
