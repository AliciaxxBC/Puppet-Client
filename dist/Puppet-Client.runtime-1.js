
/* ===== Puppet Client source: Core/Layers.js ===== */
/* Puppet Client centralized layer priorities.
 * One source of truth for stacking order:
 * - Text Overlay and full-screen task overlays sit above the Puppet Client menu.
 * - The repeating screen watermark sits above game/Blindness/Words but below the Puppet Client menu.
 * - The Puppet Client menu sits above Blindness effects and Words presentation.
 * - Request popups and dialogs sit above the menu.
 * - Startup error badge stays highest.
 */
(() => {
  "use strict";
  const ROOT = window;
  const LAYERS = Object.freeze({
    GAME: 0,
    BLINDNESS: 2147483000,
    WORDS: 2147483100,
    WATERMARK: 2147483200,
    PANEL: 2147483300,
    TEXT_OVERLAY: 2147483360,
    POPUP: 2147483400,
    TYPE_OVERLAY: 2147483600,
    ERROR_BADGE: 2147483647
  });
  ROOT.PuppetClientLayers = LAYERS;
  console.info("[Puppet Client Layers] Centralized stacking order ready.");
})();

/* ===== Puppet Client source: Core/Storage.js ===== */
/* Puppet Client account storage.
 * ExtensionSettings is the canonical, server-synchronised account store.
 * No bond or Puppet feature state is stored as authoritative localStorage data.
 */
(() => {
  "use strict";
  const ROOT = window;
  const KEY = "PuppetClient";
  const VERSION = 2;
  const RELATIONSHIP_SCHEMA = 1;
  const MAX_RECORD_CHARS = 200000;
  const MAX_JOURNAL_ENTRIES = 80;
  const MAX_ACKNOWLEDGED_IDS = 256;
  const SYNC_ATTEMPTS = 3;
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
      schemaVersion: RELATIONSHIP_SCHEMA,
      memberNumber,
      revision: 0,
      parent: null,
      children: [],
      seal: null,
      sealedPuppets: [],
      blocked: false,
      domBlocked: null,
      allowPuppeteerSafemode: false,
      safemode: { enabled: false, override: null, highWater: 0 },
      allowRequests: true,
      blockedMembers: [],
      cooldowns: {},
      pendingTransactionId: null,
      pendingTransaction: null,
      pendingBond: null,
      settings: {}
    };
  }

  function validDomBlock(value) {
    return value === undefined || value === null ||
      (isObject(value) && !!validMember(value.by) &&
        (value.at === undefined || Number.isFinite(value.at)));
  }

  function validSafemode(value) {
    if (value === undefined || value === null) return true;
    if (!isObject(value)) return false;
    if (value.enabled !== undefined && typeof value.enabled !== "boolean") return false;
    if (value.highWater !== undefined &&
        (typeof value.highWater !== "number" || !Number.isFinite(value.highWater))) return false;
    if (value.override !== undefined && value.override !== null) {
      if (!isObject(value.override)) return false;
      if (value.override.mode === "permanent") return true;
      if (value.override.mode === "temporary") {
        return Number.isFinite(value.override.expiresAt);
      }
      return false;
    }
    return true;
  }

  function permissionLocked(record) {
    return !!(isObject(record) && record.allowPuppeteerSafemode === true && record.domBlocked);
  }

  function validRelationship(record, expectedMember) {
    return isObject(record) &&
      record.schemaVersion === RELATIONSHIP_SCHEMA &&
      record.memberNumber === expectedMember &&
      Number.isSafeInteger(record.revision) && record.revision >= 0 &&
      (record.parent === null || isObject(record.parent)) &&
      Array.isArray(record.children) &&
      Array.isArray(record.sealedPuppets) &&
      (record.blocked === undefined || typeof record.blocked === "boolean") &&
      validDomBlock(record.domBlocked) &&
      (record.allowPuppeteerSafemode === undefined ||
        typeof record.allowPuppeteerSafemode === "boolean") &&
      validSafemode(record.safemode) &&
      (record.allowRequests === undefined || typeof record.allowRequests === "boolean") &&
      Array.isArray(record.blockedMembers) &&
      isObject(record.cooldowns) &&
      isObject(record.settings);
  }

  function validJournalEntry(entry) {
    return isObject(entry) &&
      typeof entry.id === "string" && /^[A-Za-z0-9._:-]{1,160}$/.test(entry.id) &&
      typeof entry.kind === "string" && /^[a-z][a-z0-9-]{0,40}$/.test(entry.kind) &&
      (entry.peer === null || !!validMember(entry.peer)) &&
      (entry.createdAt === undefined || Number.isFinite(entry.createdAt)) &&
      (entry.payload === undefined || isObject(entry.payload));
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
        libraries: {},
        lastControlledPeer: null,
        panelPositions: null,
        journal: [],
        journalAcked: [],
        migrations: { textOverlay: false, panelPositions: false, schema: VERSION }
      };
    } else {
      if (!isObject(existing) ||
          (existing.schemaVersion !== 1 && existing.schemaVersion !== VERSION) ||
          existing.memberNumber !== memberNumber ||
          !validRelationship(existing.relationship, memberNumber) ||
          !isObject(existing.peers) || !isObject(existing.features) ||
          !isObject(existing.migrations) ||
          (existing.lastControlledPeer !== undefined && existing.lastControlledPeer !== null &&
            !validMember(existing.lastControlledPeer))) {
        throw new Error("Saved Puppet Client account data is invalid or from an unsupported version. It was left untouched.");
      }
      data = clone(existing);
      data.controlSettings = isObject(data.controlSettings) ? data.controlSettings : {};
      data.libraries = isObject(data.libraries) ? data.libraries : {};
      data.lastControlledPeer = data.lastControlledPeer ? validMember(data.lastControlledPeer) : null;
      data.panelPositions = cleanPositions(data.panelPositions);
      // Never silently discard durable journal entries on load. Every entry
      // in the journal is unacknowledged critical relationship state.
      data.journal = Array.isArray(data.journal)
        ? data.journal.filter(validJournalEntry) : [];
      data.journalAcked = Array.isArray(data.journalAcked)
        ? data.journalAcked
          .filter(id => typeof id === "string" && /^[A-Za-z0-9._:-]{1,160}$/.test(id))
          .slice(-MAX_ACKNOWLEDGED_IDS)
        : [];
    }

    let migrationChanged = false;
    // Schema 1 -> 2 is additive: relationship records and all feature/control
    // settings are kept; the durable journal starts empty.
    if (data.schemaVersion !== VERSION) {
      data.schemaVersion = VERSION;
      data.journal = [];
      data.journalAcked = [];
      data.migrations.schema = VERSION;
      migrationChanged = true;
    }
    if (!Array.isArray(data.journal)) data.journal = [];
    if (!Array.isArray(data.journalAcked)) data.journalAcked = [];
    if (data.relationship.domBlocked === undefined) {
      data.relationship.domBlocked = null;
      migrationChanged = true;
    }
    if (data.relationship.allowPuppeteerSafemode === undefined) {
      data.relationship.allowPuppeteerSafemode = false;
      migrationChanged = true;
    }
    if (data.relationship.safemode === undefined) {
      data.relationship.safemode = { enabled: false, override: null, highWater: 0 };
      migrationChanged = true;
    }
    if (data.lastControlledPeer === undefined) {
      data.lastControlledPeer = null;
      migrationChanged = true;
    }
    for (const peer of Object.values(data.peers)) {
      if (peer && peer.domBlocked === undefined) {
        peer.domBlocked = null;
        migrationChanged = true;
      }
      if (peer && peer.allowPuppeteerSafemode === undefined) {
        peer.allowPuppeteerSafemode = false;
        migrationChanged = true;
      }
    }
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
      let lastError = null;
      for (let attempt = 0; attempt < SYNC_ATTEMPTS; attempt += 1) {
        player.ExtensionSettings[KEY] = clone(next);
        try {
          ROOT.ServerPlayerExtensionSettingsSync(KEY, true);
        } catch (error) {
          lastError = error;
          continue;
        }
        // Verify the account record actually contains the written state.
        const stored = player.ExtensionSettings[KEY];
        if (JSON.stringify(stored) === serialized) {
          data = clone(next);
          return true;
        }
        lastError = new Error("Saved account data did not read back as written.");
      }
      if (previous === undefined) delete player.ExtensionSettings[KEY];
      else player.ExtensionSettings[KEY] = previous;
      throw new Error("Could not synchronise Puppet Client account data: " +
        (lastError && lastError.message ? lastError.message : String(lastError || "unknown error")));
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
        if (permissionLocked(data.relationship) && record.domBlocked &&
            record.allowPuppeteerSafemode !== true) {
          throw new Error("Locked while your Safeword is blocked by your DOM.");
        }
        mutate(next => { next.relationship = clone(record); });
        return true;
      },
      saveWorldRecords(ownRecord, peerRecords) {
        if (!validRelationship(ownRecord, memberNumber) || !Array.isArray(peerRecords)) {
          throw new TypeError("World snapshots are invalid or do not belong to this account.");
        }
        if (permissionLocked(data.relationship) && ownRecord.domBlocked &&
            ownRecord.allowPuppeteerSafemode !== true) {
          throw new Error("Locked while your Safeword is blocked by your DOM.");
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
      getControlLibrary(featureId) {
        const key = String(featureId || "");
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(key)) return null;
        const value = data.libraries && data.libraries[key];
        return isObject(value) ? clone(value) : null;
      },
      setControlLibrary(featureId, value) {
        const key = String(featureId || "");
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(key)) {
          throw new TypeError("Control library requires a valid feature key.");
        }
        const copy = clone(value);
        if (!isObject(copy) || JSON.stringify(copy).length > 12000) {
          throw new TypeError("Control library must be a small plain object.");
        }
        mutate(next => {
          if (!isObject(next.libraries)) next.libraries = {};
          next.libraries[key] = copy;
        });
        return true;
      },
      getJournal: () => clone(data.journal || []),
      appendJournal(entry) {
        if (!validJournalEntry(entry)) {
          throw new TypeError("A durable relationship event needs a valid id, kind and peer.");
        }
        let changed = false;
        mutate(next => {
          if (!Array.isArray(next.journal)) next.journal = [];
          if (!Array.isArray(next.journalAcked)) next.journalAcked = [];
          const id = String(entry.id);
          // Already pending or already acknowledged: replay is idempotent.
          if (next.journal.some(item => item.id === id) ||
              next.journalAcked.includes(id)) return;
          next.journal.push(clone(entry));
          changed = true;
        });
        return true;
      },
      ackJournal(ids) {
        const remove = new Set((Array.isArray(ids) ? ids : [ids]).map(String));
        if (!remove.size) return false;
        let removed = false;
        mutate(next => {
          const before = Array.isArray(next.journal) ? next.journal.length : 0;
          next.journal = (next.journal || []).filter(item => !remove.has(String(item.id)));
          removed = next.journal.length !== before;
          if (removed) {
            const acked = Array.isArray(next.journalAcked) ? next.journalAcked : [];
            for (const id of remove) {
              if (!acked.includes(id)) acked.push(id);
            }
            next.journalAcked = acked.slice(-MAX_ACKNOWLEDGED_IDS);
          }
        });
        return removed;
      },
      getJournalHealth() {
        const count = Array.isArray(data.journal) ? data.journal.length : 0;
        return {
          count,
          softLimit: MAX_JOURNAL_ENTRIES,
          healthy: count <= MAX_JOURNAL_ENTRIES
        };
      },
      getLastControlledPeer() {
        return data.lastControlledPeer || null;
      },
      setLastControlledPeer(peerRaw) {
        const peer = peerRaw == null ? null : validMember(peerRaw);
        if (peerRaw != null && !peer) throw new TypeError("Last controlled peer must be a valid member number.");
        if (peer === data.lastControlledPeer) return true;
        mutate(next => { next.lastControlledPeer = peer; });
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
      .pc-brand-mark{flex:0 0 auto;width:28px;height:28px;display:grid;place-items:center;border-radius:8px;background:var(--pc-surface-active);border:1px solid var(--pc-border-accent);color:var(--pc-accent-soft);font-size:13px;font-weight:800;letter-spacing:0}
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

      /* Floating restore bubble */
      #pc-bubble{position:fixed;z-index:${PANEL_Z + 1};right:24px;bottom:24px;width:42px;height:42px;border-radius:12px;display:grid;place-items:center;background:var(--pc-surface-2);border:1px solid var(--pc-border-accent);color:var(--pc-accent-text);font:700 16px var(--pc-font);box-shadow:0 8px 24px rgba(0,0,0,.5);cursor:grab;touch-action:none;user-select:none;transition:background var(--pc-ease),border-color var(--pc-ease),transform var(--pc-ease)}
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

      brand.append(
        text("span", "P", "pc-brand-mark"),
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

      workspaceHost = stage;
      stage.appendChild(dashboard);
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
  // Tether Yes is immediate; only the separate Confirm step has a delay.
  const ACCEPT_DELAY_MS = 0;
  const CONFIRM_DELAY_MS = 3_000;
  const RELEASE_CONFIRM_DELAY_MS = 3_000;
  const TRANSFER_CONFIRM_DELAY_MS = 3_000;
  const REQUEST_COOLDOWN_MS = 15_000;
  const SAFEMODE_MIN_OVERRIDE_MS = 60_000;
  const SAFEMODE_MAX_OVERRIDE_MS = 30 * 24 * 60 * 60 * 1000;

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
      domBlocked: null,
      allowPuppeteerSafemode: false,
      safemode: { enabled: false, override: null, highWater: 0 },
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

  function safemodeDefaults() {
    return { enabled: false, override: null, highWater: 0 };
  }

  function normalizeSafemode(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return safemodeDefaults();
    const enabled = raw.enabled === true;
    let override = null;
    if (raw.override && typeof raw.override === "object" && !Array.isArray(raw.override)) {
      if (raw.override.mode === "permanent") {
        override = { mode: "permanent", setAt: Number.isFinite(raw.override.setAt) ? raw.override.setAt : 0 };
      } else if (raw.override.mode === "temporary" && Number.isFinite(raw.override.expiresAt)) {
        override = {
          mode: "temporary",
          setAt: Number.isFinite(raw.override.setAt) ? raw.override.setAt : 0,
          expiresAt: raw.override.expiresAt
        };
      }
    }
    return {
      enabled,
      override: enabled ? override : null,
      highWater: Number.isFinite(raw.highWater) && raw.highWater > 0 ? raw.highWater : 0
    };
  }

  function safemodeStatusFor(record, now) {
    const sm = normalizeSafemode(record && record.safemode);
    const effectiveNow = Math.max(now, sm.highWater || 0);
    let override = null;
    if (sm.enabled && sm.override) {
      if (sm.override.mode === "permanent") override = sm.override;
      else if (effectiveNow < sm.override.expiresAt) override = sm.override;
    }
    return {
      enabled: sm.enabled,
      protected: sm.enabled && !override,
      overridden: !!override,
      mode: override ? override.mode : null,
      expiresAt: override && override.mode === "temporary" ? override.expiresAt : null,
      remainingMs: override && override.mode === "temporary"
        ? Math.max(0, override.expiresAt - effectiveNow) : null,
      highWater: sm.highWater || 0
    };
  }

  function isSafemodeProtected(record, now) {
    return safemodeStatusFor(record, now).protected;
  }

  function touchSafemodeMutable(state, now) {
    let changed = false;
    const restored = [];
    for (const [id, record] of Object.entries(state.accounts)) {
      if (!record || !record.safemode) continue;
      const sm = normalizeSafemode(record.safemode);
      const highWater = Math.max(sm.highWater || 0, Number.isFinite(now) ? now : 0);
      if (highWater !== sm.highWater) {
        sm.highWater = highWater;
        changed = true;
      }
      if (sm.enabled && sm.override && sm.override.mode === "temporary" &&
          highWater >= sm.override.expiresAt) {
        sm.override = null;
        record.revision += 1;
        changed = true;
        restored.push(id);
      }
      record.safemode = sm;
    }
    return { changed, restored };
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
      confirmReadyAt: kind === "swap" ? now : null,
      acceptedBy: kind === "swap" ? [requesterId] : [],
      confirmedBy: kind === "swap" ? [requesterId] : [],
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
    if (requester.domBlocked) {
      return failure(state, "DOM_BLOCKED", "Your Puppeteer has blocked your Dom Client. You cannot start new tether requests until it is removed.");
    }
    if (isSafemodeProtected(requester, now)) {
      return failure(state, "SAFEMODE_ACTIVE", "Safemode is active. Use a temporary or permanent override before sending tether requests.");
    }
    if (isSafemodeProtected(target, now)) {
      return failure(state, "TARGET_SAFEMODE_ACTIVE", "This player's Safemode is active and blocks new tether requests.");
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

  function requestSwap(world, puppeteerRaw, puppetRaw, now, requestId, initiatedAt) {
    const puppeteerId = memberNumber(puppeteerRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!puppeteerId || !puppetId || !validNow(now) || !validTransactionId(requestId)) {
      return failure(world, "INVALID_ARGUMENT", "Valid member numbers, transaction ID and timestamp are required.");
    }
    if (!validNow(initiatedAt) || now < initiatedAt + TRANSFER_CONFIRM_DELAY_MS) {
      return failure(world, "TRANSFER_NOT_READY", "Transfer Control must be confirmed on the same button after three seconds.");
    }
    if (now - initiatedAt > REQUEST_TTL_MS) {
      return failure(world, "TRANSFER_CONFIRM_EXPIRED", "The Transfer Control confirmation expired. Start again.");
    }
    return requestSwapCore(world, puppeteerId, puppetId, now, requestId, initiatedAt);
  }

  function requestSwapCore(world, puppeteerRaw, puppetRaw, now, requestId, initiatedAt) {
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
    if (puppeteer.domBlocked) {
      return failure(world, "DOM_BLOCKED", "Your Puppeteer has blocked your Dom Client. You cannot start Transfer Control until it is removed.");
    }
    if (isSafemodeProtected(puppeteer, now)) {
      return failure(world, "SAFEMODE_ACTIVE", "Safemode is active. Use a temporary or permanent override before transferring control.");
    }
    if (isSafemodeProtected(puppet, now)) {
      return failure(world, "TARGET_SAFEMODE_ACTIVE", "This player's Safemode is active and blocks control transfers.");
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
    tx.acceptedBy = [puppeteerId];
    tx.confirmedBy = [puppeteerId];
    tx.acceptReadyAt = now;
    tx.confirmReadyAt = now;
    tx.requesterInitiatedAt = initiatedAt;
    setPairLocks(state, tx, true);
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
    if (isSafemodeProtected(state.accounts[actor], now)) {
      return failure(world, "SAFEMODE_ACTIVE", "Safemode is active. Use a temporary or permanent override before accepting requests.");
    }

    if (tx.kind === "bond") {
      if (actor !== tx.target || tx.phase !== "requested") {
        return failure(world, "FORBIDDEN", "Only the requested player can accept this request.");
      }
      if (now < tx.acceptReadyAt) {
        return failure(world, "ACCEPT_NOT_READY", "The review delay has not finished.");
      }
    } else {
      if (actor !== tx.target) {
        return failure(world, "FORBIDDEN", "Only the receiving Puppet can accept a Transfer Control request.");
      }
      if (tx.phase !== "requested" && tx.phase !== "accepting") {
        return failure(world, "FORBIDDEN", "This transfer is no longer waiting for acceptance.");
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
    tx.acceptedBy = [...new Set(tx.acceptedBy)];
    if (tx.kind === "swap") {
      // The initiating controller already confirmed the transfer on the same
      // button after three seconds. The receiving Puppet's immediate Accept is
      // its only consent step; both prepare/finalize steps still run atomically.
      tx.confirmedBy = [...new Set([...tx.confirmedBy, tx.requester, actor])]
        .sort((a, b) => Number(a) - Number(b));
      tx.confirmReadyAt = now;
      tx.phase = "confirmed";
      tx.acceptedAt = now;
      tx.expiresAt = now + REQUEST_TTL_MS;
      setPairLocks(state, tx, true);
      return success(state, { transaction: clone(tx), confirmReadyAt: now });
    }
    tx.confirmReadyAt = now + CONFIRM_DELAY_MS;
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
      return failure(world, "CONFIRM_NOT_READY", "The three-second confirmation delay has not finished.");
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
    // A permission belongs to one relationship only; a released/new Puppet
    // must never inherit an old Puppeteer's Safemode permission.
    if (hadParent) puppet.allowPuppeteerSafemode = false;
    const hadSeal = puppet.seal && puppet.seal.puppeteer === puppeteerId;
    if (hadSeal) puppet.seal = null;
    const hadDomBlock = puppet.domBlocked && puppet.domBlocked.by === puppeteerId;
    if (hadDomBlock) puppet.domBlocked = null;
    puppeteer.sealedPuppets = puppeteer.sealedPuppets.filter(item => item.memberNumber !== puppetId);
    return before !== puppeteer.children.length || !!hadParent || !!hadSeal;
  }

  function applyTransactionMutable(state, tx, now) {
    if (tx.kind === "bond") {
      const puppeteer = state.accounts[tx.requester];
      const puppet = state.accounts[tx.target];
      puppeteer.children.push({ memberNumber: tx.target, bondId: tx.bondId });
      puppet.parent = { memberNumber: tx.requester, bondId: tx.bondId };
      puppet.allowPuppeteerSafemode = false;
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
      newPuppet.allowPuppeteerSafemode = false;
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

  function releaseBondCore(world, senderRaw, puppetRaw) {
    const sender = memberNumber(senderRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!sender || !puppetId) return failure(world, "INVALID_ARGUMENT", "Valid member numbers are required.");
    const state = clone(world);
    const parent = state.accounts[sender];
    const child = state.accounts[puppetId];
    if (!parent || !child) return failure(world, "ACCOUNT_MISSING", "Both account records are required.");
    if (locked(parent) || locked(child)) return failure(world, "TRANSACTION_BUSY", "A relationship transaction is pending.");
    if (parent.seal) return failure(world, "SEALED", "A sealed Puppet cannot use Puppeteer features.");
    if (parent.domBlocked) return failure(world, "DOM_BLOCKED", "Your Puppeteer has blocked your Dom Client. You cannot release Puppets until it is removed.");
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

  function releaseBond(world, senderRaw, puppetRaw, now, initiatedAt) {
    if (!validNow(now) || !validNow(initiatedAt)) {
      return failure(world, "INVALID_ARGUMENT", "Valid timestamps are required for Release confirmation.");
    }
    if (now < initiatedAt + RELEASE_CONFIRM_DELAY_MS) {
      return failure(world, "RELEASE_NOT_READY", "Release must be confirmed on the same button after three seconds.");
    }
    if (now - initiatedAt > REQUEST_TTL_MS) {
      return failure(world, "RELEASE_CONFIRM_EXPIRED", "The Release confirmation expired. Start again.");
    }
    return releaseBondCore(world, senderRaw, puppetRaw);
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

  // The authoritative DOM-imposed block is domBlocked (Block Dom Client).
  // While that block exists, an already-enabled Safemode permission is locked
  // ON and the Puppet cannot revoke it. Unblocking unlocks without clearing it.
  function isSafewordBlocked(record) {
    return !!(record && record.domBlocked);
  }

  function isSafemodePermissionLocked(record) {
    return !!(record && record.allowPuppeteerSafemode === true && isSafewordBlocked(record));
  }

  function setAllowPuppeteerSafemode(world, actorRaw, enabledRaw, now) {
    const actor = memberNumber(actorRaw);
    if (!actor || typeof enabledRaw !== "boolean" || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT", "A valid member number, boolean permission state and timestamp are required.");
    }
    const state = clone(world);
    const record = ensureAccount(state, actor);
    const current = record.allowPuppeteerSafemode === true;
    if (current === enabledRaw) {
      return success(state, {
        allowPuppeteerSafemode: current,
        changed: false,
        locked: isSafemodePermissionLocked(record)
      });
    }
    if (!enabledRaw && isSafemodePermissionLocked(record)) {
      return failure(world, "PERMISSION_LOCKED",
        "Locked while your Safeword is blocked by your DOM.");
    }
    const parentId = record.parent && memberNumber(record.parent.memberNumber);
    if (enabledRaw && (!parentId || !activeBond(state, parentId, actor))) {
      return failure(world, "NOT_BONDED", "Allow this only while you have an active Puppeteer.");
    }
    record.allowPuppeteerSafemode = enabledRaw;
    record.revision += 1;
    return success(state, {
      allowPuppeteerSafemode: enabledRaw,
      changed: true,
      locked: isSafemodePermissionLocked(record)
    });
  }

  function getSafemode(world, actorRaw, now) {
    const actor = memberNumber(actorRaw);
    if (!actor || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT", "A valid member number and timestamp are required.");
    }
    const record = world && world.accounts ? world.accounts[actor] : null;
    if (!record) return failure(world, "ACCOUNT_MISSING", "The account record is required.");
    return { ok: true, code: "OK", message: "", ...safemodeStatusFor(record, now) };
  }

  function setSafemode(world, actorRaw, enabledRaw, now) {
    const actor = memberNumber(actorRaw);
    if (!actor || typeof enabledRaw !== "boolean" || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT", "A valid member number, boolean state and timestamp are required.");
    }
    const state = clone(world);
    const record = ensureAccount(state, actor);
    const sm = normalizeSafemode(record.safemode);
    const cancelledTransactions = [];
    if (sm.enabled === enabledRaw && (enabledRaw || !sm.override)) {
      sm.highWater = Math.max(sm.highWater || 0, now);
      record.safemode = sm;
      return success(state, {
        safemode: safemodeStatusFor(record, now),
        cancelledTransactions
      });
    }
    sm.enabled = enabledRaw;
    sm.override = null;
    sm.highWater = Math.max(sm.highWater || 0, now);
    if (enabledRaw) {
      // Enabling Safemode cancels any pending request involving this account.
      for (const tx of Object.values(state.transactions)) {
        if (!tx || tx.phase === "completed" || tx.phase === "cancelled") continue;
        if (tx.requester !== actor && tx.target !== actor) continue;
        cancelMutable(state, tx, "SAFEMODE", now);
        cancelledTransactions.push(tx.id);
      }
    }
    record.safemode = sm;
    record.revision += 1;
    return success(state, {
      safemode: safemodeStatusFor(record, now),
      cancelledTransactions
    });
  }

  // Remote Puppeteer operation: the receiving Puppet client validates the
  // authenticated sender, the active bond, and the currently enabled Puppet
  // permission. Both ON and OFF require that permission.
  function setPuppetSafemode(world, puppeteerRaw, puppetRaw, enabledRaw, now) {
    const puppeteerId = memberNumber(puppeteerRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!puppeteerId || !puppetId || puppeteerId === puppetId ||
        typeof enabledRaw !== "boolean" || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT",
        "Valid accounts, a boolean Safemode state and timestamp are required.");
    }
    const authority = authorizeCommand(world, puppeteerId, puppetId);
    if (!authority.ok) return failure(world, authority.code, authority.message);
    const puppet = world.accounts[puppetId];
    if (!puppet || puppet.allowPuppeteerSafemode !== true) {
      return failure(world, "PERMISSION_DENIED",
        "This Puppet has not allowed their Puppeteer to change Safemode.");
    }
    return setSafemode(world, puppetId, enabledRaw, now);
  }

  function setSafemodeOverride(world, actorRaw, modeRaw, durationRaw, now) {
    const actor = memberNumber(actorRaw);
    const mode = String(modeRaw || "");
    if (!actor || !validNow(now) ||
        !["temporary", "permanent", "off"].includes(mode)) {
      return failure(world, "INVALID_ARGUMENT", "A valid member number, override mode and timestamp are required.");
    }
    const state = clone(world);
    const record = ensureAccount(state, actor);
    const sm = normalizeSafemode(record.safemode);
    const effectiveNow = Math.max(now, sm.highWater || 0);
    sm.highWater = effectiveNow;
    if (mode === "off") {
      if (!sm.override) {
        record.safemode = sm;
        return success(state, { safemode: safemodeStatusFor(record, now), changed: false });
      }
      sm.override = null;
      record.safemode = sm;
      record.revision += 1;
      return success(state, { safemode: safemodeStatusFor(record, now), changed: true });
    }
    if (!sm.enabled) {
      return failure(world, "SAFEMODE_DISABLED", "Enable Safemode before selecting an override.");
    }
    if (mode === "permanent") {
      sm.override = { mode: "permanent", setAt: effectiveNow };
    } else {
      const duration = Number(durationRaw);
      if (!Number.isFinite(duration) || duration < SAFEMODE_MIN_OVERRIDE_MS ||
          duration > SAFEMODE_MAX_OVERRIDE_MS) {
        return failure(world, "INVALID_DURATION", "Choose a temporary override from one minute to thirty days.");
      }
      sm.override = {
        mode: "temporary",
        setAt: effectiveNow,
        expiresAt: effectiveNow + Math.round(duration)
      };
    }
    record.safemode = sm;
    record.revision += 1;
    return success(state, { safemode: safemodeStatusFor(record, now), changed: true });
  }

  // Updates the rollback high-water mark and restores Safemode when a timed
  // override has expired. High-water changes do not bump revision; expiry does.
  function touchSafemode(world, now) {
    if (!validNow(now)) return failure(world, "INVALID_ARGUMENT", "A valid timestamp is required.");
    const state = clone(world);
    const result = touchSafemodeMutable(state, now);
    return success(state, { changed: result.changed, restored: result.restored });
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
    // Safeword always clears the Dom Client block placed by this Puppeteer.
    record.domBlocked = null;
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
    if (puppeteer.domBlocked) return failure(world, "DOM_BLOCKED", "Your Puppeteer has blocked your Dom Client.");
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
      if (child.domBlocked && (child.domBlocked.by !== parentId ||
          (Array.isArray(child.children) && child.children.length > 0))) {
        child.domBlocked = null;
        parent.revision += 1;
        child.revision += 1;
        return success(state, { status: "dom_block_cleared" });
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
      child.allowPuppeteerSafemode = false;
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
    const clearedDomBlocks = revalidateDomBlocksMutable(state);
    const safemodeTouch = touchSafemodeMutable(state, now);
    const consistencyIssue = graphError(state);
    if (consistencyIssue) return failure(state, "RECONCILE_INCOMPLETE", "Relationship reconciliation remains inconsistent: " + consistencyIssue);
    return success(state, {
      cleared, cyclesCleared, cancelled, orphanedLocks, clearedDomBlocks,
      safemodeRestored: safemodeTouch.restored
    });
  }

  // A Puppeteer may block a Puppet's Dom Client only while that Puppet has no
  // active Puppets of their own. The rule is enforced here, rechecked during
  // reconciliation, and never deletes any relationship.
  function domBlockEligibility(state, puppeteerId, puppetId) {
    if (!activeBond(state, puppeteerId, puppetId)) {
      return failure(state, "NOT_BONDED", "Only the current Puppeteer can block this Puppet's Dom Client.");
    }
    const puppet = state.accounts[puppetId];
    if ((Array.isArray(puppet.children) && puppet.children.length > 0) ||
        activeChildren(state, puppetId).length > 0) {
      return failure(state, "TARGET_HAS_PUPPETS",
        "This Puppet controls one or more Puppets of their own, so their Dom Client cannot be blocked.");
    }
    return null;
  }

  function canBlockDom(world, puppeteerRaw, puppetRaw) {
    const puppeteerId = memberNumber(puppeteerRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!puppeteerId || !puppetId || puppeteerId === puppetId) {
      return { ok: false, code: "INVALID_ARGUMENT", message: "Valid, different member numbers are required." };
    }
    const problem = domBlockEligibility(world, puppeteerId, puppetId);
    if (problem) return { ok: false, code: problem.code, message: problem.message };
    return { ok: true, code: "OK", message: "" };
  }

  function isDomBlocked(world, rawId) {
    const id = memberNumber(rawId);
    const record = id ? world && world.accounts[id] : null;
    return !!(record && record.domBlocked);
  }

  function revalidateDomBlocksMutable(state) {
    const cleared = [];
    for (const [id, record] of Object.entries(state.accounts)) {
      if (!record || !record.domBlocked) continue;
      const byId = memberNumber(record.domBlocked.by);
      const invalid = !byId || !activeBond(state, byId, id) ||
        (Array.isArray(record.children) && record.children.length > 0) ||
        activeChildren(state, id).length > 0;
      if (!invalid) continue;
      record.domBlocked = null;
      record.revision += 1;
      const blocker = byId ? state.accounts[byId] : null;
      if (blocker) blocker.revision += 1;
      cleared.push(id);
    }
    return cleared;
  }

  function revalidateDomBlocks(world) {
    if (!world || !world.accounts) return failure(world, "INVALID_ARGUMENT", "A world state is required.");
    const state = clone(world);
    const cleared = revalidateDomBlocksMutable(state);
    return success(state, { cleared });
  }

  function setDomBlock(world, actorRaw, puppetRaw, enabledRaw, now) {
    const actor = memberNumber(actorRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!actor || !puppetId || (actor === puppetId && enabledRaw !== false) ||
        typeof enabledRaw !== "boolean" || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT",
        "Valid, different member numbers, a boolean state and timestamp are required.");
    }
    const state = clone(world);
    const actorRecord = state.accounts[actor];
    const puppet = state.accounts[puppetId];
    if (!actorRecord || !puppet) {
      return failure(world, "ACCOUNT_MISSING", "Both account records are required.");
    }
    if (locked(actorRecord) || locked(puppet)) {
      return failure(world, "TRANSACTION_BUSY",
        "Finish or cancel the pending relationship transaction before changing a Dom Client block.");
    }

    if (enabledRaw) {
      if (actorRecord.blocked) {
        return failure(world, "BLOCKED", "Block Puppeteer prevents managing Dom Client blocks.");
      }
      if (actorRecord.domBlocked) {
        return failure(world, "DOM_BLOCKED", "Your Puppeteer has blocked your Dom Client.");
      }
      const problem = domBlockEligibility(state, actor, puppetId);
      if (problem) return failure(world, problem.code, problem.message);
      if (puppet.domBlocked) {
        if (puppet.domBlocked.by === actor) {
          return success(state, { domBlocked: clone(puppet.domBlocked), changed: false });
        }
        return failure(world, "ALREADY_BLOCKED", "This Puppet's Dom Client is already blocked by another relation.");
      }
      puppet.domBlocked = { by: actor, at: now };
      actorRecord.revision += 1;
      puppet.revision += 1;
      return success(state, { domBlocked: clone(puppet.domBlocked), changed: true });
    }

    if (!puppet.domBlocked) {
      if (actor !== puppetId && !activeBond(state, actor, puppetId)) {
        return failure(world, "NOT_BONDED", "Only the blocking Puppeteer can remove this Dom Client block.");
      }
      return success(state, { domBlocked: null, changed: false });
    }
    if (actor !== puppetId && puppet.domBlocked.by !== actor) {
      return failure(world, "FORBIDDEN", "Only the blocking Puppeteer or the Puppet can remove this Dom Client block.");
    }
    puppet.domBlocked = null;
    puppet.revision += 1;
    if (actor !== puppetId) actorRecord.revision += 1;
    return success(state, { domBlocked: null, changed: true });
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
        return requestSwapCore(world, sender, packet.puppet, now, packet.transactionId, null);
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
        return releaseBondCore(world, sender, packet.puppet);
      case "safeword":
        return emergencyRelease(world, sender, now);
      case "seal":
        return sealPuppet(world, sender, packet.puppet, now);
      case "dom-block":
        return setDomBlock(world, sender, packet.puppet, true, now);
      case "dom-unblock":
        return setDomBlock(world, sender, packet.puppet, false, now);
      case "safemode-set":
        return setPuppetSafemode(world, sender, packet.puppet, packet.enabled, now);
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
      if (rawRecord.domBlocked === undefined || rawRecord.domBlocked === null) {
        state.accounts[id].domBlocked = null;
      } else if (typeof rawRecord.domBlocked !== "object" ||
          !memberNumber(rawRecord.domBlocked.by)) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid Dom Client block value.");
      } else {
        state.accounts[id].domBlocked = {
          by: memberNumber(rawRecord.domBlocked.by),
          at: Number.isFinite(rawRecord.domBlocked.at) ? rawRecord.domBlocked.at : 0
        };
      }
      if (rawRecord.allowPuppeteerSafemode === undefined) {
        state.accounts[id].allowPuppeteerSafemode = false;
      } else if (typeof rawRecord.allowPuppeteerSafemode !== "boolean") {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid Allow Puppeteer to turn off Safemode value.");
      }
      if (rawRecord.allowRequests === undefined) state.accounts[id].allowRequests = true;
      else if (typeof rawRecord.allowRequests !== "boolean") {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid Allow Tether Requests value.");
      }
      if (rawRecord.safemode === undefined || rawRecord.safemode === null) {
        state.accounts[id].safemode = safemodeDefaults();
      } else if (typeof rawRecord.safemode !== "object" || Array.isArray(rawRecord.safemode)) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid Safemode value.");
      } else {
        state.accounts[id].safemode = normalizeSafemode(rawRecord.safemode);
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
    RELEASE_CONFIRM_DELAY_MS,
    TRANSFER_CONFIRM_DELAY_MS,
    REQUEST_COOLDOWN_MS,
    SAFEMODE_MIN_OVERRIDE_MS,
    SAFEMODE_MAX_OVERRIDE_MS,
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
    isSafewordBlocked,
    isSafemodePermissionLocked,
    setAllowPuppeteerSafemode,
    getSafemode,
    setSafemode,
    setPuppetSafemode,
    setSafemodeOverride,
    touchSafemode,
    setLocalBlock,
    setDomBlock,
    canBlockDom,
    isDomBlocked,
    revalidateDomBlocks,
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
