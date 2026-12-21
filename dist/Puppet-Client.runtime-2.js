
/* ===== Puppet Client source: Core/Session.js ===== */
/* Puppet Client relationship session.
 * The engine remains pure; this module connects account storage, authenticated
 * transport envelopes and the in-panel Tethering tab.
 */
(() => {
  "use strict";
  const ROOT = window;
  const Engine = ROOT.PuppetBondEngine;
  const ActivityLog = ROOT.PuppetClientActivityLog || null;
  const KEY = "PuppetBondSession";
  const VERSION = Engine && Engine.VERSION;
  // Network flow control only: no peer is ever silently dropped or truncated.
  const RECONCILE_BATCH_SIZE = 8;
  const JOURNAL_RETRY_BATCH_SIZE = 16;
  const JOURNAL_RETRY_MS = 5000;
  const ROOM_SCAN_MS = 2000;
  const ROOM_SCAN_HOOK_MS = 5000;
  const HIDDEN_ROOM_SCAN_MS = 15000;
  const ROOM_EVENT_DEBOUNCE_MS = 30;
  const PEER_REQUEST_COOLDOWN_MS = 4000;
  // Explicit safety limit for one ancestry bundle, not for saved peers.
  const MAX_GRAPH_BUNDLE_RECORDS = 64;
  const RECORD_REVALIDATE_MS = 60000;
  const RECORD_RESPONSE_TIMEOUT_MS = 15000;
  const IDLE_MAINTENANCE_MS = 15000;
  const MIN_MAINTENANCE_DELAY_MS = 50;
  // Bounded per-peer and per-entry delivery backoff. Temporary failures never
  // delete an established relationship or a pending journal event.
  const PEER_RETRY_BASE_MS = 4000;
  const PEER_RETRY_MAX_MS = 120000;
  const JOURNAL_RETRY_BASE_MS = JOURNAL_RETRY_MS;
  const JOURNAL_RETRY_MAX_MS = 120000;
  const SEEN_MESSAGE_LIMIT = 512;
  const SEEN_MESSAGE_TTL_MS = 120000;
  const RESTRICTION_CONFIRM_TIMEOUT_MS = 10000;
  const JOURNALED_EVENT_KINDS = new Set(["release", "safeword", "dom-block", "dom-unblock", "seal"]);
  // Requests have their own transaction-id idempotence; every other kind is
  // deduplicated by route-independent message id for a bounded time.
  const DEDUPE_SKIP_KINDS = new Set([
    "request", "swap", "control-permission", "control-permission-ack",
    "control-restriction", "control-restriction-ack",
    "safeword-block-permission", "safeword-block-permission-ack",
    "safeword-block", "safeword-block-ack"
  ]);

  function memberNumber(value) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
  }

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function canonical(value) {
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    if (value && typeof value === "object") {
      return "{" + Object.keys(value).sort().map(key =>
        JSON.stringify(key) + ":" + canonical(value[key])
      ).join(",") + "}";
    }
    return JSON.stringify(value);
  }

  function relationshipFingerprint(record) {
    // revision versions relationship/security state. Cooldowns and in-flight
    // transaction fields are deliberately transient: they can change without
    // changing the relationship graph, and different peers may not observe
    // every request addressed to a third account.
    const stable = clone(record);
    delete stable.cooldowns;
    delete stable.pendingTransactionId;
    delete stable.pendingTransaction;
    delete stable.pendingBond;
    // Obsolete fields must not affect relationship conflict detection.
    delete stable.allowPuppeteerSafemode;
    delete stable.allowForcedSpeech;
    delete stable.safemode;
    return canonical(stable);
  }

  function isStaleOrConflictingRecord(incoming, known) {
    if (!known || !validAccountRecord(known, incoming.memberNumber)) return false;
    if (incoming.revision < known.revision) return true;
    if (incoming.revision > known.revision) return false;
    const incomingKey = relationshipFingerprint(incoming);
    const knownKey = relationshipFingerprint(known);
    if (incomingKey === knownKey) return false;
    // Same revision, different relationship content. Use a deterministic
    // tiebreak so both peers converge on one snapshot instead of rejecting
    // each other's records forever after concurrent offline changes.
    return incomingKey < knownKey;
  }

  function peerRetryDelay(attempts) {
    return Math.min(PEER_RETRY_MAX_MS,
      PEER_RETRY_BASE_MS * Math.pow(2, Math.max(0, attempts - 1)));
  }

  function journalRetryDelay(attempts) {
    return Math.min(JOURNAL_RETRY_MAX_MS,
      JOURNAL_RETRY_BASE_MS * Math.pow(2, Math.max(0, attempts - 1)));
  }

  function validSafewordBlockRecord(value) {
    if (value === undefined || value === null) return true;
    if (typeof value !== "object" || Array.isArray(value) || value.active !== true) return false;
    return !!memberNumber(value.by) &&
      typeof value.bondId === "string" && value.bondId.length > 0 && value.bondId.length <= 200 &&
      typeof value.operationId === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(value.operationId) &&
      Number.isSafeInteger(value.permissionRevision) && value.permissionRevision >= 0 &&
      Number.isFinite(value.startedAt) && value.startedAt >= 0;
  }

  function validSafewordBlockOperationId(value) {
    return value === undefined || value === null ||
      (typeof value === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(value));
  }

  function validAccountRecord(value, expectedId = null) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const id = memberNumber(value.memberNumber);
    return !!id && (!expectedId || id === String(expectedId)) &&
      value.schemaVersion === VERSION &&
      Number.isSafeInteger(value.revision) && value.revision >= 0 &&
      (value.parent === null || (value.parent && typeof value.parent === "object")) &&
      Array.isArray(value.children) &&
      Array.isArray(value.sealedPuppets) &&
      (value.blocked === undefined || typeof value.blocked === "boolean") &&
      (value.domBlocked === undefined || value.domBlocked === null ||
        (!!value.domBlocked && typeof value.domBlocked === "object" &&
          !!memberNumber(value.domBlocked.by))) &&
      (value.allowRequests === undefined || typeof value.allowRequests === "boolean") &&
      (value.allowControlRestriction === undefined || typeof value.allowControlRestriction === "boolean") &&
      (value.restrictionPermissionRevision === undefined ||
        (Number.isSafeInteger(value.restrictionPermissionRevision) && value.restrictionPermissionRevision >= 0)) &&
      (value.controlRestriction === undefined || value.controlRestriction === null ||
        (!!value.controlRestriction && typeof value.controlRestriction === "object" &&
          !Array.isArray(value.controlRestriction))) &&
      (value.restrictionRevision === undefined ||
        (Number.isSafeInteger(value.restrictionRevision) && value.restrictionRevision >= 0)) &&
      (value.lastRestrictionOperationId === undefined || value.lastRestrictionOperationId === null ||
        typeof value.lastRestrictionOperationId === "string") &&
      (value.allowSafewordBlock === undefined || typeof value.allowSafewordBlock === "boolean") &&
      (value.safewordBlockPermissionRevision === undefined ||
        (Number.isSafeInteger(value.safewordBlockPermissionRevision) && value.safewordBlockPermissionRevision >= 0)) &&
      validSafewordBlockRecord(value.safewordBlock) &&
      (value.safewordBlockRevision === undefined ||
        (Number.isSafeInteger(value.safewordBlockRevision) && value.safewordBlockRevision >= 0)) &&
      validSafewordBlockOperationId(value.lastSafewordBlockOperationId) &&
      Array.isArray(value.blockedMembers) &&
      value.cooldowns && typeof value.cooldowns === "object" &&
      value.settings && typeof value.settings === "object";
  }

  function create(options = {}) {
    if (!Engine || !ROOT.PuppetClientStorage || !ROOT.PuppetClientTransport) {
      throw new Error("Bond engine, account storage and PUPPET/1 transport must load before the relationship session.");
    }
    const ownId = memberNumber(options.memberNumber || ROOT.Player?.MemberNumber);
    const store = options.store || ROOT.PuppetClientAccountStore;
    const transport = options.transport || ROOT.PuppetClientTransport.createSession();
    if (!ownId || !store || store.memberNumber !== ownId ||
        typeof transport.subscribe !== "function") {
      throw new TypeError("The relationship session requires the current account store and transport.");
    }

    let trustedWall = Date.now();
    const pageStartWall = trustedWall;
    const hasMonotonic = typeof performance !== "undefined" &&
      performance && typeof performance.now === "function";
    const pageStartMono = hasMonotonic ? performance.now() : null;
    function trustedNow() {
      const wall = Date.now();
      const mono = pageStartMono !== null
        ? pageStartWall + (performance.now() - pageStartMono)
        : wall;
      // A wall clock moved backwards cannot move the session clock backwards.
      trustedWall = Math.max(trustedWall, wall, mono);
      return trustedWall;
    }
    const now = typeof options.now === "function" ? options.now : trustedNow;
    const setTimeoutFn = options.setTimeout || setTimeout;
    const clearTimeoutFn = options.clearTimeout || clearTimeout;
    const verifiedPeers = new Set();
    const seenVerifiedPeers = new Set();
    const changeListeners = new Set();
    const pendingOutgoing = new Map();
    const peerNames = new Map();
    const waitingForRecords = new Map();
    const lastPeerSyncAt = new Map();
    let lastNotice = null;
    let world = null;
    let active = true;
    let timer = null;
    let roomTimer = null;
    let roomTimerAt = null;
    let roomHookInstalled = false;
    let roomHookActive = false;
    let roomHookOriginal = null;
    let roomHookWrapper = null;
    let unsubscribe = null;
    let reconcileCursor = 0;
    let journalCursor = 0;
    let lastJournalRetryAt = 0;
    const lastRequestAt = new Map();
    const peerConnections = new Map();
    const peerRetryAt = new Map();
    const seenMessages = new Map();
    const journalRetryAt = new Map();
    const pendingRestrictions = new Map();
    const restrictionErrors = new Map();
    const knownRestrictionPeers = new Set();
    let pendingPermission = null;
    let restrictionFailure = null;
    const pendingSafewordBlocks = new Map();
    const safewordBlockErrors = new Map();
    const knownSafewordBlockPeers = new Set();
    let pendingSafewordPermission = null;
    let safewordBlockFailure = null;
    const eventRemovers = [];
    let previousRoomIds = new Set();
    let lastRoomSnapshot = new Set();
    let lastRoomNames = new Map();
    let transportOnline = true;
    let messageCounter = 0;

    function newMessageId() {
      messageCounter += 1;
      return "m-" + ownId + "-" + now().toString(36) + "-" +
        messageCounter.toString(36) + "-" + Math.random().toString(36).slice(2, 7);
    }

    function setPeerConnection(peer, state, at = now()) {
      const id = memberNumber(peer);
      if (!id) return;
      const previous = peerConnections.get(id);
      if (previous && previous.state === state) {
        previous.lastSeenAt = Math.max(previous.lastSeenAt || 0, at);
        return;
      }
      peerConnections.set(id, {
        state,
        lastSeenAt: state === "connected" ? at : (previous?.lastSeenAt || 0)
      });
    }

    function baseRecords() {
      return store.getAllRecords().filter(record =>
        validAccountRecord(record) && record.memberNumber !== ownId
      );
    }

    function hydrate(records = store.getAllRecords()) {
      const unique = new Map();
      for (const record of records) {
        if (!validAccountRecord(record)) continue;
        unique.set(String(record.memberNumber), clone(record));
      }
      const own = unique.get(ownId) || store.getRelationshipRecord();
      if (!validAccountRecord(own, ownId)) throw new Error("The current account relationship record is invalid.");
      unique.set(ownId, clone(own));
      const hydrated = Engine.hydrateWorld([...unique.values()]);
      if (!hydrated.ok) throw new Error(hydrated.message || hydrated.code);
      return hydrated.state;
    }

    function applyRestrictionRuntime(expectedActive) {
      const desired = expectedActive === true;
      if (ROOT.PuppetClientPuppeteer &&
          typeof ROOT.PuppetClientPuppeteer.setControlsRestricted === "function") {
        const outcome = ROOT.PuppetClientPuppeteer.setControlsRestricted(desired);
        if (outcome === false && desired === true) return false;
      }
      return true;
    }

    function syncRestrictionRuntime() {
      const record = localRecord();
      const active = !!(record && record.controlRestriction &&
        record.controlRestriction.active === true);
      try { applyRestrictionRuntime(active); }
      catch (error) {
        console.warn("[Puppet Client] Could not update restricted controls.", error);
      }
      return active;
    }

    // Local safety cleanup for disconnect/reconnect/reload/peer loss. The
    // in-memory release and runtime restore happen even when persistence fails.
    function releaseLocalControlRestriction() {
      const record = localRecord();
      if (!record || !record.controlRestriction ||
          record.controlRestriction.active !== true) return false;
      if (typeof Engine.releaseControlRestrictionLocal !== "function") return false;
      try {
        const cleared = Engine.releaseControlRestrictionLocal(world, ownId, now());
        if (!cleared || !cleared.ok) return false;
        world = cleared.state;
        try { saveWorld(cleared.state); }
        catch (error) {
          console.warn("[Puppet Client] Control restriction release could not be persisted; local cleanup remains active.", error);
          try { syncSealedState(); } catch {}
          notifyChange();
        }
        return true;
      } catch (error) {
        console.warn("[Puppet Client] Local control restriction cleanup failed.", error);
        return false;
      }
    }

    // Local safety cleanup for the Safeword-button block. Permission survives
    // for the same tether, but an active block is never restored silently.
    function releaseLocalSafewordBlock() {
      const record = localRecord();
      if (!record || !record.safewordBlock ||
          record.safewordBlock.active !== true) return false;
      if (typeof Engine.releaseSafewordBlockLocal !== "function") return false;
      try {
        const cleared = Engine.releaseSafewordBlockLocal(world, ownId, now());
        if (!cleared || !cleared.ok) return false;
        world = cleared.state;
        try { saveWorld(cleared.state); }
        catch (error) {
          console.warn("[Puppet Client] Safeword block release could not be persisted; local cleanup remains active.", error);
          try { syncSealedState(); } catch {}
          notifyChange();
        }
        return true;
      } catch (error) {
        console.warn("[Puppet Client] Local Safeword block cleanup failed.", error);
        return false;
      }
    }

    function puppetSafewordBlockState() {
      if (!world) return "disconnected";
      const record = localRecord();
      if (!record || !record.parent) return "disconnected";
      const parentId = memberNumber(record.parent.memberNumber);
      if (!parentId || !Engine.activeBond(world, parentId, ownId)) return "disconnected";
      if (transportOnline === false) return "disconnected";
      if (!verifiedPeers.has(parentId)) return "disconnected";
      const connection = peerConnections.get(parentId);
      if (connection && connection.state === "unavailable") return "disconnected";
      if (record.safewordBlock && record.safewordBlock.active === true) return "block-active";
      if (safewordBlockFailure) return "block-failed";
      if (pendingSafewordPermission && record.allowSafewordBlock === true) return "permission-pending";
      if (record.allowSafewordBlock === true) return "permission-enabled";
      return "permission-disabled";
    }

    function peerSafewordBlockSnapshot(puppetId) {
      const key = String(puppetId);
      const record = localRecord();
      const child = (record && Array.isArray(record.children) ? record.children : [])
        .find(item => String(item.memberNumber) === key);
      const peerRecord = world && world.accounts ? world.accounts[key] : null;
      const base = {
        allowed: !!(peerRecord && peerRecord.allowSafewordBlock === true),
        active: !!(peerRecord && peerRecord.safewordBlock &&
          peerRecord.safewordBlock.active === true),
        blockRevision: Number.isSafeInteger(peerRecord?.safewordBlockRevision)
          ? peerRecord.safewordBlockRevision : 0,
        permissionRevision: Number.isSafeInteger(peerRecord?.safewordBlockPermissionRevision)
          ? peerRecord.safewordBlockPermissionRevision : 0,
        bondId: child ? String(child.bondId || "") : null,
        pending: false,
        error: safewordBlockErrors.get(key) || null
      };
      const pending = pendingSafewordBlocks.get(key);
      const connection = peerConnections.get(key);
      const connected = !!child && !!peerRecord && !!world &&
        Engine.activeBond(world, ownId, key) &&
        verifiedPeers.has(key) &&
        (!connection || connection.state !== "unavailable") &&
        transportOnline !== false;
      if (!connected) {
        if (pending) {
          base.pending = true;
          base.state = pending.enabled ? "block-pending" : "block-releasing";
        } else {
          base.state = "disconnected";
        }
        return base;
      }
      if (pending) {
        base.pending = true;
        base.state = pending.enabled ? "block-pending" : "block-releasing";
        return base;
      }
      if (base.active) {
        base.state = "block-active";
        return base;
      }
      if (base.error && base.allowed) {
        base.state = "block-failed";
        return base;
      }
      base.state = base.allowed ? "permission-enabled" : "permission-disabled";
      return base;
    }

    function safewordBlockPeersSnapshot() {
      const record = localRecord();
      const ids = new Set();
      for (const child of (record && Array.isArray(record.children) ? record.children : [])) {
        const id = memberNumber(child && child.memberNumber);
        if (id) ids.add(id);
      }
      for (const id of pendingSafewordBlocks.keys()) ids.add(String(id));
      for (const id of safewordBlockErrors.keys()) ids.add(String(id));
      for (const id of knownSafewordBlockPeers) ids.add(String(id));
      const result = {};
      for (const id of ids) result[id] = peerSafewordBlockSnapshot(id);
      return result;
    }

    function puppetRestrictionState() {
      if (!world) return "disconnected";
      const record = localRecord();
      if (!record || !record.parent) return "disconnected";
      const parentId = memberNumber(record.parent.memberNumber);
      if (!parentId || !Engine.activeBond(world, parentId, ownId)) return "disconnected";
      if (transportOnline === false) return "disconnected";
      if (!verifiedPeers.has(parentId)) return "disconnected";
      const connection = peerConnections.get(parentId);
      if (connection && connection.state === "unavailable") return "disconnected";
      if (pendingPermission && record.allowControlRestriction === true) return "permission-pending";
      if (record.controlRestriction && record.controlRestriction.active === true) {
        return "restriction-active";
      }
      if (restrictionFailure) return "restriction-failed";
      if (record.allowControlRestriction === true) return "permission-enabled";
      return "permission-disabled";
    }

    function peerRestrictionSnapshot(puppetId) {
      const key = String(puppetId);
      const record = localRecord();
      const child = (record && Array.isArray(record.children) ? record.children : [])
        .find(item => String(item.memberNumber) === key);
      const peerRecord = world && world.accounts ? world.accounts[key] : null;
      const base = {
        allowed: !!(peerRecord && peerRecord.allowControlRestriction === true),
        active: !!(peerRecord && peerRecord.controlRestriction &&
          peerRecord.controlRestriction.active === true),
        restrictionRevision: Number.isSafeInteger(peerRecord?.restrictionRevision)
          ? peerRecord.restrictionRevision : 0,
        permissionRevision: Number.isSafeInteger(peerRecord?.restrictionPermissionRevision)
          ? peerRecord.restrictionPermissionRevision : 0,
        bondId: child ? String(child.bondId || "") : null,
        pending: false,
        error: restrictionErrors.get(key) || null
      };
      const pending = pendingRestrictions.get(key);
      const connection = peerConnections.get(key);
      const connected = !!child && !!peerRecord && !!world &&
        Engine.activeBond(world, ownId, key) &&
        verifiedPeers.has(key) &&
        (!connection || connection.state !== "unavailable") &&
        transportOnline !== false;
      if (!connected) {
        if (pending) {
          base.pending = true;
          base.state = pending.enabled ? "restriction-pending" : "restriction-releasing";
        } else {
          base.state = "disconnected";
        }
        return base;
      }
      if (pending) {
        base.pending = true;
        base.state = pending.enabled ? "restriction-pending" : "restriction-releasing";
        return base;
      }
      if (base.active) {
        base.state = "restriction-active";
        return base;
      }
      if (base.error) {
        base.state = "restriction-failed";
        return base;
      }
      base.state = base.allowed ? "permission-enabled" : "permission-disabled";
      return base;
    }

    function restrictionPeersSnapshot() {
      const record = localRecord();
      const ids = new Set();
      for (const child of (record && Array.isArray(record.children) ? record.children : [])) {
        const id = memberNumber(child && child.memberNumber);
        if (id) ids.add(id);
      }
      for (const id of pendingRestrictions.keys()) ids.add(String(id));
      for (const id of restrictionErrors.keys()) ids.add(String(id));
      for (const id of knownRestrictionPeers) ids.add(String(id));
      const result = {};
      for (const id of ids) result[id] = peerRestrictionSnapshot(id);
      return result;
    }

    function changeSnapshot() {
      const record = getLocalRecord();
      return {
        record,
        verifiedRecord: getVerifiedRecord(),
        verifiedPeers: [...verifiedPeers],
        notice: lastNotice ? { ...lastNotice } : null,
        domBlocked: !!(record && record.domBlocked),
        requestsAllowed: !(record && record.allowRequests === false),
        sealed: !!(record && record.seal),
        locallyBlocked: !!(record && record.blocked),
        restrictionPermission: !!(record && record.allowControlRestriction === true),
        restrictionActive: !!(record && record.controlRestriction &&
          record.controlRestriction.active === true),
        restriction: record && record.controlRestriction
          ? clone(record.controlRestriction) : null,
        restrictionState: puppetRestrictionState(),
        restrictionError: restrictionFailure || null,
        restrictionPeers: restrictionPeersSnapshot(),
        safewordBlockPermission: !!(record && record.allowSafewordBlock === true),
        safewordBlockActive: !!(record && record.safewordBlock &&
          record.safewordBlock.active === true),
        safewordBlock: record && record.safewordBlock
          ? clone(record.safewordBlock) : null,
        safewordBlockState: puppetSafewordBlockState(),
        safewordBlockError: safewordBlockFailure || null,
        safewordBlockPeers: safewordBlockPeersSnapshot(),
        pendingOutgoing: [...pendingOutgoing.keys()],
        syncingPeers: [...waitingForRecords.keys()],
        peerConnections: Object.fromEntries(
          [...peerConnections].map(([id, value]) => [id, { ...value }])
        ),
        transportOnline,
        names: Object.fromEntries(peerNames),
        journal: typeof store.getJournal === "function" ? store.getJournal() : [],
        activityLog: typeof store.getActivityLog === "function" ? store.getActivityLog() : [],
        journalHealth: typeof store.getJournalHealth === "function"
          ? store.getJournalHealth()
          : { count: 0, softLimit: 80, healthy: true }
      };
    }

    function notifyChange() {
      const snapshot = changeSnapshot();
      for (const handler of [...changeListeners]) {
        try { handler(snapshot); }
        catch (error) { console.warn("[Puppet Client] Relationship change subscriber failed.", error); }
      }
    }

    function subscribeChanges(handler) {
      if (typeof handler !== "function") throw new TypeError("Relationship change subscriber must be a function.");
      changeListeners.add(handler);
      try { handler(changeSnapshot()); }
      catch (error) { console.warn("[Puppet Client] Initial relationship snapshot failed.", error); }
      return () => changeListeners.delete(handler);
    }

    function saveWorld(nextWorld = world) {
      if (!nextWorld || !nextWorld.accounts || !nextWorld.accounts[ownId]) {
        throw new Error("Cannot save a relationship graph without this account's record.");
      }
      const own = Engine.snapshot(nextWorld, ownId);
      // Persist every valid peer snapshot. Never truncate saved relationships.
      const peers = Object.values(nextWorld.accounts)
        .filter(record => record && record.memberNumber !== ownId);
      store.saveWorldRecords(own, peers);
      world = nextWorld;
      syncSealedState();
      notifyChange();
      return true;
    }

    function localRecord() {
      return world && Engine.snapshot(world, ownId);
    }

    function roomCharacters() {
      return Array.isArray(ROOT.ChatRoomCharacter) ? ROOT.ChatRoomCharacter : [];
    }

    function findRoomCharacter(id) {
      return roomCharacters().find(character =>
        String(Number(character?.MemberNumber)) === String(id)
      ) || null;
    }

    function nameFor(id) {
      const key = String(id);
      const cached = lastRoomNames.get(key);
      if (cached) {
        if (peerNames.get(key) !== cached) peerNames.set(key, cached);
        return cached;
      }
      return peerNames.get(key) || "Player";
    }

    function setName(id, name) {
      const key = memberNumber(id);
      const value = typeof name === "string" ? name.trim().slice(0, 80) : "";
      if (key && value && peerNames.get(key) !== value) {
        peerNames.set(key, value);
        notifyChange();
      }
    }

    function directPeerIds(record = localRecord()) {
      if (!record) return [];
      const ids = new Set();
      if (record.parent && memberNumber(record.parent.memberNumber)) {
        ids.add(String(record.parent.memberNumber));
      }
      for (const child of record.children || []) {
        const id = memberNumber(child && child.memberNumber);
        if (id) ids.add(id);
      }
      return [...ids];
    }

    function relationPairFor(peerId, record = localRecord()) {
      if (record?.parent && String(record.parent.memberNumber) === String(peerId)) {
        return [String(peerId), ownId];
      }
      if ((record?.children || []).some(item => String(item.memberNumber) === String(peerId))) {
        return [ownId, String(peerId)];
      }
      return null;
    }

    function relationPairFromSnapshot(peerId, peerRecord) {
      const current = relationPairFor(peerId);
      if (current) return current;
      if (peerRecord?.parent &&
          String(peerRecord.parent.memberNumber) === ownId) {
        return [ownId, String(peerId)];
      }
      if ((peerRecord?.children || []).some(item =>
        String(item.memberNumber) === ownId
      )) {
        return [String(peerId), ownId];
      }
      return null;
    }

    function syncSealedState() {
      const sealed = !!(localRecord() && localRecord().seal);
      try { ROOT.PuppetClientPuppeteer?.setSealed?.(sealed); }
      catch (error) { console.warn("[Puppet Client] Could not update sealed controls.", error); }
    }

    function envelope(packet, target) {
      const body = { ...packet, version: VERSION };
      const recipient = memberNumber(target);
      if (recipient) body.to = recipient;
      if (typeof body.messageId !== "string" || !body.messageId) {
        body.messageId = newMessageId();
      }
      return body;
    }

    function sendRoom(packet, target) {
      return transport.sendRoom(envelope(packet, target), target);
    }

    function sendBeep(packet, target) {
      return transport.sendBeep(envelope(packet, target), target);
    }

    // Route selection: hidden room message while the recipient is in the same
    // room, account beep otherwise. If the primary room route is refused, use
    // the account beep as a fallback. Message identity is created once per
    // logical packet so a retry through another route is still deduplicated.
    function sendToPeer(packet, target, preferRoom = true) {
      const id = memberNumber(target);
      if (!id) return false;
      if (findRoomCharacter(id)) {
        const body = envelope(packet, id);
        const sent = transport.sendRoom(body, id);
        if (sent) return true;
        return !!transport.sendBeep(body, id);
      }
      return !!transport.sendBeep(envelope(packet, id), id);
    }

    function transactionFor(id) {
      const record = world && world.accounts[id];
      if (!record || !record.pendingTransactionId) return null;
      return world.transactions[record.pendingTransactionId] ||
        record.pendingTransaction || null;
    }

    function persistAndPublish(peerId, packet, preferRoom = false) {
      saveWorld();
      if (peerId) sendToPeer(packet, peerId, preferRoom);
      return true;
    }

    // Remove all persisted control records and runtime enforcement for one
    // ended relationship only. Other Puppets/relationships are untouched.
    function clearPeerControls(peerRaw) {
      const peer = memberNumber(peerRaw);
      if (!peer) return false;
      let changed = false;
      // Runtime reset reads the currently imposed records from the store, so
      // start it before the persisted records for this peer are removed.
      try {
        const reset = ROOT.PuppetClientPuppet?.resetPuppetControls?.(peer);
        if (reset && typeof reset.then === "function") {
          reset.catch(error => console.warn("[Puppet Client] Runtime control reset failed.", error));
        }
      } catch (error) {
        console.warn("[Puppet Client] Runtime control reset failed.", error);
      }
      try {
        if (typeof store.clearControlsForPeer === "function") {
          const removed = store.clearControlsForPeer(peer);
          changed = !!(removed && ((removed.imposed && removed.imposed.length) ||
            (removed.requested && removed.requested.length)));
        }
      } catch (error) {
        console.warn("[Puppet Client] Could not clear control records for an ended relationship.", error);
      }
      // Queued control commands for an ended relationship must not retry.
      try {
        const pending = typeof store.getJournal === "function" ? store.getJournal() : [];
        const ids = pending.filter(entry => entry && entry.kind === "control-set" &&
          String(entry.peer) === peer).map(entry => entry.id);
        if (ids.length && typeof store.ackJournal === "function") {
          store.ackJournal(ids);
          for (const id of ids) journalRetryAt.delete(id);
          changed = true;
        }
      } catch (error) {
        console.warn("[Puppet Client] Could not cancel queued controls for an ended relationship.", error);
      }
      try { ROOT.PuppetClientPuppeteer?.cancelPendingForPeer?.(peer, "RELATIONSHIP_ENDED"); }
      catch (error) { console.warn("[Puppet Client] Could not cancel pending controls.", error); }
      // Restriction handshake state belongs to the ended relationship only.
      knownRestrictionPeers.add(peer);
      if (pendingRestrictions.delete(peer)) changed = true;
      if (restrictionErrors.delete(peer)) changed = true;
      knownSafewordBlockPeers.add(peer);
      if (pendingSafewordBlocks.delete(peer)) changed = true;
      if (safewordBlockErrors.delete(peer)) changed = true;
      const current = localRecord();
      const parentId = current?.parent && memberNumber(current.parent.memberNumber);
      if (parentId === peer) {
        if (pendingPermission) { pendingPermission = null; changed = true; }
        if (restrictionFailure) { restrictionFailure = null; changed = true; }
        if (pendingSafewordPermission) { pendingSafewordPermission = null; changed = true; }
        if (safewordBlockFailure) { safewordBlockFailure = null; changed = true; }
      }
      syncRestrictionRuntime();
      if (changed) notifyChange();
      return changed;
    }

    // Durable outbox used by Puppeteer-Core for control commands. The journal
    // entry carries a complete command packet so reconnects and restarts retry
    // the same operation id/revision through room or beep routing.
    function queueControlCommand(input) {
      if (!active || !world || !input) return null;
      const requestId = typeof input.requestId === "string" ? input.requestId : "";
      const peer = memberNumber(input.puppetId);
      const packet = input.packet;
      if (!requestId || !/^[A-Za-z0-9._:-]{1,180}$/.test(requestId) || !peer ||
          !packet || typeof packet !== "object" || Array.isArray(packet)) return null;
      if (packet.to != null && memberNumber(packet.to) !== peer) return null;
      if (typeof store.appendJournal !== "function") return null;
      const id = "ctrl-" + requestId;
      if (id.length > 160) return null;
      store.appendJournal({
        id,
        kind: "control-set",
        peer,
        createdAt: now(),
        payload: { ...clone(packet), kind: "command", to: peer }
      });
      if (active) notifyChange();
      return id;
    }

    function acknowledgeControlCommand(requestId, peerRaw) {
      const peer = memberNumber(peerRaw);
      const id = "ctrl-" + String(requestId || "");
      if (!peer || !active || typeof store.getJournal !== "function" ||
          typeof store.ackJournal !== "function") return false;
      const entry = (store.getJournal() || []).find(item => item && item.id === id);
      if (!entry || entry.kind !== "control-set" || String(entry.peer) !== peer) return false;
      journalRetryAt.delete(id);
      const removed = store.ackJournal(id);
      if (removed) notifyChange();
      return removed;
    }

    function cancelControlCommand(requestId, peerRaw = null) {
      const id = "ctrl-" + String(requestId || "");
      const peer = peerRaw == null ? null : memberNumber(peerRaw);
      if (!active || typeof store.getJournal !== "function" ||
          typeof store.ackJournal !== "function") return false;
      const entry = (store.getJournal() || []).find(item => item && item.id === id);
      if (!entry || entry.kind !== "control-set") return false;
      if (peer && String(entry.peer) !== peer) return false;
      journalRetryAt.delete(id);
      const removed = store.ackJournal(id);
      if (removed) notifyChange();
      return removed;
    }

    function requestGraphBundle() {
      const records = new Map();
      const visited = new Set();
      let cursor = ownId;
      while (cursor && records.size < MAX_GRAPH_BUNDLE_RECORDS) {
        if (visited.has(cursor)) {
          throw new Error("A relationship cycle was found while preparing the ancestry bundle.");
        }
        visited.add(cursor);
        const record = cursor === ownId
          ? localRecord()
          : Engine.snapshot(world, cursor);
        if (!record || !validAccountRecord(record, cursor)) {
          throw new Error("The complete Puppeteer ancestry is unavailable; the request was not sent.");
        }
        records.set(cursor, record);
        if (record.parent) {
          const parentId = memberNumber(record.parent.memberNumber);
          if (!parentId) throw new Error("The Puppeteer ancestry contains an invalid member number; the request was not sent.");
          cursor = parentId;
        } else {
          cursor = null;
        }
      }
      if (cursor) {
        throw new Error("The Puppeteer ancestry exceeds the safe relationship bundle limit; the request was not sent.");
      }
      return [...records.values()].map(clone);
    }

    function generateTransactionId(targetId) {
      return "pc-" + ownId + "-" + targetId + "-" +
        now().toString(36) + "-" + Math.random().toString(36).slice(2, 9);
    }

    function buildIncomingWorld(sender, packet) {
      const remote = packet.accountRecords;
      if (!Array.isArray(remote) || remote.length > MAX_GRAPH_BUNDLE_RECORDS) return null;
      const records = store.getAllRecords().filter(record => validAccountRecord(record));
      const senderRecord = remote.find(record =>
        validAccountRecord(record, sender)
      );
      if (!senderRecord) return null;
      const previouslyKnown = store.getPeerRecord(sender);
      if (isStaleOrConflictingRecord(senderRecord, previouslyKnown)) return null;
      const seenRemote = new Set();
      for (const record of remote) {
        if (!validAccountRecord(record) || seenRemote.has(record.memberNumber)) return null;
        seenRemote.add(record.memberNumber);
        const known = records.find(item => item.memberNumber === record.memberNumber);
        if (isStaleOrConflictingRecord(record, known)) return null;
      }
      const combined = records.filter(record => record.memberNumber !== sender);
      for (const record of remote) {
        if (record.memberNumber === sender || combined.some(item => item.memberNumber === record.memberNumber)) {
          const index = combined.findIndex(item => item.memberNumber === record.memberNumber);
          if (index >= 0) combined.splice(index, 1);
        }
        combined.push(clone(record));
      }
      const next = hydrate(combined);
      const existing = next.accounts[sender];
      if (!existing || senderRecord.revision < existing.revision) return null;
      return next;
    }

    function applySnapshot(peerId, peerRecord, allowOneSidedCorrection = false) {
      if (!validAccountRecord(peerRecord, peerId)) return { ok: false, code: "INVALID_PEER_RECORD" };
      if (isStaleOrConflictingRecord(peerRecord, store.getPeerRecord(peerId)) &&
          !(allowOneSidedCorrection && !relationPairFor(peerId))) {
        return { ok: false, code: "STALE_OR_CONFLICTING_PEER_RECORD" };
      }
      const records = store.getAllRecords().filter(record =>
        validAccountRecord(record) && record.memberNumber !== peerId
      );
      records.push(clone(peerRecord));
      const hydrated = hydrate(records);
      if (!hydrated.accounts[peerId]) return { ok: false, code: "PEER_MISSING" };
      world = hydrated;
      return { ok: true, state: world };
    }

    function showIncomingRequest(sender, packet) {
      setName(sender, packet.requesterName || nameFor(sender));
      if (active) notifyChange();
    }

    function showIncomingSwap(sender, packet) {
      setName(sender, packet.requesterName || nameFor(sender));
      if (active) notifyChange();
    }

    function transactionSnapshot(tx) {
      return tx ? clone(tx) : null;
    }

    function showConfirm(tx, peerId) {
      if (active) notifyChange();
    }

    function showStatus(title, message, isError = false) {
      lastNotice = {
        title: String(title || "Puppet Client"),
        message: String(message || ""),
        isError: !!isError,
        at: now()
      };
      if (active) notifyChange();
    }

    function journalEvent(kind, peer, payload, eventId) {
      if (typeof store.appendJournal !== "function") return null;
      const id = eventId || generateTransactionId(peer);
      store.appendJournal({ id, kind, peer: peer || null, createdAt: now(), payload });
      return id;
    }

    // Shared activity logging is observational only. It never mutates world
    // state and failures are contained so a log write cannot break a tether.
    function logActivityLocal(input) {
      if (!ActivityLog || !input) return false;
      try {
        const entry = ActivityLog.build({
          type: input.type,
          puppeteer: input.puppeteer,
          puppet: input.puppet,
          actor: input.actor,
          subject: input.subject,
          outcome: input.outcome === undefined ? "ok" : input.outcome,
          detail: input.detail,
          id: input.id,
          ts: input.ts === undefined ? now() : input.ts
        });
        if (!entry) return false;
        if (typeof store.appendActivityLog === "function") {
          store.appendActivityLog(entry);
        }
        if (input.peerId && input.broadcast === true) {
          sendToPeer({ kind: "log-event", entry }, input.peerId, true);
        }
        if (active) notifyChange();
        return entry;
      } catch (error) {
        console.warn("[Puppet Client] Activity log entry could not be stored.", error);
        return false;
      }
    }

    function logTransactionCompleted(tx) {
      if (!tx || tx.phase !== "completed" || !ActivityLog) return;
      const requester = memberNumber(tx.requester);
      const target = memberNumber(tx.target);
      if (!requester || !target) return;
      const peerId = requester === ownId ? target : target === ownId ? requester : null;
      if (!peerId) return;
      if (tx.kind === "bond") {
        logActivityLocal({
          type: "tether-established",
          puppeteer: requester, puppet: target,
          actor: requester, subject: target,
          outcome: "ok", id: "bond-established-" + tx.id,
          peerId, broadcast: true
        });
      } else if (tx.kind === "swap") {
        logActivityLocal({
          type: "control-transferred",
          puppeteer: target, puppet: requester,
          actor: requester, subject: target,
          outcome: "ok", id: "control-transferred-" + tx.id,
          peerId, broadcast: true
        });
      }
    }

    function logConnectionChange(peerRaw, kind) {
      if (!ActivityLog) return;
      const peer = memberNumber(peerRaw);
      const record = localRecord();
      if (!peer || !record) return;
      let puppeteer = null;
      let puppet = null;
      if (record.parent && String(record.parent.memberNumber) === peer) {
        puppeteer = peer;
        puppet = ownId;
      } else if ((record.children || []).some(child => String(child.memberNumber) === peer)) {
        puppeteer = ownId;
        puppet = peer;
      } else {
        return;
      }
      logActivityLocal({
        type: kind,
        puppeteer, puppet,
        actor: peer, subject: peer,
        outcome: "ok", peerId: peer, broadcast: false
      });
    }

    function logPairAllowed(sender, entry) {
      const own = ownId;
      const matches = ActivityLog.matchesPair(entry, own, sender) ||
        ActivityLog.matchesPair(entry, sender, own);
      if (!matches) return false;
      // Only a current tether peer, a known peer record from an earlier
      // relationship, or an existing log group for this exact pair is allowed.
      if (relationPairFor(sender) || relationPairFromSnapshot(sender, store.getPeerRecord(sender))) {
        return true;
      }
      if (store.getPeerRecord(sender)) return true;
      const logs = typeof store.getActivityLog === "function" ? store.getActivityLog() : [];
      return logs.some(item =>
        ActivityLog.matchesPair(item, own, sender) || ActivityLog.matchesPair(item, sender, own)
      );
    }

    // External hook used by Puppet-Core after a verified control command has
    // been executed. The actor must be the current verified Puppeteer.
    function recordControlActivity(input) {
      if (!ActivityLog || !active || !input) return false;
      const actor = memberNumber(input.actorId);
      if (!actor || !isVerifiedPuppeteer(actor)) return false;
      const requestId = typeof input.requestId === "string" || typeof input.requestId === "number"
        ? String(input.requestId) : "";
      const id = requestId ? "control-" + requestId : undefined;
      return !!logActivityLocal({
        type: "control-action",
        puppeteer: actor,
        puppet: ownId,
        actor,
        subject: ownId,
        outcome: input.ok === false ? "failed" : "ok",
        detail: ActivityLog.controlLabel(input.action || input.command),
        id,
        peerId: actor,
        broadcast: true
      });
    }

    function retryJournal(force = false) {
      if (!active) return;
      const current = now();
      const entries = typeof store.getJournal === "function" ? store.getJournal() : [];
      const pending = entries.filter(entry => entry && entry.peer);
      if (!pending.length) {
        journalRetryAt.clear();
        journalCursor = 0;
        lastJournalRetryAt = current;
        return;
      }
      if (force) journalRetryAt.clear();
      for (const id of [...journalRetryAt.keys()]) {
        if (!pending.some(entry => entry.id === id)) journalRetryAt.delete(id);
      }
      const due = pending.filter(entry => {
        if (!entry.id) return true;
        const schedule = journalRetryAt.get(entry.id);
        if (!schedule) {
          return force || current - lastJournalRetryAt >= JOURNAL_RETRY_MS ||
            current - (Number(entry.createdAt) || 0) >= JOURNAL_RETRY_MS;
        }
        return current >= schedule.nextAt;
      });
      if (!due.length) return;
      const count = Math.min(JOURNAL_RETRY_BATCH_SIZE, due.length);
      for (let index = 0; index < count; index += 1) {
        const entry = due[(journalCursor + index) % due.length];
        // Route-independent identity: each retry or route change carries the
        // same logical message id derived from the durable event id.
        const payload = {
          ...(entry.payload || {}),
          kind: (entry.payload && entry.payload.kind) || entry.kind,
          eventId: entry.id,
          messageId: "j-" + entry.id
        };
        sendToPeer(payload, entry.peer, true);
        const previous = journalRetryAt.get(entry.id) || { attempts: 0, nextAt: 0 };
        const attempts = previous.attempts + 1;
        journalRetryAt.set(entry.id, {
          attempts,
          nextAt: current + journalRetryDelay(attempts)
        });
      }
      journalCursor = (journalCursor + count) % due.length;
      lastJournalRetryAt = current;
    }

    function sendTransactionEvent(kind, peerId, txId, extra = {}) {
      return sendToPeer({
        kind,
        transactionId: txId,
        ...extra
      }, peerId);
    }

    function publishCompleted(tx) {
      if (!tx || tx.phase !== "completed") return;
      const peerId = tx.requester === ownId ? tx.target : tx.requester;
      const record = localRecord();
      // Completion notifications may be re-entered while the peer is still
      // finishing its own finalize callback. Do not revoke a verified peer on
      // every publish; mutual account-record reconciliation owns verification.
      setName(peerId, nameFor(peerId));
      sendToPeer({
        kind: "bond-active",
        transactionId: tx.id,
        record
      }, peerId);
    }

    function advanceTransaction(txId) {
      if (!active) return;
      const tx = transactionFor(ownId);
      if (!tx || tx.id !== txId || tx.phase === "cancelled" || tx.phase === "completed") return;
      const peerId = tx.requester === ownId ? tx.target : tx.requester;
      if (tx.phase === "confirmed" || tx.phase === "preparing") {
        if (!tx.preparedBy.includes(ownId)) {
          const result = Engine.prepareTransaction(world, ownId, txId, now());
          if (!result.ok) {
            showStatus("Relationship cancelled", result.message || result.code, true);
            saveWorld(result.state || world);
            return;
          }
          saveWorld(result.state);
          sendTransactionEvent("prepare", peerId, txId);
        }
      }
      const next = transactionFor(ownId);
      if (next && (next.phase === "prepared" || next.phase === "finalizing") &&
          !next.finalizedBy.includes(ownId)) {
        const result = Engine.finalizeTransaction(world, ownId, txId, now());
        if (!result.ok) {
          showStatus("Relationship cancelled", result.message || result.code, true);
          saveWorld(result.state || world);
          return;
        }
        saveWorld(result.state);
        sendTransactionEvent("finalize", peerId, txId);
        if (result.active) {
          publishCompleted(result.transaction);
          logTransactionCompleted(result.transaction);
          if (result.transaction.kind === "swap") {
            const tx = result.transaction;
            const other = tx.requester === ownId ? tx.target : tx.requester;
            if (other) clearPeerControls(other);
          }
        }
      }
    }

    function localAction(action) {
      if (!active || !world) return false;
      const type = String(action.type || "");
      const nowValue = now();
      const id = memberNumber(action.memberNumber || action.puppetMemberNumber);
      let result = null;
      let peerId = id;
      let message = null;

      if (type === "request") {
        const target = memberNumber(action.targetMemberNumber);
        if (!target || target === ownId || !findRoomCharacter(target)) {
          return { ok: false, message: "Select a player in your current room." };
        }
        if (localRecord()?.blocked) {
          return { ok: false, message: "Block Puppeteer is enabled. Disable it before sending requests." };
        }
        if (localRecord()?.domBlocked) {
          return { ok: false, message: "Your Puppeteer has blocked your Dom Client. You cannot send tether requests until it is removed." };
        }
        if (pendingOutgoing.has(target)) {
          return { ok: false, message: "A request to this player is already pending." };
        }
        if (localRecord()?.pendingTransactionId) {
          return { ok: false, message: "Another relationship transaction is already pending." };
        }
        const probe = Engine.requestBond(world, ownId, target, nowValue, generateTransactionId(target));
        if (!probe.ok) return { ok: false, message: probe.message || probe.code };
        const txId = probe.transaction.id;
        const bundle = requestGraphBundle();
        saveWorld(probe.state);
        pendingOutgoing.set(target, { transactionId: txId, expiresAt: nowValue + Engine.REQUEST_TTL_MS });
        if (!sendRoom({
          kind: "request",
          target,
          transactionId: txId,
          accountRecords: bundle
        }, target)) {
          pendingOutgoing.delete(target);
          const rollback = Engine.cancelTransaction(world, ownId, txId, now(), "SEND_FAILED");
          if (rollback.ok) saveWorld(rollback.state);
          return { ok: false, message: "The request could not be sent in this room." };
        }
        logActivityLocal({
          type: "tether-requested",
          puppeteer: ownId, puppet: target,
          actor: ownId, subject: target,
          outcome: "ok", id: "bond-request-" + txId,
          peerId: target, broadcast: true
        });
        return { ok: true, message: "Request sent. It creates no bond unless the target clicks Yes and then Confirm after the three-second confirmation delay." };
      }

      if (type === "restrictionPermission") {
        if (typeof action.enabled !== "boolean") {
          return { ok: false, message: "A permission state is required." };
        }
        if (typeof Engine.setControlRestrictionPermission !== "function") {
          return { ok: false, message: "Control restriction permission is unavailable." };
        }
        const enabled = action.enabled === true;
        const beforePermission = !!(localRecord()?.allowControlRestriction === true);
        result = Engine.setControlRestrictionPermission(world, ownId, enabled, nowValue);
        if (!result || !result.ok) {
          return { ok: false, message: result?.message || result?.code || "The permission change was rejected." };
        }
        const ownRecord = result.state.accounts[ownId];
        const parent = ownRecord && ownRecord.parent;
        const parentId = parent && memberNumber(parent.memberNumber);
        if (!parentId) return { ok: false, message: "No active Puppet bond can carry this permission." };
        const afterPermission = ownRecord.allowControlRestriction === true;
        const changed = beforePermission !== afterPermission;
        const permissionRevision = Number.isSafeInteger(ownRecord.restrictionPermissionRevision)
          ? ownRecord.restrictionPermissionRevision : 0;
        const bondId = String(parent.bondId || "");
        const operationId = "rp-" + ownId + "-" + nowValue.toString(36) + "-" +
          Math.random().toString(36).slice(2, 8);
        pendingPermission = {
          operationId, enabled, permissionRevision, bondId,
          expiresAt: nowValue + RESTRICTION_CONFIRM_TIMEOUT_MS
        };
        restrictionFailure = null;
        saveWorld(result.state);
                sendToPeer({ kind: "control-permission",
          puppet: ownId,
          enabled,
          permissionRevision,
          bondId,
          operationId,
          record: localRecord()
        }, parentId, true);
        if (changed) {
          logActivityLocal({
            type: "control-restriction-permission",
            puppeteer: parentId, puppet: ownId,
            actor: ownId, subject: parentId,
            outcome: "ok", detail: enabled ? "granted" : "revoked",
            id: "restriction-permission-" + operationId,
            peerId: parentId, broadcast: true
          });
        }
        notifyChange();
        return {
          ok: true, pending: true, enabled, permissionRevision,
          message: enabled
            ? "Permission enabled. Waiting for your Puppeteer to confirm."
            : "Permission revoked."
        };
      }
      if (type === "restrictPuppetControls") {
        const target = memberNumber(action.puppetMemberNumber);
        if (!target || target === ownId) {
          return { ok: false, message: "Select one of your Puppets first." };
        }
        if (typeof action.enabled !== "boolean") {
          return { ok: false, message: "A restriction state is required." };
        }
        const enabled = action.enabled === true;
        if (typeof Engine.setControlRestriction !== "function") {
          return { ok: false, message: "Control restrictions are unavailable." };
        }
        if (!world || !Engine.activeBond(world, ownId, target)) {
          return { ok: false, message: "Only your currently tethered Puppet can be restricted." };
        }
        if (transportOnline === false) {
          return { ok: false, message: "You are offline. The restriction request was not sent." };
        }
        if (!isVerifiedPuppet(target)) {
          return { ok: false, message: "Connect and verify this Puppet before changing control restrictions." };
        }
        if (pendingRestrictions.has(target)) {
          return { ok: false, message: "A restriction request for this Puppet is already pending." };
        }
        const own = localRecord();
        const child = (own?.children || []).find(item =>
          String(item.memberNumber) === target);
        const peer = world.accounts[target];
        if (!child || !peer || !peer.parent || String(peer.parent.memberNumber) !== ownId ||
            String(child.bondId) !== String(peer.parent.bondId)) {
          return { ok: false, message: "The tether session could not be verified." };
        }
        const connection = peerConnections.get(target);
        if (connection && connection.state === "unavailable") {
          return { ok: false, message: "This Puppet is temporarily unreachable. Try again when connected." };
        }
        if (enabled && peer.allowControlRestriction !== true) {
          return { ok: false, message: "This Puppet has not allowed control restrictions." };
        }
        if (enabled && peer.controlRestriction && peer.controlRestriction.active === true) {
          return { ok: false, message: "Control restrictions are already active for this Puppet." };
        }
        if (!enabled && !(peer.controlRestriction && peer.controlRestriction.active === true &&
            String(peer.controlRestriction.by) === ownId)) {
          return { ok: false, message: "Control restrictions are not active for this Puppet." };
        }
        const permissionRevision = Number.isSafeInteger(peer.restrictionPermissionRevision)
          ? peer.restrictionPermissionRevision : 0;
        const baseRevision = Number.isSafeInteger(peer.restrictionRevision)
          ? peer.restrictionRevision : 0;
        const bondId = String(child.bondId);
        const operationId = "cr-" + ownId + "-" + target + "-" + nowValue.toString(36) + "-" +
          Math.random().toString(36).slice(2, 8);
        const packet = {
          kind: "control-restriction",
          puppet: target,
          enabled,
          operationId,
          permissionRevision,
          baseRevision,
          bondId
        };
        if (!sendToPeer(packet, target, true)) {
          restrictionErrors.set(target, "The restriction request could not be sent.");
          notifyChange();
          return { ok: false, message: "The restriction request could not be sent." };
        }
        knownRestrictionPeers.add(target);
        pendingRestrictions.set(target, {
          operationId, enabled, permissionRevision, baseRevision, bondId,
          expiresAt: nowValue + RESTRICTION_CONFIRM_TIMEOUT_MS
        });
        restrictionErrors.delete(target);
        notifyChange();
        return {
          ok: true, pending: true,
          message: enabled
            ? "Restriction requested. Waiting for the Puppet to apply and confirm."
            : "Release requested. Waiting for the Puppet to confirm."
        };
      }

      if (type === "safewordBlockPermission") {
        if (typeof action.enabled !== "boolean") {
          return { ok: false, message: "A permission state is required." };
        }
        if (typeof Engine.setSafewordBlockPermission !== "function") {
          return { ok: false, message: "Safeword block permission is unavailable." };
        }
        const enabled = action.enabled === true;
        const beforePermission = !!(localRecord()?.allowSafewordBlock === true);
        result = Engine.setSafewordBlockPermission(world, ownId, enabled, nowValue);
        if (!result || !result.ok) {
          return { ok: false, message: result?.message || result?.code || "The Safeword block permission change was rejected." };
        }
        const ownRecord = result.state.accounts[ownId];
        const parent = ownRecord && ownRecord.parent;
        const parentId = parent && memberNumber(parent.memberNumber);
        if (!parentId) return { ok: false, message: "No active Puppet bond can carry this permission." };
        const afterPermission = ownRecord.allowSafewordBlock === true;
        const changed = beforePermission !== afterPermission;
        const permissionRevision = Number.isSafeInteger(ownRecord.safewordBlockPermissionRevision)
          ? ownRecord.safewordBlockPermissionRevision : 0;
        const bondId = String(parent.bondId || "");
        const operationId = "sbp-" + ownId + "-" + nowValue.toString(36) + "-" +
          Math.random().toString(36).slice(2, 8);
        pendingSafewordPermission = {
          operationId, enabled, permissionRevision, bondId,
          expiresAt: nowValue + RESTRICTION_CONFIRM_TIMEOUT_MS
        };
        safewordBlockFailure = null;
        try {
          saveWorld(result.state);
        } catch (error) {
          pendingSafewordPermission = null;
          console.warn("[Puppet Client] Safeword block permission could not be saved.", error);
          showStatus("Safeword block permission not changed",
            "The permission change could not be saved locally.", true);
          return { ok: false, message: "The Safeword block permission change could not be saved." };
        }
        sendToPeer({
          kind: "safeword-block-permission",
          puppet: ownId,
          enabled,
          permissionRevision,
          bondId,
          operationId,
          record: localRecord()
        }, parentId, true);
        if (changed) {
          logActivityLocal({
            type: "safeword-block-permission",
            puppeteer: parentId, puppet: ownId,
            actor: ownId, subject: parentId,
            outcome: "ok", detail: enabled ? "granted" : "revoked",
            id: "safeword-block-permission-" + operationId,
            peerId: parentId, broadcast: true
          });
        }
        notifyChange();
        return {
          ok: true, pending: true, enabled, permissionRevision,
          message: enabled
            ? "Permission enabled. Waiting for your Puppeteer to confirm."
            : "Permission revoked."
        };
      }
      if (type === "blockPuppetSafeword") {
        const target = memberNumber(action.puppetMemberNumber);
        if (!target || target === ownId) {
          return { ok: false, message: "Select one of your Puppets first." };
        }
        if (typeof action.enabled !== "boolean") {
          return { ok: false, message: "A Safeword block state is required." };
        }
        const enabled = action.enabled === true;
        if (typeof Engine.setSafewordBlock !== "function") {
          return { ok: false, message: "Safeword blocking is unavailable." };
        }
        if (!world || !Engine.activeBond(world, ownId, target)) {
          return { ok: false, message: "Only your currently tethered Puppet's Safeword can be blocked." };
        }
        if (transportOnline === false) {
          return { ok: false, message: "You are offline. The Safeword block request was not sent." };
        }
        if (!isVerifiedPuppet(target)) {
          return { ok: false, message: "Connect and verify this Puppet before changing the Safeword block." };
        }
        if (pendingSafewordBlocks.has(target)) {
          return { ok: false, message: "A Safeword block request for this Puppet is already pending." };
        }
        const own = localRecord();
        const child = (own?.children || []).find(item =>
          String(item.memberNumber) === target);
        const peer = world.accounts[target];
        if (!child || !peer || !peer.parent || String(peer.parent.memberNumber) !== ownId ||
            String(child.bondId) !== String(peer.parent.bondId)) {
          return { ok: false, message: "The tether session could not be verified." };
        }
        const connection = peerConnections.get(target);
        if (connection && connection.state === "unavailable") {
          return { ok: false, message: "This Puppet is temporarily unreachable. Try again when connected." };
        }
        if (enabled && peer.allowSafewordBlock !== true) {
          return { ok: false, message: "This Puppet has not allowed you to block Safeword." };
        }
        if (enabled && peer.safewordBlock && peer.safewordBlock.active === true) {
          return { ok: false, message: "Safeword is already blocked for this Puppet." };
        }
        if (!enabled && !(peer.safewordBlock && peer.safewordBlock.active === true &&
            String(peer.safewordBlock.by) === ownId)) {
          return { ok: false, message: "Safeword is not blocked for this Puppet." };
        }
        const permissionRevision = Number.isSafeInteger(peer.safewordBlockPermissionRevision)
          ? peer.safewordBlockPermissionRevision : 0;
        const baseRevision = Number.isSafeInteger(peer.safewordBlockRevision)
          ? peer.safewordBlockRevision : 0;
        const bondId = String(child.bondId);
        const operationId = "sb-" + ownId + "-" + target + "-" + nowValue.toString(36) + "-" +
          Math.random().toString(36).slice(2, 8);
        const packet = {
          kind: "safeword-block",
          puppet: target,
          enabled,
          operationId,
          permissionRevision,
          baseRevision,
          bondId
        };
        if (!sendToPeer(packet, target, true)) {
          safewordBlockErrors.set(target, "The Safeword block request could not be sent.");
          notifyChange();
          return { ok: false, message: "The Safeword block request could not be sent." };
        }
        knownSafewordBlockPeers.add(target);
        pendingSafewordBlocks.set(target, {
          operationId, enabled, permissionRevision, baseRevision, bondId,
          expiresAt: nowValue + RESTRICTION_CONFIRM_TIMEOUT_MS
        });
        safewordBlockErrors.delete(target);
        notifyChange();
        return {
          ok: true, pending: true,
          message: enabled
            ? "Safeword block requested. Waiting for the Puppet to apply and confirm."
            : "Safeword block release requested. Waiting for the Puppet to confirm."
        };
      }

      if (type === "block") {
        const target = memberNumber(action.memberNumber || action.targetMemberNumber);
        if (!target) return false;
        result = Engine.blockPlayer(world, ownId, target, nowValue);
        peerId = null;
      } else if (type === "unblock") {
        const target = memberNumber(action.memberNumber || action.targetMemberNumber);
        if (!target || typeof Engine.unblockPlayer !== "function") return false;
        result = Engine.unblockPlayer(world, ownId, target);
        peerId = null;
      } else if (type === "accept") {
        const txId = String(action.transactionId || "");
        const tx = transactionFor(ownId);
        if (!tx || tx.id !== txId) return { ok: false, message: "That request is no longer pending." };
        result = Engine.acceptRequest(world, ownId, txId, nowValue);
        if (result.ok && result.transaction && !result.expired && !result.cancelled) {
          const peer = result.transaction.requester === ownId
            ? result.transaction.target : result.transaction.requester;
          peerId = peer;
          message = { kind: "accept", transactionId: txId };
        }
      } else if (type === "decline") {
        const txId = String(action.transactionId || "");
        result = Engine.declineRequest(world, ownId, txId, nowValue);
        const tx = result.transaction;
        if (result.ok && tx) {
          peerId = tx.requester;
          message = { kind: "decline", transactionId: txId };
          logActivityLocal({
            type: "tether-declined",
            puppeteer: String(tx.requester), puppet: String(tx.target),
            actor: ownId, subject: String(tx.requester),
            outcome: "ok", id: "bond-declined-" + txId,
            peerId, broadcast: true
          });
        }
      } else if (type === "confirm") {
        const txId = String(action.transactionId || "");
        result = Engine.confirmTransaction(world, ownId, txId, nowValue);
        const tx = result.transaction;
        if (result.ok && tx) {
          peerId = tx.requester === ownId ? tx.target : tx.requester;
          message = { kind: "confirm", transactionId: txId };
        }
      } else if (type === "cancel") {
        const txId = String(action.transactionId || "");
        result = Engine.cancelTransaction(world, ownId, txId, nowValue, action.reason || "CANCELLED");
        const tx = result.transaction;
        if (result.ok && tx) {
          peerId = tx.requester === ownId ? tx.target : tx.requester;
          message = { kind: "cancel", transactionId: txId, reason: action.reason || "CANCELLED" };
          logActivityLocal({
            type: "tether-cancelled",
            puppeteer: String(tx.requester), puppet: String(tx.target),
            actor: ownId, subject: String(peerId),
            outcome: "ok", id: "bond-cancelled-" + txId,
            peerId, broadcast: true
          });
        }
      } else if (type === "release") {
        const target = id;
        result = Engine.releaseBond(world, ownId, target, nowValue, action.initiatedAt);
        peerId = target;
        message = { kind: "release", puppet: target };
      } else if (type === "safeword") {
        const parentId = localRecord()?.parent && memberNumber(localRecord().parent.memberNumber);
        if (!parentId) return { ok: false, message: "No active Puppet bond to release." };
        result = Engine.emergencyRelease(world, ownId, nowValue);
        peerId = parentId;
        message = { kind: "safeword" };
      } else if (type === "dom-block" || type === "dom-unblock") {
        const targetId = memberNumber(action.memberNumber || action.puppetMemberNumber);
        if (!targetId) return { ok: false, message: "Select one of your Puppets first." };
        result = Engine.setDomBlock(world, ownId, targetId, type === "dom-block", nowValue);
        peerId = targetId;
        message = { kind: type, puppet: targetId };
      } else if (type === "allowRequests") {
        if (typeof Engine.setAllowRequests !== "function") return false;
        result = Engine.setAllowRequests(world, ownId, action.enabled === true, nowValue);
        peerId = null;
      } else if (type === "localBlock") {
        result = Engine.setLocalBlock(world, ownId, action.enabled === true, nowValue);
        peerId = null;
      } else if (type === "seal") {
        const target = id;
        result = Engine.sealPuppet(world, ownId, target, nowValue);
        peerId = target;
        message = { kind: "seal", puppet: target };
      } else if (type === "swap" || type === "transfer") {
        const target = id;
        if (!target) return false;
        const txId = generateTransactionId(target);
        result = Engine.requestSwap(world, ownId, target, nowValue, txId, action.initiatedAt);
        peerId = target;
        if (result.ok) {
          message = {
            kind: "swap",
            puppet: target,
            transactionId: txId,
            initiatedAt: action.initiatedAt,
            accountRecords: requestGraphBundle()
          };
        }
      } else {
        return false;
      }

      if (!result || !result.ok) {
        return { ok: false, message: result?.message || result?.code || "The relationship action was rejected." };
      }
      if (type === "safeword") {
        // Emergency release is local-first and must never depend on storage or
        // transport. Apply the released state and restore controls before any
        // persistence attempt, then keep cleanup running even if saving fails.
        world = result.state;
        pendingPermission = null;
        pendingRestrictions.clear();
        restrictionErrors.clear();
        restrictionFailure = null;
        pendingSafewordPermission = null;
        pendingSafewordBlocks.clear();
        safewordBlockErrors.clear();
        safewordBlockFailure = null;
        syncRestrictionRuntime();
        try { applyRestrictionRuntime(false); } catch {}
        try { saveWorld(result.state); }
        catch (error) {
          console.warn("[Puppet Client] Safeword state could not be persisted; local release remains active.", error);
          try { syncSealedState(); } catch {}
          notifyChange();
        }
      } else {
        saveWorld(result.state);
      }
      if (type === "swap" || type === "transfer") {
        pendingSafewordPermission = null;
        if (peerId) {
          pendingRestrictions.delete(peerId);
          restrictionErrors.delete(peerId);
          pendingSafewordBlocks.delete(peerId);
          safewordBlockErrors.delete(peerId);
        }
        safewordBlockFailure = null;
        syncRestrictionRuntime();
      }
      if ((type === "release" || type === "safeword" || type === "dom-block") && peerId) {
        clearPeerControls(peerId);
      }
      let eventId = null;
      if (message && (type === "release" || type === "safeword" ||
          type === "dom-block" || type === "dom-unblock")) {
        try {
          eventId = journalEvent(type, peerId,
            { kind: type, puppet: type === "safeword" ? undefined : (type === "release" ? id : peerId) },
            type === "release" ? `rel-${ownId}-${id}-${nowValue.toString(36)}-${Math.random().toString(36).slice(2, 7)}` : null);
        } catch (error) {
          console.warn("[Puppet Client] Relationship event could not be journaled; sending directly.", error);
          eventId = null;
        }
        if (type === "safeword" && peerId && !eventId) {
          eventId = "safeword-local-" + ownId + "-" + nowValue.toString(36);
        }
        if (eventId) {
          message.eventId = eventId;
          // Same logical identity on first send and journal retries.
          message.messageId = "j-" + eventId;
        }
        if (eventId && peerId) {
          if (type === "release") {
            logActivityLocal({
              type: "tether-released",
              puppeteer: ownId, puppet: peerId,
              actor: ownId, subject: peerId,
              outcome: "ok", id: eventId, peerId, broadcast: true
            });
          } else if (type === "safeword") {
            logActivityLocal({
              type: "safeword-used",
              puppeteer: peerId, puppet: ownId,
              actor: ownId, subject: peerId,
              outcome: "ok", id: eventId, peerId, broadcast: true
            });
          } else {
            logActivityLocal({
              type: type === "dom-block" ? "dom-client-blocked" : "dom-client-unblocked",
              puppeteer: ownId, puppet: peerId,
              actor: ownId, subject: peerId,
              outcome: "ok", id: eventId, peerId, broadcast: true
            });
          }
        }
      }
      if (result && result.ok && peerId) {
        if (type === "seal") {
          logActivityLocal({
            type: "tether-restricted",
            puppeteer: ownId, puppet: peerId,
            actor: ownId, subject: peerId,
            outcome: "ok", peerId, broadcast: true
          });
        }
      }
      if (type === "block" && Array.isArray(result.cancelledTransactions)) {
        for (const cancelled of result.cancelledTransactions) {
          if (cancelled?.transactionId && memberNumber(cancelled.peer)) {
            sendToPeer({
              kind: "cancel",
              transactionId: cancelled.transactionId,
              reason: "BLOCKED"
            }, cancelled.peer);
          }
        }
      }
      if ((type === "safeword" || type === "allowRequests") && Array.isArray(result.cancelledTransactions)) {
        for (const cancelled of result.cancelledTransactions) {
          const txId = typeof cancelled === "string" ? cancelled : cancelled && cancelled.transactionId;
          const tx = txId && world.transactions[txId];
          const peer = typeof cancelled === "object" && cancelled && cancelled.peer
            ? cancelled.peer
            : tx && (tx.requester === ownId ? tx.target : tx.requester);
          if (peer && peer !== peerId) {
            sendToPeer({ kind: "cancel", transactionId: txId, reason: type === "safeword" ? "SAFEWORD" : "REQUESTS_DISABLED" }, peer);
          }
        }
      }
      if (message && peerId) sendToPeer(message, peerId, type === "swap" || type === "transfer");
      if ((type === "confirm" || type === "accept") && result.transaction &&
          (result.transaction.phase === "confirmed" || result.transaction.phase === "preparing")) {
        advanceTransaction(result.transaction.id);
      }
      if ((type === "release" || type === "seal") && peerId) {
        // A release removes this account's child relationship. Sealing does
        // not: the Puppeteer must retain its verified child entry while the
        // Puppet independently loses its Puppeteer authorization on receipt.
        if (type === "release") {
          verifiedPeers.delete(peerId);
          peerRetryAt.delete(peerId);
          peerConnections.delete(peerId);
        }
        notifyChange();
        sendToPeer({ kind: "bond-sync", record: localRecord() }, peerId);
      }
      if (type === "safeword" && peerId) {
        verifiedPeers.delete(peerId);
        peerRetryAt.delete(peerId);
        peerConnections.delete(peerId);
        notifyChange();
      }
      if ((type === "accept" || type === "confirm") && result.expired) {
        return { ok: false, message: "This tether request has expired. No tether was created." };
      }
      if ((type === "accept" || type === "confirm") && result.cancelled) {
        return { ok: false, message: "This tether request is no longer valid. No tether was created." };
      }
      if (type === "allowRequests" && result.ok && result.state) {
        return { ok: true, allowRequests: result.allowRequests !== false };
      }
      return result.transaction && result.transaction.phase === "accepted"
        ? { ok: true, confirmReadyAt: result.transaction.confirmReadyAt }
        : { ok: true, result: clone(result) };
    }

    function mergeRequestPending(sender, packet) {
      if (!validAccountRecord(packet.record, sender)) return false;
      const remote = packet.record;
      const previouslyKnown = store.getPeerRecord(sender);
      if (previouslyKnown && validAccountRecord(previouslyKnown, sender) &&
          remote.revision < previouslyKnown.revision) return false;
      const tx = remote.pendingTransaction;
      if (!tx || tx.id !== packet.transactionId ||
          tx.requester !== ownId || tx.target !== sender ||
          tx.phase !== "requested" || tx.expiresAt <= now()) return false;
      const own = localRecord();
      if (!own || (own.pendingTransactionId && own.pendingTransactionId !== tx.id)) return false;
      if (own.revision !== tx.revisions[ownId]) return false;
      const ownPending = {
        ...clone(own),
        pendingTransactionId: tx.id,
        pendingTransaction: clone(tx),
        pendingBond: null
      };
      const records = store.getAllRecords().filter(record =>
        validAccountRecord(record) && record.memberNumber !== ownId && record.memberNumber !== sender
      );
      records.push(ownPending, clone(remote));
      const hydrated = Engine.hydrateWorld(records);
      if (!hydrated.ok) return false;
      world = hydrated.state;
      lastNotice = {
        title: "Request received",
        message: "Your request is pending. The other player must still Accept and both players must Confirm.",
        isError: false,
        at: now()
      };
      saveWorld();
      pendingOutgoing.delete(sender);
      return true;
    }

    function handleIncomingRequest(sender, packet, isSwap = false) {
      const addressedTo = memberNumber(isSwap ? packet.puppet : packet.target);
      if (addressedTo !== ownId) return;
      if (!Array.isArray(packet.accountRecords) ||
          packet.accountRecords.length > MAX_GRAPH_BUNDLE_RECORDS) return;

      const incomingId = String(packet.transactionId || "");
      const existing = transactionFor(ownId);
      if (existing && existing.id === incomingId) {
        const expectedKind = isSwap ? "swap" : "bond";
        if (existing.kind !== expectedKind || existing.requester !== sender ||
            existing.target !== ownId || existing.phase === "cancelled" ||
            existing.phase === "completed") return;
        // Duplicate room/beep delivery is idempotent: acknowledge the already
        // pending transaction rather than opening a second popup or denying it.
        sendToPeer({ kind: "request-pending", transactionId: existing.id, record: localRecord() }, sender);
        return;
      }
      const incomingWorld = buildIncomingWorld(sender, packet);
      if (!incomingWorld) return;
      const kind = isSwap ? "swap" : "request";
      const enginePacket = {
        version: VERSION,
        kind,
        transactionId: String(packet.transactionId || ""),
        ...(isSwap ? { puppet: ownId } : { target: ownId })
      };
      const result = Engine.receive(incomingWorld, { sender }, enginePacket, now());
      if (!result.ok) {
        sendToPeer({ kind: "request-denied", transactionId: enginePacket.transactionId,
          reason: result.code }, sender);
        return;
      }
      world = result.state;
      saveWorld();
      logActivityLocal({
        type: "tether-requested",
        puppeteer: sender, puppet: ownId,
        actor: sender, subject: ownId,
        outcome: "ok", id: "bond-request-" + incomingId,
        peerId: sender, broadcast: false
      });
      const record = localRecord();
      sendToPeer({
        kind: "request-pending",
        transactionId: enginePacket.transactionId,
        record
      }, sender);
      setName(sender, nameFor(sender));
      if (isSwap) showIncomingSwap(sender, packet);
      else showIncomingRequest(sender, packet);
    }

    function duplicateMessageId(sender, packet) {
      const id = typeof packet.messageId === "string" &&
        /^[A-Za-z0-9._:-]{1,200}$/.test(packet.messageId) ? packet.messageId : null;
      if (!id) return false;
      const current = now();
      for (const [existing, at] of seenMessages) {
        if (current - at >= SEEN_MESSAGE_TTL_MS) seenMessages.delete(existing);
      }
      const key = sender + ":" + id;
      const seenAt = seenMessages.get(key);
      if (seenAt !== undefined && current - seenAt < SEEN_MESSAGE_TTL_MS) return true;
      seenMessages.set(key, current);
      while (seenMessages.size > SEEN_MESSAGE_LIMIT) {
        const oldest = seenMessages.keys().next().value;
        seenMessages.delete(oldest);
      }
      return false;
    }

    function sendControlRestrictionAck(sender, packet, accepted, extra = {}) {
      const record = localRecord();
      const parentId = record && record.parent &&
        memberNumber(record.parent.memberNumber);
      if (!parentId || parentId !== sender) return false;
      const payload = {
        kind: "control-restriction-ack",
        operationId: packet && packet.operationId,
        enabled: packet && packet.enabled === true,
        accepted: accepted === true,
        bondId: String(record.parent.bondId || ""),
        restrictionRevision: Number.isSafeInteger(record.restrictionRevision)
          ? record.restrictionRevision : 0,
        permissionRevision: Number.isSafeInteger(record.restrictionPermissionRevision)
          ? record.restrictionPermissionRevision : 0,
        record
      };
      if (accepted !== true) {
        payload.code = extra.code || "REJECTED";
        payload.message = extra.message || "The restriction request was rejected.";
      }
      return sendToPeer(payload, sender, true);
    }

    function handleControlPermissionPacket(sender, packet) {
      if (!world || !Engine.activeBond(world, ownId, sender)) return;
      if (packet.puppet == null || memberNumber(packet.puppet) !== sender) return;
      if (validAccountRecord(packet.record, sender)) {
        processPeerRecord(sender, packet.record, "control-permission");
      }
      if (typeof Engine.validateControlPermissionNotification !== "function") return;
      const valid = Engine.validateControlPermissionNotification(world, sender, ownId, packet);
      if (!valid || !valid.ok) return;
      sendToPeer({
        kind: "control-permission-ack",
        operationId: packet.operationId,
        enabled: packet.enabled === true,
        permissionRevision: packet.permissionRevision,
        bondId: packet.bondId
      }, sender, true);
      lastNotice = {
        title: packet.enabled === true
          ? "Control restriction permission granted"
          : "Control restriction permission revoked",
        message: packet.enabled === true
          ? "Your Puppet allows you to restrict their ordinary controls. Safeword has its own separate permission."
          : "Your Puppet revoked control restriction permission.",
        isError: false,
        at: now()
      };
      notifyChange();
    }

    function handleControlPermissionAck(sender, packet) {
      if (!world) return;
      const record = localRecord();
      const parentId = record && record.parent &&
        memberNumber(record.parent.memberNumber);
      if (!parentId || parentId !== sender || !Engine.activeBond(world, sender, ownId)) return;
      if (!pendingPermission) return;
      if (typeof Engine.validateControlPermissionAck !== "function") return;
      const valid = Engine.validateControlPermissionAck(world, sender, ownId, packet);
      if (!valid || !valid.ok) return;
      if (String(packet.operationId) !== String(pendingPermission.operationId) ||
          (packet.enabled === true) !== pendingPermission.enabled ||
          Number(packet.permissionRevision) !== pendingPermission.permissionRevision ||
          String(packet.bondId) !== pendingPermission.bondId) return;
      pendingPermission = null;
      restrictionFailure = null;
      lastNotice = {
        title: packet.enabled === true
          ? "Permission confirmed"
          : "Permission revocation confirmed",
        message: packet.enabled === true
          ? "Your Puppeteer confirmed that they can ask to restrict your ordinary controls."
          : "Your Puppeteer confirmed that this permission is off.",
        isError: false,
        at: now()
      };
      notifyChange();
    }

    function handleControlRestrictionRequest(sender, packet) {
      if (!world || !packet || packet.puppet == null ||
          memberNumber(packet.puppet) !== ownId) return;
      if (typeof Engine.setControlRestriction !== "function") return;
      const operationValid = typeof packet.operationId === "string" &&
        /^[A-Za-z0-9._:-]{1,128}$/.test(packet.operationId);
      const result = Engine.receive(world, { sender }, {
        version: VERSION,
        kind: "control-restriction",
        puppet: packet.puppet,
        enabled: packet.enabled,
        operationId: packet.operationId,
        permissionRevision: packet.permissionRevision,
        baseRevision: packet.baseRevision,
        bondId: packet.bondId
      }, now());
      if (!result || !result.ok) {
        const active = world && Engine.activeBond(world, sender, ownId);
        if (active && operationValid) {
          sendControlRestrictionAck(sender, packet, false, {
            code: result?.code || "REJECTED",
            message: result?.message || "The restriction request was rejected."
          });
          if (["PERMISSION_REQUIRED", "STALE_PERMISSION_REVISION", "STALE_SESSION"].includes(result?.code) &&
              typeof logActivityLocal === "function") {
            logActivityLocal({
              type: "control-restriction-denied",
              puppeteer: sender, puppet: ownId,
              actor: sender, subject: ownId,
              outcome: "denied", detail: String(result.code || "").slice(0, 60),
              id: "restriction-denied-" + String(packet.operationId),
              peerId: sender, broadcast: false
            });
          }
          showStatus("Restriction request rejected",
            result?.message || result?.code || "The restriction request was rejected.", true);
          notifyChange();
        }
        return;
      }
      const requested = packet.enabled === true;
      try {
        saveWorld(result.state);
      } catch (error) {
        console.warn("[Puppet Client] Control restriction state could not be saved.", error);
        restrictionFailure = "The control restriction change could not be saved.";
        syncRestrictionRuntime();
        sendControlRestrictionAck(sender, packet, false, {
          code: "PERSISTENCE_FAILED",
          message: "The control restriction change could not be saved on the Puppet."
        });
        showStatus("Restriction not applied",
          "The control restriction change could not be saved locally.", true);
        notifyChange();
        return;
      }
      const current = localRecord();
      const verifiedState = requested
        ? !!(current && current.controlRestriction &&
            current.controlRestriction.active === true &&
            String(current.controlRestriction.operationId) === String(packet.operationId))
        : !(current && current.controlRestriction &&
            current.controlRestriction.active === true);
      let runtimeApplied = false;
      try { runtimeApplied = applyRestrictionRuntime(requested); }
      catch (error) {
        console.warn("[Puppet Client] Control restriction runtime application failed.", error);
        runtimeApplied = false;
      }
      if (!verifiedState || !runtimeApplied) {
        try {
          if (typeof Engine.releaseControlRestrictionLocal === "function") {
            const rollback = Engine.releaseControlRestrictionLocal(world, ownId, now());
            if (rollback && rollback.ok) {
              world = rollback.state;
              try { saveWorld(rollback.state); }
              catch (saveError) {
                console.warn("[Puppet Client] Restriction rollback could not be persisted; keeping local fail-closed state.", saveError);
                notifyChange();
              }
            }
          }
        } catch (error) {
          console.warn("[Puppet Client] Control restriction rollback failed.", error);
        }
        syncRestrictionRuntime();
        restrictionFailure = "The control restriction could not be applied.";
        sendControlRestrictionAck(sender, packet, false, {
          code: "ENFORCEMENT_FAILED",
          message: "The control restriction could not be applied on the Puppet."
        });
        showStatus("Restriction not applied",
          "The control restriction could not be applied locally.", true);
        notifyChange();
        return;
      }
      if (result.duplicate !== true) {
        logActivityLocal({
          type: requested ? "control-restriction-enabled" : "control-restriction-released",
          puppeteer: sender, puppet: ownId,
          actor: sender, subject: ownId,
          outcome: "ok",
          id: "restriction-" + String(packet.operationId),
          peerId: sender, broadcast: true
        });
      }
      restrictionFailure = null;
      sendControlRestrictionAck(sender, packet, true);
      showStatus(requested ? "Controls restricted" : "Control restrictions released",
        requested
          ? "Your Puppeteer is now restricting your ordinary controls. Safeword has its own separate permission."
          : "Ordinary controls are available again.", false);
      notifyChange();
    }

    function handleControlRestrictionAck(sender, packet) {
      if (!world || !Engine.activeBond(world, ownId, sender)) return;
      const pending = pendingRestrictions.get(sender);
      if (!pending) return;
      if (String(packet.operationId) !== String(pending.operationId) ||
          (packet.enabled === true) !== pending.enabled ||
          String(packet.bondId) !== pending.bondId) return;
      if (validAccountRecord(packet.record, sender)) {
        processPeerRecord(sender, packet.record, "restriction-ack");
      }
      if (typeof Engine.validateControlRestrictionAck !== "function") return;
      const valid = Engine.validateControlRestrictionAck(world, sender, ownId, packet);
      if (!valid || !valid.ok) return;
      pendingRestrictions.delete(sender);
      if (packet.accepted === true) {
        restrictionErrors.delete(sender);
        logActivityLocal({
          type: pending.enabled ? "control-restriction-enabled" : "control-restriction-released",
          puppeteer: ownId, puppet: sender,
          actor: ownId, subject: sender,
          outcome: "ok", id: "restriction-" + String(pending.operationId),
          peerId: sender, broadcast: true
        });
        lastNotice = {
          title: pending.enabled ? "Controls restricted" : "Control restrictions released",
          message: pending.enabled
            ? "Your Puppet applied and confirmed the control restrictions. Safeword has its own separate permission."
            : "Your Puppet applied and confirmed the release of control restrictions.",
          isError: false,
          at: now()
        };
      } else {
        restrictionErrors.set(sender,
          String(packet.message || "The Puppet rejected the restriction request.").slice(0, 160));
        lastNotice = {
          title: "Control restriction failed",
          message: restrictionErrors.get(sender),
          isError: true,
          at: now()
        };
      }
      notifyChange();
    }

    function sendSafewordBlockAck(sender, packet, accepted, extra = {}) {
      const record = localRecord();
      const parentId = record && record.parent &&
        memberNumber(record.parent.memberNumber);
      if (!parentId || parentId !== sender) return false;
      const revision = Number.isSafeInteger(record.safewordBlockRevision)
        ? record.safewordBlockRevision : 0;
      const payload = {
        kind: "safeword-block-ack",
        operationId: packet && packet.operationId,
        enabled: packet && packet.enabled === true,
        accepted: accepted === true,
        bondId: String(record.parent.bondId || ""),
        blockRevision: revision,
        safewordBlockRevision: revision,
        permissionRevision: Number.isSafeInteger(record.safewordBlockPermissionRevision)
          ? record.safewordBlockPermissionRevision : 0,
        record
      };
      if (accepted !== true) {
        payload.code = extra.code || "REJECTED";
        payload.message = extra.message || "The Safeword block request was rejected.";
      }
      return sendToPeer(payload, sender, true);
    }

    function handleSafewordBlockPermissionPacket(sender, packet) {
      if (!world || !Engine.activeBond(world, ownId, sender)) return;
      if (packet.puppet == null || memberNumber(packet.puppet) !== sender) return;
      if (validAccountRecord(packet.record, sender)) {
        processPeerRecord(sender, packet.record, "safeword-block-permission");
      }
      if (typeof Engine.validateSafewordBlockPermissionNotification !== "function") return;
      const valid = Engine.validateSafewordBlockPermissionNotification(world, sender, ownId, packet);
      if (!valid || !valid.ok) return;
      safewordBlockErrors.delete(sender);
      sendToPeer({
        kind: "safeword-block-permission-ack",
        operationId: packet.operationId,
        enabled: packet.enabled === true,
        permissionRevision: packet.permissionRevision,
        bondId: packet.bondId
      }, sender, true);
      lastNotice = {
        title: packet.enabled === true
          ? "Safeword block permission granted"
          : "Safeword block permission revoked",
        message: packet.enabled === true
          ? "Your Puppet allows you to block their Safeword button while a consensual block is active."
          : "Your Puppet revoked permission to block their Safeword button.",
        isError: false,
        at: now()
      };
      notifyChange();
    }

    function handleSafewordBlockPermissionAck(sender, packet) {
      if (!world) return;
      const record = localRecord();
      const parentId = record && record.parent &&
        memberNumber(record.parent.memberNumber);
      if (!parentId || parentId !== sender || !Engine.activeBond(world, sender, ownId)) return;
      if (!pendingSafewordPermission) return;
      if (typeof Engine.validateSafewordBlockPermissionAck !== "function") return;
      const valid = Engine.validateSafewordBlockPermissionAck(world, sender, ownId, packet);
      if (!valid || !valid.ok) return;
      if (String(packet.operationId) !== String(pendingSafewordPermission.operationId) ||
          (packet.enabled === true) !== pendingSafewordPermission.enabled ||
          Number(packet.permissionRevision) !== pendingSafewordPermission.permissionRevision ||
          String(packet.bondId) !== pendingSafewordPermission.bondId) return;
      pendingSafewordPermission = null;
      safewordBlockFailure = null;
      lastNotice = {
        title: packet.enabled === true
          ? "Safeword block permission confirmed"
          : "Safeword block permission revocation confirmed",
        message: packet.enabled === true
          ? "Your Puppeteer confirmed that they can ask to block your Safeword button."
          : "Your Puppeteer confirmed that Safeword block permission is off.",
        isError: false,
        at: now()
      };
      notifyChange();
    }

    function handleSafewordBlockRequest(sender, packet) {
      if (!world || !packet || packet.puppet == null ||
          memberNumber(packet.puppet) !== ownId) return;
      if (typeof Engine.setSafewordBlock !== "function") return;
      const operationValid = typeof packet.operationId === "string" &&
        /^[A-Za-z0-9._:-]{1,128}$/.test(packet.operationId);
      const result = Engine.receive(world, { sender }, {
        version: VERSION,
        kind: "safeword-block",
        puppet: packet.puppet,
        enabled: packet.enabled,
        operationId: packet.operationId,
        permissionRevision: packet.permissionRevision,
        baseRevision: packet.baseRevision,
        bondId: packet.bondId
      }, now());
      if (!result || !result.ok) {
        const active = world && Engine.activeBond(world, sender, ownId);
        if (active && operationValid) {
          sendSafewordBlockAck(sender, packet, false, {
            code: result?.code || "REJECTED",
            message: result?.message || "The Safeword block request was rejected."
          });
          if (["PERMISSION_REQUIRED", "STALE_PERMISSION_REVISION", "STALE_SESSION"].includes(result?.code) &&
              typeof logActivityLocal === "function") {
            logActivityLocal({
              type: "safeword-block-denied",
              puppeteer: sender, puppet: ownId,
              actor: sender, subject: ownId,
              outcome: "denied", detail: String(result.code || "").slice(0, 60),
              id: "safeword-block-denied-" + String(packet.operationId),
              peerId: sender, broadcast: false
            });
          }
          showStatus("Safeword block request rejected",
            result?.message || result?.code || "The Safeword block request was rejected.", true);
          notifyChange();
        }
        return;
      }
      const requested = packet.enabled === true;
      try {
        saveWorld(result.state);
      } catch (error) {
        console.warn("[Puppet Client] Safeword block state could not be saved.", error);
        safewordBlockFailure = "The Safeword block change could not be saved.";
        sendSafewordBlockAck(sender, packet, false, {
          code: "PERSISTENCE_FAILED",
          message: "The Safeword block change could not be saved on the Puppet."
        });
        showStatus("Safeword block not applied",
          "The Safeword block change could not be saved locally.", true);
        notifyChange();
        return;
      }
      const current = localRecord();
      const verifiedState = requested
        ? !!(current && current.safewordBlock &&
            current.safewordBlock.active === true &&
            String(current.safewordBlock.operationId) === String(packet.operationId) &&
            String(current.safewordBlock.by) === String(sender))
        : !(current && current.safewordBlock &&
            current.safewordBlock.active === true);
      if (!verifiedState) {
        try {
          if (requested && typeof Engine.releaseSafewordBlockLocal === "function") {
            const rollback = Engine.releaseSafewordBlockLocal(world, ownId, now());
            if (rollback && rollback.ok) {
              world = rollback.state;
              try { saveWorld(rollback.state); }
              catch (saveError) {
                console.warn("[Puppet Client] Safeword block rollback could not be persisted; keeping local fail-closed state.", saveError);
                notifyChange();
              }
            }
          }
        } catch (error) {
          console.warn("[Puppet Client] Safeword block rollback failed.", error);
        }
        safewordBlockFailure = "The Safeword block could not be applied.";
        sendSafewordBlockAck(sender, packet, false, {
          code: "ENFORCEMENT_FAILED",
          message: "The Safeword block could not be applied on the Puppet."
        });
        showStatus("Safeword block not applied",
          "The Safeword block could not be applied locally.", true);
        notifyChange();
        return;
      }
      if (result.duplicate !== true) {
        logActivityLocal({
          type: requested ? "safeword-block-enabled" : "safeword-block-released",
          puppeteer: sender, puppet: ownId,
          actor: sender, subject: ownId,
          outcome: "ok",
          id: "safeword-block-" + String(packet.operationId),
          peerId: sender, broadcast: true
        });
      }
      safewordBlockFailure = null;
      sendSafewordBlockAck(sender, packet, true);
      showStatus(requested ? "Safeword button blocked" : "Safeword block released",
        requested
          ? "Your Puppeteer blocked your Safeword button. The emergency release mechanism remains intact."
          : "Your Safeword button is available again.", false);
      notifyChange();
    }

    function handleSafewordBlockAck(sender, packet) {
      if (!world || !Engine.activeBond(world, ownId, sender)) return;
      const pending = pendingSafewordBlocks.get(sender);
      if (!pending) return;
      if (String(packet.operationId) !== String(pending.operationId) ||
          (packet.enabled === true) !== pending.enabled ||
          Number(packet.permissionRevision) !== pending.permissionRevision ||
          String(packet.bondId) !== pending.bondId) return;
      if (validAccountRecord(packet.record, sender)) {
        processPeerRecord(sender, packet.record, "safeword-block-ack");
      }
      if (typeof Engine.validateSafewordBlockAck !== "function") return;
      const valid = Engine.validateSafewordBlockAck(world, sender, ownId, packet);
      if (!valid || !valid.ok) return;
      pendingSafewordBlocks.delete(sender);
      if (packet.accepted === true) {
        safewordBlockErrors.delete(sender);
        logActivityLocal({
          type: pending.enabled ? "safeword-block-enabled" : "safeword-block-released",
          puppeteer: ownId, puppet: sender,
          actor: ownId, subject: sender,
          outcome: "ok", id: "safeword-block-" + String(pending.operationId),
          peerId: sender, broadcast: true
        });
        lastNotice = {
          title: pending.enabled ? "Safeword blocked" : "Safeword block released",
          message: pending.enabled
            ? "Your Puppet applied and confirmed the Safeword button block."
            : "Your Puppet applied and confirmed the release of the Safeword block.",
          isError: false,
          at: now()
        };
      } else {
        safewordBlockErrors.set(sender,
          String(packet.message || "The Puppet rejected the Safeword block request.").slice(0, 160));
        lastNotice = {
          title: "Safeword block failed",
          message: safewordBlockErrors.get(sender),
          isError: true,
          at: now()
        };
      }
      notifyChange();
    }

    function handleRelationshipPacket(message) {
      const sender = memberNumber(message.sender);
      const packet = message.packet;
      if (!sender || sender === ownId || !packet ||
          packet.protocol !== "PUPPET/1" || packet.version !== VERSION ||
          !active) return;
      // Recipient validation: a packet addressed to another account is never
      // processed here, even if it reached the listener.
      if (packet.to != null && String(memberNumber(packet.to) || packet.to) !== ownId) return;
      if (!DEDUPE_SKIP_KINDS.has(packet.kind) && duplicateMessageId(sender, packet)) {
        // A duplicate of a journaled relationship event still confirms receipt
        // so the sender can stop retrying even if the first ack was lost.
        if (JOURNALED_EVENT_KINDS.has(packet.kind) &&
            typeof packet.eventId === "string" &&
            /^[A-Za-z0-9._:-]{1,160}$/.test(packet.eventId)) {
          sendToPeer({ kind: "event-ack", eventId: packet.eventId }, sender, true);
        }
        return;
      }

      if (packet.kind === "record-request") {
        // Relationship snapshots contain private block/cooldown state. Only
        // answer accounts already present in this account's peer graph/store.
        if (!reconciliationPeerIds().includes(sender)) return;
        // Compare both persisted account records immediately on reconnect;
        // the requester does not need to wait for the periodic revalidation.
        if (validAccountRecord(packet.record, sender)) {
          processPeerRecord(sender, packet.record, "record-request");
        }
        sendToPeer({ kind: "record-response", record: localRecord() }, sender, true);
        return;
      }
      if (packet.kind === "record-response" && !waitingForRecords.has(sender)) return;
      if (packet.kind === "record-response" || packet.kind === "bond-active" ||
          packet.kind === "bond-sync") {
        if (packet.kind === "bond-active") {
          const tx = world.transactions[String(packet.transactionId || "")];
          if (!tx || tx.phase !== "completed") return;
        }
        processPeerRecord(sender, packet.record, packet.kind);
        return;
      }
      if (packet.kind === "request") {
        handleIncomingRequest(sender, packet, false);
        return;
      }
      if (packet.kind === "swap") {
        handleIncomingRequest(sender, packet, true);
        return;
      }
      if (packet.kind === "request-pending") {
        mergeRequestPending(sender, packet);
        return;
      }
      if (packet.kind === "log-event") {
        if (!ActivityLog) return;
        const entry = ActivityLog.validate(packet.entry);
        if (!entry || !logPairAllowed(sender, entry)) return;
        try {
          const existing = typeof store.getActivityLog === "function" ? store.getActivityLog() : [];
          if (!existing.some(item => item.id === entry.id) &&
              typeof store.appendActivityLog === "function") {
            store.appendActivityLog(entry);
            notifyChange();
          }
        } catch (error) {
          console.warn("[Puppet Client] A shared log entry was rejected.", error);
        }
        return;
      }

      if (packet.kind === "control-permission") {
        handleControlPermissionPacket(sender, packet);
        return;
      }
      if (packet.kind === "control-permission-ack") {
        handleControlPermissionAck(sender, packet);
        return;
      }
      if (packet.kind === "control-restriction") {
        handleControlRestrictionRequest(sender, packet);
        return;
      }
      if (packet.kind === "control-restriction-ack") {
        handleControlRestrictionAck(sender, packet);
        return;
      }
      if (packet.kind === "safeword-block-permission") {
        handleSafewordBlockPermissionPacket(sender, packet);
        return;
      }
      if (packet.kind === "safeword-block-permission-ack") {
        handleSafewordBlockPermissionAck(sender, packet);
        return;
      }
      if (packet.kind === "safeword-block") {
        handleSafewordBlockRequest(sender, packet);
        return;
      }
      if (packet.kind === "safeword-block-ack") {
        handleSafewordBlockAck(sender, packet);
        return;
      }

      if (packet.kind === "request-denied") {
        const txId = String(packet.transactionId || "");
        const current = transactionFor(ownId);
        // The denying account must be the actual target of this exact request.
        if (!current || current.id !== txId || current.requester !== ownId ||
            current.target !== sender) return;
        pendingOutgoing.delete(sender);
        const cancelled = Engine.cancelTransaction(world, sender, txId, now(), "REQUEST_REJECTED");
        if (cancelled.ok) saveWorld(cancelled.state);
        const reasons = {
          TARGET_REQUESTS_DISABLED: "This player is not accepting tether requests.",
          BLOCKED: "This player has blocked tether requests from you.",
          ALREADY_HAS_PUPPETEER: "This player already has a Puppeteer.",
          CYCLE: "This tether would create a circular relationship.",
          COOLDOWN: "A request cooldown is still active.",
          TRANSACTION_BUSY: "This player already has a pending relationship transaction.",
          SEALED: "This player cannot accept a new tether right now.",
          TARGET_SEALED: "This player cannot accept a new tether right now."
        };
        showStatus("Request not accepted", reasons[String(packet.reason || "")] ||
          ("The request was rejected: " + String(packet.reason || "request denied") + "."), true);
        return;
      }

      const tx = transactionFor(ownId);
      const transactionKinds = new Set([
        "accept", "decline", "confirm", "prepare", "finalize", "cancel"
      ]);
      if (transactionKinds.has(packet.kind)) {
        const result = Engine.receive(world, { sender }, {
          version: VERSION,
          kind: packet.kind,
          transactionId: String(packet.transactionId || ""),
          reason: packet.reason
        }, now());
        if (!result.ok) return;
        world = result.state;
        saveWorld();
        const currentTx = result.transaction ||
          (packet.transactionId && world.transactions[packet.transactionId]);
        // The Tethering tab renders the next gate from the persisted pending
        // transaction; saveWorld() above already notifies change subscribers.
        if (packet.kind === "accept" && currentTx && currentTx.phase === "accepted" &&
            currentTx.kind === "bond" && currentTx.requester === ownId) {
          lastNotice = {
            title: "Request accepted",
            message: "The target clicked Yes. They must wait three seconds and click Confirm; the tether is not active until the two-account commit completes.",
            isError: false,
            at: now()
          };
          notifyChange();
        }
        if (packet.kind === "decline" || packet.kind === "cancel" ||
            currentTx?.phase === "cancelled") {
          pendingOutgoing.delete(sender);
          showStatus("Relationship cancelled",
            currentTx?.cancelReason === "EXPIRED"
              ? "No answer arrived before the request expired. No bond was created."
              : "The request or transaction was cancelled. No new bond was created.");
        }
        if (currentTx && (currentTx.phase === "confirmed" || currentTx.phase === "preparing" ||
            currentTx.phase === "prepared" || currentTx.phase === "finalizing")) {
          advanceTransaction(currentTx.id);
        }
        if (currentTx && currentTx.phase === "completed") {
          pendingOutgoing.delete(sender);
          if (currentTx.kind === "swap") {
            pendingPermission = null;
            pendingRestrictions.clear();
            restrictionErrors.clear();
            restrictionFailure = null;
            pendingSafewordPermission = null;
            pendingSafewordBlocks.clear();
            safewordBlockErrors.clear();
            safewordBlockFailure = null;
            syncRestrictionRuntime();
          }
          publishCompleted(currentTx);
        }
        if (currentTx && currentTx.kind === "swap") syncRestrictionRuntime();
        return;
      }

      if (packet.kind === "event-ack") {
        const eventId = typeof packet.eventId === "string" &&
          /^[A-Za-z0-9._:-]{1,160}$/.test(packet.eventId) ? packet.eventId : null;
        if (!eventId || typeof store.ackJournal !== "function") return;
        const journal = typeof store.getJournal === "function" ? store.getJournal() : [];
        const entry = journal.find(item => item && item.id === eventId);
        // Only the peer that the event was addressed to can acknowledge it.
        if (!entry || String(entry.peer) !== sender) return;
        journalRetryAt.delete(eventId);
        if (store.ackJournal(eventId)) notifyChange();
        return;
      }
      if (packet.kind === "release" || packet.kind === "seal" ||
          packet.kind === "safeword" || packet.kind === "dom-block" ||
          packet.kind === "dom-unblock") {
        const result = Engine.receive(world, { sender }, {
          version: VERSION,
          kind: packet.kind,
          puppet: packet.puppet
        }, now());
        if (!result.ok) {
          // The operation is already completed or no longer applicable (for
          // example a duplicated Release after the first acknowledgement was
          // lost). Re-acknowledge so the sender's journal can finish.
          const eventId = typeof packet.eventId === "string" &&
            /^[A-Za-z0-9._:-]{1,160}$/.test(packet.eventId) ? packet.eventId : null;
          if (eventId && ["NOT_BONDED", "ACCOUNT_MISSING"].includes(result.code)) {
            sendToPeer({ kind: "event-ack", eventId }, sender, true);
          }
          return;
        }
        try { saveWorld(result.state); }
        catch (error) {
          world = result.state;
          console.warn("[Puppet Client] Relationship event state could not be persisted; applying it locally.", error);
          notifyChange();
        }
        if (packet.kind === "release" || packet.kind === "safeword" ||
            packet.kind === "dom-block") clearPeerControls(sender);
        if (packet.kind === "release" || packet.kind === "safeword") verifiedPeers.delete(sender);
        else if (packet.kind === "seal") verifiedPeers.add(sender);
        const eventId = typeof packet.eventId === "string" &&
          /^[A-Za-z0-9._:-]{1,160}$/.test(packet.eventId) ? packet.eventId : undefined;
        if (packet.kind === "release") {
          logActivityLocal({
            type: "tether-released",
            puppeteer: sender, puppet: ownId,
            actor: sender, subject: ownId,
            outcome: "ok", id: eventId, peerId: sender, broadcast: false
          });
        } else if (packet.kind === "safeword") {
          logActivityLocal({
            type: "safeword-used",
            puppeteer: ownId, puppet: sender,
            actor: sender, subject: ownId,
            outcome: "ok", id: eventId, peerId: sender, broadcast: false
          });
        } else if (packet.kind === "dom-block" || packet.kind === "dom-unblock") {
          logActivityLocal({
            type: packet.kind === "dom-block" ? "dom-client-blocked" : "dom-client-unblocked",
            puppeteer: sender, puppet: ownId,
            actor: sender, subject: ownId,
            outcome: "ok", id: eventId, peerId: sender, broadcast: false
          });
        } else if (packet.kind === "seal") {
          logActivityLocal({
            type: "tether-restricted",
            puppeteer: sender, puppet: ownId,
            actor: sender, subject: ownId,
            outcome: "ok", id: eventId, peerId: sender, broadcast: false
          });
        }
        notifyChange();
        if (packet.eventId) sendToPeer({ kind: "event-ack", eventId: packet.eventId }, sender, true);
        sendToPeer({ kind: "bond-sync", record: localRecord() }, sender, true);
        return;
      }
    }

    function processPeerRecord(sender, record, packetKind) {
      if (!validAccountRecord(record, sender)) return false;
      const localPair = relationPairFor(sender);
      const pair = relationPairFromSnapshot(sender, record);
      if (!pair) {
        const changed = verifiedPeers.delete(sender);
        waitingForRecords.delete(sender);
        lastPeerSyncAt.set(sender, now());
        peerRetryAt.delete(sender);
        setPeerConnection(sender, "connected");
        clearPeerControls(sender);
        if (changed) notifyChange();
        return true;
      }

      // A stale record can only be used as a corrective input when this
      // account no longer claims the edge. Reconciliation can then clear the
      // remote one-sided claim, but can never recreate a verified bond.
      const allowOneSidedCorrection = !localPair && !!pair;
      const applied = applySnapshot(sender, record, allowOneSidedCorrection);
      if (!applied.ok) {
        if (applied.code === "STALE_OR_CONFLICTING_PEER_RECORD") {
          // The peer is reachable but holds an older/conflicting snapshot.
          // Send our authoritative snapshot back so it can converge, and do
          // not mark the peer unreachable.
          waitingForRecords.delete(sender);
          lastPeerSyncAt.set(sender, now());
          peerRetryAt.delete(sender);
          setPeerConnection(sender, "connected");
          sendToPeer({ kind: "bond-sync", record: localRecord() }, sender, true);
          notifyChange();
        }
        return false;
      }
      const reconciled = Engine.reconcilePair(world, pair[0], pair[1]);
      if (!reconciled.ok) return false;
      world = reconciled.state;
      const wasVerified = verifiedPeers.has(sender);
      const verifiedNow = reconciled.status === "matched" &&
        Engine.activeBond(world, pair[0], pair[1]);
      if (verifiedNow) verifiedPeers.add(sender);
      else verifiedPeers.delete(sender);
      setPeerConnection(sender, "connected");
      peerRetryAt.delete(sender);
      saveWorld();
      if (!Engine.activeBond(world, pair[0], pair[1])) clearPeerControls(sender);
      else syncRestrictionRuntime();
      if (verifiedNow && !wasVerified) {
        const kind = seenVerifiedPeers.has(sender)
          ? "participant-reconnected" : "participant-connected";
        seenVerifiedPeers.add(sender);
        logConnectionChange(sender, kind);
      } else if (!verifiedNow && wasVerified) {
        logConnectionChange(sender, "participant-disconnected");
      }
      waitingForRecords.delete(sender);
      lastPeerSyncAt.set(sender, now());
      if (reconciled.status === "one_sided_bond_cleared" ||
          reconciled.status === "seal_mismatch_cleared" ||
          reconciled.status === "dom_block_cleared" ||
          reconciled.status === "restriction_cleared" ||
          reconciled.status === "safeword_block_cleared") {
        sendToPeer({ kind: "bond-sync", record: localRecord() }, sender, true);
      }
      if (packetKind === "bond-active") {
        sendToPeer({ kind: "record-response", record: localRecord() }, sender, true);
      }
      return true;
    }

    function refreshRoomNames(characters) {
      const ids = new Set();
      const names = new Map();
      let namesChanged = false;
      for (const character of characters) {
        const id = memberNumber(character && character.MemberNumber);
        if (!id) continue;
        ids.add(id);
        const name = String(character.Nickname || character.Name || "").trim().slice(0, 80);
        if (name) {
          names.set(id, name);
          if (peerNames.get(id) !== name) {
            peerNames.set(id, name);
            namesChanged = true;
          }
        }
      }
      lastRoomSnapshot = ids;
      lastRoomNames = names;
      return namesChanged;
    }

    function getLocalRecord() {
      const source = localRecord();
      if (!source) return null;
      const record = clone(source);
      if (record.parent) {
        record.parent.name = nameFor(record.parent.memberNumber);
      }
      record.children = (record.children || []).map(child => ({
        ...child,
        name: nameFor(child.memberNumber)
      }));
      return record;
    }

    function isVerifiedPuppeteer(id) {
      const peer = memberNumber(id);
      const record = localRecord();
      return !!(peer && verifiedPeers.has(peer) &&
        record?.parent && String(record.parent.memberNumber) === peer &&
        Engine.activeBond(world, peer, ownId) &&
        !record.seal && !record.domBlocked);
    }

    function isVerifiedPuppet(id) {
      const peer = memberNumber(id);
      const record = localRecord();
      return !!(peer && !record?.domBlocked && verifiedPeers.has(peer) &&
        (record?.children || []).some(child => String(child.memberNumber) === peer) &&
        Engine.activeBond(world, ownId, peer));
    }

    // Only show relationships independently reconciled against the other
    // account during this login. The persisted local record alone is not proof.
    function getVerifiedRecord() {
      const record = getLocalRecord();
      if (!record) return null;
      record.parent = record.parent && isVerifiedPuppeteer(record.parent.memberNumber)
        ? record.parent
        : null;
      record.children = (record.children || []).filter(child =>
        isVerifiedPuppet(child.memberNumber)
      );
      return record;
    }

    function reconciliationPeerIds() {
      const direct = new Set(directPeerIds());
      const ids = new Set(direct);
      for (const record of baseRecords()) {
        const peer = memberNumber(record.memberNumber);
        if (peer && peer !== ownId) ids.add(peer);
      }
      const room = lastRoomSnapshot;
      // The most recently controlled peer, then other direct tether peers and
      // players present in the room, are reconciled first; all other saved
      // peers follow without any truncation.
      let remembered = null;
      try {
        const stored = typeof store.getLastControlledPeer === "function"
          ? store.getLastControlledPeer() : null;
        remembered = stored ? memberNumber(stored) : null;
      } catch (error) {
        console.warn("[Puppet Client] Could not read the last controlled participant.", error);
      }
      return [...ids].sort((a, b) => {
        const score = id =>
          (id === remembered ? 0 : direct.has(id) ? 2 : 4) +
          (room.has(id) ? 0 : 1);
        return score(a) - score(b) || Number(a) - Number(b);
      });
    }

    function requestPeerRecord(peerId, current = now()) {
      const peer = memberNumber(peerId);
      if (!peer || waitingForRecords.has(peer)) return false;
      const retry = peerRetryAt.get(peer);
      if (retry && current < retry.nextAt) return false;
      if (current - (lastRequestAt.get(peer) || 0) < PEER_REQUEST_COOLDOWN_MS) return false;
      // Register before sending: transports/tests may deliver a response
      // synchronously from inside send(), and it must not look unsolicited.
      waitingForRecords.set(peer, current + RECORD_RESPONSE_TIMEOUT_MS);
      lastRequestAt.set(peer, current);
      const sent = sendToPeer({ kind: "record-request", record: localRecord() }, peer, true);
      if (!sent) {
        waitingForRecords.delete(peer);
        lastRequestAt.delete(peer);
        const previous = peerRetryAt.get(peer) || { attempts: 0, nextAt: 0 };
        const attempts = previous.attempts + 1;
        peerRetryAt.set(peer, {
          attempts,
          nextAt: current + peerRetryDelay(attempts)
        });
        if (!peerConnections.has(peer)) setPeerConnection(peer, "unknown", current);
        return false;
      }
      const previousState = peerConnections.get(peer)?.state;
      if (previousState !== "connected") {
        setPeerConnection(peer, "reconnecting", current);
        notifyChange();
      }
      return true;
    }

    function reconcileKnownPeers() {
      if (!active) return;
      const current = now();
      const candidates = reconciliationPeerIds();
      if (!candidates.length) return;
      let sent = 0;
      let scanned = 0;
      let index = reconcileCursor % candidates.length;
      while (scanned < candidates.length && sent < RECONCILE_BATCH_SIZE) {
        const peer = candidates[index];
        index = (index + 1) % candidates.length;
        scanned += 1;
        if (waitingForRecords.has(peer)) continue;
        const lastSync = lastPeerSyncAt.get(peer) || 0;
        const needsSync = !verifiedPeers.has(peer) ||
          current - lastSync >= RECORD_REVALIDATE_MS;
        if (!needsSync) continue;
        if (requestPeerRecord(peer, current)) sent += 1;
      }
      reconcileCursor = index;
    }

    function scanRoomPresence() {
      if (!active || !world) return;
      // Read the game room array once per scan; all naming and priority work
      // below uses this snapshot instead of repeatedly touching the game API.
      const characters = roomCharacters();
      const namesChanged = refreshRoomNames(characters);
      const currentIds = lastRoomSnapshot;
      const previous = previousRoomIds;
      let roomChanged = currentIds.size !== previous.size;
      if (!roomChanged) {
        for (const id of currentIds) {
          if (!previous.has(id)) { roomChanged = true; break; }
        }
      }
      if (roomChanged) {
        // A participant who just appeared can be reconciled immediately even
        // if an earlier beep attempt was backed off or unanswered.
        for (const id of currentIds) {
          if (previous.has(id)) continue;
          peerRetryAt.delete(id);
          lastRequestAt.delete(id);
          waitingForRecords.delete(id);
        }
        previousRoomIds = currentIds;
        reconcileKnownPeers();
        notifyChange();
        return;
      }
      if (namesChanged) notifyChange();
      // Unchanged room: only peers whose backoff or revalidation is due are
      // retried; this never sends duplicate handshakes to pending peers.
      reconcileKnownPeers();
    }

    function currentRoomScanDelay() {
      if (ROOT.document && ROOT.document.hidden === true) return HIDDEN_ROOM_SCAN_MS;
      const hookWorking = roomHookInstalled && ROOT.ChatRoomCharacterUpdate === roomHookWrapper;
      return hookWorking ? ROOM_SCAN_HOOK_MS : ROOM_SCAN_MS;
    }

    function scheduleRoomScan(delay, force = false) {
      if (!active || !world) return;
      const current = now();
      const wait = delay === undefined ? currentRoomScanDelay() : Math.max(0, Number(delay) || 0);
      const target = current + wait;
      // Keep the earliest pending timer: bursts of duplicate game events cannot
      // postpone a scan, and an event can pull a polling scan forward.
      if (roomTimer !== null && !force && roomTimerAt !== null && roomTimerAt <= target) return;
      if (roomTimer !== null) clearTimeoutFn(roomTimer);
      roomTimerAt = target;
      roomTimer = setTimeoutFn(() => {
        roomTimer = null;
        roomTimerAt = null;
        if (!active || !world) return;
        try { scanRoomPresence(); }
        catch (error) { console.error("[Puppet Client] Room reconciliation scan failed.", error); }
        scheduleRoomScan();
      }, Math.max(0, target - current));
    }

    function installRoomHook() {
      if (roomHookInstalled) return;
      const original = ROOT.ChatRoomCharacterUpdate;
      if (typeof original !== "function") return;
      const wrapper = function(...args) {
        let result;
        try {
          result = original.apply(this, args);
        } finally {
          if (roomHookActive && active && world) {
            try { scheduleRoomScan(ROOM_EVENT_DEBOUNCE_MS); } catch {}
          }
        }
        return result;
      };
      try {
        ROOT.ChatRoomCharacterUpdate = wrapper;
        if (ROOT.ChatRoomCharacterUpdate !== wrapper) return;
      } catch { return; }
      roomHookInstalled = true;
      roomHookActive = true;
      roomHookOriginal = original;
      roomHookWrapper = wrapper;
    }

    function removeRoomHook() {
      roomHookActive = false;
      if (!roomHookInstalled) return;
      try {
        if (ROOT.ChatRoomCharacterUpdate === roomHookWrapper) {
          ROOT.ChatRoomCharacterUpdate = roomHookOriginal;
        }
      } catch {}
      roomHookInstalled = false;
      roomHookOriginal = null;
      roomHookWrapper = null;
    }

    function expireAndRetry() {
      if (!active || !world) return;
      const current = now();
      const expiredResult = Engine.expireTransactions(world, current);
      if (expiredResult.ok && expiredResult.expired.length) {
        world = expiredResult.state;
        for (const txId of expiredResult.expired) {
          const tx = world.transactions[txId];
          const peer = tx && (tx.requester === ownId ? tx.target : tx.requester);
          if (peer) sendToPeer({ kind: "cancel", transactionId: txId, reason: "EXPIRED" }, peer);
          showStatus("Request expired", "No answer arrived before the 60-second request window ended. No bond was created.");
        }
        saveWorld();
      }
      let verificationChanged = false;
      for (const [peer, expiry] of waitingForRecords) {
        if (current >= expiry) {
          waitingForRecords.delete(peer);
          lastPeerSyncAt.delete(peer);
          // A missing response only degrades transport. The established
          // relationship and its verification stay intact until an explicit
          // release, Safeword, or an authoritative reconciliation removes it.
          const previousState = peerConnections.get(peer)?.state;
          if (previousState !== "unavailable") {
            setPeerConnection(peer, "unavailable", current);
            verificationChanged = true;
            if (verifiedPeers.has(peer)) logConnectionChange(peer, "participant-disconnected");
          }
          // Release restrictions tied to an unreachable parent and fail
          // pending restriction operations for unreachable peers.
          const ownRecord = localRecord();
          const parentId = ownRecord?.parent && memberNumber(ownRecord.parent.memberNumber);
          if (parentId === peer) {
            releaseLocalControlRestriction();
            if (pendingPermission) pendingPermission = null;
            restrictionFailure = null;
            releaseLocalSafewordBlock();
            if (pendingSafewordPermission) pendingSafewordPermission = null;
            safewordBlockFailure = null;
            syncRestrictionRuntime();
            verificationChanged = true;
          }
          if (pendingRestrictions.delete(peer)) {
            restrictionErrors.set(peer,
              "The Puppet is unreachable; the restriction was not confirmed.");
            verificationChanged = true;
          }
          if (pendingSafewordBlocks.delete(peer)) {
            safewordBlockErrors.set(peer,
              "The Puppet is unreachable; the Safeword block was not confirmed.");
            verificationChanged = true;
          }
          const previousRetry = peerRetryAt.get(peer) || { attempts: 0, nextAt: 0 };
          const attempts = previousRetry.attempts + 1;
          peerRetryAt.set(peer, {
            attempts,
            nextAt: current + peerRetryDelay(attempts)
          });
        }
      }
      if (verificationChanged) notifyChange();
      for (const [peer, pending] of pendingOutgoing) {
        if (current >= pending.expiresAt) {
          pendingOutgoing.delete(peer);
          showStatus("Request expired", "No answer arrived within 60 seconds. No bond was created.");
        }
      }
      if (pendingPermission && current >= pendingPermission.expiresAt) {
        pendingPermission = null;
        notifyChange();
      }
      for (const [peer, pending] of [...pendingRestrictions]) {
        if (current >= pending.expiresAt) {
          pendingRestrictions.delete(peer);
          restrictionErrors.set(peer,
            "The Puppet did not confirm the restriction request.");
          notifyChange();
        }
      }
      if (pendingSafewordPermission && current >= pendingSafewordPermission.expiresAt) {
        pendingSafewordPermission = null;
        notifyChange();
      }
      for (const [peer, pending] of [...pendingSafewordBlocks]) {
        if (current >= pending.expiresAt) {
          pendingSafewordBlocks.delete(peer);
          safewordBlockErrors.set(peer,
            "The Puppet did not confirm the Safeword block request.");
          notifyChange();
        }
      }
      reconcileKnownPeers();
      retryJournal();
    }

    function scheduleMaintenance() {
      if (!active || !world) return;
      if (timer !== null) clearTimeoutFn(timer);

      const current = now();
      let nextAt = current + IDLE_MAINTENANCE_MS;
      for (const tx of Object.values(world.transactions || {})) {
        if (tx && tx.phase !== "completed" && tx.phase !== "cancelled" &&
            Number.isFinite(tx.expiresAt)) {
          nextAt = Math.min(nextAt, tx.expiresAt);
        }
      }
      for (const expiry of waitingForRecords.values()) {
        if (Number.isFinite(expiry)) nextAt = Math.min(nextAt, expiry);
      }
      for (const pending of pendingOutgoing.values()) {
        if (Number.isFinite(pending?.expiresAt)) nextAt = Math.min(nextAt, pending.expiresAt);
      }
      if (pendingPermission && Number.isFinite(pendingPermission.expiresAt)) {
        nextAt = Math.min(nextAt, pendingPermission.expiresAt);
      }
      for (const pending of pendingRestrictions.values()) {
        if (Number.isFinite(pending?.expiresAt)) nextAt = Math.min(nextAt, pending.expiresAt);
      }
      if (pendingSafewordPermission && Number.isFinite(pendingSafewordPermission.expiresAt)) {
        nextAt = Math.min(nextAt, pendingSafewordPermission.expiresAt);
      }
      for (const pending of pendingSafewordBlocks.values()) {
        if (Number.isFinite(pending?.expiresAt)) nextAt = Math.min(nextAt, pending.expiresAt);
      }
      for (const peer of reconciliationPeerIds()) {
        if (waitingForRecords.has(peer)) continue;
        if (verifiedPeers.has(peer)) {
          const lastSync = lastPeerSyncAt.get(peer) || current;
          nextAt = Math.min(nextAt, lastSync + RECORD_REVALIDATE_MS);
        }
        const retry = peerRetryAt.get(peer);
        if (retry && Number.isFinite(retry.nextAt)) {
          nextAt = Math.min(nextAt, retry.nextAt);
        } else if (!verifiedPeers.has(peer)) {
          nextAt = Math.min(nextAt, current + IDLE_MAINTENANCE_MS);
        }
      }
      const journalPending = typeof store.getJournal === "function" ? store.getJournal() : [];
      for (const entry of journalPending) {
        if (!entry || !entry.peer) continue;
        const schedule = entry.id ? journalRetryAt.get(entry.id) : null;
        if (schedule) nextAt = Math.min(nextAt, schedule.nextAt);
        else nextAt = Math.min(nextAt, current + JOURNAL_RETRY_MS);
      }

      const delay = Math.max(
        MIN_MAINTENANCE_DELAY_MS,
        Math.min(IDLE_MAINTENANCE_MS, nextAt - current)
      );
      timer = setTimeoutFn(() => {
        timer = null;
        try {
          expireAndRetry();
        } catch (error) {
          console.error("[Puppet Client] Relationship maintenance failed.", error);
        }
        scheduleMaintenance();
      }, delay);
    }

    function markTransportDegraded() {
      if (!active) return;
      let changed = false;
      for (const peer of verifiedPeers) {
        if (peerConnections.get(peer)?.state !== "unavailable") {
          setPeerConnection(peer, "unavailable");
          changed = true;
        }
      }
      if (world) {
        const ownRecord = localRecord();
        if (ownRecord && ownRecord.controlRestriction &&
            ownRecord.controlRestriction.active === true) {
          releaseLocalControlRestriction();
          changed = true;
        }
        if (ownRecord && ownRecord.safewordBlock &&
            ownRecord.safewordBlock.active === true) {
          releaseLocalSafewordBlock();
          changed = true;
        }
      }
      if (pendingPermission) { pendingPermission = null; changed = true; }
      for (const peer of [...pendingRestrictions.keys()]) {
        pendingRestrictions.delete(peer);
        restrictionErrors.set(peer, "Connection was lost before confirmation.");
        changed = true;
      }
      if (pendingSafewordPermission) { pendingSafewordPermission = null; changed = true; }
      for (const peer of [...pendingSafewordBlocks.keys()]) {
        pendingSafewordBlocks.delete(peer);
        safewordBlockErrors.set(peer, "Connection was lost before confirmation.");
        changed = true;
      }
      restrictionFailure = null;
      safewordBlockFailure = null;
      syncRestrictionRuntime();
      if (changed) notifyChange();
    }

    function resumeRecovery(reason) {
      if (!active || !world) return;
      // Reset backoff so recovery begins immediately after reconnect or when
      // the tab becomes visible again. Relationships are never deleted here.
      for (const peer of [...peerRetryAt.keys()]) peerRetryAt.delete(peer);
      if (reason === "online") {
        for (const peer of [...waitingForRecords.keys()]) waitingForRecords.delete(peer);
        for (const peer of verifiedPeers) setPeerConnection(peer, "reconnecting");
        journalRetryAt.clear();
        // Reconnect state is authoritative from the other client. Pending
        // handshakes from before the disconnect are obsolete and restrictions
        // are never silently restored; the Puppeteer must request again.
        if (pendingPermission) pendingPermission = null;
        for (const peer of [...pendingRestrictions.keys()]) {
          pendingRestrictions.delete(peer);
          restrictionErrors.set(peer,
            "Reconnected before the restriction was confirmed.");
        }
        if (pendingSafewordPermission) pendingSafewordPermission = null;
        for (const peer of [...pendingSafewordBlocks.keys()]) {
          pendingSafewordBlocks.delete(peer);
          safewordBlockErrors.set(peer,
            "Reconnected before the Safeword block was confirmed.");
        }
        const ownRecord = localRecord();
        if (ownRecord && ownRecord.controlRestriction &&
            ownRecord.controlRestriction.active === true) {
          releaseLocalControlRestriction();
        }
        if (ownRecord && ownRecord.safewordBlock &&
            ownRecord.safewordBlock.active === true) {
          releaseLocalSafewordBlock();
        }
        restrictionFailure = null;
        safewordBlockFailure = null;
        syncRestrictionRuntime();
      }
      scanRoomPresence();
      retryJournal(reason === "online");
      notifyChange();
      scheduleMaintenance();
      scheduleRoomScan(currentRoomScanDelay(), true);
    }

    function installRecoveryListeners() {
      if (typeof ROOT.addEventListener !== "function") return;
      const onOnline = () => {
        transportOnline = true;
        resumeRecovery("online");
      };
      const onOffline = () => {
        transportOnline = false;
        markTransportDegraded();
        notifyChange();
      };
      const onVisibility = () => {
        if (!ROOT.document) return;
        if (ROOT.document.hidden === true) {
          scheduleRoomScan(currentRoomScanDelay(), true);
        } else {
          resumeRecovery("visible");
        }
      };
      ROOT.addEventListener("online", onOnline);
      ROOT.addEventListener("offline", onOffline);
      if (ROOT.document && typeof ROOT.document.addEventListener === "function") {
        ROOT.document.addEventListener("visibilitychange", onVisibility);
        eventRemovers.push(() => ROOT.document.removeEventListener("visibilitychange", onVisibility));
      }
      eventRemovers.push(() => ROOT.removeEventListener("online", onOnline));
      eventRemovers.push(() => ROOT.removeEventListener("offline", onOffline));
    }

    function startup() {
      transportOnline = typeof ROOT.navigator === "undefined" || ROOT.navigator.onLine !== false;
      world = hydrate();
      const reconciled = Engine.reconcileAll(world, now());
      if (!reconciled.ok) throw new Error(reconciled.message || reconciled.code);
      world = reconciled.state;
      const staleRecord = world.accounts[ownId];
      if (staleRecord && staleRecord.controlRestriction &&
          staleRecord.controlRestriction.active === true &&
          typeof Engine.releaseControlRestrictionLocal === "function") {
        const cleared = Engine.releaseControlRestrictionLocal(world, ownId, now());
        if (cleared && cleared.ok) world = cleared.state;
      }
      const staleSafewordRecord = world.accounts[ownId];
      if (staleSafewordRecord && staleSafewordRecord.safewordBlock &&
          staleSafewordRecord.safewordBlock.active === true &&
          typeof Engine.releaseSafewordBlockLocal === "function") {
        const clearedSafe = Engine.releaseSafewordBlockLocal(world, ownId, now());
        if (clearedSafe && clearedSafe.ok) world = clearedSafe.state;
      }
      pendingPermission = null;
      pendingRestrictions.clear();
      restrictionErrors.clear();
      restrictionFailure = null;
      pendingSafewordPermission = null;
      pendingSafewordBlocks.clear();
      safewordBlockErrors.clear();
      safewordBlockFailure = null;
      saveWorld();
      syncRestrictionRuntime();
      verifiedPeers.clear();
      installRecoveryListeners();
      installRoomHook();
      eventRemovers.push(removeRoomHook);
      notifyChange();
      scanRoomPresence();
      retryJournal(true);
      scheduleMaintenance();
      scheduleRoomScan();
    }

    function stop() {
      if (!active) return;
      active = false;
      if (timer !== null) clearTimeoutFn(timer);
      timer = null;
      if (roomTimer !== null) clearTimeoutFn(roomTimer);
      roomTimer = null;
      roomTimerAt = null;
      if (unsubscribe) {
        try { unsubscribe(); } catch {}
        unsubscribe = null;
      }
      for (const remove of eventRemovers.splice(0)) {
        try { remove(); } catch {}
      }
      try { transport.close?.(); } catch {}
      verifiedPeers.clear();
      seenVerifiedPeers.clear();
      changeListeners.clear();
      pendingOutgoing.clear();
      waitingForRecords.clear();
      lastPeerSyncAt.clear();
      lastRequestAt.clear();
      peerConnections.clear();
      peerRetryAt.clear();
      seenMessages.clear();
      journalRetryAt.clear();
      pendingRestrictions.clear();
      restrictionErrors.clear();
      knownRestrictionPeers.clear();
      pendingPermission = null;
      restrictionFailure = null;
      pendingSafewordBlocks.clear();
      safewordBlockErrors.clear();
      knownSafewordBlockPeers.clear();
      pendingSafewordPermission = null;
      safewordBlockFailure = null;
      try { ROOT.PuppetClientPuppeteer?.setControlsRestricted?.(false); } catch {}
      previousRoomIds = new Set();
      lastRoomSnapshot = new Set();
      lastRoomNames = new Map();
      roomHookInstalled = false;
      roomHookActive = false;
      roomHookOriginal = null;
      roomHookWrapper = null;
      if (ROOT[KEY] === api) delete ROOT[KEY];
      if (ROOT.PuppetBondSession === api) delete ROOT.PuppetBondSession;
    }

    const api = Object.freeze({
      memberNumber: ownId,
      start: startup,
      stop,
      handleMessage: handleRelationshipPacket,
      handleAction(action) {
        try { return localAction(action); }
        finally { scheduleMaintenance(); }
      },
      getLocalRecord,
      getVerifiedRecord,
      getUiSnapshot: changeSnapshot,
      getWorld: () => clone(world),
      isVerifiedPuppeteer,
      isVerifiedPuppet,
      isSealed: () => !!(localRecord() && localRecord().seal),
      isLocallyBlocked: () => !!(localRecord() && localRecord().blocked),
      isDomBlocked: () => !!(localRecord() && localRecord().domBlocked),
      canBlockDom: puppetId => {
        if (!world) return { ok: false, code: "UNAVAILABLE", message: "The relationship state is not ready." };
        return Engine.canBlockDom(world, ownId, puppetId);
      },
      getJournal: () => (typeof store.getJournal === "function" ? store.getJournal() : []),
      getActivityLog: () => (typeof store.getActivityLog === "function" ? store.getActivityLog() : []),
      recordControlActivity,
      queueControlCommand,
      acknowledgeControlCommand,
      cancelControlCommand,
      clearPeerControls,
      isRequestsAllowed: () => !(localRecord() && localRecord().allowRequests === false),
      getVerifiedPeers: () => [...verifiedPeers],
      getPeerConnections: () => Object.fromEntries(
        [...peerConnections].map(([id, value]) => [id, { ...value }])
      ),
      getTransportStatus: () => ({ online: transportOnline }),
      reconcile() {
        try { return reconcileKnownPeers(); }
        finally { scheduleMaintenance(); }
      },
      subscribeChanges,
      setName
    });

    ROOT[KEY] = api;
    ROOT.PuppetBondSession = api;
    unsubscribe = transport.subscribe(message => {
      try { handleRelationshipPacket(message); }
      finally { scheduleMaintenance(); }
    });
    startup();
    return api;
  }

  ROOT.PuppetClientSession = Object.freeze({ create });
  console.info("[Puppet Client] Relationship session module ready.");
})();

/* ===== Puppet Client source: UI/Tethering-Panel.js ===== */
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
    root.setAttribute("aria-labelledby", "pc-tether-popup-title");
    root.setAttribute("aria-describedby", "pc-tether-popup-desc");
    root.tabIndex = -1;
    root.hidden = true;
    let popupOpen = false;
    let previousFocus = null;
    let pageInert = false;

    function getDialogById(id) {
      try { return typeof document.getElementById === "function" ? document.getElementById(id) : null; } catch { return null; }
    }
    function isDialogOpen(el) { return !!(el && el.hidden !== true && el.isConnected !== false); }
    function otherOpenDialog() {
      const other = getDialogById("pc-orgasm-popup");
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
    function restoreFocusAfterClose(target) {
      const other = otherOpenDialog();
      if (other && typeof other.focus === "function") {
        try { other.focus({ preventScroll: true }); return; } catch {}
      }
      if (target && target.isConnected !== false && typeof target.focus === "function") {
        try { target.focus({ preventScroll: true }); } catch {}
      }
    }
    root.addEventListener("keydown", onDialogKeydown);

    function ensureStyleAndDom() {
      if (!styleNode) {
        styleNode = make("style");
        styleNode.id = POPUP_STYLE_ID;
        styleNode.textContent = `
          .pc-tether-popup{position:fixed;z-index:${POPUP_Z};left:50%;top:50%;transform:translate(-50%,-50%);width:min(372px,calc(100vw - 32px));max-height:88vh;overflow:auto;box-sizing:border-box;background:radial-gradient(115% 120% at 0% 0%,rgba(var(--pc-accent-rgb),.13),transparent 56%),linear-gradient(180deg,var(--pc-surface-elevated),var(--pc-surface-1) 78%);color:var(--pc-text);border:1px solid var(--pc-border-accent);border-radius:var(--pc-radius-lg);padding:22px;box-shadow:0 0 0 100vmax var(--pc-scrim),var(--pc-shadow-dialog),0 0 0 1px rgba(var(--pc-soft-rgb),.05),inset 0 1px 0 var(--pc-highlight-strong);font:13px/1.5 var(--pc-font);animation:pc-pop-in 160ms cubic-bezier(.2,.6,.2,1)}
          .pc-tether-popup:focus{outline:none}
          .pc-tether-popup[hidden]{display:none}
          .pc-tether-popup *{box-sizing:border-box}
          .pc-tether-popup .pc-kicker{margin-bottom:7px;color:var(--pc-accent-muted);letter-spacing:.095em}
          .pc-tether-popup h2{font-size:18px;font-weight:700;letter-spacing:-.018em;color:var(--pc-text);margin:0 0 8px;line-height:1.28}
          .pc-tether-popup p{font-size:12.5px;color:var(--pc-text-2);margin:8px 0 0;line-height:1.55}
          .pc-tether-popup .pc-tether-name{display:block;font-size:15px;font-weight:700;letter-spacing:-.008em;color:var(--pc-accent-soft);overflow-wrap:anywhere;margin:2px 0;line-height:1.35}
          .pc-tether-popup .pc-tether-countdown{font-size:12px;font-weight:600;color:var(--pc-warning);background:linear-gradient(180deg,rgba(var(--pc-warning-rgb),.10),var(--pc-warning-bg));border:1px solid var(--pc-warning-border);border-left:3px solid var(--pc-warning);border-radius:var(--pc-radius-sm);padding:9px 11px;margin:14px 0 0;line-height:1.45;font-variant-numeric:tabular-nums;box-shadow:inset 0 1px 0 var(--pc-highlight)}
          .pc-tether-popup .pc-tether-countdown--info{color:var(--pc-info);background:linear-gradient(180deg,rgba(var(--pc-info-rgb),.10),var(--pc-info-bg));border-color:var(--pc-info-border);border-left-color:var(--pc-info)}
          .pc-tether-popup .pc-tether-actions{display:flex;flex-wrap:wrap;gap:9px;margin:18px 0 0}
          #pc-tether-popup .pc-tether-actions .pc-button{flex:1 1 120px;min-height:38px;font-size:12.5px;letter-spacing:.005em}
          #pc-tether-popup .pc-tether-actions .pc-button--primary{font-weight:700}
          .pc-tether-popup .pc-tether-error{color:var(--pc-danger-soft);font-size:12px;line-height:1.5;margin:12px 0 0;padding-left:10px;border-left:2px solid var(--pc-danger-border)}
          .pc-tether-popup .pc-tether-error[hidden]{display:none}
          @keyframes pc-pop-in{from{opacity:0;transform:translate(-50%,-48%) scale(.98)}to{opacity:1;transform:translate(-50%,-50%) scale(1)}}
          @media (max-width:420px){.pc-tether-popup{padding:17px}}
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
      root.setAttribute("aria-label",
        view.type === "request"
          ? (tx.kind === "swap" ? "Incoming Transfer Control request" : "Incoming tether request")
          : "Confirm tether");
      if (view.type === "request") {
        root.appendChild(make("div", "pc-kicker", "Incoming request"));
        const requestHeading = make("h2", "", tx.kind === "swap" ? "Incoming Transfer Control Request" : "Incoming Tether Request");
        requestHeading.id = "pc-tether-popup-title";
        root.appendChild(requestHeading);
        root.appendChild(make("div", "pc-tether-name", playerLabel(requesterName, requesterId)));
        const requestCopy = make("p", "",
          tx.kind === "swap"
            ? requesterName + " (" + requesterId + ") controls you and requests Transfer Control. Accepting makes you the controller; declining keeps the current tether."
            : requesterName + " (" + requesterId + ") wants to become your sole Puppeteer.");
        requestCopy.id = "pc-tether-popup-desc";
        root.appendChild(requestCopy);
        const countdown = make("div", "pc-tether-countdown pc-tether-countdown--info", "");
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
        refs.error.hidden = true;
      } else {
        root.appendChild(make("div", "pc-kicker", "Confirmation"));
        const confirmHeading = make("h2", "", "Confirm Tether");
        confirmHeading.id = "pc-tether-popup-title";
        root.appendChild(confirmHeading);
        const confirmCopy = make("p", "",
          requesterName + " (" + requesterId + ") will become your sole Puppeteer.");
        confirmCopy.id = "pc-tether-popup-desc";
        root.appendChild(confirmCopy);
        root.appendChild(make("p", "",
          "Confirm unlocks after 3 seconds. Nothing changes until you click Confirm."));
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
        actions.append(cancel, confirm);
        root.appendChild(actions);
        refs.confirm = confirm;
        refs.cancel = cancel;
        refs.countdown = countdown;
        root.appendChild(make("div", "pc-tether-error", ""));
        refs.error = root.children[root.children.length - 1];
        refs.error.hidden = true;
      }
    }

    function render() {
      if (stopped) return;
      bindSession();
      const snapshot = readSnapshot();
      const own = ownIdNow();
      const view = computePopupView(snapshot, own);
      if (!view) {
        const wasOpen = popupOpen;
        popupOpen = false;
        root.hidden = true;
        lastKey = "";
        refs = null;
        lastError = "";
        if (root.children.length) root.replaceChildren();
        syncPageInert();
        if (wasOpen) { restoreFocusAfterClose(previousFocus); previousFocus = null; }
        return;
      }
      ensureStyleAndDom();
      if (!popupOpen) {
        popupOpen = true;
        previousFocus = activeElementNow();
      }
      const tx = view.tx;
      const key = [view.type, tx.id, tx.phase, tx.kind, own].join("|");
      let rebuilt = false;
      if (lastKey !== key || !refs) {
        lastKey = key;
        rebuilt = true;
        rebuild(view, own, snapshot);
      }
      root.hidden = false;
      syncPageInert();
      if (rebuilt && typeof root.focus === "function") {
        try { root.focus({ preventScroll: true }); } catch {}
      }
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
            : "Yes opens the confirmation step.";
        }
      } else {
        const readyAt = Number.isFinite(tx.confirmReadyAt) ? tx.confirmReadyAt : Date.now() + 3000;
        applyGate(refs.confirm, "Confirm", readyAt, refs.countdown,
          "Confirm available in",
          "You can confirm now.");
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
      const wasOpen = popupOpen;
      popupOpen = false;
      root.hidden = true;
      try { root.removeEventListener("keydown", onDialogKeydown); } catch {}
      root.remove();
      styleNode?.remove();
      styleNode = null;
      refs = null;
      syncPageInert();
      if (wasOpen) { restoreFocusAfterClose(previousFocus); previousFocus = null; }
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
      .pc-tether{display:grid;gap:14px;min-width:0}
      .pc-tether-head{display:flex;flex-direction:column;gap:3px;min-width:0}
      .pc-tether-heading{font-size:21px;font-weight:700;letter-spacing:-.02em;color:var(--pc-text);margin:0;line-height:1.2}
      .pc-tether-intro{color:var(--pc-text-3);font-size:12px;line-height:1.55;margin:0}
      .pc-tether-notice{margin:0}
      .pc-tether-notice[hidden]{display:none}
      .pc-tether-main{display:grid;gap:14px;min-width:0}
      .pc-tether-section{position:relative;background:var(--pc-card-bg);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);padding:15px 17px;box-shadow:var(--pc-shadow-card);min-width:0}
      .pc-tether-main > .pc-tether-section:first-child{overflow:hidden;background:radial-gradient(120% 140% at 0% 0%,rgba(var(--pc-accent-rgb),.13),transparent 58%),linear-gradient(180deg,var(--pc-surface-2),var(--pc-surface-1) 76%);border-color:var(--pc-border-accent);box-shadow:inset 3px 0 0 var(--pc-accent),inset 0 1px 0 var(--pc-highlight-strong),var(--pc-shadow-card)}
      .pc-tether-main > .pc-tether-section:first-child::before{content:"";position:absolute;inset:0 0 auto;height:1px;background:linear-gradient(90deg,transparent,var(--pc-highlight-strong) 22%,transparent 75%);pointer-events:none}
      .pc-tether-main > .pc-tether-section + .pc-tether-section{border:0;border-top:1px solid var(--pc-border-soft);border-radius:0;background:transparent;box-shadow:none;padding:15px 4px 0}
      .pc-tether-section > h3{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:700;color:var(--pc-text);letter-spacing:.005em;margin:0 0 9px;line-height:1.3}
      .pc-tether-section > h3::before{content:"";flex:0 0 auto;width:3px;height:13px;border-radius:2px;background:linear-gradient(180deg,var(--pc-accent-text),var(--pc-accent));box-shadow:0 0 8px rgba(var(--pc-accent-rgb),.35)}
      .pc-tether-main > .pc-tether-section + .pc-tether-section > h3{font-size:10.5px;font-weight:650;letter-spacing:.085em;text-transform:uppercase;color:var(--pc-text-3);margin-bottom:8px}
      .pc-tether-main > .pc-tether-section + .pc-tether-section > h3::before{display:block;width:5px;height:5px;border-radius:50%;background:var(--pc-border-strong);box-shadow:none}
      .pc-tether-section-note{font-size:11.5px;line-height:1.55;color:var(--pc-text-3);margin:0 0 12px 11px;max-width:62ch}
      .pc-tether-main > .pc-tether-section + .pc-tether-section > .pc-tether-section-note{margin-left:13px}
      .pc-tether-row{position:relative;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start;gap:6px 14px;padding:12px 10px;margin:0 -10px;border-top:1px solid var(--pc-border-soft);border-radius:var(--pc-radius-sm);transition:background var(--pc-ease),box-shadow var(--pc-ease)}
      .pc-tether-row:hover{background:linear-gradient(180deg,rgba(var(--pc-soft-rgb),.035),rgba(var(--pc-soft-rgb),.012));box-shadow:inset 2px 0 0 var(--pc-border-strong)}
      .pc-tether-row:first-of-type{border-top:0;padding-top:2px;margin-top:0}
      .pc-tether-row:last-of-type{padding-bottom:2px}
      .pc-tether-row .pc-tether-actions{grid-column:1 / -1;margin-top:7px}
      .pc-tether-row > .pc-pill{align-self:start;margin-top:1px}
      .pc-tether-name{font-size:14.5px;font-weight:700;letter-spacing:-.008em;color:var(--pc-text);overflow-wrap:anywhere;line-height:1.35}
      .pc-tether-status-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0}
      .pc-tether-status-head .pc-tether-name{min-width:0}
      .pc-tether-meta{font-size:12px;color:var(--pc-text-2);line-height:1.52;margin:4px 0 0;overflow-wrap:anywhere}
      .pc-tether-meta + .pc-tether-meta{margin-top:5px}
      .pc-tether-status-head + .pc-tether-meta{margin-top:8px}
      .pc-tether-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:11px}
      .pc-tether-actions .pc-button{min-height:32px}
      .pc-tether-status{font-size:11px;letter-spacing:.01em}
      .pc-tether-empty{display:block;font-size:12px;color:var(--pc-text-2);line-height:1.55;padding:11px 13px;border:1px solid var(--pc-border-soft);border-radius:var(--pc-radius-sm);background:var(--pc-well-bg);box-shadow:var(--pc-shadow-inset);margin:4px 0 0}
      .pc-tether-countdown{font-size:12px;font-weight:600;color:var(--pc-warning);background:linear-gradient(180deg,rgba(var(--pc-warning-rgb),.10),var(--pc-warning-bg));border:1px solid var(--pc-warning-border);border-left:3px solid var(--pc-warning);border-radius:var(--pc-radius-sm);padding:8px 11px;margin:8px 0 0;line-height:1.45;font-variant-numeric:tabular-nums;box-shadow:inset 0 1px 0 var(--pc-highlight)}
      .pc-tether-select{margin:0 0 2px}
      .pc-tether-safety{display:flex;flex-wrap:wrap;gap:9px;align-items:center;margin-top:2px}
      #pc-puppeteer .pc-tether-safety .pc-button{min-height:34px}
      .pc-tether-perm-wrap{display:inline-flex;flex-wrap:wrap;align-items:center;gap:7px;min-width:0}
      #pc-puppeteer .pc-button.pc-tether-perm-toggle.locked{opacity:1;border-color:var(--pc-border);background:var(--pc-surface-1);color:var(--pc-text-disabled);cursor:not-allowed;box-shadow:var(--pc-shadow-inset)}
      .pc-tether-perm-state{font-size:10.5px;letter-spacing:.035em;font-variant-numeric:tabular-nums}
      #pc-puppeteer .pc-tether .pc-button:disabled:not(.locked):not(.pc-tether-safeword-block){opacity:1;background:var(--pc-surface-1);border-color:var(--pc-border);color:var(--pc-text-disabled);box-shadow:none}
      #pc-puppeteer .pc-tether .pc-button[aria-pressed="true"]:not(.locked):not(.pc-button--primary){background:var(--pc-selected-bg);border-color:var(--pc-border-accent);color:var(--pc-accent-soft);box-shadow:inset 0 1px 0 var(--pc-highlight-strong)}
      #pc-puppeteer .pc-tether-actions .pc-button[aria-pressed="true"]:not(.locked):not(.pc-button--primary){box-shadow:inset 3px 0 0 var(--pc-accent),inset 0 1px 0 var(--pc-highlight-strong)}
      #pc-puppeteer .pc-tether .pc-button[aria-pressed="true"]:not(.locked):not(.pc-button--primary):hover:not(:disabled){background:linear-gradient(180deg,var(--pc-selected-hover-from),var(--pc-selected-to));border-color:var(--pc-border-accent);color:var(--pc-accent-soft)}
      .pc-tether-restriction-note{margin-top:10px;padding:8px 10px;border-left:2px solid var(--pc-border-strong);border-radius:0 var(--pc-radius-sm) var(--pc-radius-sm) 0;background:var(--pc-well-bg);box-shadow:var(--pc-shadow-inset);color:var(--pc-text-2)}
      .pc-tether-restriction-error{color:var(--pc-danger);border-left-color:var(--pc-danger-border)}
      #pc-puppeteer .pc-button.pc-button--danger.pc-tether-safeword-block{opacity:1;border-color:var(--pc-border);background:var(--pc-surface-1);color:var(--pc-text-disabled);cursor:not-allowed;box-shadow:var(--pc-shadow-inset)}
      .pc-tether-sub{margin-top:12px;padding:11px 13px;border:1px solid var(--pc-border-soft);border-radius:var(--pc-radius-sm);background:var(--pc-well-bg);box-shadow:var(--pc-shadow-inset)}
      .pc-tether-sub h3{font-size:10.5px;font-weight:650;letter-spacing:.085em;text-transform:uppercase;color:var(--pc-text-3);margin:0 0 7px}
      .pc-tether-sub .pc-tether-name{font-size:13px}
      .pc-tether-sub .pc-tether-actions{margin-top:8px}
      .pc-tether-sub > .pc-button{margin-top:8px}
      @media(max-width:460px){
        .pc-tether{gap:12px}
        .pc-tether-main{gap:12px}
        .pc-tether-section{padding:14px 13px}
        .pc-tether-main > .pc-tether-section:first-child{padding:14px 13px 15px}
        .pc-tether-main > .pc-tether-section + .pc-tether-section{padding:14px 2px 0}
        .pc-tether-main > .pc-tether-section + .pc-tether-section > .pc-tether-section-note{margin-left:11px}
        .pc-tether-row{gap:6px 10px;padding:11px 9px;margin:0 -9px}
        .pc-tether-actions .pc-button{flex:1 1 auto}
        .pc-tether-safety{align-items:stretch}
        .pc-tether-perm-wrap{flex:1 1 100%}
        .pc-tether-perm-toggle{flex:1 1 auto}
      }
      @media(max-width:360px){
        .pc-tether-row{grid-template-columns:1fr}
        .pc-tether-row > .pc-pill{justify-self:start}
        .pc-tether-row .pc-tether-actions{grid-column:auto}
      }
    `;

    const root = make("div", "pc-tether");
    const header = make("div", "pc-tether-head");
    header.append(
      make("div", "pc-kicker", "Relationships"),
      make("h1", "pc-tether-heading", "Tethering"),
      make("p", "pc-tether-intro", "Manage tethers, requests and safety.")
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

    function paintPanelActionGateButtons() {
      const nowMs = Date.now();
      let waiting = false;
      for (const [key, gate] of [...actionGates]) {
        const button = gate.button;
        if (nowMs - gate.startedAt > 60000) {
          actionGates.delete(key);
          if (button) {
            if (button.textContent !== gate.label) button.textContent = gate.label;
            button.disabled = !!gate.baseDisabled;
          }
          continue;
        }
        if (gate.readyAt > nowMs) waiting = true;
        if (!button) continue;
        if (gate.readyAt > nowMs) {
          const text = gate.label + " (" + Math.ceil((gate.readyAt - nowMs) / 1000) + ")";
          if (button.textContent !== text) button.textContent = text;
          button.disabled = true;
        } else {
          if (button.textContent !== gate.readyLabel) button.textContent = gate.readyLabel;
          button.disabled = !!gate.baseDisabled;
        }
      }
      return waiting;
    }

    function ensurePanelActionTicker() {
      if (actionTickTimer !== null || stopped) return;
      actionTickTimer = setInterval(() => {
        if (stopped) return;
        const waiting = paintPanelActionGateButtons();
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
        gate.button = button;
        gate.baseDisabled = !!baseDisabled;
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
          const nextGate = {
            startedAt: nowMs, readyAt: nowMs + 3000, label, readyLabel,
            button, baseDisabled: !!baseDisabled
          };
          actionGates.set(key, nextGate);
          button.disabled = true;
          button.textContent = label + " (" + Math.ceil((nextGate.readyAt - nowMs) / 1000) + ")";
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

    function section(title, note) {
      const node = make("section", "pc-tether-section");
      if (title) node.appendChild(make("h3", "", title));
      if (note) node.appendChild(make("p", "pc-tether-section-note", note));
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
      const safety = section("Safety",
        "Safeword clears your tether and Dom Client block immediately, even if your Puppeteer is offline. Blocking it needs your permission.");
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
          message: "Your tether and Dom Client block were cleared locally. The other client will apply the release when it is online.",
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
      const statusHead = make("div", "pc-tether-status-head");
      const roleText = roleBits.length ? roleBits.join(" and ") : "Not tethered";
      statusHead.append(
        make("div", "pc-tether-name", playerLabel(ownName, own)),
        make("span", "pc-pill pc-tether-status " + (roleBits.length ? "pc-pill--accent" : "pc-pill--muted"), roleText)
      );
      statusInfo.append(statusHead,
        make("p", "pc-tether-meta",
          "Tether requests: " + (snapshot?.requestsAllowed === false ? "Disabled" : "Enabled")));
      if (blocked) {
        statusInfo.appendChild(make("p", "pc-tether-meta",
          "Your Puppeteer has blocked your Dom Client. Dom controls are hidden; Puppet-side tools and Safeword remain available."));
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
            "Controls this client. Only your Puppeteer can release this tether; Safeword is your emergency escape.")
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
        const phaseText = pending.phase === "requested" ? "Waiting for response"
          : pending.phase === "accepting" ? "Waiting for acceptance"
          : (pending.phase === "accepted" || pending.phase === "confirming") ? "Waiting for confirmation"
          : String(pending.phase || "pending");
        card.appendChild(make("p", "pc-tether-meta", "Status: " + phaseText));
        card.appendChild(make("p", "pc-tether-meta",
          "No change applies until both sides confirm. You can cancel at any time."));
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
      const puppetsSection = section("Your Puppets",
        "Hides this Puppet's Dom controls. Only available when they have no Puppets of their own.");
      const puppets = Array.isArray(record?.children) ? record.children : [];
      const world = typeof current?.getWorld === "function" ? current.getWorld() : null;
      if (!puppets.length) {
        puppetsSection.appendChild(make("p", "pc-tether-empty",
          "No Puppets yet. Saved Puppets reappear when Puppet Client is re-enabled."));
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
          info.appendChild(make("p", "pc-tether-meta", "Dom Client blocked by you. Puppet-side controls remain; Safeword is controlled separately."));
        } else if (blockedBy) {
          info.appendChild(make("p", "pc-tether-meta", "Dom Client blocked by another relationship."));
        } else if (ownPuppets > 0) {
          info.appendChild(make("p", "pc-tether-meta",
            "Dom Client cannot be blocked: this Puppet controls " + ownPuppets + " of their own."));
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
      const manageSection = section("Manage Tethers",
        "Choose a player in this room. Both players must stay in the room to answer.");
      if (!players.length) {
        manageSection.appendChild(make("p", "pc-tether-empty",
          "No other players in this room right now."));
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
              ". No tether exists until they click Yes, then Confirm on the next screen.", false);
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
            ". It does not release a tether or change control."));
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
        const preferences = section("Preferences",
          "Allow tether requests from other players. Your choice is kept while you are tethered.");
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

/* ===== Puppet Client source: Core/Puppeteer-Features.js ===== */

/* Puppet Client Puppeteer UI Features: central feature composer and module registry.
 *
 * Load order:
 *   1. Core/Puppeteer UI-Core.js
 *   2. Features/Puppeteer UI-Features.js
 *   3. Individual Features/Puppeteer UI-*.js files
 *
 * Each feature module registers itself through:
 *   window.PuppetClientPuppeteerFeatures.registerModule({
 *     id: "example",
 *     register(Puppeteer UI) { ... }
 *   });
 */
(() => {
  "use strict";

  const ROOT = typeof window !== "undefined" ? window : globalThis;

  const modules = new Map();
  const installations = new Map();

  let activePuppeteer = null;

  function getPuppeteer(puppeteer) {
    const target = puppeteer || ROOT.PuppetClientPuppeteer;

    if (!target) {
      throw new Error("A Puppet Client Puppeteer UI puppeteer is required.");
    }

    if (
      typeof target.registerFeature !== "function" ||
      typeof target.getFeatureIds !== "function"
    ) {
      throw new TypeError("The supplied puppeteer is not a valid Puppet Client Puppeteer UI instance.");
    }

    return target;
  }

  function reportError(moduleId, error) {
    console.error(
      `[Puppet Client Features] Failed to install '${moduleId}':`,
      error
    );
  }

  function uninstallModule(moduleId) {
    const installation = installations.get(moduleId);

    if (!installation) return false;

    installations.delete(moduleId);

    try {
      installation.cleanup?.();
    } catch (error) {
      console.error(
        `[Puppet Client Features] Failed to clean up '${moduleId}':`,
        error
      );
    }
    ROOT.PuppetClientCompat?.setFeatureStatus?.("ui:" + moduleId, "stopped");

    return true;
  }

  function installModule(moduleId, puppeteer) {
    const definition = modules.get(moduleId);

    if (!definition) return false;

    const existing = installations.get(moduleId);

    if (existing && existing.puppeteer === puppeteer) {
      return true;
    }

    if (existing) {
      uninstallModule(moduleId);
    }

    // Avoid registering a feature twice if it was installed independently.
    if (puppeteer.getFeatureIds().includes(moduleId)) {
      console.warn(
        `[Puppet Client Features] '${moduleId}' is already registered outside the composer.`
      );

      installations.set(moduleId, {
        puppeteer,
        cleanup: null,
        externallyRegistered: true
      });

      return true;
    }

    try {
      const result = definition.register(puppeteer);

      let cleanup = null;

      if (typeof result === "function") {
        cleanup = result;
      } else if (result && typeof result.unmount === "function") {
        cleanup = () => result.unmount();
      }

      installations.set(moduleId, {
        puppeteer,
        cleanup,
        externallyRegistered: false
      });

      ROOT.PuppetClientCompat?.setFeatureStatus?.("ui:" + moduleId, "active");
      console.info(`[Puppet Client Features] Installed '${moduleId}'.`);

      return true;
    } catch (error) {
      ROOT.PuppetClientCompat?.setFeatureStatus?.("ui:" + moduleId, "failed", String(error && error.message || error));
      reportError(moduleId, error);
      return false;
    }
  }

  function registerModule(definition) {
    if (
      !definition ||
      typeof definition.id !== "string" ||
      !/^[a-z0-9][a-z0-9._-]*$/i.test(definition.id)
    ) {
      throw new TypeError(
        "Feature module requires a valid id."
      );
    }

    if (typeof definition.register !== "function") {
      throw new TypeError(
        "Feature module must provide register(puppeteer)."
      );
    }

    if (modules.has(definition.id)) {
      throw new Error(
        `Feature module already exists: ${definition.id}`
      );
    }

    modules.set(definition.id, definition);

    // If a puppeteer is already active, install immediately.
    if (activePuppeteer) {
      installModule(definition.id, activePuppeteer);
    }

    return () => unregisterModule(definition.id);
  }

  function unregisterModule(moduleId) {
    const id = String(moduleId);

    if (!modules.has(id)) return false;

    uninstallModule(id);
    modules.delete(id);

    console.info(`[Puppet Client Features] Unregistered '${id}'.`);

    return true;
  }

  function compose(puppeteer) {
    const target = getPuppeteer(puppeteer);

    // If switching puppeteers, clean up installations on the old one.
    if (activePuppeteer && activePuppeteer !== target) {
      for (const moduleId of [...installations.keys()]) {
        uninstallModule(moduleId);
      }
    }

    activePuppeteer = target;

    const results = [];

    for (const moduleId of modules.keys()) {
      results.push({
        id: moduleId,
        installed: installModule(moduleId, target)
      });
    }

    return results;
  }

  function getModules() {
    return [...modules.keys()];
  }

  function getInstalledModules() {
    return [...installations.entries()].map(([id, installation]) => ({
      id,
      installed: true,
      externallyRegistered: installation.externallyRegistered
    }));
  }

  function getModuleStatus(moduleId) {
    const id = String(moduleId);
    const installation = installations.get(id);

    return {
      id,
      registered: modules.has(id),
      installed: Boolean(installation),
      externallyRegistered: Boolean(
        installation?.externallyRegistered
      )
    };
  }

  function stop() {
    for (const moduleId of [...installations.keys()]) {
      uninstallModule(moduleId);
    }

    activePuppeteer = null;
  }

  const moduleApi = Object.freeze({
    registerModule,
    unregisterModule,
    compose,
    getModules,
    getInstalledModules,
    getModuleStatus,
    stop
  });

  ROOT.PuppetClientPuppeteerFeatures = moduleApi;

  // Automatically install any modules already registered.
  if (ROOT.PuppetClientPuppeteer) {
    compose(ROOT.PuppetClientPuppeteer);
  }

  console.info("[Puppet Client Features] Composer ready.");
})();

/* ===== Puppet Client source: UI/Control-Panel.js ===== */
/* Puppet Client Control Panel: searchable, alphabetical control catalogue. */
(() => {
  "use strict";
  const ROOT=window, STYLE_ID="pc-control-panel-style";
  ROOT.PuppetClientControlPanel?.stop?.();
  const controls=new Map();
  const puppeteer=ROOT.PuppetClientPuppeteer;
  let unregisterFeature=null, activeControl=null, activeCleanup=null, api=null;
  let featureApi=null, indexView=null, detailView=null, grid=null, gridScroll=null, search=null;
  let optionalLoading=false, optionalError="";
  function loadOptionalControls(force=false){
    if(optionalLoading||controls.size)return;
    if(optionalError&&!force)return;
    const runtime=ROOT.PuppetClientRuntime;
    if(!runtime||typeof runtime.loadOptionalBundles!=="function")return;
    optionalLoading=true;optionalError="";render();
    let pending;
    try{pending=runtime.loadOptionalBundles();}
    catch(error){optionalLoading=false;optionalError=String(error?.message||error);render();return;}
    Promise.resolve(pending).then(()=>{
      optionalLoading=false;optionalError="";render();
    }).catch(error=>{
      optionalLoading=false;optionalError=String(error?.message||error);render();
    });
  }
  let targetNameEl=null, targetMetaEl=null, targetPillEl=null, detailBody=null, detailTitle=null, detailDescription=null, backButton=null;
  const make=(tag,cls,value)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value!==undefined)n.textContent=String(value);return n;};
  function selected(){return featureApi?.getSelectedParticipant?.()||null;}
  function updateTarget(){
    if(!targetNameEl)return;
    const p=selected();
    if(p){
      targetNameEl.textContent=p.label||p.id;
      targetMetaEl.textContent="Player ID "+p.id+" · "+(p.bonded?"Verified connection":"Tether not verified");
      targetPillEl.textContent=p.bonded?"Connected":"Not verified";
      targetPillEl.className="pc-pill "+(p.bonded?"pc-pill--ok":"pc-pill--warn");
    }else{
      targetNameEl.textContent="No Puppet selected";
      targetMetaEl.textContent="Select a Puppet on Dashboard or in Tethering.";
      targetPillEl.textContent="No target";
      targetPillEl.className="pc-pill pc-pill--muted";
    }
    if(targetNameEl.title!==undefined)targetNameEl.title=targetNameEl.textContent||"";
  }
  function render(){
    if(!grid)return;
    const q=String(search?.value||"").trim().toLocaleLowerCase();
    const items=[...controls.values()].filter(x=>[x.title,x.description,...x.keywords].join(" ").toLocaleLowerCase().includes(q)).sort((a,b)=>a.title.localeCompare(b.title));
    grid.replaceChildren();
    if(!items.length){
      const empty=make("div","pc-empty pc-control-empty");
      if(optionalLoading){
        empty.append(
          make("strong","","Loading controls…"),
          make("span","","Preparing the control modules.")
        );
      }else if(optionalError){
        empty.append(
          make("strong","","Controls could not load"),
          make("span","",optionalError)
        );
        const retry=make("button","pc-button pc-button--compact pc-control-retry","Retry loading controls");
        retry.type="button";retry.addEventListener("click",()=>loadOptionalControls(true));
        empty.appendChild(retry);
      }else{
        empty.append(
          make("strong","",controls.size?"No controls match":"No controls available"),
          make("span","",controls.size?"Try another search.":"Controls appear here when the feature modules load.")
        );
      }
      grid.appendChild(empty);return;
    }
    for(const item of items){
      const b=make("button","pc-control-card");
      b.type="button";
      b.dataset.control=item.id;
      b.title="Open "+item.title;
      b.setAttribute("aria-label","Open "+item.title);
      const top=make("span","pc-control-card-top");
      const arrow=make("span","pc-control-card-arrow","›");
      arrow.setAttribute?.("aria-hidden","true");
      top.append(make("span","pc-control-card-title",item.title),arrow);
      b.append(top,make("span","pc-control-card-description",item.description||"Open control"));
      b.addEventListener("click",()=>open(item.id));
      grid.appendChild(b);
    }
  }
  function close(){
    const returning=!!(detailView&&!detailView.hidden);
    try{activeCleanup?.();}catch(e){console.error("[Puppet Client Control] Cleanup failed:",e);}
    activeCleanup=null;activeControl=null;
    if(detailBody)detailBody.replaceChildren();
    if(detailView)detailView.hidden=true;
    if(indexView)indexView.hidden=false;
    render();
    if(returning)search?.focus?.();
  }
  function open(id){
    const item=controls.get(String(id));if(!item||!featureApi)return;
    close();activeControl=item.id;indexView.hidden=true;detailView.hidden=false;
    detailTitle.textContent=item.title;detailDescription.textContent=item.description||"";
    if(detailDescription.hidden!==undefined)detailDescription.hidden=!item.description;
    backButton?.focus?.();
    const mountPoint=make("div","pc-control-detail-body");detailBody.appendChild(mountPoint);
    const context=Object.freeze({
      getSelectedParticipant:selected,getParticipants:()=>featureApi.getParticipants(),
      sendCommand:(command,payload,participantId)=>featureApi.sendCommand(command,payload,participantId),
      onResponse:fn=>featureApi.onResponse(fn),onSelectionChange:fn=>featureApi.onSelectionChange(fn),
      onParticipantStatus:fn=>featureApi.onParticipantStatus(fn),
      getSetting:(key,fallback,id)=>featureApi.getControlSetting?featureApi.getControlSetting(item.id,key,fallback,id):featureApi.getSetting(key,fallback,id),
      setSetting:(key,value,id)=>featureApi.setControlSetting?featureApi.setControlSetting(item.id,key,value,id):featureApi.setSetting(key,value,id),
      getControlStatus:(controlId,id)=>featureApi.getControlStatus?featureApi.getControlStatus(controlId||item.id,id):null,
      getControlState:(controlId,id)=>featureApi.getControlState?featureApi.getControlState(controlId||item.id,id):null,
      getLibrary:()=>{
        const own=featureApi.getLibrary(item.id);
        if(own&&Array.isArray(own.items)&&own.items.length)return own;
        // Compatibility: early 0.11 builds stored the Text Overlay library under
        // the Control feature key. Read it once and move it to the control's key.
        if(item.id!=="control"){
          const legacy=featureApi.getLibrary("control");
          if(legacy&&Array.isArray(legacy.items)&&legacy.items.length){
            try{featureApi.setLibrary(legacy,item.id);}catch{}
            return legacy;
          }
        }
        return own;
      },
      setLibrary:value=>featureApi.setLibrary(value,item.id),
      setStatus:message=>featureApi.setStatus(message)
    });
    try{const result=item.mount(context,mountPoint);if(typeof result==="function")activeCleanup=result;else if(result?.unmount)activeCleanup=()=>result.unmount();}
    catch(e){console.error("[Puppet Client Control] Open failed:",e);mountPoint.appendChild(make("p","pc-notice pc-notice--error pc-control-error","Could not open this control: "+(e.message||e)));}
  }

  function buildStyle(){
    const style=make("style");style.id=STYLE_ID;
    style.textContent = `
      .pc-control-workspace{height:100%;min-height:0;display:flex;flex-direction:column}
      .pc-control-index{flex:1;min-height:0;display:flex;flex-direction:column;gap:0;min-width:0}
      .pc-control-head,.pc-control-target-panel,.pc-control-search{flex:0 0 auto}
      .pc-control-scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 4px 4px 0}
      .pc-control-heading{font-size:15px;font-weight:700;letter-spacing:-.015em;color:var(--pc-text);margin:0;line-height:1.2}
      .pc-control-intro{color:var(--pc-text-3);font-size:12px;line-height:1.4;margin:0}
      .pc-control-head{display:flex;align-items:baseline;gap:8px;min-width:0;margin:0 0 6px}
      .pc-control-head .pc-control-intro{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
      .pc-control-target-panel{padding:8px 10px!important;margin:0 0 6px!important;display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-areas:"name pill" "meta pill";align-items:center;column-gap:10px;row-gap:1px;min-width:0;background:var(--pc-sheen),radial-gradient(120% 170% at 0% 0%,rgba(var(--pc-accent-rgb),.15),transparent 62%),linear-gradient(180deg,var(--pc-surface-2),var(--pc-surface-1));border:1px solid var(--pc-border-accent);border-radius:var(--pc-radius-md);box-shadow:inset 3px 0 0 var(--pc-accent),inset 0 1px 0 var(--pc-highlight-strong),var(--pc-shadow-card)}
      .pc-control-target-top{grid-area:pill;display:flex;align-items:center;gap:7px;margin:0;min-width:0}
      .pc-control-target-top .pc-kicker{display:none}
      .pc-control-target-name{grid-area:name;font-size:13px;font-weight:700;letter-spacing:-.012em;line-height:1.3;color:var(--pc-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
      .pc-control-target-meta{grid-area:meta;font-size:11.5px;line-height:1.4;color:var(--pc-text-2);margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
      .pc-control-search{width:100%;min-height:var(--pc-control-h);box-sizing:border-box;background:var(--pc-well-bg);color:var(--pc-text);border:1px solid var(--pc-border-strong);border-radius:var(--pc-radius-sm);padding:0 11px;font:500 12.5px/1.3 var(--pc-font);outline:none;margin:0 0 6px;box-shadow:var(--pc-shadow-inset);transition:border-color var(--pc-ease),box-shadow var(--pc-ease),background-color var(--pc-ease)}
      .pc-control-search:hover{border-color:var(--pc-border-accent)}
      .pc-control-search:focus{border-color:var(--pc-accent);background:var(--pc-well);box-shadow:var(--pc-ring),var(--pc-shadow-inset)}
      .pc-control-search::placeholder{color:var(--pc-text-3);opacity:.9}
      .pc-control-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
      .pc-control-card{position:relative;min-width:0;text-align:left;display:flex;flex-direction:column;gap:5px;padding:12px 14px 12px 15px;background:var(--pc-sheen),var(--pc-card-bg);color:var(--pc-text);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);cursor:pointer;font:inherit;box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.045),0 1px 2px rgba(var(--pc-ink-rgb),.24);transition:background-color var(--pc-ease),border-color var(--pc-ease),box-shadow var(--pc-ease),transform var(--pc-ease)}
      .pc-control-card::before{content:"";position:absolute;left:0;top:8px;bottom:8px;width:3px;border-radius:0 3px 3px 0;background:linear-gradient(180deg,var(--pc-accent-text),var(--pc-accent));opacity:0;transition:opacity var(--pc-ease)}
      .pc-control-card:hover{background:var(--pc-sheen),linear-gradient(180deg,var(--pc-surface-3),var(--pc-surface-2));border-color:var(--pc-border-accent);box-shadow:var(--pc-shadow-raised);transform:translateY(-1px)}
      .pc-control-card:hover::before,.pc-control-card:focus-visible::before{opacity:1}
      .pc-control-card:active{background:var(--pc-surface-active);transform:none;box-shadow:inset 0 2px 4px rgba(var(--pc-ink-rgb),.45)}
      .pc-control-card:focus-visible{outline:none;border-color:var(--pc-accent);box-shadow:var(--pc-ring),var(--pc-shadow-card)}
      .pc-control-card-top{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
      .pc-control-card-title{font-size:13.5px;font-weight:600;letter-spacing:-.008em;color:var(--pc-text);line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .pc-control-card-arrow{flex:0 0 auto;display:grid;place-items:center;width:22px;height:22px;border-radius:50%;border:1px solid var(--pc-border-soft);background:var(--pc-well);color:var(--pc-text-3);font-size:15px;line-height:1;opacity:.9;box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.04);transition:color var(--pc-ease),background var(--pc-ease),border-color var(--pc-ease),transform var(--pc-ease),opacity var(--pc-ease)}
      .pc-control-card:hover .pc-control-card-arrow,.pc-control-card:focus-visible .pc-control-card-arrow{opacity:1;color:var(--pc-accent-soft);background:var(--pc-accent-tint-strong);border-color:var(--pc-border-accent);transform:translateX(2px)}
      .pc-control-card-description{font-size:12px;line-height:1.5;color:var(--pc-text-2);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
      .pc-control-empty{grid-column:1/-1;padding:22px 16px;background:radial-gradient(120% 140% at 0% 0%,rgba(var(--pc-accent-rgb),.06),transparent 60%),var(--pc-well-bg);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);box-shadow:var(--pc-shadow-inset)}
      .pc-control-retry{margin-top:4px;justify-self:start;min-height:28px}
      .pc-control-error{margin:0;border-left:3px solid var(--pc-danger)}
      .pc-control-detail{display:grid;gap:12px;min-width:0}
      .pc-control-detail-head{display:grid;gap:4px;min-width:0;padding-bottom:2px}
      .pc-control-back{justify-self:start;margin:0 0 2px -8px;min-height:28px;color:var(--pc-text-2)}
      .pc-control-back:hover:not(:disabled){color:var(--pc-text);background:rgba(var(--pc-soft-rgb),.07);border-color:var(--pc-border-soft);box-shadow:inset 0 1px 0 var(--pc-highlight)}
      .pc-control-detail-title{font-size:21px;font-weight:700;letter-spacing:-.018em;color:var(--pc-text);margin:0;line-height:1.22}
      .pc-control-detail-description{font-size:12px;line-height:1.5;color:var(--pc-text-2);margin:0;max-width:64ch}
      .pc-control-detail-inner{display:grid;gap:8px;min-width:0}
      .pc-control-detail-body{display:grid;gap:8px;min-width:0}
      @media(forced-colors:active){.pc-control-card:focus-visible,.pc-control-search:focus,.pc-control-retry:focus-visible{outline:2px solid Highlight;outline-offset:2px}}
      @media(max-width:560px){.pc-control-head{margin-bottom:5px}.pc-control-head{flex-wrap:wrap;row-gap:2px}.pc-control-target-panel{gap:2px 8px}.pc-control-target-name{font-size:13px}.pc-control-target-meta{font-size:11px}.pc-control-grid{gap:8px}.pc-control-card{padding:12px}}
      @media(max-width:420px){.pc-control-grid{grid-template-columns:1fr}.pc-control-card{padding:11px 12px 11px 14px}.pc-control-head .pc-control-intro{white-space:normal}}
      @media (prefers-reduced-motion:reduce){.pc-control-card,.pc-control-card::before,.pc-control-card-arrow,.pc-control-search,.pc-control-toggle,.pc-control-field input,.pc-control-field select{transition:none}}
    `;
    return style;
  }

  function mount(apiRef,workspace){
    featureApi=apiRef;
    const style=buildStyle();
    document.head.appendChild(style);
    indexView=make("section","pc-control-index");
    const head=make("div","pc-control-head");
    head.append(make("h1","pc-control-heading","Control"),make("p","pc-control-intro","Choose a control for the selected Puppet."));
    const targetPanel=make("section","pc-card pc-control-target-panel");
    const targetTop=make("div","pc-control-target-top");
    targetTop.append(make("span","pc-kicker","Current target"));
    targetPillEl=make("span","No target","pc-pill pc-pill--muted");
    targetPillEl.dataset.targetState="";
    targetTop.appendChild(targetPillEl);
    targetNameEl=make("div","No Puppet selected","pc-control-target-name");
    targetMetaEl=make("p","Select a Puppet on Dashboard or in Tethering.","pc-control-target-meta");
    targetMetaEl.setAttribute("aria-live","polite");
    targetPanel.append(targetNameEl,targetMetaEl,targetTop);
    search=make("input","pc-control-search");search.type="search";search.placeholder="Search controls…";search.setAttribute("aria-label","Search controls");search.addEventListener("input",render);search.addEventListener("keydown",event=>{if(event&&event.key==="Escape"&&search.value){search.value="";render();}});
    grid=make("div","pc-control-grid");
    gridScroll=make("div","pc-control-scroll");
    gridScroll.appendChild(grid);
    indexView.append(head,targetPanel,search,gridScroll);
    workspace.classList?.add?.("pc-control-workspace");
    detailView=make("section","pc-control-detail");detailView.hidden=true;
    const detailHead=make("div","pc-control-detail-head");
    backButton=make("button","pc-button pc-button--ghost pc-button--compact pc-control-back","← All controls");
    backButton.type="button";backButton.title="Back to all controls";backButton.addEventListener("click",close);
    detailTitle=make("h1","pc-control-detail-title");
    detailDescription=make("p","pc-control-detail-description");
    detailHead.append(backButton,detailTitle,detailDescription);
    detailBody=make("div","pc-control-detail-inner");
    detailView.append(detailHead,detailBody);workspace.append(indexView,detailView);
    updateTarget();render();
    const off=apiRef.onSelectionChange(updateTarget);
    const offStatus=apiRef.onParticipantStatus?.(updateTarget);
    return()=>{close();off?.();offStatus?.();style.remove();workspace.classList?.remove?.("pc-control-workspace");featureApi=null;indexView=detailView=grid=gridScroll=search=detailBody=detailTitle=detailDescription=targetNameEl=targetMetaEl=targetPillEl=backButton=null;};
  }
  function registerControl(def){
    if(!def||typeof def.id!=="string"||!/^[a-z0-9][a-z0-9._-]*$/i.test(def.id))throw new TypeError("Control requires a valid id.");
    if(typeof def.mount!=="function")throw new TypeError("Control requires mount(context, workspace).");
    if(controls.has(def.id))throw new Error("Duplicate control: "+def.id);
    controls.set(def.id,{id:def.id,title:String(def.title||def.id),description:String(def.description||""),keywords:Array.isArray(def.keywords)?def.keywords.map(String):[],mount:def.mount});render();
    return()=>unregisterControl(def.id);
  }
  function unregisterControl(id){id=String(id);if(!controls.has(id))return false;if(activeControl===id)close();controls.delete(id);render();return true;}
  function stop(){close();unregisterFeature?.();unregisterFeature=null;controls.clear();document.getElementById(STYLE_ID)?.remove();if(ROOT.PuppetClientControlPanel===api)delete ROOT.PuppetClientControlPanel;}
  if(!puppeteer||typeof puppeteer.registerFeature!=="function"){console.error("[Puppet Client Control] Puppeteer core unavailable.");return;}
  api=Object.freeze({registerControl,unregisterControl,getControls:()=>[...controls.values()].map(({mount,...x})=>({...x})),stop});
  ROOT.PuppetClientControlPanel=api;
  unregisterFeature=puppeteer.registerFeature({id:"control",title:"Control",mount,activate:()=>loadOptionalControls()});
  console.info("[Puppet Client Control] Workspace ready.");
})();

/* ===== Puppet Client source: UI/Logs-Panel.js ===== */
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

/* ===== Puppet Client source: Core/Puppet-Features.js ===== */
/* Puppet Client PUPPET Features: central puppet-side feature composer.
 *
 * Load after PUPPET/Core/PUPPET-Core.js and before individual PUPPET feature modules.
 * Modules register with:
 *   window.PuppetClientPuppetFeatures.registerModule({
 *     id: "example",
 *     dependencies: ["other-module"],
 *     register(puppet) { return puppet.registerCommand(...); }
 *   });
 *
 * Dependencies are installed first, in a deterministic topological order.
 * A module is never installed when a declared dependency is missing, failed
 * or part of a cycle. The affected module is reported with the real reason;
 * unrelated modules still install.
 */
(() => {
  "use strict";

  const ROOT = window;
  const MODULE_ID = /^[a-z0-9][a-z0-9._-]*$/i;
  const modules = new Map();
  const installations = new Map();
  const failures = new Map();
  let activeListener = null;

  function getListener(puppet) {
    const target = puppet || ROOT.PuppetClientPuppet;
    if (!target || typeof target.registerCommand !== "function") {
      throw new Error("A valid Puppet Client PUPPET puppet is required.");
    }
    return target;
  }

  function errorDetail(error) {
    return String(error && error.message || error);
  }

  function normalizeDependencies(definition) {
    if (definition.dependencies === undefined) return [];
    if (!Array.isArray(definition.dependencies)) {
      throw new TypeError("Feature module dependencies must be an array of module ids.");
    }
    const seen = new Set();
    for (const dependency of definition.dependencies) {
      if (typeof dependency !== "string" || !MODULE_ID.test(dependency)) {
        throw new TypeError("Feature module dependency must be a valid module id.");
      }
      if (dependency === definition.id) {
        throw new TypeError("Feature module cannot depend on itself: " + dependency);
      }
      if (seen.has(dependency)) {
        throw new TypeError("Feature module lists a duplicate dependency: " + dependency);
      }
      seen.add(dependency);
    }
    return [...seen];
  }

  function reportFailure(id, detail) {
    failures.set(id, detail);
    ROOT.PuppetClientCompat?.setFeatureStatus?.("puppet:" + id, "failed", detail);
    console.error(`[Puppet Client PUPPET Features] Failed to install '${id}': ${detail}`);
  }

  function uninstallModule(id) {
    const installed = installations.get(id);
    if (!installed) return false;

    installations.delete(id);
    try {
      installed.cleanup?.();
    } catch (error) {
      console.error(`[Puppet Client PUPPET Features] Cleanup failed for '${id}':`, error);
    }
    ROOT.PuppetClientCompat?.setFeatureStatus?.("puppet:" + id, "stopped");
    return true;
  }

  function installModule(id, puppet) {
    const definition = modules.get(id);
    if (!definition) return false;

    const current = installations.get(id);
    if (current?.puppet === puppet) return true;
    if (current) uninstallModule(id);

    for (const dependency of definition.dependencies) {
      if (!installations.has(dependency) ||
          installations.get(dependency).puppet !== puppet) {
        reportFailure(id, `Feature module '${id}' requires module '${dependency}', which is not installed.`);
        return false;
      }
    }

    try {
      const result = definition.register(puppet);
      let cleanup = null;

      if (typeof result === "function") {
        cleanup = result;
      } else if (result && typeof result.unmount === "function") {
        cleanup = () => result.unmount();
      }

      installations.set(id, { puppet, cleanup });
      failures.delete(id);
      ROOT.PuppetClientCompat?.setFeatureStatus?.("puppet:" + id, "active");
      console.info(`[Puppet Client PUPPET Features] Installed '${id}'.`);
      return true;
    } catch (error) {
      reportFailure(id, errorDetail(error));
      return false;
    }
  }

  // Resolve the deterministic dependency order once per compose. Unknown
  // dependencies and cycles fail only the modules that depend on them.
  function resolveOrder() {
    const order = [];
    const orderErrors = new Map();
    const visited = new Set();
    const visiting = [];

    function visit(id) {
      if (visited.has(id)) return true;
      if (orderErrors.has(id)) return false;
      const cycleIndex = visiting.indexOf(id);
      if (cycleIndex !== -1) {
        const cycle = visiting.slice(cycleIndex).concat(id);
        orderErrors.set(id, "Circular feature dependency: " + cycle.join(" -> ") + ".");
        return false;
      }
      const definition = modules.get(id);
      if (!definition) return false;

      visiting.push(id);
      let ok = true;
      for (const dependency of definition.dependencies) {
        if (!modules.has(dependency)) {
          orderErrors.set(id, `Feature module '${id}' requires missing module '${dependency}'.`);
          ok = false;
          continue;
        }
        if (!visit(dependency)) {
          if (!orderErrors.has(id)) {
            orderErrors.set(id, `Feature module '${id}' requires '${dependency}', which cannot be installed.`);
          }
          ok = false;
        }
      }
      visiting.pop();
      if (ok) {
        visited.add(id);
        order.push(id);
      }
      return ok;
    }

    for (const id of modules.keys()) visit(id);
    return { order, orderErrors };
  }

  function registerModule(definition) {
    if (!definition || typeof definition.id !== "string" ||
        !MODULE_ID.test(definition.id)) {
      throw new TypeError("Feature module requires a valid id.");
    }
    if (typeof definition.register !== "function") {
      throw new TypeError("Feature module must provide register(puppet).");
    }
    if (modules.has(definition.id)) {
      throw new Error(`Feature module already exists: ${definition.id}`);
    }

    const dependencies = normalizeDependencies(definition);
    modules.set(definition.id, { ...definition, dependencies });
    failures.delete(definition.id);
    if (activeListener) compose(activeListener);
    return () => unregisterModule(definition.id);
  }

  function unregisterModule(moduleId) {
    const id = String(moduleId);
    if (!modules.has(id)) return false;
    uninstallModule(id);
    modules.delete(id);
    failures.delete(id);
    return true;
  }

  function compose(puppet) {
    const target = getListener(puppet);

    if (activeListener && activeListener !== target) {
      // Remove dependents before the modules they depend on.
      for (const id of [...installations.keys()].reverse()) uninstallModule(id);
    }

    activeListener = target;
    const { order, orderErrors } = resolveOrder();
    const outcomes = new Map();

    for (const [id, detail] of orderErrors.entries()) {
      reportFailure(id, detail);
      outcomes.set(id, { installed: false, error: detail });
    }

    for (const id of order) {
      const definition = modules.get(id);
      const failedDependency = definition.dependencies.find(dependency =>
        !installations.has(dependency) ||
        installations.get(dependency).puppet !== target
      );
      if (failedDependency) {
        const detail = `Feature module '${id}' requires '${failedDependency}', which is not installed.`;
        reportFailure(id, detail);
        outcomes.set(id, { installed: false, error: detail });
        continue;
      }
      const installed = installModule(id, target);
      outcomes.set(id, installed
        ? { installed: true }
        : { installed: false, error: failures.get(id) || "Installation failed." });
    }

    return [...modules.keys()].map(id => ({ id, ...outcomes.get(id) }));
  }

  function stop() {
    // Remove dependents before the modules they depend on.
    for (const id of [...installations.keys()].reverse()) uninstallModule(id);
    activeListener = null;
    failures.clear();
  }

  ROOT.PuppetClientPuppetFeatures = Object.freeze({
    registerModule,
    unregisterModule,
    compose,
    getModules: () => [...modules.keys()],
    getInstalledModules: () => [...installations.keys()],
    getModuleFailures: () => Object.fromEntries(failures),
    stop
  });

  console.info("[Puppet Client PUPPET Features] Composer ready.");
})();

/* ===== Puppet Client source: Features/Speech-Rules.js ===== */
/* Puppet Client shared speech rules: normalisation, matching, replacement,
 * shouting, word and character limits, config validation and forced-speech
 * message validation. Pure functions only: no DOM, network, timers or storage.
 */
(() => {
  "use strict";

  const ROOT = typeof window !== "undefined" ? window : globalThis;

  const LIMITS = Object.freeze({
    MAX_BLOCKED_WORDS: 100,
    MAX_REPLACEMENTS: 100,
    MAX_ENTRY_CHARS: 40,
    MIN_WORDS_MIN: 0,
    MAX_WORDS_MAX: 10000,
    MAX_CHARS_PER_WORD_MIN: 1,
    MAX_CHARS_PER_WORD_MAX: 200,
    SHOUTING_THRESHOLD_MIN: 50,
    SHOUTING_THRESHOLD_MAX: 100,
    DEFAULT_CHAT_LENGTH: 2500,
    REPLACEMENT_CHANCE_MIN: 0,
    REPLACEMENT_CHANCE_MAX: 100,
    DEFAULT_REPLACEMENT_CHANCE: 100,
    REPLACEMENT_EVERY_N_MIN: 1,
    REPLACEMENT_EVERY_N_MAX: 100,
    DEFAULT_REPLACEMENT_EVERY_N: 2
  });

  const DEFAULT_SHOUTING_THRESHOLD = 60;
  const REPLACEMENT_MODES = Object.freeze(["chance", "every"]);

  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function codePointLength(value) {
    return Array.from(String(value || "")).length;
  }

  function defaultConfig() {
    return {
      blockedWords: [],
      replacements: [],
      shouting: { enabled: false, threshold: DEFAULT_SHOUTING_THRESHOLD },
      maxWords: { enabled: false, value: 10 },
      minWords: { enabled: false, value: 1 },
      maxCharsPerWord: { enabled: false, value: 12 }
    };
  }

  function cleanEntry(value) {
    return String(value == null ? "" : value)
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/\s+/gu, " ")
      .trim();
  }

  function hasControlChars(value) {
    return /[\u0000-\u001f\u007f]/u.test(String(value));
  }

  // Strict validation for payloads sent by the Puppeteer and for local Apply.
  function validateConfig(input) {
    const errors = [];
    if (!isObject(input)) {
      return { ok: false, errors: ["Speech Controls settings must be an object."], config: null };
    }
    const config = defaultConfig();

    if (input.blockedWords !== undefined) {
      if (!Array.isArray(input.blockedWords)) {
        errors.push("Blocked words must be a list.");
      } else {
        if (input.blockedWords.length > LIMITS.MAX_BLOCKED_WORDS) {
          errors.push("Blocked words cannot exceed " + LIMITS.MAX_BLOCKED_WORDS + " entries.");
        }
        const seen = new Set();
        for (const raw of input.blockedWords) {
          if (typeof raw !== "string") {
            errors.push("Each blocked word must be text.");
            continue;
          }
          if (hasControlChars(raw)) {
            errors.push("A blocked word contains control characters.");
            continue;
          }
          const entry = cleanEntry(raw);
          if (!entry) {
            errors.push("A blocked word cannot be empty.");
            continue;
          }
          if (codePointLength(entry) > LIMITS.MAX_ENTRY_CHARS) {
            errors.push("A blocked word cannot exceed " + LIMITS.MAX_ENTRY_CHARS + " characters.");
            continue;
          }
          const key = entry.toLocaleLowerCase();
          if (seen.has(key)) {
            errors.push("Duplicate blocked word: " + entry);
            continue;
          }
          seen.add(key);
          config.blockedWords.push(entry);
        }
      }
    }

    if (input.replacements !== undefined) {
      if (!Array.isArray(input.replacements)) {
        errors.push("Word replacements must be a list.");
      } else {
        if (input.replacements.length > LIMITS.MAX_REPLACEMENTS) {
          errors.push("Word replacements cannot exceed " + LIMITS.MAX_REPLACEMENTS + " entries.");
        }
        const seen = new Set();
        for (const raw of input.replacements) {
          let fromRaw = null;
          let toRaw = null;
          if (typeof raw === "string") {
            const index = raw.indexOf(":");
            if (index < 0) {
              errors.push("A replacement must use the format word:replacementword.");
              continue;
            }
            fromRaw = raw.slice(0, index);
            toRaw = raw.slice(index + 1);
          } else if (isObject(raw)) {
            fromRaw = raw.from;
            toRaw = raw.to;
          } else {
            errors.push("Each replacement must have a source and replacement word.");
            continue;
          }
          if (typeof fromRaw !== "string" || typeof toRaw !== "string") {
            errors.push("Each replacement must have a source and replacement word.");
            continue;
          }
          if (hasControlChars(fromRaw) || hasControlChars(toRaw)) {
            errors.push("A replacement contains control characters.");
            continue;
          }
          const from = cleanEntry(fromRaw);
          const to = cleanEntry(toRaw);
          if (!from || !to) {
            errors.push("A replacement cannot have an empty source or replacement word.");
            continue;
          }
          if (from.includes(":")) {
            errors.push("A replacement source cannot contain a colon.");
            continue;
          }
          if (codePointLength(from) > LIMITS.MAX_ENTRY_CHARS ||
              codePointLength(to) > LIMITS.MAX_ENTRY_CHARS) {
            errors.push("A replacement entry cannot exceed " + LIMITS.MAX_ENTRY_CHARS + " characters per side.");
            continue;
          }
          const key = from.toLocaleLowerCase();
          let mode = "chance";
          let chance = LIMITS.DEFAULT_REPLACEMENT_CHANCE;
          let everyN = LIMITS.DEFAULT_REPLACEMENT_EVERY_N;
          if (isObject(raw)) {
            if (raw.mode !== undefined) {
              if (raw.mode !== "chance" && raw.mode !== "every") {
                errors.push("Replacement mode must be chance or every.");
                continue;
              }
              mode = raw.mode;
            }
            if (raw.chance !== undefined) {
              if (typeof raw.chance !== "number" || !Number.isSafeInteger(raw.chance) ||
                  raw.chance < LIMITS.REPLACEMENT_CHANCE_MIN ||
                  raw.chance > LIMITS.REPLACEMENT_CHANCE_MAX) {
                errors.push("Replacement chance must be a whole number from 0 to 100.");
                continue;
              }
              chance = raw.chance;
            }
            if (raw.everyN !== undefined) {
              if (typeof raw.everyN !== "number" || !Number.isSafeInteger(raw.everyN) ||
                  raw.everyN < LIMITS.REPLACEMENT_EVERY_N_MIN ||
                  raw.everyN > LIMITS.REPLACEMENT_EVERY_N_MAX) {
                errors.push("Every-N occurrence must be a whole number from 1 to 100.");
                continue;
              }
              everyN = raw.everyN;
            }
          }
          if (seen.has(key)) {
            errors.push("Duplicate replacement for: " + from);
            continue;
          }
          seen.add(key);
          config.replacements.push({ from, to, mode, chance, everyN });
        }
      }
    }

    const numericFields = [
      ["shouting", "threshold", LIMITS.SHOUTING_THRESHOLD_MIN, LIMITS.SHOUTING_THRESHOLD_MAX, "Shouting threshold"],
      ["maxWords", "value", 1, LIMITS.MAX_WORDS_MAX, "Maximum words"],
      ["minWords", "value", LIMITS.MIN_WORDS_MIN, LIMITS.MAX_WORDS_MAX, "Minimum words"],
      ["maxCharsPerWord", "value", LIMITS.MAX_CHARS_PER_WORD_MIN, LIMITS.MAX_CHARS_PER_WORD_MAX, "Maximum characters per word"]
    ];
    for (const [group, field, min, max, label] of numericFields) {
      const raw = input[group];
      if (raw === undefined) continue;
      if (!isObject(raw)) {
        errors.push(label + " settings must be an object.");
        continue;
      }
      if (raw.enabled !== undefined) {
        if (typeof raw.enabled !== "boolean") {
          errors.push(label + " enabled must be true or false.");
        } else {
          config[group].enabled = raw.enabled;
        }
      }
      if (raw[field] !== undefined) {
        const value = raw[field];
        if (typeof value !== "number" || !Number.isSafeInteger(value)) {
          errors.push(label + " must be a whole number.");
        } else if (value < min || value > max) {
          errors.push(label + " must be between " + min + " and " + max + ".");
        } else {
          config[group][field] = value;
        }
      }
    }
    if (config.minWords.enabled && config.maxWords.enabled &&
        config.minWords.value > config.maxWords.value) {
      errors.push("Minimum words cannot be greater than maximum words.");
    }
    return errors.length
      ? { ok: false, errors, config: null }
      : { ok: true, errors: [], config };
  }

  // Lenient read for saved/older records. Invalid fields fall back to defaults.
  function sanitiseConfig(input) {
    const base = defaultConfig();
    if (!isObject(input)) return base;
    if (Array.isArray(input.blockedWords)) {
      const seen = new Set();
      for (const raw of input.blockedWords) {
        if (typeof raw !== "string") continue;
        const entry = cleanEntry(raw);
        if (!entry || entry.includes(":") || codePointLength(entry) > LIMITS.MAX_ENTRY_CHARS) continue;
        const key = entry.toLocaleLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        base.blockedWords.push(entry);
        if (base.blockedWords.length >= LIMITS.MAX_BLOCKED_WORDS) break;
      }
    }
    if (Array.isArray(input.replacements)) {
      const seen = new Set();
      for (const raw of input.replacements) {
        let fromRaw = null;
        let toRaw = null;
        if (typeof raw === "string") {
          const index = raw.indexOf(":");
          if (index < 0) continue;
          fromRaw = raw.slice(0, index);
          toRaw = raw.slice(index + 1);
        } else if (isObject(raw)) {
          fromRaw = raw.from;
          toRaw = raw.to;
        }
        if (typeof fromRaw !== "string" || typeof toRaw !== "string") continue;
        const from = cleanEntry(fromRaw);
        const to = cleanEntry(toRaw);
        if (!from || !to || from.includes(":")) continue;
        if (codePointLength(from) > LIMITS.MAX_ENTRY_CHARS ||
            codePointLength(to) > LIMITS.MAX_ENTRY_CHARS) continue;
        let mode = "chance";
        let chance = LIMITS.DEFAULT_REPLACEMENT_CHANCE;
        let everyN = LIMITS.DEFAULT_REPLACEMENT_EVERY_N;
        if (isObject(raw)) {
          if (raw.mode === "chance" || raw.mode === "every") mode = raw.mode;
          if (typeof raw.chance === "number" && Number.isFinite(raw.chance)) {
            chance = Math.round(Math.max(LIMITS.REPLACEMENT_CHANCE_MIN,
              Math.min(LIMITS.REPLACEMENT_CHANCE_MAX, raw.chance)));
          }
          if (typeof raw.everyN === "number" && Number.isFinite(raw.everyN)) {
            everyN = Math.round(Math.max(LIMITS.REPLACEMENT_EVERY_N_MIN,
              Math.min(LIMITS.REPLACEMENT_EVERY_N_MAX, raw.everyN)));
          }
        }
        const key = from.toLocaleLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        base.replacements.push({ from, to, mode, chance, everyN });
        if (base.replacements.length >= LIMITS.MAX_REPLACEMENTS) break;
      }
    }
    const groups = [
      ["shouting", "threshold", LIMITS.SHOUTING_THRESHOLD_MIN, LIMITS.SHOUTING_THRESHOLD_MAX],
      ["maxWords", "value", 1, LIMITS.MAX_WORDS_MAX],
      ["minWords", "value", LIMITS.MIN_WORDS_MIN, LIMITS.MAX_WORDS_MAX],
      ["maxCharsPerWord", "value", LIMITS.MAX_CHARS_PER_WORD_MIN, LIMITS.MAX_CHARS_PER_WORD_MAX]
    ];
    for (const [group, field, min, max] of groups) {
      const raw = input[group];
      if (!isObject(raw)) continue;
      if (typeof raw.enabled === "boolean") base[group].enabled = raw.enabled;
      if (typeof raw[field] === "number" && Number.isSafeInteger(raw[field])) {
        base[group][field] = Math.max(min, Math.min(max, raw[field]));
      }
    }
    if (base.minWords.enabled && base.maxWords.enabled &&
        base.minWords.value > base.maxWords.value) {
      base.minWords.enabled = false;
    }
    return base;
  }

  // ---- Normalisation -------------------------------------------------------

  const FORMAT_CHARS = /[\u200B-\u200F\u202A-\u202E\u2060\uFEFF\u00AD]/gu;
  const LEET = {
    "0": "o", "1": "i", "2": "z", "3": "e", "4": "a", "5": "s",
    "6": "g", "7": "t", "8": "b", "9": "g", "@": "a", "$": "s"
  };

  function collapseRepeats(value) {
    const chars = Array.from(String(value || ""));
    let out = "";
    let previous = null;
    for (const ch of chars) {
      if (ch !== previous) out += ch;
      previous = ch;
    }
    return out;
  }

  function normaliseWord(raw) {
    let value = String(raw == null ? "" : raw).replace(FORMAT_CHARS, "");
    try { value = value.normalize("NFKD"); } catch {}
    value = value.toLowerCase();
    value = value.replace(/\p{M}+/gu, "");
    value = value.replace(/[^\p{L}\p{N}]/gu, "");
    let mapped = "";
    for (const ch of Array.from(value)) mapped += LEET[ch] || ch;
    return mapped;
  }

  function normaliseText(raw) {
    return normaliseWord(raw);
  }

  // ---- Tokenising ----------------------------------------------------------

  const TOKEN_PATTERN = /[\p{L}\p{N}]+(?:['\u2019][\p{L}\p{N}]+)*/gu;

  function tokenize(text) {
    const source = String(text == null ? "" : text);
    const tokens = [];
    TOKEN_PATTERN.lastIndex = 0;
    let match;
    while ((match = TOKEN_PATTERN.exec(source))) {
      const raw = match[0];
      const norm = normaliseWord(raw);
      if (!norm) continue;
      tokens.push({
        raw,
        start: match.index,
        end: match.index + raw.length,
        norm,
        collapsed: collapseRepeats(norm)
      });
    }
    return { source, tokens };
  }

  function buildSegments(source, tokens) {
    const segments = tokens.map((token, index) => ({
      tokenStart: index,
      tokenEnd: index + 1,
      start: token.start,
      end: token.end,
      norm: token.norm,
      collapsed: token.collapsed
    }));

    function pushCluster(startIndex, endIndex) {
      if (endIndex <= startIndex) return;
      const first = tokens[startIndex];
      const last = tokens[endIndex - 1];
      const combinedRaw = tokens.slice(startIndex, endIndex).map(token => token.raw).join("");
      const norm = normaliseWord(combinedRaw);
      segments.push({
        tokenStart: startIndex,
        tokenEnd: endIndex,
        start: first.start,
        end: last.end,
        norm,
        collapsed: collapseRepeats(norm)
      });
    }

    // Runs of single-character tokens: "f o r b i d d e n".
    let index = 0;
    while (index < tokens.length) {
      if (codePointLength(tokens[index].raw) !== 1) { index += 1; continue; }
      let end = index + 1;
      while (end < tokens.length && codePointLength(tokens[end].raw) === 1) end += 1;
      if (end - index >= 2) pushCluster(index, end);
      index = end;
    }

    // Adjacent tokens separated only by punctuation or hyphens with no space:
    // "f-o-r-b-i-d-d-e-n", "for-bidden", "f.o.r.b.i.d.d.e.n".
    index = 0;
    while (index < tokens.length) {
      let end = index + 1;
      while (end < tokens.length) {
        const between = source.slice(tokens[end - 1].end, tokens[end].start);
        if (!between || /\s/u.test(between)) break;
        end += 1;
      }
      if (end - index >= 2) pushCluster(index, end);
      index = end;
    }

    // Small sliding windows across adjacent tokens catch split obfuscation
    // such as "for bidden" or "for  bidden" without matching substrings
    // inside unrelated single words ("class" never matches "ass").
    for (let start = 0; start < tokens.length; start += 1) {
      for (let count = 2; count <= 4 && start + count <= tokens.length; count += 1) {
        const first = tokens[start];
        const last = tokens[start + count - 1];
        if (last.end - first.start > 80) break;
        pushCluster(start, start + count);
      }
    }
    return segments;
  }

  function levenshteinWithin(a, b, maxDistance) {
    if (a === b) return 0;
    const left = Array.from(a);
    const right = Array.from(b);
    if (Math.abs(left.length - right.length) > maxDistance) return maxDistance + 1;
    if (!left.length) return right.length;
    if (!right.length) return left.length;
    // Common prefix/suffix removal does not change edit distance. It makes
    // same-family entries (for example blockedwordax0 vs blockedwordbx1)
    // compare only their short differing middle with a banded DP.
    let prefix = 0;
    const shortest = Math.min(left.length, right.length);
    while (prefix < shortest && left[prefix] === right[prefix]) prefix += 1;
    if (prefix === left.length || prefix === right.length) {
      return Math.abs(left.length - right.length);
    }
    let leftEnd = left.length;
    let rightEnd = right.length;
    while (leftEnd > prefix && rightEnd > prefix &&
           left[leftEnd - 1] === right[rightEnd - 1]) {
      leftEnd -= 1;
      rightEnd -= 1;
    }
    const leftLength = leftEnd - prefix;
    const rightLength = rightEnd - prefix;
    if (Math.abs(leftLength - rightLength) > maxDistance) return maxDistance + 1;
    if (!leftLength) return rightLength;
    if (!rightLength) return leftLength;
    const unreachable = maxDistance + 1;
    let previous = new Array(rightLength + 1).fill(unreachable);
    for (let j = 0; j <= Math.min(rightLength, maxDistance); j += 1) previous[j] = j;
    for (let i = 1; i <= leftLength; i += 1) {
      const current = new Array(rightLength + 1).fill(unreachable);
      if (i <= maxDistance) current[0] = i;
      let rowMin = current[0];
      const startJ = Math.max(1, i - maxDistance);
      const endJ = Math.min(rightLength, i + maxDistance);
      const leftChar = left[prefix + i - 1];
      for (let j = startJ; j <= endJ; j += 1) {
        const cost = leftChar === right[prefix + j - 1] ? 0 : 1;
        const deletion = previous[j] + 1;
        const insertion = current[j - 1] + 1;
        const substitution = previous[j - 1] + cost;
        const value = Math.min(deletion, insertion, substitution);
        current[j] = value;
        if (value < rowMin) rowMin = value;
      }
      if (rowMin > maxDistance) return maxDistance + 1;
      previous = current;
    }
    return previous[rightLength];
  }

  // Conservative tolerance: exact, repeated-character collapse for words of
  // 4+ normalised letters, and one/two edits only for long entries that also
  // share the first letter. Short entries never use fuzzy matching.
  function matchesNormalised(candidate, rule) {
    if (candidate.norm === rule.norm) return true;
    if (rule.collapsed.length >= 4 && candidate.collapsed === rule.collapsed) return true;
    if (rule.collapsed.length >= 6 &&
        candidate.norm.charAt(0) === rule.norm.charAt(0) &&
        candidate.norm.charAt(0) === rule.collapsed.charAt(0)) {
      const maxDistance = rule.collapsed.length >= 12 ? 2 : 1;
      return levenshteinWithin(candidate.collapsed, rule.collapsed, maxDistance) <= maxDistance;
    }
    return false;
  }

  function compileRule(raw) {
    const tokenised = tokenize(raw);
    const parts = tokenised.tokens.map(token => ({
      norm: token.norm,
      collapsed: token.collapsed
    }));
    if (!parts.length) return null;
    const norm = parts.map(part => part.norm).join("");
    return {
      raw: String(raw),
      parts,
      tokenCount: parts.length,
      norm,
      collapsed: parts.map(part => part.collapsed).join("")
    };
  }

  function compileRules(list) {
    const compiled = [];
    for (const raw of list || []) {
      const rule = compileRule(raw);
      if (rule) compiled.push(rule);
    }
    return compiled;
  }

  function compileReplacements(list) {
    const compiled = [];
    (list || []).forEach((entry, order) => {
      if (!entry || typeof entry !== "object") return;
      const rule = compileRule(entry.from);
      if (!rule) return;
      const mode = entry.mode === "every" ? "every" : "chance";
      const chance = typeof entry.chance === "number" && Number.isFinite(entry.chance)
        ? Math.max(LIMITS.REPLACEMENT_CHANCE_MIN,
          Math.min(LIMITS.REPLACEMENT_CHANCE_MAX, Math.round(entry.chance)))
        : LIMITS.DEFAULT_REPLACEMENT_CHANCE;
      const everyN = typeof entry.everyN === "number" && Number.isFinite(entry.everyN)
        ? Math.max(LIMITS.REPLACEMENT_EVERY_N_MIN,
          Math.min(LIMITS.REPLACEMENT_EVERY_N_MAX, Math.round(entry.everyN)))
        : LIMITS.DEFAULT_REPLACEMENT_EVERY_N;
      compiled.push({
        ...rule, from: entry.from, to: entry.to, order, mode, chance, everyN
      });
    });
    // Longer source entries take precedence regardless of rule order.
    compiled.sort((a, b) => (b.norm.length - a.norm.length) || (a.order - b.order));
    return compiled;
  }

  // Deterministic per-occurrence random value for chance replacements. The
  // same seed (for example a Forced Speech operation ID) always gives the same
  // decision for the same rule and occurrence, so a transport retry cannot
  // change a transformed message.
  let fallbackSeedCounter = 0;
  function createFallbackSeed() {
    fallbackSeedCounter += 1;
    return "auto:" + Date.now().toString(36) + ":" + fallbackSeedCounter.toString(36) +
      ":" + Math.random().toString(36).slice(2);
  }

  function resolveSeed(options) {
    if (typeof options === "string" && options) return options;
    if (isObject(options) && typeof options.seed === "string" && options.seed) {
      return options.seed;
    }
    return createFallbackSeed();
  }

  function hashSeed(value) {
    const text = String(value);
    let hash = 2166136261 >>> 0;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    hash ^= hash >>> 16;
    hash = Math.imul(hash, 2246822507) >>> 0;
    hash ^= hash >>> 13;
    hash = Math.imul(hash, 3266489909) >>> 0;
    hash ^= hash >>> 16;
    return hash >>> 0;
  }

  function deterministicUnit(seed, ruleKey, occurrenceIndex) {
    return hashSeed(String(seed) + "|" + String(ruleKey) + "|" + String(occurrenceIndex)) / 4294967296;
  }

  function replacementRuleKey(rule) {
    return String(rule.order) + ":" + String(rule.from).toLocaleLowerCase();
  }

  function pushIndex(map, key, index) {
    let list = map.get(key);
    if (!list) map.set(key, list = []);
    list.push(index);
  }

  function buildCandidateIndex(items) {
    const exact = new Map();
    const collapsed = new Map();
    const fuzzy = new Map();
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const norm = item && item.norm || "";
      if (!norm) continue;
      pushIndex(exact, norm, index);
      const collapsedNorm = item.collapsed || "";
      if (collapsedNorm) {
        pushIndex(collapsed, collapsedNorm, index);
        // Fuzzy matching is only attempted for long entries that share the
        // same first letter; adjacent lengths only can be within 1-2 edits.
        pushIndex(fuzzy, collapsedNorm.charAt(0) + "|" + collapsedNorm.length, index);
      }
    }
    return { exact, collapsed, fuzzy };
  }

  function prepareText(text) {
    const { source, tokens } = tokenize(text);
    const segments = tokens.length ? buildSegments(source, tokens) : [];
    return {
      source,
      tokens,
      segments,
      tokenIndex: buildCandidateIndex(tokens),
      segmentIndex: buildCandidateIndex(segments)
    };
  }

  function addIndexedCandidate(candidates, map, key) {
    const list = map.get(key);
    if (!list) return;
    for (const index of list) candidates.add(index);
  }

  // Every candidate that matchesNormalised could possibly accept is returned
  // here in ascending position order. matchesNormalised still performs the
  // exact final check, so tolerances and false-positive protection are intact.
  function candidateIndicesForPart(part, index) {
    const candidates = new Set();
    addIndexedCandidate(candidates, index.exact, part.norm);
    const collapsedNorm = part.collapsed || "";
    if (collapsedNorm.length >= 4) {
      addIndexedCandidate(candidates, index.collapsed, collapsedNorm);
    }
    if (collapsedNorm.length >= 6 &&
        part.norm.charAt(0) === collapsedNorm.charAt(0)) {
      const maxDistance = collapsedNorm.length >= 12 ? 2 : 1;
      const first = collapsedNorm.charAt(0);
      for (let length = Math.max(1, collapsedNorm.length - maxDistance);
           length <= collapsedNorm.length + maxDistance; length += 1) {
        addIndexedCandidate(candidates, index.fuzzy, first + "|" + length);
      }
    }
    if (candidates.size <= 1) return [...candidates];
    return [...candidates].sort((a, b) => a - b);
  }

  function findMatchesPrepared(prepared, rules) {
    if (!rules || !rules.length || !prepared.tokens.length) return [];
    const { tokens, segments, tokenIndex, segmentIndex } = prepared;
    const matches = [];
    for (const rule of rules) {
      if (rule.tokenCount === 1) {
        const part = rule.parts[0];
        const candidates = candidateIndicesForPart(part, segmentIndex);
        for (const index of candidates) {
          const segment = segments[index];
          if (matchesNormalised(segment, part)) {
            matches.push({
              rule,
              start: segment.start,
              end: segment.end,
              tokenStart: segment.tokenStart,
              tokenEnd: segment.tokenEnd
            });
          }
        }
      } else {
        const firstPart = rule.parts[0];
        const candidates = candidateIndicesForPart(firstPart, tokenIndex);
        for (const i of candidates) {
          if (i + rule.tokenCount > tokens.length) continue;
          let all = true;
          for (let k = 1; k < rule.tokenCount; k += 1) {
            if (!matchesNormalised(tokens[i + k], rule.parts[k])) { all = false; break; }
          }
          if (all) {
            matches.push({
              rule,
              start: tokens[i].start,
              end: tokens[i + rule.tokenCount - 1].end,
              tokenStart: i,
              tokenEnd: i + rule.tokenCount
            });
          }
        }
      }
    }
    // Deduplicate matches that cover the same range for the same rule.
    const seen = new Set();
    return matches.filter(match => {
      const key = match.rule.raw + ":" + match.start + ":" + match.end;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function findMatches(text, rules) {
    if (!rules || !rules.length) return [];
    return findMatchesPrepared(prepareText(text), rules);
  }

  function findBlockedRulePrepared(prepared, compiledBlocked) {
    const matches = findMatchesPrepared(prepared, compiledBlocked);
    if (!matches.length) return null;
    matches.sort((a, b) => a.start - b.start || (b.rule.norm.length - a.rule.norm.length));
    return matches[0];
  }

  function findBlockedRule(text, compiledBlocked) {
    if (!compiledBlocked || !compiledBlocked.length) return null;
    return findBlockedRulePrepared(prepareText(text), compiledBlocked);
  }

  // ---- Case-preserving replacement ----------------------------------------

  function applyCase(matched, replacement) {
    const letters = String(matched || "").replace(/[^\p{L}]/gu, "");
    if (!letters) return replacement;
    const upper = letters.toUpperCase();
    const lower = letters.toLowerCase();
    if (letters.length > 1 && letters === upper && letters !== lower) {
      return replacement.toUpperCase();
    }
    if (letters[0] === upper[0] && letters.slice(1) === lower.slice(1)) {
      return replacement.charAt(0).toUpperCase() + replacement.slice(1);
    }
    return replacement;
  }

  // Replacement selection happens after overlap resolution (longest/earliest/
  // rule order), so probability and Every-N only see eligible applied
  // occurrences. options: { seed?, counters? }. When counters is a Map,
  // Every-N counters are updated for each eligible occurrence (even when that
  // occurrence is not replaced); chance rules never touch counters.
  function replaceWithRulesPrepared(prepared, compiledReplacements, options = {}) {
    const source = prepared.source;
    const matches = findMatchesPrepared(prepared, compiledReplacements);
    if (!matches.length) {
      return { text: source, changes: [], conflicts: [] };
    }
    const seed = resolveSeed(options);
    // Longest source first, then earliest, then rule order.
    matches.sort((a, b) =>
      a.start - b.start ||
      (b.end - b.start) - (a.end - a.start) ||
      (b.rule.norm.length - a.rule.norm.length) ||
      (a.rule.order - b.rule.order)
    );
    const eligible = [];
    const conflicts = [];
    let lastEnd = -1;
    for (const match of matches) {
      if (match.start < lastEnd) {
        const previous = eligible[eligible.length - 1];
        if (previous && previous.start === match.start && previous.end === match.end &&
            previous.rule.to !== match.rule.to) {
          conflicts.push({
            text: source.slice(match.start, match.end),
            kept: previous.rule.from,
            skipped: match.rule.from
          });
        }
        continue;
      }
      eligible.push(match);
      lastEnd = match.end;
    }
    const counterTarget = options && options.counters instanceof Map
      ? options.counters : null;
    const nextCounters = counterTarget ? new Map(counterTarget) : null;
    const occurrenceByRule = new Map();
    const changes = [];
    for (const match of eligible) {
      const rule = match.rule;
      const ruleKey = replacementRuleKey(rule);
      const occurrenceIndex = occurrenceByRule.get(ruleKey) || 0;
      occurrenceByRule.set(ruleKey, occurrenceIndex + 1);
      let replace = true;
      if (rule.mode === "every") {
        const total = (nextCounters ? (nextCounters.get(ruleKey) || 0) : 0) + 1;
        if (nextCounters) nextCounters.set(ruleKey, total);
        replace = total % rule.everyN === 0;
      } else if (rule.chance <= 0) {
        replace = false;
      } else if (rule.chance < 100) {
        replace = deterministicUnit(seed, ruleKey, occurrenceIndex) < rule.chance / 100;
      }
      if (replace) changes.push(match);
    }
    if (counterTarget && nextCounters && options.commit !== false) {
      counterTarget.clear();
      for (const [key, value] of nextCounters) counterTarget.set(key, value);
    }
    let output = source;
    const applied = [];
    for (let i = changes.length - 1; i >= 0; i -= 1) {
      const match = changes[i];
      const originalText = output.slice(match.start, match.end);
      const replacement = applyCase(originalText, match.rule.to);
      output = output.slice(0, match.start) + replacement + output.slice(match.end);
      applied.unshift({
        start: match.start,
        end: match.end,
        original: source.slice(match.start, match.end),
        replacement,
        from: match.rule.from,
        to: match.rule.to
      });
    }
    return { text: output, changes: applied, conflicts };
  }

  function replaceWithRules(text, compiledReplacements, options = {}) {
    if (!compiledReplacements || !compiledReplacements.length) {
      const source = String(text == null ? "" : text);
      return { text: source, changes: [], conflicts: [] };
    }
    return replaceWithRulesPrepared(prepareText(text), compiledReplacements, options);
  }

  // ---- Word and character counting ----------------------------------------

  function wordPieces(text) {
    const source = String(text == null ? "" : text);
    const found = source.match(/\S+/gu);
    return found ? found : [];
  }

  function hasWordContent(value) {
    return /[\p{L}\p{N}]/u.test(String(value || ""));
  }

  // A word is a whitespace-separated token that contains at least one letter
  // or number. Hyphenated expressions count as one word; emoji-only tokens
  // and punctuation-only tokens are not words.
  function countWords(text) {
    let count = 0;
    for (const piece of wordPieces(text)) {
      if (hasWordContent(piece)) count += 1;
    }
    return count;
  }

  let segmenter = null;
  try {
    if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
      segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    }
  } catch { segmenter = null; }

  function graphemeLength(value) {
    const text = String(value || "");
    if (!text) return 0;
    if (segmenter) {
      let count = 0;
      for (const _item of segmenter.segment(text)) count += 1;
      return count;
    }
    return Array.from(text).length;
  }

  // Surrounding punctuation and symbols are stripped. Hyphens split a
  // hyphenated expression into checked components.
  function wordSegments(text) {
    const segments = [];
    for (const piece of wordPieces(text)) {
      const parts = piece.split(/[-\u2010-\u2015\u2212]/u);
      for (const part of parts) {
        const cleaned = part
          .replace(/^[^\p{L}\p{N}\p{M}]+/u, "")
          .replace(/[^\p{L}\p{N}\p{M}]+$/u, "");
        if (cleaned && hasWordContent(cleaned)) segments.push(cleaned);
      }
    }
    return segments;
  }

  function maxWordLength(text) {
    let max = 0;
    for (const segment of wordSegments(text)) {
      const length = graphemeLength(segment);
      if (length > max) max = length;
    }
    return max;
  }

  // ---- Shouting ------------------------------------------------------------

  function shoutingStats(text, thresholdPercent) {
    const threshold = Number.isFinite(thresholdPercent)
      ? thresholdPercent : DEFAULT_SHOUTING_THRESHOLD;
    const { tokens } = tokenize(text);
    let totalLetters = 0;
    let upperLetters = 0;
    let countedWords = 0;
    for (const token of tokens) {
      const letters = Array.from(token.raw).filter(ch => /\p{L}/u.test(ch));
      if (!letters.length) continue;
      const upper = letters.filter(ch => ch === ch.toUpperCase() && ch !== ch.toLowerCase());
      const allUpper = upper.length === letters.length;
      // Ignore short acronyms like UK, ID or OK.
      if (allUpper && letters.length <= 3) continue;
      totalLetters += letters.length;
      upperLetters += upper.length;
      countedWords += 1;
    }
    const ratio = totalLetters > 0 ? (upperLetters / totalLetters) * 100 : 0;
    return {
      threshold,
      totalLetters,
      upperLetters,
      ratio,
      countedWords,
      shouting: totalLetters >= 4 && upperLetters >= 3 && ratio >= threshold
    };
  }

  function isShouting(text, thresholdPercent) {
    return shoutingStats(text, thresholdPercent).shouting;
  }

  // ---- Feedback wording ----------------------------------------------------

  function feedbackFor(reason, playerName, value) {
    const name = String(playerName || "Puppet");
    if (reason === "blocked-word") {
      return name + " tried to use a word forbidden by their Puppeteer.";
    }
    if (reason === "shouting") {
      return name + "'s Puppeteer forbids shouting.";
    }
    if (reason === "maxWords") {
      return name + "'s Puppeteer forbids messages longer than " + value + " words.";
    }
    if (reason === "minWords") {
      return name + "'s Puppeteer requires messages to contain at least " + value + " words.";
    }
    if (reason === "maxCharsPerWord") {
      return name + "'s Puppeteer forbids words longer than " + value + " characters.";
    }
    return name + "'s Puppeteer forbids that message.";
  }

  // ---- Forced speech validation -------------------------------------------

  function validateForcedMessage(input, maxLength) {
    if (typeof input !== "string") {
      return { ok: false, code: "INVALID_MESSAGE", error: "The message must be text." };
    }
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(input)) {
      return { ok: false, code: "INVALID_MESSAGE", error: "The message contains unsupported control characters." };
    }
    const text = input.replace(/[\r\n\t]+/g, " ").replace(/\s+/gu, " ").trim();
    if (!text) {
      return { ok: false, code: "INVALID_MESSAGE", error: "The message cannot be empty." };
    }
    if (/^[\/.!\*\(\[]/u.test(text) || /^[(（]/u.test(text)) {
      return {
        ok: false,
        code: "UNSUPPORTED_SYNTAX",
        error: "Forced Speech sends ordinary room chat only. Commands, emotes and OOC syntax are not allowed."
      };
    }
    const limit = Number.isSafeInteger(maxLength) && maxLength > 0
      ? maxLength : LIMITS.DEFAULT_CHAT_LENGTH;
    if (text.length > limit) {
      return {
        ok: false,
        code: "MESSAGE_TOO_LONG",
        error: "The message cannot exceed " + limit + " characters."
      };
    }
    return { ok: true, text };
  }

  // ---- Compiled engine -----------------------------------------------------

  function createEngine(rawConfig) {
    const config = sanitiseConfig(rawConfig);
    const blocked = compileRules(config.blockedWords);
    const replacements = compileReplacements(config.replacements);
    // Bounded per-engine cache of tokenised/segmented message input. A new
    // engine is created whenever settings change, so stale rules can never be
    // reused across configs or accounts.
    const PREPARED_CACHE_LIMIT = 16;
    const preparedCache = new Map();
    // Every-N counters are scoped to this Puppet engine instance and one rule.
    // They reset when a new config is applied/cleared, on Puppet cleanup or
    // reload, and when the tether reset recreates the runtime. Duplicate
    // Forced Speech operations return the cached result before reaching here.
    const counters = new Map();

    function getPrepared(text) {
      if (typeof text !== "string") return prepareText(text);
      const cached = preparedCache.get(text);
      if (cached) {
        preparedCache.delete(text);
        preparedCache.set(text, cached);
        return cached;
      }
      const prepared = prepareText(text);
      if (preparedCache.size >= PREPARED_CACHE_LIMIT) {
        preparedCache.delete(preparedCache.keys().next().value);
      }
      preparedCache.set(text, prepared);
      return prepared;
    }

    function applyReplacements(text, options = {}) {
      return replaceWithRulesPrepared(getPrepared(text), replacements, {
        seed: resolveSeed(options),
        counters,
        commit: true
      });
    }

    function findBlocked(text) {
      if (!blocked.length) return null;
      return findBlockedRulePrepared(getPrepared(text), blocked);
    }

    function snapshotCounters() {
      return new Map(counters);
    }

    function restoreCounters(snapshot) {
      counters.clear();
      if (!(snapshot instanceof Map)) return;
      for (const [key, value] of snapshot) counters.set(key, value);
    }

    function evaluate(text, options = {}) {
      const source = String(text == null ? "" : text);
      const prepared = getPrepared(source);
      const savedCounters = new Map(counters);
      const replaced = replaceWithRulesPrepared(prepared, replacements, {
        seed: resolveSeed(options),
        counters,
        commit: true
      });
      const transformed = replaced.text;
      function restoreCounters() {
        counters.clear();
        for (const [key, value] of savedCounters) counters.set(key, value);
      }
      const counts = {
        words: countWords(transformed),
        maxWordLength: maxWordLength(transformed)
      };
      const base = {
        output: transformed,
        changes: replaced.changes,
        conflicts: replaced.conflicts,
        counts
      };
      const blockedMatch = blocked.length
        ? findBlockedRulePrepared(getPrepared(transformed), blocked) : null;
      if (blockedMatch) {
        restoreCounters();
        return {
          ...base, ok: false, reason: "blocked-word",
          value: blockedMatch.rule.raw, rule: blockedMatch.rule.raw
        };
      }
      if (config.shouting.enabled &&
          isShouting(transformed, config.shouting.threshold)) {
        restoreCounters();
        return { ...base, ok: false, reason: "shouting", value: config.shouting.threshold };
      }
      if (config.maxWords.enabled && counts.words > config.maxWords.value) {
        restoreCounters();
        return { ...base, ok: false, reason: "maxWords", value: config.maxWords.value };
      }
      if (config.minWords.enabled && counts.words < config.minWords.value) {
        restoreCounters();
        return { ...base, ok: false, reason: "minWords", value: config.minWords.value };
      }
      if (config.maxCharsPerWord.enabled &&
          counts.maxWordLength > config.maxCharsPerWord.value) {
        restoreCounters();
        return { ...base, ok: false, reason: "maxCharsPerWord", value: config.maxCharsPerWord.value };
      }
      return { ...base, ok: true, reason: null, value: null };
    }

    return Object.freeze({
      config: clone(config),
      evaluate,
      applyReplacements,
      findBlocked,
      snapshotCounters,
      restoreCounters
    });
  }

  // Expose pure helpers used by both the executor and the control workspace.
  ROOT.PuppetClientSpeechRules = Object.freeze({
    LIMITS,
    DEFAULT_SHOUTING_THRESHOLD,
    REPLACEMENT_MODES,
    defaultConfig,
    validateConfig,
    sanitiseConfig,
    normaliseWord,
    normaliseText,
    collapseRepeats,
    tokenize,
    matchesNormalised,
    compileRules,
    compileReplacements,
    findMatches,
    findBlockedRule,
    replaceWithRules,
    applyCase,
    countWords,
    wordPieces,
    wordSegments,
    graphemeLength,
    maxWordLength,
    shoutingStats,
    isShouting,
    feedbackFor,
    validateForcedMessage,
    createEngine
  });

  console.info("[Puppet Client Speech Rules] Shared speech rule engine ready.");
})();

/* ===== Puppet Client source: Features/Text-Overlay-Shared.js ===== */
/* Puppet Client Text Overlay shared schema and rendering maths.
 * Loaded before the Text Overlay executor and control so both sides validate,
 * default and render the same overlay configuration without duplicate logic.
 */
(() => {
  "use strict";

  const ROOT = window;
  const FONTS = Object.freeze({
    system: "system-ui, -apple-system, Segoe UI, sans-serif",
    arial: "Arial, Helvetica, sans-serif",
    serif: 'Georgia, "Times New Roman", serif',
    mono: '"Courier New", monospace',
    rounded: '"Trebuchet MS", Arial, sans-serif'
  });
  const POSITIONS = Object.freeze({
    "top-left": [7, 7],
    "top-center": [50, 7],
    "top-right": [93, 7],
    "middle-left": [7, 50],
    center: [50, 50],
    "middle-right": [93, 50],
    "bottom-left": [7, 93],
    "bottom-center": [50, 93],
    "bottom-right": [93, 93]
  });
  const WEIGHTS = Object.freeze({ normal: "400", semibold: "600", bold: "800" });
  const ALIGNMENTS = Object.freeze(["auto", "left", "center", "right"]);
  const EFFECTS = Object.freeze(["none", "shadow", "outline"]);
  const MAX_TEXT_CHARS = 280;
  const MAX_CONFIG_CHARS = 1600;
  const MAX_OVERLAYS = 20;
  const MAX_COLLECTION_CHARS = 12000;
  const INSTANCE_ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
  const MAX_WATERMARK_TEXT_CHARS = 120;
  const MAX_WATERMARK_CONFIG_CHARS = 800;
  const RANGES = Object.freeze({
    fontSize: [1, 10],
    offsetX: [-20, 20],
    offsetY: [-20, 20],
    opacity: [10, 100],
    lineHeight: [1, 2],
    letterSpacing: [0, 12],
    maxWidth: [30, 100],
    bg: [0, 80]
  });
  const WATERMARK_RANGES = Object.freeze({
    fontSize: [1, 15],
    opacity: [1, 100],
    angle: [-90, 90],
    spacingX: [10, 100],
    spacingY: [5, 60],
    offsetX: [-50, 50],
    offsetY: [-50, 50]
  });

  const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

  function defaults() {
    return {
      enabled: false,
      text: "",
      color: "#ffffff",
      font: "system",
      fontSize: 4,
      position: "center",
      offsetX: 0,
      offsetY: 0,
      opacity: 100,
      weight: "semibold",
      align: "auto",
      lineHeight: 1.2,
      letterSpacing: 0,
      maxWidth: 90,
      effect: "none",
      bg: 0
    };
  }

  function clampNumber(value, key, fallback, decimals) {
    const range = RANGES[key];
    if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
    const clamped = Math.max(range[0], Math.min(range[1], value));
    const factor = Math.pow(10, decimals);
    return Math.round(clamped * factor) / factor;
  }

  function pickEnum(value, allowed, fallback) {
    return typeof value === "string" && allowed.includes(value) ? value : fallback;
  }

  // Advanced fields use the default when a value is missing or out of range.
  function safeRange(value, key, fallback, decimals) {
    const range = RANGES[key];
    if (typeof value !== "number" || !Number.isFinite(value) ||
        value < range[0] || value > range[1]) return fallback;
    const factor = Math.pow(10, decimals);
    return Math.round(value * factor) / factor;
  }

  // Lenient sanitising for stored state and incoming remote payloads.
  // Every missing or invalid advanced value becomes a safe default.
  function sanitiseOverlay(value) {
    const base = defaults();
    if (!value || typeof value !== "object" || Array.isArray(value)) return base;

    const text = typeof value.text === "string" && Array.from(value.text).length <= MAX_TEXT_CHARS
      ? value.text : "";
    const color = typeof value.color === "string" && /^#[0-9a-f]{6}$/i.test(value.color)
      ? value.color.toLowerCase() : base.color;
    const font = typeof value.font === "string" && own(FONTS, value.font) ? value.font : base.font;
    const position = typeof value.position === "string" && own(POSITIONS, value.position)
      ? value.position : base.position;

    return {
      enabled: value.enabled === true && text.trim().length > 0,
      text,
      color,
      font,
      fontSize: clampNumber(value.fontSize, "fontSize", base.fontSize, 2),
      position,
      offsetX: Math.round(clampNumber(value.offsetX, "offsetX", base.offsetX, 0)),
      offsetY: Math.round(clampNumber(value.offsetY, "offsetY", base.offsetY, 0)),
      opacity: Math.round(safeRange(value.opacity, "opacity", base.opacity, 0)),
      weight: pickEnum(value.weight, Object.keys(WEIGHTS), base.weight),
      align: pickEnum(value.align, ALIGNMENTS, base.align),
      lineHeight: safeRange(value.lineHeight, "lineHeight", base.lineHeight, 2),
      letterSpacing: safeRange(value.letterSpacing, "letterSpacing", base.letterSpacing, 1),
      maxWidth: Math.round(safeRange(value.maxWidth, "maxWidth", base.maxWidth, 0)),
      effect: pickEnum(value.effect, EFFECTS, base.effect),
      bg: Math.round(safeRange(value.bg, "bg", base.bg, 0))
    };
  }

  // Strict normalising for outbound configurations. Core fields must be
  // valid; advanced fields fall back to safe defaults when absent or invalid.
  function normaliseOverlay(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    if (typeof value.enabled !== "boolean" || typeof value.text !== "string" ||
        Array.from(value.text).length > MAX_TEXT_CHARS) return null;
    if (value.enabled && !value.text.trim()) return null;
    if (typeof value.color !== "string" || !/^#[0-9a-f]{6}$/i.test(value.color)) return null;
    if (typeof value.font !== "string" || !own(FONTS, value.font)) return null;
    if (typeof value.position !== "string" || !own(POSITIONS, value.position)) return null;
    const strictNumber = (key) => {
      const range = RANGES[key];
      return typeof value[key] === "number" && Number.isFinite(value[key]) &&
        value[key] >= range[0] && value[key] <= range[1];
    };
    if (!strictNumber("fontSize") || !Number.isInteger(value.offsetX) ||
        value.offsetX < -20 || value.offsetX > 20 ||
        !Number.isInteger(value.offsetY) ||
        value.offsetY < -20 || value.offsetY > 20) return null;

    const state = sanitiseOverlay(value);
    state.enabled = value.enabled;
    state.text = value.text;
    state.color = value.color.toLowerCase();
    state.font = value.font;
    state.fontSize = value.fontSize;
    state.position = value.position;
    state.offsetX = value.offsetX;
    state.offsetY = value.offsetY;
    return JSON.stringify(state).length <= MAX_CONFIG_CHARS ? state : null;
  }

  // ---- Multiple overlay instances ---------------------------------------

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function validInstanceId(value) {
    return typeof value === "string" && INSTANCE_ID_PATTERN.test(value);
  }

  function configWithoutId(instance) {
    const config = { ...instance };
    delete config.id;
    return config;
  }

  // Canonical state keeps the legacy top-level fields (mirroring the first
  // instance) so old readers and saved overlays stay compatible while
  // `overlays` is the authoritative list of independent instances.
  function buildOverlayState(instances) {
    const list = (instances || []).map(item => ({ id: item.id, ...configWithoutId(item) }));
    const base = defaults();
    const first = list.length ? configWithoutId(list[0]) : base;
    return {
      ...base,
      ...first,
      enabled: list.some(item => item.enabled === true),
      overlays: list
    };
  }

  function sanitiseOverlays(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const clean = [];
    for (const item of list) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      if (!validInstanceId(item.id) || seen.has(item.id)) continue;
      const config = sanitiseOverlay(item);
      if (!config.text.trim()) continue;
      seen.add(item.id);
      clean.push({ id: item.id, ...config, enabled: item.enabled === true && config.text.trim().length > 0 });
      if (clean.length >= MAX_OVERLAYS) break;
    }
    return clean;
  }

  // Strict validation for outbound instance lists. An empty list is valid and
  // means no overlay is active.
  function normaliseOverlays(list) {
    if (!Array.isArray(list) || list.length > MAX_OVERLAYS) return null;
    const seen = new Set();
    const clean = [];
    for (const item of list) {
      if (!item || typeof item !== "object" || Array.isArray(item)) return null;
      if (!validInstanceId(item.id) || seen.has(item.id)) return null;
      const config = normaliseOverlay(item);
      if (!config) return null;
      seen.add(item.id);
      clean.push({ id: item.id, ...config });
    }
    return JSON.stringify(clean).length <= MAX_COLLECTION_CHARS ? clean : null;
  }

  // Strict normalising for an outbound textOverlay.set payload. Legacy single
  // overlays are wrapped as the stable "primary" instance; multi payloads use
  // an `overlays` array of instances.
  function normaliseOverlayPayload(payload) {
    if (Array.isArray(payload)) {
      const list = normaliseOverlays(payload);
      if (!list) return null;
      const state = buildOverlayState(list);
      return JSON.stringify(state).length <= MAX_COLLECTION_CHARS + MAX_CONFIG_CHARS ? state : null;
    }
    if (!payload || typeof payload !== "object") return null;
    if (own(payload, "overlays")) {
      if (!Array.isArray(payload.overlays)) return null;
      const list = normaliseOverlays(payload.overlays);
      if (!list) return null;
      const state = buildOverlayState(list);
      return JSON.stringify(state).length <= MAX_COLLECTION_CHARS + MAX_CONFIG_CHARS ? state : null;
    }
    const single = normaliseOverlay(payload);
    if (!single) return null;
    const id = validInstanceId(payload.id) ? payload.id : "primary";
    return buildOverlayState([{ id, ...single }]);
  }

  // Lenient state conversion for stored state and remote replies. Supports
  // both the new `overlays` list and the legacy single-overlay object.
  function sanitiseOverlayState(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return buildOverlayState([]);
    if (Array.isArray(value.overlays)) {
      return buildOverlayState(sanitiseOverlays(value.overlays));
    }
    const config = sanitiseOverlay(value);
    if (config.enabled || config.text.trim()) {
      const id = validInstanceId(value.id) ? value.id : "primary";
      return buildOverlayState([{ id, ...config, enabled: config.enabled && config.text.trim().length > 0 }]);
    }
    return buildOverlayState([]);
  }

  // Two enabled overlays collide when their anchor coordinates are effectively
  // the same. Deliberate overlap is still allowed by editing positions later.
  function overlaysOverlap(a, b) {
    if (!a || !b || a.enabled === false || b.enabled === false) return false;
    const left = coordinates(a);
    const right = coordinates(b);
    return Math.abs(left.x - right.x) < 12 && Math.abs(left.y - right.y) < 8;
  }

  function coordinates(state) {
    const base = POSITIONS[state.position] || POSITIONS.center;
    const horizontal = state.position.endsWith("left") ? "left"
      : state.position.endsWith("right") ? "right" : "center";
    const vertical = state.position.startsWith("top-") ? "top"
      : state.position.startsWith("bottom-") ? "bottom" : "middle";
    const derivedAlign = horizontal === "left" ? "left" : horizontal === "right" ? "right" : "center";
    return {
      x: Math.max(2, Math.min(98, base[0] + state.offsetX)),
      y: Math.max(2, Math.min(98, base[1] + state.offsetY)),
      tx: horizontal === "left" ? "0%" : horizontal === "right" ? "-100%" : "-50%",
      ty: vertical === "top" ? "0%" : vertical === "bottom" ? "-100%" : "-50%",
      align: state.align && state.align !== "auto" ? state.align : derivedAlign
    };
  }

  function effectShadow(effect) {
    if (effect === "outline") {
      return "0 0 2px #000, 0 0 2px #000, 1px 1px 0 #000, -1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000";
    }
    if (effect === "shadow") return "0 2px 6px rgba(0,0,0,0.85)";
    return "none";
  }

  // Plain style values shared by the remote renderer and the local preview.
  function textStyles(state, viewportHeight, scale = 1) {
    const coords = coordinates(state);
    const height = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 900;
    const factor = Number.isFinite(scale) && scale > 0 ? scale : 1;
    const styles = {
      color: state.color,
      fontFamily: FONTS[state.font] || FONTS.system,
      fontWeight: WEIGHTS[state.weight] || WEIGHTS.semibold,
      fontSize: Math.max(1, height * state.fontSize / 100) + "px",
      lineHeight: String(state.lineHeight),
      letterSpacing: (state.letterSpacing * factor) + "px",
      opacity: String(state.opacity / 100),
      maxWidth: state.maxWidth + "%",
      textAlign: coords.align,
      textShadow: effectShadow(state.effect),
      backgroundColor: state.bg > 0 ? "rgba(0,0,0," + (state.bg / 100) + ")" : "transparent",
      padding: state.bg > 0 ? "0.12em 0.3em" : "0",
      borderRadius: state.bg > 0 ? "0.15em" : "0",
      whiteSpace: "pre-wrap",
      overflowWrap: "anywhere",
      pointerEvents: "none",
      userSelect: "none"
    };
    return { styles, coords };
  }

  function watermarkDefaults() {
    return {
      enabled: false,
      text: "",
      color: "#ffffff",
      fontSize: 4,
      opacity: 12,
      angle: -30,
      spacingX: 35,
      spacingY: 18,
      weight: "bold",
      effect: "none",
      offsetX: 0,
      offsetY: 0
    };
  }

  function safeWatermarkRange(value, key, fallback, decimals) {
    const range = WATERMARK_RANGES[key];
    if (typeof value !== "number" || !Number.isFinite(value) ||
        value < range[0] || value > range[1]) return fallback;
    const factor = Math.pow(10, decimals);
    return Math.round(value * factor) / factor;
  }

  // Lenient sanitising for stored watermark state and incoming remote replies.
  function sanitiseWatermark(value) {
    const base = watermarkDefaults();
    if (!value || typeof value !== "object" || Array.isArray(value)) return base;
    const text = typeof value.text === "string" && Array.from(value.text).length <= MAX_WATERMARK_TEXT_CHARS
      ? value.text : "";
    const color = typeof value.color === "string" && /^#[0-9a-f]{6}$/i.test(value.color)
      ? value.color.toLowerCase() : base.color;
    return {
      enabled: value.enabled === true && text.trim().length > 0,
      text,
      color,
      fontSize: safeWatermarkRange(value.fontSize, "fontSize", base.fontSize, 2),
      opacity: Math.round(safeWatermarkRange(value.opacity, "opacity", base.opacity, 0)),
      angle: Math.round(safeWatermarkRange(value.angle, "angle", base.angle, 0)),
      spacingX: Math.round(safeWatermarkRange(value.spacingX, "spacingX", base.spacingX, 0)),
      spacingY: Math.round(safeWatermarkRange(value.spacingY, "spacingY", base.spacingY, 0)),
      weight: pickEnum(value.weight, Object.keys(WEIGHTS), base.weight),
      effect: pickEnum(value.effect, EFFECTS, base.effect),
      offsetX: Math.round(safeWatermarkRange(value.offsetX, "offsetX", base.offsetX, 0)),
      offsetY: Math.round(safeWatermarkRange(value.offsetY, "offsetY", base.offsetY, 0))
    };
  }

  // Strict normalising for outbound watermark configuration.
  function normaliseWatermark(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    if (typeof value.enabled !== "boolean" || typeof value.text !== "string" ||
        Array.from(value.text).length > MAX_WATERMARK_TEXT_CHARS) return null;
    if (value.enabled && !value.text.trim()) return null;
    if (typeof value.color !== "string" || !/^#[0-9a-f]{6}$/i.test(value.color)) return null;
    const strict = (key) => {
      const range = WATERMARK_RANGES[key];
      return typeof value[key] === "number" && Number.isFinite(value[key]) &&
        value[key] >= range[0] && value[key] <= range[1];
    };
    if (!strict("fontSize") || !strict("opacity") || !strict("angle") ||
        !strict("spacingX") || !strict("spacingY")) return null;
    const state = sanitiseWatermark(value);
    state.enabled = value.enabled;
    state.text = value.text;
    state.color = value.color.toLowerCase();
    return JSON.stringify(state).length <= MAX_WATERMARK_CONFIG_CHARS ? state : null;
  }

  function escapeXml(value) {
    return String(value)
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  // One SVG tile repeated as a CSS background keeps the watermark to a single
  // non-interactive DOM layer. Values are generated from the validated config.
  function watermarkBackground(state, width, height) {
    const safeW = Number.isFinite(width) && width > 0 ? width : 1280;
    const safeH = Number.isFinite(height) && height > 0 ? height : 720;
    const tileW = Math.max(80, Math.round(safeW * state.spacingX / 100));
    const tileH = Math.max(40, Math.round(safeH * state.spacingY / 100));
    const fontSizePx = Math.max(8, Math.min(tileH * 0.9, safeH * state.fontSize / 100));
    const text = escapeXml(String(state.text || "").replace(/\s+/g, " ").trim());
    const weight = WEIGHTS[state.weight] || WEIGHTS.bold;
    let effectAttr = "";
    if (state.effect === "outline") {
      effectAttr = ' stroke="#000000" stroke-width="' +
        Math.max(1, Math.round(fontSizePx * 0.06)) + '" paint-order="stroke"';
    } else if (state.effect === "shadow") {
      effectAttr = ' filter="drop-shadow(2px 2px 3px #000000)"';
    }
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + tileW + '" height="' + tileH +
      '" viewBox="0 0 ' + tileW + ' ' + tileH + '">' +
      '<text x="50%" y="50%" text-anchor="middle" dominant-baseline="central" ' +
      'font-family="Arial, Helvetica, sans-serif" font-size="' + fontSizePx.toFixed(1) +
      '" font-weight="' + weight + '" fill="' + state.color + '"' + effectAttr + '>' + text + '</text></svg>';
    return {
      backgroundImage: 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")',
      backgroundRepeat: "repeat",
      backgroundSize: tileW + "px " + tileH + "px",
      backgroundPosition: Math.round(state.offsetX * safeW / 100) + "px " +
        Math.round(state.offsetY * safeH / 100) + "px"
    };
  }

  function watermarkStyles(state, width, height, zIndex) {
    return Object.assign({
      position: "fixed",
      left: "50%",
      top: "50%",
      width: "200vmax",
      height: "200vmax",
      transform: "translate(-50%,-50%) rotate(" + state.angle + "deg)",
      opacity: String(state.opacity / 100),
      pointerEvents: "none",
      userSelect: "none",
      overflow: "hidden",
      zIndex: String(Number.isFinite(zIndex) ? zIndex : 2147483200)
    }, watermarkBackground(state, width, height));
  }

  // Preview uses the exact same rendering maths as the applied watermark;
  // only the positioning context and layer size are adapted to the preview.
  function watermarkPreviewStyles(state, width, height) {
    return Object.assign(watermarkStyles(state, width, height, 0), {
      position: "absolute",
      left: "50%",
      top: "50%",
      width: "200%",
      height: "200%",
      transform: "translate(-50%,-50%) rotate(" + state.angle + "deg)",
      zIndex: "auto"
    });
  }

  ROOT.PuppetClientTextOverlayShared = Object.freeze({
    FONTS,
    POSITIONS,
    WEIGHTS,
    ALIGNMENTS,
    EFFECTS,
    MAX_TEXT_CHARS,
    MAX_CONFIG_CHARS,
    MAX_OVERLAYS,
    MAX_COLLECTION_CHARS,
    INSTANCE_ID_PATTERN,
    MAX_WATERMARK_TEXT_CHARS,
    MAX_WATERMARK_CONFIG_CHARS,
    defaults,
    validInstanceId,
    sanitiseOverlay,
    normaliseOverlay,
    sanitiseOverlays,
    normaliseOverlays,
    normaliseOverlayPayload,
    sanitiseOverlayState,
    buildOverlayState,
    overlaysOverlap,
    coordinates,
    textStyles,
    watermarkDefaults,
    sanitiseWatermark,
    normaliseWatermark,
    watermarkBackground,
    watermarkStyles,
    watermarkPreviewStyles
  });
})();

/* ===== Puppet Client source: Features/Blindness-Timer.js ===== */
/* Puppet Client shared Timed Blindness model: validation, appearance presets,
 * safe custom style rules, duration formatting and timer IDs. Pure helpers only.
 */
(() => {
  "use strict";
  const ROOT = typeof window !== "undefined" ? window : globalThis;

  const LIMITS = Object.freeze({
    MIN_DURATION_MS: 1000,
    MAX_DURATION_MS: 24 * 60 * 60 * 1000,
    DEFAULT_DURATION_MS: 5 * 60 * 1000,
    MIN_FONT_SIZE: 14,
    MAX_FONT_SIZE: 72,
    DEFAULT_FONT_SIZE: 28,
    MAX_SAVED_PRESETS: 12,
    MAX_PRESET_NAME_CHARS: 24,
    ADJUST_STEP_MIN_MS: 1,
    ADJUST_STEP_MAX_MS: 24 * 60 * 60 * 1000,
    MAX_ADJUSTMENT_MS: 24 * 60 * 60 * 1000
  });

  const ADJUSTMENT_PRESETS = Object.freeze([
    Object.freeze({ id: "plus-30s", label: "+30 seconds", adjustMs: 30000 }),
    Object.freeze({ id: "plus-1m", label: "+1 minute", adjustMs: 60000 }),
    Object.freeze({ id: "minus-30s", label: "-30 seconds", adjustMs: -30000 })
  ]);

  const POSITIONS = Object.freeze([
    "top-left", "top-center", "top-right",
    "middle-left", "center", "middle-right",
    "bottom-left", "bottom-center", "bottom-right"
  ]);

  const PRESETS = Object.freeze({
    minimal: Object.freeze({
      label: "Minimal",
      description: "Small, discreet countdown",
      style: Object.freeze({ color: "#f4f0f7", fontSize: 18, position: "top-center", background: false, outline: true })
    }),
    classic: Object.freeze({
      label: "Classic",
      description: "Clear medium countdown",
      style: Object.freeze({ color: "#ffffff", fontSize: 28, position: "top-center", background: true, outline: true })
    }),
    bold: Object.freeze({
      label: "Bold",
      description: "Large, highly visible countdown",
      style: Object.freeze({ color: "#ffffff", fontSize: 44, position: "center", background: true, outline: true })
    }),
    elegant: Object.freeze({
      label: "Elegant",
      description: "Refined typography with subtle backing",
      style: Object.freeze({ color: "#ffe6f2", fontSize: 34, position: "bottom-center", background: true, outline: true })
    }),
    custom: Object.freeze({
      label: "Custom",
      description: "Choose colour, size, placement and backing",
      style: Object.freeze({ color: "#ffffff", fontSize: 28, position: "top-center", background: true, outline: true })
    })
  });

  const BUILT_IN_PRESETS = Object.freeze(["minimal", "classic", "bold", "elegant"]);
  const PRESET_NAMES = Object.freeze(["minimal", "classic", "bold", "elegant", "custom"]);
  const TIMER_ID_PATTERN = /^[A-Za-z0-9._:-]{1,120}$/;

  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function colourLuminance(hex) {
    const value = String(hex || "").replace("#", "");
    if (!/^[0-9a-f]{6}$/i.test(value)) return -1;
    const channels = [0, 2, 4].map(index => {
      const channel = parseInt(value.slice(index, index + 2), 16) / 255;
      return channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  }

  function presetStyle(name) {
    const preset = PRESETS[name] || PRESETS.classic;
    return clone(preset.style);
  }

  // Validate one appearance style. Omitted fields use the supplied fallback;
  // supplied fields must be valid so a timer cannot be made unreadable.
  function validateStyle(input, fallback = PRESETS.classic.style) {
    const errors = [];
    const base = isObject(fallback) ? fallback : PRESETS.classic.style;
    if (!isObject(input)) {
      return { ok: false, errors: ["Timer appearance must be an object."], style: null };
    }
    let color = base.color;
    if (input.color !== undefined) {
      if (typeof input.color !== "string" || !/^#[0-9a-f]{6}$/i.test(input.color)) {
        errors.push("Timer text colour must be a six-digit hex colour such as #ffffff.");
      } else {
        color = input.color.toLowerCase();
      }
    }
    if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) {
      errors.push("Timer text colour must be a six-digit hex colour.");
    } else if (colourLuminance(color) < 0.18) {
      errors.push("Timer text colour must be light enough to read over Black blindness.");
    }
    let fontSize = base.fontSize;
    if (input.fontSize !== undefined) {
      if (!Number.isFinite(input.fontSize) || !Number.isInteger(input.fontSize) ||
          input.fontSize < LIMITS.MIN_FONT_SIZE || input.fontSize > LIMITS.MAX_FONT_SIZE) {
        errors.push("Timer text size must be a whole number from " +
          LIMITS.MIN_FONT_SIZE + " to " + LIMITS.MAX_FONT_SIZE + ".");
      } else {
        fontSize = input.fontSize;
      }
    }
    if (!Number.isInteger(fontSize) || fontSize < LIMITS.MIN_FONT_SIZE || fontSize > LIMITS.MAX_FONT_SIZE) {
      errors.push("Timer text size is outside the readable range.");
    }
    let position = base.position;
    if (input.position !== undefined) {
      if (!POSITIONS.includes(input.position)) errors.push("Timer placement is not supported.");
      else position = input.position;
    }
    if (!POSITIONS.includes(position)) errors.push("Timer placement is not supported.");
    let background = base.background === true;
    if (input.background !== undefined) {
      if (typeof input.background !== "boolean") errors.push("Timer backing must be on or off.");
      else background = input.background;
    }
    let outline = base.outline === true;
    if (input.outline !== undefined) {
      if (typeof input.outline !== "boolean") errors.push("Timer outline must be on or off.");
      else outline = input.outline;
    }
    if (errors.length) return { ok: false, errors, style: null };
    return {
      ok: true,
      errors: [],
      style: { color, fontSize, position, background, outline }
    };
  }

  function validateDuration(value) {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      return { ok: false, error: "Timer duration must be a whole number of milliseconds." };
    }
    if (value < LIMITS.MIN_DURATION_MS) {
      return { ok: false, error: "Timer duration must be at least 1 second." };
    }
    if (value > LIMITS.MAX_DURATION_MS) {
      return { ok: false, error: "Timer duration cannot exceed 24 hours." };
    }
    return { ok: true, durationMs: value };
  }

  // A signed delta that changes the active timer without replacing blindness.
  // Positive values add time, negative values remove time. Zero is rejected
  // because an adjustment must actually change the timer.
  function validateAdjustment(value) {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      return { ok: false, error: "Timer adjustment must be a whole number of milliseconds." };
    }
    if (value === 0) {
      return { ok: false, error: "Timer adjustment cannot be zero." };
    }
    if (Math.abs(value) > LIMITS.MAX_ADJUSTMENT_MS) {
      return { ok: false, error: "Timer adjustment cannot exceed 24 hours." };
    }
    return { ok: true, adjustMs: value };
  }

  // Strict validation for timer configuration from the Puppeteer.
  function validateTimer(input) {
    if (input === undefined || input === null) return { ok: true, errors: [], timer: null };
    if (!isObject(input)) return { ok: false, errors: ["Timer settings must be an object."], timer: null };
    if (input.enabled === false) return { ok: true, errors: [], timer: null };
    const errors = [];
    if (input.enabled !== true) errors.push("Timer settings need an enabled flag.");
    if (typeof input.id !== "string" || !TIMER_ID_PATTERN.test(input.id)) {
      errors.push("Timer operation ID is missing or invalid.");
    }
    const duration = validateDuration(input.durationMs);
    if (!duration.ok) errors.push(duration.error);
    if (typeof input.preset !== "string" || !PRESET_NAMES.includes(input.preset)) {
      errors.push("Timer appearance preset is not supported.");
    }
    let adjustMs;
    if (input.adjustMs !== undefined) {
      const adjustment = validateAdjustment(input.adjustMs);
      if (!adjustment.ok) errors.push(adjustment.error);
      else adjustMs = adjustment.adjustMs;
    }
    let style = null;
    if (typeof input.preset === "string" && PRESET_NAMES.includes(input.preset)) {
      if (input.preset === "custom") {
        const checked = validateStyle(input.style === undefined ? PRESETS.custom.style : input.style,
          PRESETS.custom.style);
        if (!checked.ok) errors.push(...checked.errors);
        else style = checked.style;
      } else {
        style = presetStyle(input.preset);
      }
    }
    if (errors.length) return { ok: false, errors, timer: null };
    return {
      ok: true,
      errors: [],
      timer: {
        enabled: true,
        id: input.id,
        durationMs: duration.durationMs,
        preset: input.preset,
        style,
        ...(adjustMs !== undefined ? { adjustMs } : {})
      }
    };
  }

  // Lenient read for saved/restored records.
  function sanitiseTimer(input) {
    if (input === undefined || input === null) return null;
    if (!isObject(input)) return null;
    if (input.enabled === false) return null;
    if (input.enabled !== true) return null;
    if (typeof input.id !== "string" || !TIMER_ID_PATTERN.test(input.id)) return null;
    const duration = validateDuration(input.durationMs);
    if (!duration.ok) return null;
    if (typeof input.preset !== "string" || !PRESET_NAMES.includes(input.preset)) return null;
    let style;
    if (input.preset === "custom") {
      const checked = validateStyle(input.style || PRESETS.custom.style, PRESETS.custom.style);
      if (!checked.ok) return null;
      style = checked.style;
    } else {
      style = presetStyle(input.preset);
    }
    return { enabled: true, id: input.id, durationMs: duration.durationMs, preset: input.preset, style };
  }

  function formatCountdown(remainingMs) {
    const value = Number.isFinite(remainingMs) ? remainingMs : 0;
    const totalSeconds = Math.max(0, Math.ceil(value / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const pad = number => String(number).padStart(2, "0");
    return hours > 0
      ? hours + ":" + pad(minutes) + ":" + pad(seconds)
      : pad(minutes) + ":" + pad(seconds);
  }

  function formatDurationLabel(durationMs) {
    const duration = validateDuration(durationMs);
    if (!duration.ok) return "Invalid duration";
    const seconds = duration.durationMs / 1000;
    if (seconds < 60) return seconds + (seconds === 1 ? " second" : " seconds");
    const minutes = Math.floor(seconds / 60);
    const remainder = seconds % 60;
    if (minutes < 60) return minutes + (minutes === 1 ? " minute" : " minutes") +
      (remainder ? " " + remainder + "s" : "");
    const hours = Math.floor(minutes / 60);
    const mins = minutes % 60;
    return hours + (hours === 1 ? " hour" : " hours") +
      (mins ? " " + mins + "m" : "");
  }

  function createTimerId() {
    return "tb-" + Date.now().toString(36) + "-" +
      Math.random().toString(36).slice(2, 10);
  }

  ROOT.PuppetClientBlindnessTimer = Object.freeze({
    LIMITS,
    POSITIONS,
    PRESETS,
    BUILT_IN_PRESETS,
    PRESET_NAMES,
    presetStyle,
    validateStyle,
    validateDuration,
    validateAdjustment,
    ADJUSTMENT_PRESETS,
    validateTimer,
    sanitiseTimer,
    formatCountdown,
    formatDurationLabel,
    createTimerId,
    colourLuminance
  });
  console.info("[Puppet Client Blindness Timer] Shared timer model ready.");
})();

/* ===== Puppet Client source: Features/Executors/Sedate.js ===== */
/* Puppet Client Sedate executor: reversible Puppet-side restrictions using BC Mod SDK hooks. */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientPuppetFeatures) {
    console.error("[Puppet Client Sedate] Puppet feature composer is not loaded.");
    return;
  }

  ROOT.PuppetClientPuppetFeatures.registerModule({
    id: "sedate",

    register(Puppet) {
      const modApi = ROOT.PuppetClientModSDK?.api;
      if (!modApi || typeof modApi.hookFunction !== "function") {
        throw new Error("Puppet Client Mod SDK is unavailable; Sedate hooks cannot be installed.");
      }

      let blockSelfEscape = false;
      let blockTyingOthers = false;
      let blockCommunication = false;
      let wordsCommunicationLock = false;
      let closed = false;
      let unregisterCommand = null;
      let statusCallbacks = null;
      let statusKey = null;
      let previousStatusCallback;
      let hadPreviousStatusCallback = false;
      let sedateStatusCallback = null;

      const hookRemovers = [];

      function isCommunicationBlocked() {
        return blockCommunication || wordsCommunicationLock;
      }

      const integration = Object.freeze({
        setWordsLock(enabled) {
          wordsCommunicationLock = enabled === true;
          return isCommunicationBlocked();
        },
        isCommunicationBlocked
      });
      ROOT.PuppetClientSedateIntegration = integration;

      const disabledButtons = new Map([
        ["Remove", "Puppet Client_RemoveDisabled"],
        ["Struggle", "Puppet Client_StruggleDisabled"],
        ["Dismount", "Puppet Client_DismountDisabled"],
        ["Escape", "Puppet Client_EscapeDisabled"]
      ]);
      const disabledButtonNames = new Set([
        ...disabledButtons.values(),
        "BCX_RemoveDisabled",
        "BCX_StruggleDisabled",
        "BCX_DismountDisabled",
        "BCX_EscapeDisabled"
      ]);
      const disabledImageRedirects = new Map([
        ["Icons/Puppet Client_Remove.png", "Icons/Remove.png"],
        ["Icons/Puppet Client_Struggle.png", "Icons/Struggle.png"],
        ["Icons/Puppet Client_Dismount.png", "Icons/Dismount.png"],
        ["Icons/Puppet Client_Escape.png", "Icons/Escape.png"]
      ]);

      function notify(action) {
        try {
          // Reproduce BCX's ChatRoomActionMessage payload directly. The game
          // renders Type "Action" in its grey, parenthesised action style.
          // SourceCharacter is resolved by the server using this dictionary entry.
          if (
            typeof ROOT.ServerSend !== "function" ||
            !ROOT.Player ||
            typeof ROOT.Player.MemberNumber !== "number"
          ) {
            console.info("[Puppet Client Sedate] Blocked:", action);
            return;
          }

          const playerNickname = typeof ROOT.CharacterNickname === "function"
            ? ROOT.CharacterNickname(ROOT.Player)
            : String(ROOT.Player.Name || "");

          ROOT.ServerSend("ChatRoomChat", {
            Content: "BCX_PLAYER_CUSTOM_DIALOG",
            Type: "Action",
            Target: undefined,
            Dictionary: [
              {
                Tag: 'MISSING TEXT IN "Interface.csv": BCX_PLAYER_CUSTOM_DIALOG',
                Text: `Silly SourceCharacter Puppet Client forbids ${action} :3`
              },
              {
                Tag: "SourceCharacter",
                MemberNumber: ROOT.Player.MemberNumber,
                Text: playerNickname
              }
            ]
          });
        } catch (error) {
          console.warn("[Puppet Client Sedate] Could not display blocked-action feedback:", error);
        }
      }

      function hook(path, priority, callback) {
        const remove = modApi.hookFunction(path, priority, callback);
        if (typeof remove !== "function") {
          throw new Error("The hook for " + path + " did not return a cleanup function.");
        }
        hookRemovers.push(remove);
      }

      function isOtherCharacter(character) {
        return !!character &&
          typeof character.IsPlayer === "function" &&
          !character.IsPlayer();
      }

      function isSelfCharacter(character) {
        return !!character &&
          typeof character.IsPlayer === "function" &&
          character.IsPlayer();
      }

      // BCX's swap restriction is slot-aware: it only disables a choice when
      // that body group already has an equipped item and the selected item
      // would replace it. Empty groups therefore remain available.
      function isDifferentItem(currentItem, equippedItem) {
        if (!currentItem || !equippedItem || !currentItem.Asset || !equippedItem.Asset) {
          return false;
        }
        return currentItem.Asset.Name !== equippedItem.Asset.Name ||
          currentItem.Craft !== equippedItem.Craft;
      }

      function isBlockedSelfSwap(character, currentItem, equippedItem) {
        return blockSelfEscape &&
          isSelfCharacter(character) &&
          !!equippedItem &&
          isDifferentItem(currentItem, equippedItem);
      }

      function getDialogMenuButtons() {
        const buttons = ROOT.DialogMenuButton;
        return Array.isArray(buttons) ? buttons : null;
      }

      function isSelfEscapeButton(button) {
        return disabledButtons.has(button) || disabledButtonNames.has(button);
      }

      function cleanup() {
        if (closed) return;
        closed = true;

        blockSelfEscape = false;
        blockTyingOthers = false;
        blockCommunication = false;
        wordsCommunicationLock = false;

        if (ROOT.PuppetClientSedateIntegration === integration) {
          delete ROOT.PuppetClientSedateIntegration;
        }

        unregisterCommand?.();

        if (
          statusCallbacks &&
          sedateStatusCallback &&
          statusCallbacks[statusKey] === sedateStatusCallback
        ) {
          if (hadPreviousStatusCallback) {
            statusCallbacks[statusKey] = previousStatusCallback;
          } else {
            delete statusCallbacks[statusKey];
          }
        }

        for (let index = hookRemovers.length - 1; index >= 0; index--) {
          try {
            hookRemovers[index]();
          } catch (error) {
            console.warn("[Puppet Client Sedate] Hook cleanup failed:", error);
          }
        }

      }

      try {
        // Match BCX's disabled-button presentation: use a distinct *Disabled
        // button name, its own tooltip text, and the normal icon as the base art.
        hook("InterfaceTextGet", 100, (args, next) => {
          const key = String(args[0] ?? "");
          if (key.startsWith("DialogMenuPuppet Client_") && key.endsWith("Disabled")) {
            return "Usage blocked by Puppet Client";
          }
          return next(args);
        });

        hook("DrawGetImage", 100, (args, next) => {
          const redirect = disabledImageRedirects.get(args[0]);
          if (redirect) args[0] = redirect;
          return next(args);
        });

        // Replace the self-removal buttons after the game builds the menu.
        // The Disabled suffix makes the game render them in its disabled state.
        hook("DialogMenuButtonBuild", 0, (args, next) => {
          const result = next(args);
          const character = args[0];
          // BCX uses Character.ID === 0 for the local player. Match that
          // condition rather than relying on IsPlayer(), which is not the
          // reliable identity check used by the game's own menu restriction.
          if (
            !blockSelfEscape ||
            !character ||
            character.ID !== 0 ||
            !character.FocusGroup
          ) {
            return result;
          }

          const buttons = getDialogMenuButtons();
          if (!Array.isArray(buttons)) return result;

          for (let index = 0; index < buttons.length; index++) {
            const disabledName = disabledButtons.get(buttons[index]);
            if (disabledName) buttons[index] = disabledName;
          }
          return result;
        });

        // Follow BCX's DialogMenuButtonClick interception pattern: identify
        // the clicked menu icon from the current button array and mouse hitbox,
        // then consume the click before the game's original action executes.
        hook("DialogMenuButtonClick", 0, (args, next) => {
          if (!blockSelfEscape) return next(args);

          const character = typeof ROOT.CharacterGetCurrent === "function"
            ? ROOT.CharacterGetCurrent()
            : null;
          const buttons = getDialogMenuButtons();
          if (
            !character ||
            character.ID !== 0 ||
            !Array.isArray(buttons) ||
            typeof ROOT.MouseIn !== "function"
          ) {
            return next(args);
          }

          for (let index = 0; index < buttons.length; index++) {
            if (
              isSelfEscapeButton(buttons[index]) &&
              ROOT.MouseIn(1885 - index * 110, 15, 90, 90)
            ) {
              notify("escaping");
              return true;
            }
          }

          return next(args);
        });

        const itemMenu = ROOT.DialogMenuMapping?.items;
        if (!itemMenu || typeof itemMenu !== "object") {
          throw new Error("DialogMenuMapping.items is unavailable.");
        }

        if (!itemMenu.clickStatusCallbacks ||
            typeof itemMenu.clickStatusCallbacks !== "object") {
          throw new Error("DialogMenuMapping.items.clickStatusCallbacks is unavailable.");
        }

        statusCallbacks = itemMenu.clickStatusCallbacks;
        statusKey = "lucy_sedate_tying_others";
        hadPreviousStatusCallback = Object.prototype.hasOwnProperty.call(statusCallbacks, statusKey);
        previousStatusCallback = statusCallbacks[statusKey];

        // BCX uses clickStatusCallbacks to disable item-use buttons for a target.
        sedateStatusCallback = function (character, currentItem, equippedItem) {
          if (blockTyingOthers && isOtherCharacter(character)) {
            return "Restricted by Puppet Client Sedate";
          }
          if (isBlockedSelfSwap(character, currentItem, equippedItem)) {
            return "Restricted by Puppet Client Sedate";
          }
          if (typeof previousStatusCallback === "function") {
            return previousStatusCallback.apply(this, arguments);
          }
          return undefined;
        };

        statusCallbacks[statusKey] = sedateStatusCallback;

        // Match BCX's item-menu enforcement. The click-status callback above
        // greys out replacement choices only for occupied groups; these hooks
        // provide a second enforcement path and feedback for disabled attempts.
        hook("DialogMenuMapping.items._ClickButton", 100, (args, next) => {
          const character = args[1];
          const currentItem = args[2];
          const equippedItem = args[3];
          if (isBlockedSelfSwap(character, currentItem, equippedItem)) {
            notify("escaping");
            return false;
          }
          return next(args);
        });

        hook("DialogMenuMapping.items.eventListeners._ClickDisabledButton", 100, function (args, next) {
          const items = ROOT.DialogMenuMapping?.items;
          const character = items?.C;
          if (blockTyingOthers && isOtherCharacter(character)) {
            notify("tying others");
          } else if (
            blockSelfEscape &&
            isSelfCharacter(character) &&
            items?._GetClickedObject &&
            items.focusGroup
          ) {
            const currentItem = items._GetClickedObject(this);
            const equippedItem = ROOT.InventoryGet?.(character, items.focusGroup.Name);
            if (isDifferentItem(currentItem, equippedItem)) {
              notify("escaping");
            }
          }
          return next(args);
        });

        // Block public chat, commands, emotes, whispers and outgoing beeps.
        // Puppet Client's hidden browser interface/Puppet transport uses ServerSend directly and remains
        // untouched by these user-facing send hooks.
        const blockSpeech = (args, next) => {
          if (isCommunicationBlocked()) {
            notify("talking");
            return true;
          }
          return next(args);
        };

        function readChatInputDraft() {
          const input = ROOT.document?.getElementById("InputChat");
          if (input && typeof input.value === "string") return input.value.trim();

          if (typeof ROOT.ElementValue === "function") {
            try {
              const value = ROOT.ElementValue("InputChat");
              return typeof value === "string" ? value.trim() : "";
            } catch {
              return "";
            }
          }
          return "";
        }

        function readOutgoingChatDraft(args) {
          return readChatInputDraft() ||
            (typeof args?.[0] === "string" ? args[0].trim() : "");
        }

        function readOutgoingWhisperDraft(args) {
          // Whispers normally use the shared chat input. If that is not
          // available, accept the final string argument only when more than
          // one argument exists, avoiding accidentally counting a lone target name.
          const inputDraft = readChatInputDraft();
          if (inputDraft) return inputDraft;

          if (Array.isArray(args) && args.length > 1) {
            for (let index = args.length - 1; index >= 0; index--) {
              if (typeof args[index] === "string" && args[index].trim()) {
                return args[index].trim();
              }
            }
          }
          return "";
        }

        let lastCountedDraft = "";
        let countDeduplicationQueued = false;
        function countSubmittedDraft(draft) {
          const text = typeof draft === "string" ? draft.trim() : "";
          if (!text) return;

          // A game send path can pass through both chat and whisper hooks.
          // Deduplicate only within the current synchronous send operation.
          if (countDeduplicationQueued && text === lastCountedDraft) return;

          lastCountedDraft = text;
          countDeduplicationQueued = true;
          const reset = () => {
            lastCountedDraft = "";
            countDeduplicationQueued = false;
          };
          if (typeof ROOT.queueMicrotask === "function") {
            ROOT.queueMicrotask(reset);
          } else {
            Promise.resolve().then(reset);
          }

          ROOT.PuppetClientWordsCounter?.onChatSent?.(text);
        }

        // Capture submitted text before the game clears its shared chat input.
        // The Words executor decides which slash commands contain spoken text.
        hook("ChatRoomSendChat", 100, (args, next) => {
          if (isCommunicationBlocked()) {
            notify("talking");
            return true;
          }

          const draft = readOutgoingChatDraft(args);
          const result = next(args);

          if (draft) {
            try {
              countSubmittedDraft(draft);
            } catch (error) {
              console.error("[Puppet Client Sedate] Word counter callback failed:", error);
            }
          }

          return result;
        });

        hook("CommandParse", 100, blockSpeech);
        hook("ChatRoomSendAttemptEmote", 100, blockSpeech);
        hook("ChatRoomSendEmote", 100, blockSpeech);

        // Whisper is a separate game send path. Count it after a successful
        // send too; the short synchronous deduplicator prevents double-counting
        // if the normal chat path delegates to this hook internally.
        hook("ChatRoomSendWhisper", 100, (args, next) => {
          if (isCommunicationBlocked()) {
            notify("talking");
            return true;
          }

          const draft = readOutgoingWhisperDraft(args);
          const result = next(args);

          if (draft) {
            try {
              countSubmittedDraft(draft);
            } catch (error) {
              console.error("[Puppet Client Sedate] Word counter callback failed:", error);
            }
          }

          return result;
        });

        hook("ServerSendBeepMessage", 100, blockSpeech);

        unregisterCommand = Puppet.registerCommand("sedate.set", payload => {
          if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
            throw new TypeError("Sedate settings must be an object.");
          }

          for (const key of [
            "blockSelfEscape",
            "blockTyingOthers",
            "blockCommunication"
          ]) {
            if (typeof payload[key] !== "boolean") {
              throw new TypeError("Sedate setting '" + key + "' must be true or false.");
            }
          }

          blockSelfEscape = payload.blockSelfEscape;
          blockTyingOthers = payload.blockTyingOthers;
          blockCommunication = payload.blockCommunication;

          return {
            blockSelfEscape,
            blockTyingOthers,
            blockCommunication
          };
        }, {
          controlId: "sedate",
          action: "set",
          defaultPayload: {
            blockSelfEscape: false,
            blockTyingOthers: false,
            blockCommunication: false
          }
        });
      } catch (error) {
        cleanup();
        throw error;
      }

      return cleanup;
    }
  });

  console.info("[Puppet Client Sedate] Puppet executor registered.");
})();

/* ===== Puppet Client source: Features/Executors/Speech-Controls.js ===== */
/* Puppet Client Speech Controls executor: enforces blocked words, replacements,
 * shouting and message limits on ordinary room chat, and executes validated
 * forced-speech commands. Independent of BCX.
 */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientPuppetFeatures) {
    console.error("[Puppet Client Speech Controls] Puppet feature composer is not loaded.");
    return;
  }
  const RULES = ROOT.PuppetClientSpeechRules;
  if (!RULES) {
    console.error("[Puppet Client Speech Controls] Shared speech rules are not loaded.");
    return;
  }

  const ROOM_CONTENT = "PuppetClient";
  const HOOK_PRIORITY = 100;
  const MAX_OPERATIONS = 100;
  const FEEDBACK_WINDOW_MS = 250;

  ROOT.PuppetClientPuppetFeatures.registerModule({
    id: "speech-controls",

    register(Puppet) {
      const modApi = ROOT.PuppetClientModSDK?.api;
      if (!modApi || typeof modApi.hookFunction !== "function") {
        throw new Error("Puppet Client Mod SDK is unavailable; Speech Controls hooks cannot be installed.");
      }

      let config = RULES.defaultConfig();
      let engine = RULES.createEngine(config);
      let closed = false;
      let suppressed = 0;
      const hookRemovers = [];
      const unregisterCommands = [];
      const operations = new Map();
      const recentFeedback = new Map();

      function playerName() {
        try {
          if (typeof ROOT.CharacterNickname === "function") {
            const name = ROOT.CharacterNickname(ROOT.Player);
            if (name) return String(name);
          }
        } catch {}
        return String(ROOT.Player?.Nickname || ROOT.Player?.Name || "Puppet");
      }

      function chatLimit() {
        try {
          const input = ROOT.document?.getElementById?.("InputChat");
          const maxLength = Number(input?.maxLength);
          if (Number.isSafeInteger(maxLength) && maxLength > 0) return maxLength;
        } catch {}
        return RULES.LIMITS.DEFAULT_CHAT_LENGTH;
      }

      function hook(path, callback) {
        const remove = modApi.hookFunction(path, HOOK_PRIORITY, callback);
        if (typeof remove !== "function") {
          throw new Error("The hook for " + path + " did not return a cleanup function.");
        }
        hookRemovers.push(remove);
      }

      function isOrdinaryChat(text) {
        const value = String(text || "").trim();
        if (!value) return false;
        if (value === ROOM_CONTENT) return false;
        // Slash commands, whispers, emotes, dot commands, exclamation
        // commands, OOC and bracket syntax are not ordinary room chat.
        if (/^[\/.!\*$\(\[]/u.test(value)) return false;
        return true;
      }

      function notify(message, dedupDetail) {
        const text = String(message || "");
        if (!text) return false;
        const key = text + "|" + String(dedupDetail || "");
        const now = Date.now();
        for (const [oldKey, at] of recentFeedback) {
          if (now - at > FEEDBACK_WINDOW_MS * 4) recentFeedback.delete(oldKey);
        }
        if (recentFeedback.has(key) && now - recentFeedback.get(key) < FEEDBACK_WINDOW_MS) {
          return false;
        }
        recentFeedback.set(key, now);
        if (
          typeof ROOT.ServerSend !== "function" ||
          !ROOT.Player ||
          typeof ROOT.Player.MemberNumber !== "number"
        ) {
          console.info("[Puppet Client Speech Controls] Room feedback:", key);
          return false;
        }
        try {
          ROOT.ServerSend("ChatRoomChat", {
            Content: "BCX_PLAYER_CUSTOM_DIALOG",
            Type: "Action",
            Target: undefined,
            Dictionary: [
              {
                Tag: 'MISSING TEXT IN "Interface.csv": BCX_PLAYER_CUSTOM_DIALOG',
                Text: text
              },
              {
                Tag: "SourceCharacter",
                MemberNumber: ROOT.Player.MemberNumber,
                Text: playerName()
              }
            ]
          });
          return true;
        } catch (error) {
          console.warn("[Puppet Client Speech Controls] Could not display room feedback:", error);
          return false;
        }
      }

      function setConfig(raw) {
        const validated = RULES.validateConfig(raw);
        if (!validated.ok) {
          const error = new TypeError(validated.errors.join(" "));
          error.code = "INVALID_SPEECH_CONFIG";
          throw error;
        }
        config = validated.config;
        engine = RULES.createEngine(config);
        return JSON.parse(JSON.stringify(config));
      }

      function getConfig() {
        return JSON.parse(JSON.stringify(config));
      }

      const integration = Object.freeze({
        getConfig,
        evaluate(text, options) {
          return engine.evaluate(String(text == null ? "" : text), options);
        }
      });
      ROOT.PuppetClientSpeechControlsIntegration = integration;

      try {
        hook("ChatRoomSendChat", (args, next) => {
          if (closed || suppressed > 0) return next(args);
          const input = ROOT.document?.getElementById?.("InputChat");
          let draft = input && typeof input.value === "string" ? input.value : "";
          if (!draft && typeof args?.[0] === "string") draft = args[0];
          if (!draft || !isOrdinaryChat(draft)) return next(args);

          const counterSnapshot = typeof engine.snapshotCounters === "function"
            ? engine.snapshotCounters() : null;
          const restoreCounters = () => {
            if (counterSnapshot && typeof engine.restoreCounters === "function") {
              engine.restoreCounters(counterSnapshot);
            }
          };
          const outcome = engine.evaluate(draft);
          if (!outcome.ok) {
            // Keep the unsent message in the chat input. Returning true
            // consumes the send attempt so the game does not clear or send it.
            notify(RULES.feedbackFor(outcome.reason, playerName(), outcome.value), draft);
            return true;
          }
          if (outcome.output !== draft) {
            if (input) {
              input.value = outcome.output;
            } else if (Array.isArray(args) && typeof args[0] === "string") {
              args[0] = outcome.output;
            } else {
              restoreCounters();
              notify(RULES.feedbackFor("blocked-word", playerName()), draft);
              return true;
            }
          }
          try {
            return next(args);
          } catch (error) {
            // A failed send must not advance Every-N counters: the same
            // message can then be retried with the unchanged transformation.
            restoreCounters();
            throw error;
          }
        });

        unregisterCommands.push(Puppet.registerCommand("speech-controls.set", payload => setConfig(payload), {
          controlId: "speech-controls",
          action: "set",
          defaultPayload: RULES.defaultConfig()
        }));

        unregisterCommands.push(Puppet.registerCommand("speech-controls.clear", () => {
          config = RULES.defaultConfig();
          engine = RULES.createEngine(config);
          return { cleared: true };
        }, {
          controlId: "speech-controls",
          action: "clear"
        }));

        unregisterCommands.push(Puppet.registerCommand("speech-controls.say", (payload, context) => {
          const respond = (status, result, error) => {
            if (context && typeof context.respond === "function") {
              context.respond(status, result, error);
            }
          };
          if (closed) {
            respond("error", null, { code: "UNAVAILABLE", message: "Speech Controls is not running." });
            return;
          }
          const store = ROOT.PuppetClientAccountStore;
          const Controls = ROOT.PuppetClientControls;
          if (!store || !Controls ||
              typeof store.getRelationshipRecord !== "function" ||
              typeof Controls.imposedRelationshipFor !== "function") {
            respond("error", null, {
              code: "STORAGE_UNAVAILABLE",
              message: "The Puppet account store is unavailable; nothing was sent."
            });
            return;
          }
          const relation = Controls.imposedRelationshipFor(store, context?.puppeteerId, store.memberNumber);
          if (!relation.ok) {
            const messages = {
              NOT_TETHERED: "Only the verified Puppeteer of an active tether can use Forced Speech.",
              WRONG_PUPPET: "This Forced Speech command targets another Puppet account.",
              SEALED: "Puppeteer controls are sealed on this account.",
              DOM_BLOCKED: "The Dom Client is blocked on this account.",
              INVALID_RELATIONSHIP: "The saved tether has no valid relationship identifier."
            };
            respond("error", null, {
              code: relation.code || "NOT_TETHERED",
              message: messages[relation.code] || "The tether is not valid for Forced Speech."
            });
            return;
          }
          // A valid active tether (checked above) is the Forced Speech authority.
          if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
            respond("error", null, {
              code: "INVALID_PAYLOAD",
              message: "Forced Speech requires a message and an operation ID."
            });
            return;
          }
          const operationId = typeof payload.operationId === "string" &&
            /^[A-Za-z0-9._:-]{1,160}$/.test(payload.operationId)
            ? payload.operationId : null;
          if (!operationId) {
            respond("error", null, {
              code: "INVALID_OPERATION_ID",
              message: "A valid Forced Speech operation ID is required."
            });
            return;
          }
          // Idempotency: a retried operation never sends twice, even when a
          // previous acknowledgement was lost after the message was sent.
          if (operations.has(operationId)) {
            const prior = operations.get(operationId);
            respond("ok", { ...prior.result, duplicate: true }, null);
            return;
          }
          const validated = RULES.validateForcedMessage(payload.message, chatLimit());
          if (!validated.ok) {
            respond("error", null, { code: validated.code, message: validated.error });
            return;
          }
          if (typeof ROOT.ServerSend !== "function" ||
              !ROOT.Player || typeof ROOT.Player.MemberNumber !== "number") {
            respond("error", null, {
              code: "CHAT_UNAVAILABLE",
              message: "The game chat service is unavailable."
            });
            return;
          }
          const sedate = ROOT.PuppetClientSedateIntegration;
          if (sedate && typeof sedate.isCommunicationBlocked === "function" &&
              sedate.isCommunicationBlocked()) {
            respond("error", null, {
              code: "COMMUNICATION_BLOCKED",
              message: "The Puppet's communication is currently blocked by Sedate."
            });
            return;
          }
          const room = ROOT.ChatRoomCharacter;
          if (Array.isArray(room) &&
              !room.some(character =>
                character && Number(character.MemberNumber) === Number(ROOT.Player.MemberNumber))) {
            respond("error", null, {
              code: "NOT_IN_ROOM",
              message: "The Puppet is not in a chat room."
            });
            return;
          }
          // Evaluate after relationship/environment checks, and restore the
          // counters if the send throws, so a retried operation ID produces the
          // same Every-N transformation and advances counters only once.
          const counterSnapshot = typeof engine.snapshotCounters === "function"
            ? engine.snapshotCounters() : null;
          const restoreCounters = () => {
            if (counterSnapshot && typeof engine.restoreCounters === "function") {
              engine.restoreCounters(counterSnapshot);
            }
          };
          // The operation ID is the deterministic seed: a retried transport
          // delivery gets the same chance/every-N transformation.
          const outcome = engine.evaluate(validated.text, { seed: operationId });
          if (!outcome.ok) {
            // Forced Speech is rejected back to the Puppeteer without a
            // room-visible rejection message.
            respond("error", null, {
              code: "SPEECH_REJECTED",
              reason: outcome.reason,
              message: RULES.feedbackFor(outcome.reason, playerName(), outcome.value)
            });
            return;
          }
          try {
            suppressed += 1;
            ROOT.ServerSend("ChatRoomChat", { Content: outcome.output, Type: "Chat" });
          } catch (error) {
            restoreCounters();
            console.warn("[Puppet Client Speech Controls] Forced Speech send failed:", error);
            respond("error", null, {
              code: "SEND_FAILED",
              message: "The chat message could not be sent."
            });
            return;
          } finally {
            suppressed -= 1;
          }
          const result = {
            operationId,
            sent: true,
            text: outcome.output,
            changed: outcome.output !== validated.text,
            timestamp: Date.now()
          };
          operations.set(operationId, { result, at: Date.now() });
          while (operations.size > MAX_OPERATIONS) {
            operations.delete(operations.keys().next().value);
          }
          respond("ok", result, null);
        }, {}));
      } catch (error) {
        cleanup();
        throw error;
      }

      function cleanup() {
        if (closed) return;
        closed = true;
        config = RULES.defaultConfig();
        engine = RULES.createEngine(config);
        if (ROOT.PuppetClientSpeechControlsIntegration === integration) {
          delete ROOT.PuppetClientSpeechControlsIntegration;
        }
        operations.clear();
        recentFeedback.clear();
        for (let index = hookRemovers.length - 1; index >= 0; index -= 1) {
          try { hookRemovers[index](); }
          catch (error) { console.warn("[Puppet Client Speech Controls] Hook cleanup failed:", error); }
        }
        hookRemovers.length = 0;
        for (let index = unregisterCommands.length - 1; index >= 0; index -= 1) {
          try { unregisterCommands[index]?.(); }
          catch (error) { console.warn("[Puppet Client Speech Controls] Command cleanup failed:", error); }
        }
        unregisterCommands.length = 0;
      }

      return cleanup;
    }
  });

  console.info("[Puppet Client Speech Controls] Puppet executor registered.");
})();

/* ===== Puppet Client source: Features/Executors/Words.js ===== */
/* Puppet Client Words executor: count outgoing chat words and coordinate Sedate's communication lock. */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientPuppetFeatures) {
    console.error("[Puppet Client Words] Puppet feature composer is not loaded.");
    return;
  }

  ROOT.PuppetClientPuppetFeatures.registerModule({
    id: "words",
    dependencies: ["sedate"],

    register(Puppet) {
      const sedate = ROOT.PuppetClientSedateIntegration;
      if (!sedate || typeof sedate.setWordsLock !== "function") {
        throw new Error("Puppet Client Sedate must be installed before the Words executor.");
      }

      let enabled = false;
      let total = 0;
      let remaining = 0;
      let controllerId = null;
      let closed = false;
      let exhaustionAnnounced = false;

      function snapshot() {
        return {
          enabled,
          total,
          remaining,
          locked: enabled && remaining === 0
        };
      }

      const whitespaceCharacter = /\s/u;
      function countWords(text) {
        let count = 0;
        let insideWord = false;
        for (const character of text) {
          if (whitespaceCharacter.test(character)) {
            insideWord = false;
          } else if (!insideWord) {
            count += 1;
            insideWord = true;
          }
        }
        return count;
      }

      function applyLock() {
        const locked = enabled && remaining === 0;
        sedate.setWordsLock(locked);
        return locked;
      }

      function notifyExhausted() {
        if (exhaustionAnnounced) return false;
        if (
          typeof ROOT.ServerSend !== "function" ||
          !ROOT.Player ||
          typeof ROOT.Player.MemberNumber !== "number"
        ) {
          return false;
        }

        const playerName = typeof ROOT.CharacterNickname === "function"
          ? ROOT.CharacterNickname(ROOT.Player)
          : String(ROOT.Player.Name || ROOT.Player.Nickname || "Puppet");

        try {
          // Reuse Sedate's BCX-style Action message format. Type "Action"
          // makes the game display this as a parenthesised room action.
          ROOT.ServerSend("ChatRoomChat", {
            Content: "BCX_PLAYER_CUSTOM_DIALOG",
            Type: "Action",
            Target: undefined,
            Dictionary: [
              {
                Tag: 'MISSING TEXT IN "Interface.csv": BCX_PLAYER_CUSTOM_DIALOG',
                Text: "SourceCharacter Has Ran Out Of Words"
              },
              {
                Tag: "SourceCharacter",
                MemberNumber: ROOT.Player.MemberNumber,
                Text: playerName
              }
            ]
          });
          exhaustionAnnounced = true;
          return true;
        } catch (error) {
          console.warn("[Puppet Client Words] Could not announce word exhaustion:", error);
          return false;
        }
      }

      function publishStatus() {
        if (!controllerId || closed) return false;
        try {
          return Puppet.announce({ words: snapshot() }, controllerId);
        } catch (error) {
          console.warn("[Puppet Client Words] Could not publish word count:", error);
          return false;
        }
      }

      function setAllowance(payload, context) {
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          throw new TypeError("Word allowance must be an object.");
        }

        const limit = Number(payload.limit);
        if (!Number.isSafeInteger(limit) || limit < 0 || limit > 1000000) {
          throw new RangeError("Word allowance must be a whole number from 0 to 1,000,000.");
        }

        enabled = true;
        total = limit;
        remaining = limit;
        controllerId = context && context.puppeteerId != null
          ? String(context.puppeteerId)
          : null;
        exhaustionAnnounced = false;

        const locked = applyLock();
        if (locked) notifyExhausted();
        publishStatus();

        return { ...snapshot(), locked };
      }

      function clearAllowance(payload, context) {
        controllerId = context && context.puppeteerId != null
          ? String(context.puppeteerId)
          : null;
        enabled = false;
        total = 0;
        remaining = 0;
        exhaustionAnnounced = false;
        applyLock();
        publishStatus();
        return snapshot();
      }

      function onChatSent(message) {
        if (!enabled || remaining <= 0 || closed) return;

        const rawText = typeof message === "string" ? message.trim() : "";
        if (!rawText) return;

        // Chat text, whisper text, and the spoken body of /me, /action and /do
        // all count. Other slash commands are controls rather than spoken words.
        const lower = rawText.toLowerCase();
        let text = rawText;
        if (lower.startsWith("/me ") || lower.startsWith("/action ") || lower.startsWith("/do ")) {
          text = rawText.slice(rawText.indexOf(" ") + 1).trim();
        } else if (rawText.startsWith("/")) {
          return;
        } else if (rawText.startsWith("*")) {
          text = rawText.replace(/^\*+\s*/, "").trim();
        }

        if (!text) return;

        // Count whitespace-separated words once per submitted chat message.
        // This runs only after ChatRoomSendChat has passed Sedate's block hook.
        const wordCount = countWords(text);
        if (wordCount <= 0) return;

        const previousRemaining = remaining;
        remaining = Math.max(0, remaining - wordCount);
        const locked = applyLock();

        if (previousRemaining > 0 && remaining === 0) {
          notifyExhausted();
        }

        publishStatus();
      }

      const counterApi = Object.freeze({ onChatSent });
      ROOT.PuppetClientWordsCounter = counterApi;

      let unregisterSet = null;
      let unregisterClear = null;
      try {
        unregisterSet = Puppet.registerCommand("words.set", setAllowance, { controlId: "words", action: "set" });
        unregisterClear = Puppet.registerCommand("words.clear", clearAllowance, { controlId: "words", action: "clear" });
      } catch (error) {
        // Never leave a half-installed executor behind (counter or one command).
        try { unregisterClear?.(); } catch {}
        try { unregisterSet?.(); } catch {}
        if (ROOT.PuppetClientWordsCounter === counterApi) delete ROOT.PuppetClientWordsCounter;
        throw error;
      }

      return () => {
        closed = true;
        enabled = false;
        total = 0;
        remaining = 0;
        controllerId = null;
        exhaustionAnnounced = false;
        if (ROOT.PuppetClientWordsCounter === counterApi) delete ROOT.PuppetClientWordsCounter;
        // Sedate's own cleanup resets the shared automatic lock when the
        // Puppet addon is stopped; this is also safe for isolated removal.
        ROOT.PuppetClientSedateIntegration?.setWordsLock(false);
        unregisterSet?.();
        unregisterClear?.();
      };
    }
  });

  console.info("[Puppet Client Words] Puppet executor registered.");
})();

/* ===== Puppet Client source: Features/Executors/Text-Overlay.js ===== */
/* Puppet Client Text Overlay executor: per-account persistent, click-through text. */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientPuppetFeatures) {
    console.error("[Puppet Client Text Overlay] Puppet composer is unavailable.");
    return;
  }
  const SHARED = ROOT.PuppetClientTextOverlayShared;
  if (!SHARED) {
    console.error("[Puppet Client Text Overlay] Shared Text Overlay schema is unavailable.");
    return;
  }

  const LAYERS = ROOT.PuppetClientLayers || {};
  const TEXT_OVERLAY_Z = Number(LAYERS.TEXT_OVERLAY) || 2147483360;
  const WATERMARK_Z = Number(LAYERS.WATERMARK) || 2147483200;
  const MAX_TEXT_CHARS = SHARED.MAX_TEXT_CHARS;

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function validateSingleOverlay(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new TypeError("Text Overlay settings must be an object.");
    }
    if (typeof payload.enabled !== "boolean") {
      throw new TypeError("Text Overlay enabled must be a boolean.");
    }
    if (typeof payload.text !== "string") {
      throw new TypeError("Text Overlay text must be a string.");
    }
    if (Array.from(payload.text).length > MAX_TEXT_CHARS) {
      throw new RangeError("Text Overlay text cannot exceed " + MAX_TEXT_CHARS + " characters.");
    }
    if (payload.enabled && !payload.text.trim()) {
      throw new TypeError("Enter text before turning the overlay on.");
    }
    if (typeof payload.color !== "string" || !/^#[0-9a-f]{6}$/i.test(payload.color)) {
      throw new TypeError("Text colour must be a six-digit hexadecimal colour.");
    }
    if (typeof payload.font !== "string" || !Object.prototype.hasOwnProperty.call(SHARED.FONTS, payload.font)) {
      throw new TypeError("Select one of the supported Text Overlay fonts.");
    }
    if (typeof payload.fontSize !== "number" || !Number.isFinite(payload.fontSize) ||
        payload.fontSize < 1 || payload.fontSize > 10) {
      throw new RangeError("Text size must be from 1 to 10 percent of screen height.");
    }
    if (typeof payload.position !== "string" ||
        !Object.prototype.hasOwnProperty.call(SHARED.POSITIONS, payload.position)) {
      throw new TypeError("Select a supported Text Overlay position.");
    }
    for (const key of ["offsetX", "offsetY"]) {
      if (!Number.isInteger(payload[key]) || payload[key] < -20 || payload[key] > 20) {
        throw new RangeError(key + " must be a whole number from -20 to +20.");
      }
    }
    // Advanced fields are optional; missing or invalid values get safe defaults.
    const next = SHARED.normaliseOverlay(payload);
    if (!next && payload.enabled) {
      throw new RangeError("Text Overlay settings exceed the safe message size.");
    }
    return next;
  }

  function validateCommand(payload) {
    if (!payload || typeof payload !== "object") {
      throw new TypeError("Text Overlay settings must be an object.");
    }
    if (Array.isArray(payload) || Object.prototype.hasOwnProperty.call(payload, "overlays")) {
      if (!Array.isArray(payload.overlays)) {
        throw new TypeError("Text Overlay messages must be a list.");
      }
      if (payload.overlays.length > SHARED.MAX_OVERLAYS) {
        throw new RangeError("Text Overlay can show up to " + SHARED.MAX_OVERLAYS + " messages at once.");
      }
      const seen = new Set();
      for (const item of payload.overlays) {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          throw new TypeError("Each Text Overlay message must be an object.");
        }
        if (!SHARED.validInstanceId(item.id)) {
          throw new TypeError("Each Text Overlay message needs a valid stable ID.");
        }
        if (seen.has(item.id)) {
          throw new TypeError("Text Overlay message IDs must be unique.");
        }
        seen.add(item.id);
        if (item.enabled === false && !String(item.text || "").trim()) {
          // Disabled empty placeholders are allowed in the list but never rendered.
          continue;
        }
        validateSingleOverlay(item);
      }
      const state = SHARED.normaliseOverlayPayload(payload);
      if (!state) {
        throw new RangeError("Text Overlay settings exceed the safe message size.");
      }
      return state;
    }
    validateSingleOverlay(payload);
    const state = SHARED.normaliseOverlayPayload(payload);
    if (!state) {
      throw new RangeError("Text Overlay settings exceed the safe message size.");
    }
    return state;
  }

  function validateWatermarkCommand(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new TypeError("Watermark settings must be an object.");
    }
    if (typeof payload.enabled !== "boolean") {
      throw new TypeError("Watermark enabled must be a boolean.");
    }
    if (typeof payload.text !== "string") {
      throw new TypeError("Watermark text must be a string.");
    }
    if (Array.from(payload.text).length > SHARED.MAX_WATERMARK_TEXT_CHARS) {
      throw new RangeError("Watermark text cannot exceed " + SHARED.MAX_WATERMARK_TEXT_CHARS + " characters.");
    }
    if (payload.enabled && !payload.text.trim()) {
      throw new TypeError("Enter watermark text before turning the watermark on.");
    }
    if (typeof payload.color !== "string" || !/^#[0-9a-f]{6}$/i.test(payload.color)) {
      throw new TypeError("Watermark colour must be a six-digit hexadecimal colour.");
    }
    if (typeof payload.fontSize !== "number" || !Number.isFinite(payload.fontSize) ||
        payload.fontSize < 1 || payload.fontSize > 15) {
      throw new RangeError("Watermark text size must be from 1 to 15 percent of screen height.");
    }
    if (typeof payload.opacity !== "number" || !Number.isFinite(payload.opacity) ||
        payload.opacity < 1 || payload.opacity > 100) {
      throw new RangeError("Watermark opacity must be from 1 to 100 percent.");
    }
    if (typeof payload.angle !== "number" || !Number.isFinite(payload.angle) ||
        payload.angle < -90 || payload.angle > 90) {
      throw new RangeError("Watermark angle must be from -90 to +90 degrees.");
    }
    if (typeof payload.spacingX !== "number" || !Number.isFinite(payload.spacingX) ||
        payload.spacingX < 10 || payload.spacingX > 100) {
      throw new RangeError("Watermark horizontal spacing must be from 10 to 100 percent.");
    }
    if (typeof payload.spacingY !== "number" || !Number.isFinite(payload.spacingY) ||
        payload.spacingY < 5 || payload.spacingY > 60) {
      throw new RangeError("Watermark vertical spacing must be from 5 to 60 percent.");
    }
    const next = SHARED.normaliseWatermark(payload);
    if (!next) {
      throw new RangeError("Watermark settings exceed the safe message size.");
    }
    return next;
  }

  ROOT.PuppetClientPuppetFeatures.registerModule({
    id: "text-overlay",

    register(Puppet) {
      const accountStore = ROOT.PuppetClientAccountStore;
      if (!accountStore || typeof accountStore.getFeatureState !== "function" ||
          typeof accountStore.setFeatureState !== "function") {
        throw new Error("Puppet Client account storage must be ready before Text Overlay installs.");
      }
      let state = SHARED.buildOverlayState([]);
      let revision = 0;
      let closed = false;
      let layer = null;
      const nodes = new Map();
      let watermark = SHARED.watermarkDefaults();
      let watermarkRevision = 0;
      let watermarkLayer = null;
      let watermarkResizeTimer = null;
      const sharedControls = ROOT.PuppetClientControls || null;

      // In the full runtime Puppet-Core owns validation, persistence and
      // restart restore through the shared control-state system. The legacy
      // accountStore fallback remains only for isolated module use.
      if (!sharedControls) {
        try {
          const stored = accountStore.getFeatureState("text-overlay");
          if (stored) {
            state = SHARED.sanitiseOverlayState(stored);
            if (Number.isSafeInteger(stored.revision) && stored.revision >= 0) revision = stored.revision;
          }
          const storedWatermark = accountStore.getFeatureState("text-overlay-watermark");
          if (storedWatermark) {
            watermark = SHARED.sanitiseWatermark(storedWatermark);
            if (Number.isSafeInteger(storedWatermark.revision) && storedWatermark.revision >= 0) {
              watermarkRevision = storedWatermark.revision;
            }
          }
        } catch (error) {
          console.warn("[Puppet Client Text Overlay] Could not restore this account's saved overlay:", error);
        }
      }

      function snapshot() {
        return { ...clone(state), overlays: clone(state.overlays), revision };
      }

      function save(next, nextRevision) {
        if (sharedControls) return;
        try {
          accountStore.setFeatureState("text-overlay", {
            ...clone(next),
            overlays: clone(next.overlays),
            revision: nextRevision
          });
        } catch (error) {
          throw new Error("Could not save Text Overlay to this Puppet account: " +
            (error && error.message ? error.message : "account synchronisation is unavailable."));
        }
      }

      function ensureLayer() {
        if (layer) return;
        layer = document.createElement("div");
        layer.id = "pc-text-overlay";
        layer.setAttribute("aria-hidden", "true");
        Object.assign(layer.style, {
          position: "fixed",
          inset: "0",
          zIndex: String(TEXT_OVERLAY_Z),
          pointerEvents: "none",
          overflow: "hidden"
        });
        document.documentElement.appendChild(layer);
      }

      function removeNode(id) {
        const node = nodes.get(id);
        if (node) {
          try { node.remove?.(); } catch {}
          nodes.delete(id);
        }
      }

      function removeOverlay() {
        for (const id of [...nodes.keys()]) removeNode(id);
        nodes.clear();
        if (layer) {
          try { layer.remove?.(); } catch {}
        }
        layer = null;
      }

      function isActiveOverlay(instance) {
        return !!instance && instance.enabled === true && String(instance.text || "").trim().length > 0;
      }

      function render() {
        const active = closed
          ? []
          : (state.overlays || []).filter(isActiveOverlay);
        if (!active.length) {
          removeOverlay();
          return;
        }
        ensureLayer();
        const activeIds = new Set(active.map(item => item.id));
        for (const id of [...nodes.keys()]) {
          if (!activeIds.has(id)) removeNode(id);
        }
        const viewportHeight = ROOT.innerHeight || 900;
        for (const instance of active) {
          let node = nodes.get(instance.id);
          if (!node) {
            node = document.createElement("div");
            node.className = "pc-text-overlay-item";
            node.id = instance.id === "primary" ? "pc-text-overlay-text" : "pc-text-overlay-text-" + instance.id;
            node.setAttribute("data-overlay-id", instance.id);
            node.setAttribute("aria-hidden", "true");
            layer.appendChild(node);
            nodes.set(instance.id, node);
          }
          const config = SHARED.sanitiseOverlay(instance);
          const { styles, coords } = SHARED.textStyles(config, viewportHeight, 1);
          Object.assign(node.style, styles);
          node.textContent = instance.text;
          node.style.left = coords.x + "%";
          node.style.top = coords.y + "%";
          node.style.transform = "translate(" + coords.tx + "," + coords.ty + ")";
        }
      }

      function apply(next) {
        const nextRevision = revision + 1;
        const normalised = SHARED.sanitiseOverlayState(next);
        save(normalised, nextRevision);
        state = normalised;
        revision = nextRevision;
        render();
        return snapshot();
      }

      // Watermark: one fixed, click-through layer with a repeating SVG tile.
      // Setting changes restyle the same element; the DOM is not rebuilt.
      function watermarkSnapshot() {
        return { ...watermark, revision: watermarkRevision };
      }

      function saveWatermark(next, nextRevision) {
        if (sharedControls) return;
        try {
          accountStore.setFeatureState("text-overlay-watermark", { ...next, revision: nextRevision });
        } catch (error) {
          throw new Error("Could not save Watermark to this Puppet account: " +
            (error && error.message ? error.message : "account synchronisation is unavailable."));
        }
      }

      function paintWatermark() {
        if (!watermarkLayer) return;
        const width = ROOT.innerWidth || 1280;
        const height = ROOT.innerHeight || 720;
        Object.assign(watermarkLayer.style, SHARED.watermarkStyles(watermark, width, height, WATERMARK_Z));
      }

      function onWatermarkResize() {
        if (closed || !watermark.enabled || !watermarkLayer) return;
        if (watermarkResizeTimer !== null) clearTimeout(watermarkResizeTimer);
        watermarkResizeTimer = setTimeout(() => {
          watermarkResizeTimer = null;
          if (!closed && watermark.enabled) paintWatermark();
        }, 120);
      }

      function renderWatermark() {
        if (closed || !watermark.enabled) {
          removeWatermark();
          return;
        }
        if (!watermarkLayer) {
          watermarkLayer = document.createElement("div");
          watermarkLayer.id = "pc-watermark-overlay";
          watermarkLayer.setAttribute("aria-hidden", "true");
          document.documentElement.appendChild(watermarkLayer);
          ROOT.addEventListener("resize", onWatermarkResize, true);
        }
        paintWatermark();
      }

      function removeWatermark() {
        if (watermarkResizeTimer !== null) {
          clearTimeout(watermarkResizeTimer);
          watermarkResizeTimer = null;
        }
        ROOT.removeEventListener("resize", onWatermarkResize, true);
        watermarkLayer?.remove();
        watermarkLayer = null;
      }

      function applyWatermark(next) {
        const nextRevision = watermarkRevision + 1;
        saveWatermark(next, nextRevision);
        watermark = next;
        watermarkRevision = nextRevision;
        renderWatermark();
        return watermarkSnapshot();
      }

      const unregisterSet = Puppet.registerCommand("textOverlay.set", payload => {
        if (closed) throw new Error("Text Overlay is unavailable.");
        return apply(validateCommand(payload));
      }, { controlId: "text-overlay", action: "set" });

      const unregisterClear = Puppet.registerCommand("textOverlay.clear", () => {
        if (closed) throw new Error("Text Overlay is unavailable.");
        return apply(SHARED.buildOverlayState([]));
      }, { controlId: "text-overlay", action: "clear" });

      const unregisterGet = Puppet.registerCommand("textOverlay.get", () => snapshot(), {
        controlId: "text-overlay", action: "get"
      });

      const unregisterWatermarkSet = Puppet.registerCommand("textOverlay.watermark.set", payload => {
        if (closed) throw new Error("Watermark is unavailable.");
        return applyWatermark(validateWatermarkCommand(payload));
      }, { controlId: "text-overlay-watermark", action: "set" });

      const unregisterWatermarkClear = Puppet.registerCommand("textOverlay.watermark.clear", () => {
        if (closed) throw new Error("Watermark is unavailable.");
        return applyWatermark(SHARED.watermarkDefaults());
      }, { controlId: "text-overlay-watermark", action: "clear" });

      const unregisterWatermarkGet = Puppet.registerCommand("textOverlay.watermark.get", () => watermarkSnapshot(), {
        controlId: "text-overlay-watermark", action: "get"
      });

      const presenceProvider = () => ({ textOverlay: snapshot(), watermark: watermarkSnapshot() });
      const unregisterPresence = Puppet.registerPresenceProvider(presenceProvider);

      if (state.enabled) render();
      if (watermark.enabled) renderWatermark();

      return () => {
        closed = true;
        removeOverlay();
        removeWatermark();
        unregisterPresence?.();
        unregisterSet?.();
        unregisterClear?.();
        unregisterGet?.();
        unregisterWatermarkSet?.();
        unregisterWatermarkClear?.();
        unregisterWatermarkGet?.();
      };
    }
  });

  console.info("[Puppet Client Text Overlay] Puppet executor registered.");
})();

/* ===== Puppet Client source: Features/Executors/Luck.js ===== */
/* Puppet Client Luck executor: SDK hook for this Puppet's outgoing ActionDice messages. */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientPuppetFeatures) {
    console.error("[Puppet Client Luck] Puppet feature composer is not loaded.");
    return;
  }

  ROOT.PuppetClientPuppetFeatures.registerModule({
    id: "luck",

    register(Puppet) {
      const modApi = ROOT.PuppetClientModSDK?.api;
      if (!modApi || typeof modApi.hookFunction !== "function") {
        throw new Error("Puppet Client Mod SDK is unavailable; Luck cannot install its ServerSend hook.");
      }

      let enabled = false;
      let luck = 0;

      function weightedRoll(sides) {
        if (!enabled || luck === 0) return Math.floor(Math.random() * sides) + 1;
        const multiplier = 1 + luck / 100;
        const random = Math.random();
        const value = multiplier >= 1
          ? Math.pow(random, 1 / multiplier)
          : 1 - Math.pow(1 - random, multiplier);
        return Math.min(sides, Math.max(1, Math.floor(value * sides) + 1));
      }

      function modifyDice(message, data) {
        if (
          !enabled ||
          message !== "ChatRoomChat" ||
          data?.Content !== "ActionDice" ||
          !Array.isArray(data.Dictionary)
        ) return;

        const type = data.Dictionary.find(item => item?.Tag === "DiceType");
        const result = data.Dictionary.find(item => item?.Tag === "DiceResult");
        if (!type || !result) return;

        const match = /^(\d+)D(\d+)$/i.exec(type.Text || "");
        if (!match) return;

        const count = Number(match[1]);
        const sides = Number(match[2]);
        if (
          !Number.isInteger(count) || count < 1 || count > 100 ||
          !Number.isInteger(sides) || sides < 2 || sides > 100
        ) return;

        const rolls = Array.from({ length: count }, () => weightedRoll(sides));
        const total = rolls.reduce((sum, roll) => sum + roll, 0);
        if (count > 1) {
          rolls.sort((a, b) => a - b);
          result.Text = rolls.join(",") + " = " + total;
        } else {
          result.Text = String(total);
        }
      }

      const removeHook = modApi.hookFunction("ServerSend", 100, (args, next) => {
        try {
          modifyDice(args[0], args[1]);
        } catch (error) {
          console.error("[Puppet Client Luck]", error);
        }
        return next(args);
      });

      const unregister = Puppet.registerCommand("luck.set", payload => {
        if (!payload || typeof payload.enabled !== "boolean") {
          throw new TypeError("Luck enabled state must be true or false.");
        }

        const nextLuck = Number(payload.luck);
        if (!Number.isInteger(nextLuck) || nextLuck < -99 || nextLuck > 10000) {
          throw new RangeError("Luck must be an integer from -99 to +10,000.");
        }

        enabled = payload.enabled;
        luck = nextLuck;
        return { enabled, luck, multiplier: 1 + luck / 100 };
      }, {
        controlId: "luck",
        action: "set",
        defaultPayload: { enabled: false, luck: 0 }
      });

      return () => {
        enabled = false;
        luck = 0;
        unregister?.();
        removeHook?.();
      };
    }
  });

  console.info("[Puppet Client Luck] Puppet executor registered.");
})();

/* ===== Puppet Client source: Features/Executors/Blindness.js ===== */
/* Puppet Client Blindness executor: persistent, click-through screen overlays
 * with optional Puppet-enforced Timed Blindness. Timer display and expiry are
 * separate concerns; expiry still runs if the countdown overlay cannot mount.
 */
(() => {
  "use strict";
  const ROOT=window;
  const LAYERS=ROOT.PuppetClientLayers||{};
  const BLINDNESS_Z=Number(LAYERS.BLINDNESS)||2147483000;
  const TIMER_Z=BLINDNESS_Z+1;
  const TIMER_MODEL=ROOT.PuppetClientBlindnessTimer||null;
  if(!ROOT.PuppetClientPuppetFeatures){console.error("[Puppet Client Blindness] Puppet composer unavailable.");return;}
  ROOT.PuppetClientPuppetFeatures.registerModule({
    id:"blindness",
    register(Puppet){
      const validCoverage=v=>["room","chat","both"].includes(v)?v:"room";
      const clone=value=>{try{return value==null?value:JSON.parse(JSON.stringify(value));}catch{return null;}};
      const setTimer=typeof ROOT.setTimeout==="function"?(fn,ms)=>ROOT.setTimeout(fn,ms):(typeof setTimeout==="function"?(fn,ms)=>setTimeout(fn,ms):null);
      const clearTimer=typeof ROOT.clearTimeout==="function"?id=>ROOT.clearTimeout(id):(typeof clearTimeout==="function"?id=>clearTimeout(id):null);
      const setTicker=typeof ROOT.setInterval==="function"?(fn,ms)=>ROOT.setInterval(fn,ms):(typeof setInterval==="function"?(fn,ms)=>setInterval(fn,ms):null);
      const clearTicker=typeof ROOT.clearInterval==="function"?id=>ROOT.clearInterval(id):(typeof clearInterval==="function"?id=>clearInterval(id):null);
      let state={blurEnabled:false,blackoutEnabled:false,blurCoverage:"room",blackoutCoverage:"room",blurStrength:50,blackoutOpacity:100};
      let style=null,blurLayer=null,blackoutLayer=null,timerLayer=null,closed=false,unregister=null,stopPresence=null;
      let activeSessionId=null,activeTimer=null,lastTimerState=null;
      let timerTimeout=null,timerInterval=null;
      let expiryInProgress=false;
      const usedTimerIds=new Set();
      function rememberTimerId(id){
        if(typeof id!=="string"||!id)return;
        usedTimerIds.delete(id);usedTimerIds.add(id);
        while(usedTimerIds.size>32)usedTimerIds.delete(usedTimerIds.values().next().value);
      }
      function isEndedTimerId(context,id){
        if(typeof id!=="string"||!id)return false;
        if(usedTimerIds.has(id))return true;
        try{
          const store=ROOT.PuppetClientAccountStore;
          const owner=context&&context.puppeteerId;
          if(store&&owner&&typeof store.getImposedControl==="function"){
            const record=store.getImposedControl(owner,"blindness");
            const ended=record&&record.payload&&record.payload.timerState;
            if(ended&&(ended.status==="expired"||ended.status==="cancelled")&&ended.timerId===id)return true;
          }
        }catch{}
        return false;
      }

      function nowMono(){
        try{
          if(ROOT.performance&&typeof ROOT.performance.now==="function"){
            const value=ROOT.performance.now();
            return Number.isFinite(value)?value:null;
          }
        }catch{}
        return null;
      }
      function remainingMs(timer){
        if(!timer)return 0;
        const wallRemaining=Math.max(0,timer.deadlineAt-Date.now());
        if(timer.monotonicDeadline!==null){
          const mono=nowMono();
          if(mono!==null)return Math.max(0,Math.min(Math.max(0,timer.monotonicDeadline-mono),wallRemaining));
        }
        return wallRemaining;
      }
      function getRegions(){
        const width=window.innerWidth,height=window.innerHeight,split=Math.round(width/2);
        return {
          room:{left:0,top:0,width:split,height},
          chat:{left:split,top:0,width:width-split,height}
        };
      }
      function render(){
        if(closed||!blurLayer||!blackoutLayer)return;
        const regions=getRegions();
        blurLayer.style.display=state.blurEnabled&&state.blurStrength>0?"block":"none";
        const br=state.blurCoverage==="both"?{left:0,top:0,width:window.innerWidth,height:window.innerHeight}:regions[state.blurCoverage];
        if(br)Object.assign(blurLayer.style,{left:br.left+"px",top:br.top+"px",width:br.width+"px",height:br.height+"px",backdropFilter:"blur("+((state.blurStrength/100)*(state.blurStrength/100)*30)+"px)","-webkit-backdrop-filter":"blur("+((state.blurStrength/100)*(state.blurStrength/100)*30)+"px)"});
        blackoutLayer.style.display=state.blackoutEnabled&&state.blackoutOpacity>0?"block":"none";
        const kr=state.blackoutCoverage==="both"?{left:0,top:0,width:window.innerWidth,height:window.innerHeight}:regions[state.blackoutCoverage];
        if(kr)Object.assign(blackoutLayer.style,{left:kr.left+"px",top:kr.top+"px",width:kr.width+"px",height:kr.height+"px",backgroundColor:"rgba(0,0,0,"+(state.blackoutOpacity/100)+")"});
      }
      function mount(){
        if(blurLayer)return;
        style=document.createElement("style");
        style.textContent="#pc-blindness-blur,#pc-blindness-blackout{position:fixed;display:none;pointer-events:none!important;z-index:"+BLINDNESS_Z+";box-sizing:border-box;}#pc-blindness-blur{backdrop-filter:blur(0);-webkit-backdrop-filter:blur(0);transition:backdrop-filter .08s;}#pc-blindness-blackout{transition:background-color .08s;}#pc-blindness-timer{position:fixed;pointer-events:none!important;box-sizing:border-box;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-weight:800;font-variant-numeric:tabular-nums;letter-spacing:.05em;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:calc(100vw - 24px);}";
        blurLayer=document.createElement("div");blurLayer.id="pc-blindness-blur";
        blackoutLayer=document.createElement("div");blackoutLayer.id="pc-blindness-blackout";
        document.documentElement.append(style,blurLayer,blackoutLayer);
        window.addEventListener("resize",render,true);
      }
      function removeTimerLayer(){
        try{timerLayer?.remove();}catch(error){console.warn("[Puppet Client Blindness] Timer overlay could not be removed.",error);}
        timerLayer=null;
      }
      function unmount(){
        try{window.removeEventListener("resize",render,true);}catch(error){console.warn("[Puppet Client Blindness] Resize cleanup failed.",error);}
        removeTimerLayer();
        for(const node of [blurLayer,blackoutLayer,style]){
          try{node?.remove?.();}catch(error){console.warn("[Puppet Client Blindness] Layer cleanup failed.",error);}
        }
        blurLayer=blackoutLayer=style=null;
      }
      function clearTimerSchedules(){
        if(timerTimeout!==null){if(clearTimer)clearTimer(timerTimeout);timerTimeout=null;}
        if(timerInterval!==null){if(clearTicker)clearTicker(timerInterval);timerInterval=null;}
      }
      function timerPlacement(position){
        switch(position){
          case "top-left":return {top:"12px",left:"12px",right:"auto",bottom:"auto",transform:"none"};
          case "top-right":return {top:"12px",left:"auto",right:"12px",bottom:"auto",transform:"none"};
          case "middle-left":return {top:"50%",left:"12px",right:"auto",bottom:"auto",transform:"translateY(-50%)"};
          case "center":return {top:"50%",left:"50%",right:"auto",bottom:"auto",transform:"translate(-50%,-50%)"};
          case "middle-right":return {top:"50%",left:"auto",right:"12px",bottom:"auto",transform:"translateY(-50%)"};
          case "bottom-left":return {top:"auto",left:"12px",right:"auto",bottom:"12px",transform:"none"};
          case "bottom-right":return {top:"auto",left:"auto",right:"12px",bottom:"12px",transform:"none"};
          case "bottom-center":return {top:"auto",left:"50%",right:"auto",bottom:"12px",transform:"translateX(-50%)"};
          case "top-center":
          default:return {top:"12px",left:"50%",right:"auto",bottom:"auto",transform:"translateX(-50%)"};
        }
      }
      function renderTimerOverlay(timer){
        if(!timer||!timerLayer||!timer.config||!timer.config.style)return;
        const appearance=timer.config.style;
        const placement=timerPlacement(appearance.position);
        const text=TIMER_MODEL.formatCountdown(remainingMs(timer));
        try{
          if(timerLayer.textContent!==text)timerLayer.textContent=text;
          Object.assign(timerLayer.style,{
            display:"block",position:"fixed",zIndex:String(TIMER_Z),pointerEvents:"none",
            color:appearance.color,fontSize:appearance.fontSize+"px",fontWeight:"800",
            fontVariantNumeric:"tabular-nums",letterSpacing:"0.05em",lineHeight:"1.1",
            whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis",
            padding:"6px 12px",borderRadius:"12px",boxSizing:"border-box",
            maxWidth:"calc(100vw - 24px)",
            background:appearance.background?"rgba(8,7,12,.72)":"transparent",
            textShadow:appearance.outline?"0 2px 4px #000, 0 0 8px rgba(0,0,0,.95)":"none",
            border:appearance.background?"1px solid rgba(255,255,255,.16)":"1px solid transparent",
            ...placement
          });
        }catch(error){console.warn("[Puppet Client Blindness] Timer overlay could not render.",error);}
      }
      function mountTimerOverlay(timer){
        if(closed||!timer)return;
        try{
          if(!timerLayer){
            timerLayer=document.createElement("div");
            timerLayer.id="pc-blindness-timer";
            timerLayer.setAttribute("aria-hidden","true");
            document.documentElement.append(timerLayer);
          }
          renderTimerOverlay(timer);
        }catch(error){
          // Expiry must still run even when the visual countdown cannot mount.
          console.warn("[Puppet Client Blindness] Timer overlay could not mount.",error);
          timerLayer=null;
        }
      }
      function currentTimerState(){
        if(activeTimer){
          return {status:"active",timerId:activeTimer.id,sessionId:activeTimer.sessionId,durationMs:activeTimer.config.durationMs,startedAt:activeTimer.startedAt,deadlineAt:activeTimer.deadlineAt,remainingMs:Math.max(0,Math.ceil(remainingMs(activeTimer))),controlRevision:activeTimer.controlRevision};
        }
        return lastTimerState?clone(lastTimerState):null;
      }
      function publicTimerState(){
        return currentTimerState();
      }
      function persistedTimerState(){
        return currentTimerState();
      }
      function announceTimer(puppeteerId){
        try{
          if(puppeteerId&&typeof Puppet.announce==="function")Puppet.announce({},puppeteerId);
        }catch(error){console.warn("[Puppet Client Blindness] Timer presence announcement failed.",error);}
      }
      function writeControlPayload(context,nextPayload){
        const target=context&&context.controlPayload;
        if(!target||typeof target!=="object")return;
        for(const key of Object.keys(target))delete target[key];
        Object.assign(target,clone(nextPayload));
      }
      function schemaPayload(timerStateOverride){
        const timerState=timerStateOverride===undefined?persistedTimerState():timerStateOverride;
        return {
          ...state,
          timer:activeTimer?clone(activeTimer.config):null,
          timerState
        };
      }
      function resultState(){
        return {...state,timer:activeTimer?clone(activeTimer.config):null,timerState:persistedTimerState()};
      }
      function newSessionId(){
        return "bs-"+Date.now().toString(36)+"-"+Math.random().toString(36).slice(2,9);
      }
      function createTimer(config,sessionId,remaining,duration,startedAt,controlRevision,puppeteerId){
        const now=Date.now();
        const mono=nowMono();
        const clamped=Math.max(0,Math.min(remaining,duration));
        return {
          id:config.id,config:clone(config),sessionId,
          durationMs:duration,startedAt:Number.isFinite(startedAt)?startedAt:now-(duration-clamped),
          deadlineAt:now+clamped,
          monotonicDeadline:mono===null?null:mono+clamped,
          controlRevision:controlRevision===undefined?null:controlRevision,
          puppeteerId:puppeteerId||null
        };
      }
      function scheduleTimer(timer){
        clearTimerSchedules();
        const delay=Math.max(0,remainingMs(timer));
        if(setTimer)timerTimeout=setTimer(()=>onTimerTimeout(timer),delay);
        if(setTicker)timerInterval=setTicker(()=>onTimerTick(timer),1000);
      }
      function startTimer(config,sessionId,context){
        const timer=createTimer(config,sessionId,config.durationMs,config.durationMs,Date.now(),context&&context.controlRevision,context&&context.puppeteerId);
        rememberTimerId(timer.id);
        activeTimer=timer;lastTimerState=null;
        scheduleTimer(timer);
        mountTimerOverlay(timer);
        return timer;
      }
      function cancelActiveTimer(reason){
        if(!activeTimer)return false;
        const old=activeTimer;
        clearTimerSchedules();
        removeTimerLayer();
        activeTimer=null;
        lastTimerState={status:"cancelled",timerId:old.id,sessionId:old.sessionId,durationMs:old.config.durationMs,deadlineAt:old.deadlineAt,cancelledAt:Date.now(),reason:reason||"cancelled"};
        return true;
      }
      function persistExpiry(timer,expiredAt,timerState){
        let effectiveState=timerState;
        try{
          const store=ROOT.PuppetClientAccountStore;
          if(store&&typeof store.getImposedControl==="function"&&typeof store.saveImposedControl==="function"){
            const owner=timer.puppeteerId;
            const current=owner?store.getImposedControl(owner,"blindness"):null;
            if(current&&current.enabled===true&&current.payload&&current.payload.timerState){
              const persisted=current.payload.timerState;
              if(persisted.timerId===timer.id&&persisted.sessionId===timer.sessionId){
                const tombstoneRevision=current.revision+1;
                effectiveState={...timerState,controlRevision:tombstoneRevision};
                const nextPayload={...current.payload,blurEnabled:false,blackoutEnabled:false,timer:null,timerState:clone(effectiveState)};
                const nextRecord={...current,revision:tombstoneRevision,enabled:false,status:"disabled",applied:false,appliedAt:null,lastError:null,updatedAt:expiredAt,operationId:"timer-expire-"+String(timer.id).slice(0,80)+"-"+String(expiredAt).slice(-8),payload:nextPayload};
                store.saveImposedControl(nextRecord);
                try{
                  if(typeof store.appendControlHistory==="function"){
                    store.appendControlHistory({
                      id:"timer-expire-"+String(timer.id).slice(0,120)+"-"+String(expiredAt).slice(-8),
                      ts:expiredAt,controlId:"blindness",puppet:String(Puppet.id),puppeteer:String(owner),
                      relationshipId:current.relationshipId,revision:nextRecord.revision,
                      enabled:false,action:"clear",status:"disabled",operationId:nextRecord.operationId
                    });
                  }
                }catch(historyError){console.warn("[Puppet Client Blindness] Timer expiry history could not be recorded.",historyError);}
              }
            }
          }
        }catch(error){console.warn("[Puppet Client Blindness] Timer expiry state could not be saved; it will be retried on restore.",error);}
        return effectiveState;
      }
      function expireActiveTimer(timer,reason){
        if(closed||!timer||!activeTimer||activeTimer!==timer||activeTimer.id!==timer.id||activeTimer.sessionId!==timer.sessionId)return false;
        if(expiryInProgress)return false;
        expiryInProgress=true;
        try{
          clearTimerSchedules();
          activeTimer=null;
          activeSessionId=null;
          const expiredAt=Date.now();
          const timerState={status:"expired",timerId:timer.id,sessionId:timer.sessionId,durationMs:timer.config.durationMs,deadlineAt:timer.deadlineAt,expiredAt,remainingMs:0,reason:reason||"elapsed"};
          lastTimerState=timerState;
          state={...state,blurEnabled:false,blackoutEnabled:false};
          // Remove the effect and countdown independently so one DOM failure
          // cannot leave blindness stuck after the deadline has elapsed.
          try{render();}catch(error){console.warn("[Puppet Client Blindness] Timer expiry render cleanup failed.",error);}
          removeTimerLayer();
          unmount();
          try{Puppet.setControlApplied?.("blindness",false);}catch{}
          lastTimerState=persistExpiry(timer,expiredAt,timerState);
          announceTimer(timer.puppeteerId);
          return true;
        }finally{expiryInProgress=false;}
      }
      function onTimerTick(timer){
        if(closed||!activeTimer||activeTimer!==timer)return;
        if(remainingMs(timer)<=0){expireActiveTimer(timer,"elapsed");return;}
        renderTimerOverlay(timer);
      }
      function onTimerTimeout(timer){
        if(closed||!activeTimer||activeTimer!==timer)return;
        const remaining=remainingMs(timer);
        if(remaining>0){
          timerTimeout=setTimer(()=>onTimerTimeout(timer),remaining);
          renderTimerOverlay(timer);
          return;
        }
        expireActiveTimer(timer,"elapsed");
      }
      function validateTimerPayload(raw){
        if(raw===undefined||raw===null)return null;
        if(!TIMER_MODEL)throw new TypeError("Timed Blindness support is unavailable on this client.");
        const checked=TIMER_MODEL.validateTimer(raw);
        if(!checked.ok)throw new RangeError(checked.errors[0]||"Timed Blindness settings are invalid.");
        return checked.timer;
      }
      function validateVisual(payload){
        if(!payload||typeof payload!=="object"||Array.isArray(payload))throw new TypeError("Blindness settings must be an object.");
        if(typeof payload.blurEnabled!=="boolean"||typeof payload.blackoutEnabled!=="boolean")throw new TypeError("Effect toggles must be boolean.");
        const num=(v,name)=>{const n=Number(v);if(!Number.isFinite(n))throw new TypeError(name+" must be a number.");return Math.max(0,Math.min(100,Math.round(n)));};
        return {blurEnabled:payload.blurEnabled,blackoutEnabled:payload.blackoutEnabled,blurCoverage:validCoverage(payload.blurCoverage),blackoutCoverage:validCoverage(payload.blackoutCoverage),blurStrength:num(payload.blurStrength,"Blur strength"),blackoutOpacity:num(payload.blackoutOpacity,"Blackout opacity")};
      }
      function recoverPersistedTimer(timerConfig,timerState){
        if(!timerConfig)return {ok:true,timer:null};
        const config=TIMER_MODEL?TIMER_MODEL.sanitiseTimer(timerConfig):null;
        if(!config)return {ok:false,reason:"invalid-timer-config"};
        if(!timerState||typeof timerState!=="object"||timerState.status!=="active"||timerState.timerId!==config.id){
          return {ok:false,reason:"invalid-timer-state",config};
        }
        const duration=config.durationMs;
        let deadline=Number(timerState.deadlineAt);
        if(!Number.isFinite(deadline)){
          const started=Number(timerState.startedAt);
          if(Number.isFinite(started))deadline=started+duration;
          else return {ok:false,reason:"missing-deadline",config};
        }
        let remaining=deadline-Date.now();
        if(!Number.isFinite(remaining))return {ok:false,reason:"invalid-deadline",config};
        if(remaining>duration)remaining=duration;
        if(remaining<=0)return {ok:false,reason:"elapsed",config,deadline};
        const sessionId=typeof timerState.sessionId==="string"&&/^[A-Za-z0-9._:-]{1,120}$/.test(timerState.sessionId)?timerState.sessionId:newSessionId();
        return {ok:true,config,remainingMs:remaining,sessionId,duration,deadlineAt:Number(timerState.deadlineAt)||deadline,startedAt:timerState.startedAt};
      }
      function restoreTimerExpired(context,recovery){
        activeTimer=null;activeSessionId=null;
        clearTimerSchedules();
        removeTimerLayer();
        state={...state,blurEnabled:false,blackoutEnabled:false};
        const expiredAt=Date.now();
        const config=recovery&&recovery.config;
        const timerId=config?config.id:null;
        const nextRevision=Number.isSafeInteger(context&&context.controlRevision)?context.controlRevision+1:null;
        lastTimerState={status:"expired",timerId,sessionId:null,durationMs:config?config.durationMs:null,deadlineAt:Number.isFinite(recovery&&recovery.deadline)?recovery.deadline:null,expiredAt,remainingMs:0,reason:recovery?recovery.reason:"elapsed",...(nextRevision!==null?{controlRevision:nextRevision}:{})};
        const nextPayload={...state,timer:null,timerState:lastTimerState};
        writeControlPayload(context,nextPayload);
        context?.markControlInactive?.("timer-expired");
        unmount();
        try{Puppet.setControlApplied?.("blindness",false);}catch{}
        announceTimer(context?.puppeteerId);
        return resultState();
      }
      unregister=Puppet.registerCommand("blindness.set",(payload,context)=>{
        const visual=validateVisual(payload);
        const requestedTimer=validateTimerPayload(payload.timer);
        const restoreMode=!!(context&&context.isRestore);
        const wantsVisual=visual.blurEnabled||visual.blackoutEnabled;
        const previousState=state;
        void previousState;

        if(restoreMode){
          // Restore/rollback replays saved state; it never starts a new timer
          // from the original duration. Expired or corrupt timer expiry means
          // the associated blindness is removed immediately.
          clearTimerSchedules();
          removeTimerLayer();
          state=visual;
          if(!wantsVisual){
            activeTimer=null;activeSessionId=null;lastTimerState=null;
            unmount();
            writeControlPayload(context,{...state,timer:null,timerState:null});
            return resultState();
          }
          if(payload.timerState&&typeof payload.timerState==="object"&&payload.timerState.status==="expired"&&!requestedTimer){
            // Fail closed if a corrupt enabled record carries an expired timer.
            return restoreTimerExpired(context,{reason:payload.timerState.reason||"elapsed",config:null,deadline:Number(payload.timerState.deadlineAt)||null});
          }
          if(requestedTimer){
            const recovery=recoverPersistedTimer(requestedTimer,payload.timerState);
            if(!recovery.ok){
              return restoreTimerExpired(context,recovery);
            }
            const sessionId=recovery.sessionId;
            activeSessionId=sessionId;
            const timer=createTimer(recovery.config,sessionId,recovery.remainingMs,recovery.duration,recovery.startedAt,context.controlRevision,context.puppeteerId);
            rememberTimerId(timer.id);
            activeTimer=timer;lastTimerState=null;
            mount();render();
            scheduleTimer(timer);mountTimerOverlay(timer);
            writeControlPayload(context,schemaPayload());
            return resultState();
          }
          activeTimer=null;activeSessionId=newSessionId();lastTimerState=null;
          mount();render();
          writeControlPayload(context,{...state,timer:null,timerState:null});
          return resultState();
        }

        if(!wantsVisual){
          const hadTimer=!!activeTimer;
          cancelActiveTimer("blindness-removed");
          if(!hadTimer)lastTimerState=null;
          activeSessionId=null;
          state=visual;
          clearTimerSchedules();
          removeTimerLayer();
          unmount();
          writeControlPayload(context,schemaPayload());
          return resultState();
        }

        const isTimerAdjustment=!!(requestedTimer&&requestedTimer.adjustMs!==undefined);
        if(isTimerAdjustment){
          if(!activeTimer||!activeTimer.sessionId||!(previousState.blurEnabled||previousState.blackoutEnabled)){
            throw new RangeError("There is no active Timed Blindness timer to adjust.");
          }
          if(activeTimer.sessionId!==activeSessionId)throw new RangeError("The active timer session is not valid.");
          if(requestedTimer.id===activeTimer.id)throw new RangeError("A timer adjustment needs a fresh timer operation ID.");
          if(isEndedTimerId(context,requestedTimer.id))throw new RangeError("This timer operation ID has already ended.");
          if(remainingMs(activeTimer)<=0)throw new RangeError("The active timer has already reached zero.");
        }

        const sessionContinues=!!activeSessionId&&(previousState.blurEnabled||previousState.blackoutEnabled);
        if(!sessionContinues){activeSessionId=newSessionId();lastTimerState=null;}
        const sessionId=activeSessionId;
        state=visual;
        mount();render();

        if(!requestedTimer){
          cancelActiveTimer("timer-disabled");
          writeControlPayload(context,schemaPayload());
          return resultState();
        }
        if(isTimerAdjustment){
          // Adjust the remaining time without removing blindness. The Puppet
          // is authoritative: it adds the validated delta to its own live
          // remaining time, clamps it to the safe range, and starts a new
          // timer operation with the same session association.
          const currentRemaining=remainingMs(activeTimer);
          const adjustedRemaining=Math.max(TIMER_MODEL.LIMITS.MIN_DURATION_MS,
            Math.min(TIMER_MODEL.LIMITS.MAX_DURATION_MS,Math.round(currentRemaining+requestedTimer.adjustMs)));
          const freshConfig={enabled:true,id:requestedTimer.id,durationMs:adjustedRemaining,preset:requestedTimer.preset,...(requestedTimer.style?{style:clone(requestedTimer.style)}:{})};
          rememberTimerId(freshConfig.id);
          const adjustedTimer=createTimer(freshConfig,sessionId,adjustedRemaining,adjustedRemaining,Date.now(),context&&context.controlRevision,context&&context.puppeteerId);
          activeTimer=adjustedTimer;lastTimerState=null;
          scheduleTimer(adjustedTimer);mountTimerOverlay(adjustedTimer);
          writeControlPayload(context,schemaPayload());
          return resultState();
        }
        if(activeTimer&&activeTimer.id===requestedTimer.id){
          // Same timer operation (for example a Black/Blur switch): preserve
          // its deadline, timer ID and session association without restarting.
          activeTimer.controlRevision=context&&context.controlRevision!==undefined?context.controlRevision:activeTimer.controlRevision;
          activeTimer.puppeteerId=(context&&context.puppeteerId)||activeTimer.puppeteerId;
          mountTimerOverlay(activeTimer);
        }else if(isEndedTimerId(context,requestedTimer.id)){
          // A stale resend of an expired/cancelled timer ID must never start a
          // second countdown; apply the visual change and keep the timer ended.
          writeControlPayload(context,schemaPayload());
          return resultState();
        }else{
          startTimer(requestedTimer,sessionId,context);
        }
        writeControlPayload(context,schemaPayload());
        return resultState();
      }, {
        controlId: "blindness",
        action: "set",
        defaultPayload: {
          blurEnabled: false, blackoutEnabled: false,
          blurCoverage: "room", blackoutCoverage: "room",
          blurStrength: 50, blackoutOpacity: 100
        }
      });
      const unregisterGet=Puppet.registerCommand("blindness.get",(payload,context)=>{
        const store=ROOT.PuppetClientAccountStore,Controls=ROOT.PuppetClientControls;
        if(!store||!Controls||typeof Controls.imposedRelationshipFor!=="function"||!context||!context.puppeteerId){
          throw new Error("The verified tether store is unavailable; timer status was not read.");
        }
        const relation=Controls.imposedRelationshipFor(store,context.puppeteerId,String(Puppet.id));
        if(!relation.ok)throw new Error("Only the verified Puppeteer of an active tether can read timer status.");
        // Authoritative catch-up: if the live timeout was throttled or missed,
        // a status request still expires an overdue timer before replying.
        if(activeTimer&&remainingMs(activeTimer)<=0){expireActiveTimer(activeTimer,"elapsed");}
        return resultState();
      },{controlId:"blindness",action:"get"});
      try{
        if(typeof Puppet.registerPresenceProvider==="function"){
          stopPresence=Puppet.registerPresenceProvider(()=>({blindnessTimer:publicTimerState()}));
        }
      }catch(error){console.warn("[Puppet Client Blindness] Timer presence provider could not be registered.",error);}
      return()=>{
        closed=true;
        clearTimerSchedules();
        removeTimerLayer();
        unregister?.();
        unregisterGet?.();
        stopPresence?.();
        unmount();
        try{Puppet.setControlApplied?.("blindness",false);}catch{}
      };
    }
  });
  console.info("[Puppet Client Blindness] Puppet executor registered.");
})();

/* ===== Puppet Client source: Features/Executors/Type.js ===== */
/* Puppet Client Type executor: private full-screen typing task overlay. */
(() => {
  "use strict";

  const ROOT = window;
  const LAYERS = ROOT.PuppetClientLayers || {};
  const TYPE_OVERLAY_Z = Number(LAYERS.TYPE_OVERLAY) || 2147483600;
  if (!ROOT.PuppetClientPuppetFeatures) {
    console.error("[Puppet Client Type] Puppet composer unavailable.");
    return;
  }

  ROOT.PuppetClientPuppetFeatures.registerModule({
    id: "type",

    register(Puppet) {
      let activeTask = null;
      let overlay = null;
      let style = null;
      let sentenceNode = null;
      let progressNode = null;
      let progressFill = null;
      let input = null;
      let feedback = null;
      let keyboardGuardAttached = false;
      let unregisterSet = null;
      let unregisterClear = null;
      let closed = false;

      const make = (tag, className, value) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (value !== undefined) node.textContent = String(value);
        return node;
      };

      function removeOverlay() {
        if (keyboardGuardAttached) {
          window.removeEventListener("keydown", guardKeyboard, true);
          keyboardGuardAttached = false;
        }
        overlay?.remove();
        style?.remove();
        overlay = style = sentenceNode = progressNode = progressFill = input = feedback = null;
      }

      function guardKeyboard(event) {
        if (!activeTask || !overlay) return;

        // Preserve browser/OS shortcuts such as closing or refreshing the tab.
        if (event.ctrlKey || event.metaKey || event.altKey ||
            event.key === "F5" || event.key === "F12") return;

        if (event.target === input) {
          if (event.key === "Tab") {
            event.preventDefault();
            event.stopImmediatePropagation();
            input.focus();
            return;
          }
          if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            event.stopImmediatePropagation();
            handleEnter();
            return;
          }

          // Do not let ordinary typing or game hotkeys escape the input.
          // Stopping propagation does not cancel the browser's text-editing default.
          event.stopImmediatePropagation();
          return;
        }

        event.preventDefault();
        event.stopImmediatePropagation();
        input?.focus();
      }

      function finishTask() {
        activeTask = null;
        removeOverlay();
      }

      function updateProgress() {
        if (!activeTask || !progressNode || !progressFill) return;
        progressNode.textContent =
          "Completed " + activeTask.completed + " of " + activeTask.repetitions;
        progressFill.style.width =
          ((activeTask.completed / activeTask.repetitions) * 100) + "%";
      }

      function completeEntry() {
        if (!activeTask || !input) return;

        activeTask.completed += 1;
        if (activeTask.completed >= activeTask.repetitions) {
          finishTask();
          return;
        }

        input.value = "";
        feedback.textContent = "Correct! Keep going with the next repetition.";
        feedback.classList.remove("lt-feedback-error");
        updateProgress();
        input.focus();
      }

      function handleInput() {
        if (!activeTask || !input) return;

        const value = input.value;

        if (activeTask.strict && !activeTask.text.startsWith(value)) {
          input.value = "";
          feedback.textContent = "Incorrect character — your entry was cleared. Start again.";
          feedback.classList.add("lt-feedback-error");
          input.focus();
          return;
        }

        if (value === activeTask.text) {
          completeEntry();
          return;
        }

        feedback.classList.remove("lt-feedback-error");
        if (activeTask.strict) {
          feedback.textContent = "Good — keep matching the sentence exactly.";
        } else {
          feedback.textContent = "Keep typing. Your entry completes automatically when it matches.";
        }
      }

      function handleEnter() {
        if (!activeTask || !input) return;

        // Enter always clears an unfinished entry, regardless of whether it
        // was correct so far. Completed repetitions are handled by input.
        input.value = "";
        feedback.textContent = "Entry cleared. Start again.";
        feedback.classList.remove("lt-feedback-error");
        input.focus();
      }

      function mountOverlay() {
        removeOverlay();

        style = make("style");
        style.textContent = [
          "#pc-type-overlay{position:fixed;inset:0;z-index:" + TYPE_OVERLAY_Z + ";display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:24px;overflow:auto;background:radial-gradient(120% 90% at 50% 0%,rgba(194,52,123,.16),transparent 58%),rgba(8,6,11,.92);pointer-events:auto;font-family:system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;color:#f4eff6}",
          "#pc-type-overlay.lt-blackout{background:#000}",
          "#pc-type-overlay *{box-sizing:border-box}",
          ".lt-panel{width:min(660px,100%);padding:clamp(22px,4vw,36px);border:1px solid #c05f8c;border-radius:19px;background:linear-gradient(180deg,rgba(251,220,233,.06),rgba(251,220,233,0) 44%),radial-gradient(120% 100% at 50% 0%,rgba(194,52,123,.12),transparent 58%),linear-gradient(180deg,#27212d,#18151e);box-shadow:0 38px 104px rgba(5,3,10,.82),0 8px 24px rgba(5,3,10,.56),inset 0 1px 0 rgba(251,220,233,.10);text-align:center}",
          ".lt-bubble{display:inline-flex;align-items:center;gap:8px;margin:0 auto 14px;padding:6px 12px;border:1px solid #c05f8c;border-radius:999px;background:rgba(194,52,123,.14);color:#f4aecd;font-size:10.5px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;box-shadow:inset 0 1px 0 rgba(251,220,233,.10)}",
          ".lt-title{margin:0 0 9px;color:#fbdce9;font-size:clamp(24px,3.6vw,32px);font-weight:700;letter-spacing:-.022em;line-height:1.2}",
          ".lt-description{margin:0 auto 22px;max-width:52ch;color:#d5ced9;font-size:14px;line-height:1.55}",
          ".lt-prompt{width:100%;margin:0 0 20px;padding:20px 22px;border:1px solid #c05f8c;border-radius:13px;background:radial-gradient(120% 150% at 0% 0%,rgba(194,52,123,.14),transparent 58%),linear-gradient(180deg,#211d27,#18151e);color:#f4eff6;font-size:clamp(18px,2.6vw,24px);font-weight:700;line-height:1.5;overflow-wrap:anywhere;white-space:pre-wrap;box-shadow:inset 3px 0 0 #c2347b,inset 0 1px 0 rgba(251,220,233,.08),0 10px 24px -14px rgba(5,3,10,.7)}",
          ".lt-input{display:block;width:100%;min-height:54px;padding:14px 16px;border:1px solid #91859b;border-radius:11px;outline:none;background:#0d0a12;color:#f4eff6;caret-color:#f4aecd;font-size:16px;font-weight:600;box-shadow:inset 0 1px 2px rgba(5,3,10,.45),inset 0 0 0 1px rgba(5,3,10,.12);transition:border-color .14s ease,box-shadow .14s ease}",
          ".lt-input:hover{border-color:#c05f8c}",
          ".lt-input:focus{border-color:#c2347b;box-shadow:0 0 0 2px #f4aecd,0 0 0 5px rgba(194,52,123,.20),inset 0 1px 2px rgba(5,3,10,.45)}",
          ".lt-input::placeholder{color:#afa7b6;font-weight:400}",
          ".lt-progress-row{display:flex;justify-content:space-between;gap:12px;margin:18px 1px 8px;color:#d5ced9;font-size:12px;font-weight:600;letter-spacing:.005em;font-variant-numeric:tabular-nums}",
          ".lt-progress-track{height:9px;overflow:hidden;border-radius:99px;background:#0d0a12;border:1px solid #3a3242;box-shadow:inset 0 1px 2px rgba(5,3,10,.45)}",
          ".lt-progress-fill{height:100%;width:0;border-radius:99px;background:linear-gradient(90deg,#9c2761,#c2347b);box-shadow:inset 0 1px 0 rgba(251,220,233,.24);transition:width .18s ease}",
          ".lt-feedback{min-height:20px;margin:13px 0 0;color:#f4aecd;font-size:12px;font-weight:600}",
          ".lt-feedback-error{color:#f68778}",
          "@media(prefers-reduced-motion:reduce){.lt-progress-fill,.lt-input{transition:none}}",
          "@media(forced-colors:active){#pc-type-overlay .lt-input:focus{outline:2px solid Highlight;outline-offset:2px}}",
          "@media(max-width:480px){#pc-type-overlay{padding:12px}.lt-panel{border-radius:15px;padding:22px 16px}.lt-prompt{padding:16px;font-size:18px}}"
        ].join("");

        overlay = make("div", "");
        overlay.id = "pc-type-overlay";
        if (activeTask.blackout) overlay.classList.add("lt-blackout");

        const panel = make("section", "lt-panel");
        const bubble = make("div", "lt-bubble", "Puppet Client · Typing task");
        const title = make("h1", "lt-title", "Type this sentence");
        const description = make("p", "lt-description", activeTask.strict
          ? "Every character must match in order. One incorrect character clears your entry immediately."
          : "Type the sentence as shown. It completes automatically when it matches; press Enter to clear an unfinished entry.");
        sentenceNode = make("div", "lt-prompt", activeTask.text);

        input = make("input", "lt-input");
        input.type = "text";
        input.autocomplete = "off";
        input.autocapitalize = "off";
        input.spellcheck = false;
        input.maxLength = 2000;
        input.placeholder = "Type the sentence here…";
        input.setAttribute("aria-label", "Type the displayed sentence");

        const progressRow = make("div", "lt-progress-row");
        progressNode = make("span", "", "");
        const countNode = make("span", "", activeTask.repetitions + " required");
        progressRow.append(progressNode, countNode);

        const track = make("div", "lt-progress-track");
        progressFill = make("div", "lt-progress-fill");
        track.appendChild(progressFill);
        feedback = make("p", "lt-feedback", "Take your time and type it carefully.");

        panel.append(bubble, title, description, sentenceNode, input, progressRow, track, feedback);
        overlay.appendChild(panel);
        document.documentElement.append(style, overlay);

        window.addEventListener("keydown", guardKeyboard, true);
        keyboardGuardAttached = true;

        input.addEventListener("input", event => {
          // A single input-event check is lightweight and avoids polling.
          if (!event.isComposing) handleInput();
        });
        input.addEventListener("compositionend", handleInput);

        overlay.addEventListener("pointerdown", event => {
          if (event.target !== input) {
            event.preventDefault();
            input.focus();
          }
        });

        updateProgress();
        input.focus();
      }

      function setTask(payload) {
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          throw new TypeError("Type task must be an object.");
        }

        const text = typeof payload.text === "string" ? payload.text.trim() : "";
        if (!text) throw new TypeError("The sentence cannot be empty.");
        if (text.length > 2000) throw new RangeError("The sentence cannot exceed 2000 characters.");

        const repetitions = Number(payload.repetitions);
        if (!Number.isInteger(repetitions) || repetitions < 1 || repetitions > 100) {
          throw new RangeError("Repetitions must be a whole number from 1 to 100.");
        }
        if (typeof payload.blackout !== "boolean") {
          throw new TypeError("Blackout must be a boolean.");
        }
        if (payload.strict !== undefined && typeof payload.strict !== "boolean") {
          throw new TypeError("Strict mode must be a boolean.");
        }

        activeTask = {
          text,
          repetitions,
          blackout: payload.blackout,
          strict: payload.strict === true,
          completed: 0
        };

        mountOverlay();
        return {
          active: true,
          repetitions: activeTask.repetitions,
          blackout: activeTask.blackout,
          strict: activeTask.strict
        };
      }

      function clearTask() {
        finishTask();
        return { cleared: true };
      }

      unregisterSet = Puppet.registerCommand("type.set", setTask, { controlId: "type", action: "set" });
      unregisterClear = Puppet.registerCommand("type.clear", clearTask, { controlId: "type", action: "clear" });

      return () => {
        closed = true;
        activeTask = null;
        removeOverlay();
        unregisterSet?.();
        unregisterClear?.();
      };
    }
  });

  console.info("[Puppet Client Type] Puppet executor registered.");
})();

/* ===== Puppet Client source: Features/Orgasm-Controller-Shared.js ===== */
/* Puppet Client Orgasm Controller shared model: configuration validation,
 * permission request validation, timer formatting and unique request IDs.
 * Pure helpers only: no DOM, network, timers or game globals.
 */
(() => {
  "use strict";

  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const CONTROL_ID = "orgasm-controller";
  const PERMISSION_MODES = Object.freeze(["none", "ask-puppet", "puppet-asks"]);
  const TIMER_STATUSES = Object.freeze(["stopped", "running", "paused"]);
  const LIMITS = Object.freeze({
    MIN_INTERVAL_MS: 1000,
    MAX_INTERVAL_MS: 24 * 60 * 60 * 1000,
    DEFAULT_INTERVAL_MS: 5 * 60 * 1000,
    PERMISSION_TIMEOUT_MS: 30 * 1000
  });
  const OPERATION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,160}$/;
  const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,120}$/;

  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function defaultConfig() {
    return {
      lockEnabled: false,
      permissionMode: "none",
      timer: {
        enabled: false,
        intervalMs: LIMITS.DEFAULT_INTERVAL_MS,
        status: "stopped"
      }
    };
  }

  function validInterval(value) {
    return typeof value === "number" && Number.isFinite(value) &&
      Number.isInteger(value) &&
      value >= LIMITS.MIN_INTERVAL_MS && value <= LIMITS.MAX_INTERVAL_MS;
  }

  // Strict validation for configuration sent by the Puppeteer. Runtime-only
  // timer fields (nextRunAt, remainingMs) are owned by the Puppet and are not
  // accepted as input here.
  function validateConfig(input) {
    if (!isObject(input)) {
      return { ok: false, errors: ["Orgasm Controller settings must be an object."], config: null };
    }
    const errors = [];
    const config = defaultConfig();

    if (input.lockEnabled !== undefined) {
      if (typeof input.lockEnabled !== "boolean") {
        errors.push("Orgasm Lock must be on or off.");
      } else {
        config.lockEnabled = input.lockEnabled;
      }
    }

    if (input.permissionMode !== undefined) {
      if (typeof input.permissionMode !== "string" ||
          !PERMISSION_MODES.includes(input.permissionMode)) {
        errors.push("Permission mode must be none, ask-puppet or puppet-asks.");
      } else {
        config.permissionMode = input.permissionMode;
      }
    }

    if (input.timer !== undefined) {
      if (!isObject(input.timer)) {
        errors.push("Timer settings must be an object.");
      } else {
        const timer = input.timer;
        if (timer.enabled !== undefined) {
          if (typeof timer.enabled !== "boolean") {
            errors.push("Automatic timer enabled must be true or false.");
          } else {
            config.timer.enabled = timer.enabled;
          }
        }
        if (timer.intervalMs !== undefined) {
          if (!validInterval(timer.intervalMs)) {
            errors.push("Timer interval must be a whole number of milliseconds between " +
              LIMITS.MIN_INTERVAL_MS + " and " + LIMITS.MAX_INTERVAL_MS + ".");
          } else {
            config.timer.intervalMs = timer.intervalMs;
          }
        }
        if (timer.status !== undefined) {
          if (typeof timer.status !== "string" ||
              !TIMER_STATUSES.includes(timer.status)) {
            errors.push("Timer status must be stopped, running or paused.");
          } else {
            config.timer.status = timer.status;
          }
        }
        if (!config.timer.enabled && config.timer.status !== "stopped") {
          errors.push("A disabled timer must be stopped.");
        }
      }
    }

    if (errors.length) return { ok: false, errors, config: null };
    return { ok: true, errors: [], config };
  }

  // Lenient read for stored records and restart restore. Invalid scalar fields
  // fall back to safe defaults; valid runtime timer fields are preserved.
  function sanitiseConfig(input) {
    const base = defaultConfig();
    const config = {
      lockEnabled: false,
      permissionMode: "none",
      timer: {
        enabled: false,
        intervalMs: LIMITS.DEFAULT_INTERVAL_MS,
        status: "stopped",
        nextRunAt: null,
        remainingMs: null
      }
    };
    if (!isObject(input)) return config;

    if (typeof input.lockEnabled === "boolean") config.lockEnabled = input.lockEnabled;
    if (typeof input.permissionMode === "string" &&
        PERMISSION_MODES.includes(input.permissionMode)) {
      config.permissionMode = input.permissionMode;
    }

    if (isObject(input.timer)) {
      const timer = input.timer;
      if (typeof timer.enabled === "boolean") config.timer.enabled = timer.enabled;
      if (typeof timer.intervalMs === "number" && Number.isFinite(timer.intervalMs)) {
        config.timer.intervalMs = Math.max(
          LIMITS.MIN_INTERVAL_MS,
          Math.min(LIMITS.MAX_INTERVAL_MS, Math.round(timer.intervalMs))
        );
      }
      if (typeof timer.status === "string" &&
          TIMER_STATUSES.includes(timer.status)) {
        config.timer.status = timer.status;
      }
      if (!config.timer.enabled) config.timer.status = "stopped";
      if (typeof timer.nextRunAt === "number" && Number.isFinite(timer.nextRunAt) &&
          timer.nextRunAt > 0) {
        config.timer.nextRunAt = Math.round(timer.nextRunAt);
      }
      if (typeof timer.remainingMs === "number" && Number.isFinite(timer.remainingMs) &&
          timer.remainingMs >= 0) {
        config.timer.remainingMs = Math.max(
          0,
          Math.min(config.timer.intervalMs, Math.round(timer.remainingMs))
        );
      }
    }
    if (!config.timer.enabled) config.timer.status = "stopped";
    return config;
  }

  function validateForcePayload(input) {
    if (!isObject(input)) {
      return { ok: false, errors: ["Forced Orgasm payload must be an object."], payload: null };
    }
    if (typeof input.operationId !== "string" ||
        !OPERATION_ID_PATTERN.test(input.operationId)) {
      return {
        ok: false,
        errors: ["A valid Forced Orgasm operation ID is required."],
        payload: null
      };
    }
    return { ok: true, errors: [], payload: { operationId: input.operationId } };
  }

  function validateDecisionPayload(input) {
    if (!isObject(input)) {
      return { ok: false, errors: ["Permission decision payload must be an object."], payload: null };
    }
    const errors = [];
    if (typeof input.requestId !== "string" ||
        !REQUEST_ID_PATTERN.test(input.requestId)) {
      errors.push("A valid permission request ID is required.");
    }
    if (input.decision !== "accept" && input.decision !== "deny") {
      errors.push("Decision must be accept or deny.");
    }
    if (errors.length) return { ok: false, errors, payload: null };
    return {
      ok: true,
      errors: [],
      payload: { requestId: input.requestId, decision: input.decision }
    };
  }

  function validateCancelPayload(input) {
    if (!isObject(input)) {
      return { ok: false, errors: ["Cancellation payload must be an object."], payload: null };
    }
    if (typeof input.requestId !== "string" ||
        !REQUEST_ID_PATTERN.test(input.requestId)) {
      return {
        ok: false,
        errors: ["A valid permission request ID is required."],
        payload: null
      };
    }
    return { ok: true, errors: [], payload: { requestId: input.requestId } };
  }

  function createRequestId() {
    return "or-" + Date.now().toString(36) + "-" +
      Math.random().toString(36).slice(2, 10);
  }

  function formatRemaining(remainingMs) {
    const value = Number.isFinite(remainingMs) ? remainingMs : 0;
    const totalSeconds = Math.max(0, Math.ceil(value / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const pad = number => String(number).padStart(2, "0");
    return hours > 0
      ? hours + ":" + pad(minutes) + ":" + pad(seconds)
      : pad(minutes) + ":" + pad(seconds);
  }

  ROOT.PuppetClientOrgasmShared = Object.freeze({
    CONTROL_ID,
    PERMISSION_MODES,
    TIMER_STATUSES,
    LIMITS,
    OPERATION_ID_PATTERN,
    REQUEST_ID_PATTERN,
    clone,
    defaultConfig,
    validateConfig,
    sanitiseConfig,
    validateForcePayload,
    validateDecisionPayload,
    validateCancelPayload,
    createRequestId,
    formatRemaining
  });
  console.info("[Puppet Client Orgasm Controller] Shared model ready.");
})();

/* ===== Puppet Client source: Features/Executors/Orgasm-Controller.js ===== */
/* Puppet Client Orgasm Controller executor: authoritative Puppet-side lock,
 * forced orgasm, automatic timer, and permission-request state machine.
 *
 * Bondage Club integration uses only verified game APIs:
 * - ActivityOrgasmPrepare(C, Bypass) begins an orgasm attempt.
 * - ActivityOrgasmStart(C) actually starts the orgasm after the timer.
 * - ActivityOrgasmStop(C, Progress) stops an active orgasm.
 * - ActivitySetArousal(C, Progress) sets the arousal meter.
 * The lock is enforced locally through Mod SDK hooks; the game has no stored
 * OrgasmLock field. Missing APIs are reported honestly through capabilities.
 */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientPuppetFeatures) {
    console.error("[Puppet Client Orgasm Controller] Puppet composer is unavailable.");
    return;
  }
  const SHARED = ROOT.PuppetClientOrgasmShared;
  if (!SHARED) {
    console.error("[Puppet Client Orgasm Controller] Shared Orgasm Controller model is unavailable.");
    return;
  }

  const CONTROL_ID = SHARED.CONTROL_ID;
  const LAYERS = ROOT.PuppetClientLayers || {};
  const POPUP_Z = Number(LAYERS.POPUP) || 2147483400;
  const HOOK_PRIORITY = 100;
  const MAX_RECENT_RESULTS = 100;
  const FORCED_BYPASS_WINDOW_MS = 25000;

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  ROOT.PuppetClientPuppetFeatures.registerModule({
    id: CONTROL_ID,

    register(Puppet) {
      const setTimer = typeof ROOT.setTimeout === "function"
        ? ROOT.setTimeout
        : (typeof setTimeout === "function" ? setTimeout : null);
      const clearTimer = typeof ROOT.clearTimeout === "function"
        ? ROOT.clearTimeout
        : (typeof clearTimeout === "function" ? clearTimeout : null);

      let config = SHARED.sanitiseConfig(SHARED.defaultConfig());
      let timerNextRunAt = null;
      let timerRemainingMs = null;
      let timerHandle = null;
      let timerToken = 0;
      let pendingTimeout = null;
      let pending = null;
      let lastResult = null;
      let activePuppeteerId = null;
      let currentRevision = null;
      let closed = false;
      let forcedPrepareBypass = false;
      let forcedStartBypassUntil = 0;

      const recentResults = new Map();
      const hookRemovers = [];
      const unregisterCommands = [];
      let stopPresence = null;
      let popupEl = null;
      let popupStyleEl = null;
      let popupButtons = [];
      let popupRequestId = null;
      let noticeEl = null;
      let noticeTimer = null;
      let activeRelationshipId = null;

      let capabilities = detectCapabilities();

      try {
        const store = ROOT.PuppetClientAccountStore;
        const record = store && typeof store.getRelationshipRecord === "function"
          ? store.getRelationshipRecord() : null;
        const parent = record && record.parent && record.parent.memberNumber;
        if (parent) activePuppeteerId = String(parent);
      } catch {}

      function detectCapabilities() {
        const modApi = ROOT.PuppetClientModSDK && ROOT.PuppetClientModSDK.api;
        const hookAvailable = !!(modApi && typeof modApi.hookFunction === "function");
        const playerAvailable = !!(ROOT.Player && typeof ROOT.Player === "object");
        const prepareAvailable = typeof ROOT.ActivityOrgasmPrepare === "function";
        const startAvailable = typeof ROOT.ActivityOrgasmStart === "function";
        const setArousalAvailable = typeof ROOT.ActivitySetArousal === "function";
        return {
          lock: !!(hookAvailable && playerAvailable && prepareAvailable && startAvailable),
          forced: !!(playerAvailable && prepareAvailable && setArousalAvailable)
        };
      }

      function updateActivePuppeteer(context) {
        if (context && context.puppeteerId) {
          activePuppeteerId = String(context.puppeteerId);
        }
      }

      function storedPayload() {
        return {
          lockEnabled: config.lockEnabled === true,
          permissionMode: config.permissionMode,
          timer: {
            enabled: config.timer.enabled === true,
            intervalMs: config.timer.intervalMs,
            status: config.timer.status,
            nextRunAt: Number.isFinite(timerNextRunAt) ? timerNextRunAt : null,
            remainingMs: Number.isFinite(timerRemainingMs) ? timerRemainingMs : null
          }
        };
      }

      function writeControlPayload(context, payload) {
        const target = context && context.controlPayload;
        if (!target || typeof target !== "object") return;
        for (const key of Object.keys(target)) delete target[key];
        Object.assign(target, clone(payload));
      }

      function pendingSummary() {
        if (!pending) return null;
        return {
          requestId: pending.requestId,
          operationId: pending.operationId,
          status: pending.status,
          source: pending.source,
          permissionMode: pending.permissionMode,
          createdAt: pending.createdAt,
          expiresAt: pending.expiresAt
        };
      }

      function snapshot() {
        return {
          controlId: CONTROL_ID,
          lockEnabled: config.lockEnabled === true,
          permissionMode: config.permissionMode,
          timer: {
            enabled: config.timer.enabled === true,
            intervalMs: config.timer.intervalMs,
            status: config.timer.status,
            nextRunAt: Number.isFinite(timerNextRunAt) ? timerNextRunAt : null,
            remainingMs: Number.isFinite(timerRemainingMs) ? timerRemainingMs : null
          },
          revision: currentRevision,
          capabilities: { lock: capabilities.lock, forced: capabilities.forced },
          pending: pendingSummary(),
          lastResult: lastResult ? clone(lastResult) : null,
          requestTimeoutMs: SHARED.LIMITS.PERMISSION_TIMEOUT_MS
        };
      }

      function announce() {
        if (!activePuppeteerId || typeof Puppet.announce !== "function") return;
        try {
          Puppet.announce({}, activePuppeteerId);
        } catch (error) {
          console.warn("[Puppet Client Orgasm Controller] Presence announcement failed.", error);
        }
      }

      function rememberResult(result) {
        const copy = clone(result);
        lastResult = copy;
        if (copy && copy.operationId) {
          recentResults.set(copy.operationId, {
            relationshipId: activeRelationshipId || null,
            result: copy
          });
          while (recentResults.size > MAX_RECENT_RESULTS) {
            recentResults.delete(recentResults.keys().next().value);
          }
        }
        return copy;
      }

      function isPlayerCharacter(character) {
        if (!character || typeof character !== "object") return false;
        if (ROOT.Player && character === ROOT.Player) return true;
        if (typeof character.IsPlayer === "function") {
          try { return character.IsPlayer() === true; }
          catch { return false; }
        }
        return false;
      }

      function isOrgasmInProgress() {
        const settings = ROOT.Player && ROOT.Player.ArousalSettings;
        const timer = Number(settings && settings.OrgasmTimer);
        if (!Number.isFinite(timer) || timer <= 0) return false;
        const now = Number.isFinite(Number(ROOT.CurrentTime))
          ? Number(ROOT.CurrentTime) : Date.now();
        return timer > now;
      }

      function executeOrgasmNow() {
        if (!capabilities.forced) {
          return {
            ok: false,
            code: "GAME_API_UNAVAILABLE",
            message: "The Bondage Club orgasm API is unavailable on this client."
          };
        }
        const player = ROOT.Player;
        if (!player || typeof player !== "object") {
          return {
            ok: false,
            code: "GAME_API_UNAVAILABLE",
            message: "The game player object is unavailable on this client."
          };
        }
        if (isOrgasmInProgress()) {
          return {
            ok: false,
            code: "ALREADY_IN_PROGRESS",
            message: "An orgasm is already in progress on the Puppet."
          };
        }
        const wasLocked = config.lockEnabled === true;
        const settings = player.ArousalSettings;
        const beforeTimer = Number(settings && settings.OrgasmTimer) || 0;
        let bypassSet = false;
        try {
          forcedPrepareBypass = true;
          if (wasLocked) {
            forcedStartBypassUntil = Date.now() + FORCED_BYPASS_WINDOW_MS;
            bypassSet = true;
          }
          ROOT.ActivitySetArousal(player, 99);
          try { ROOT.ActivityOrgasmGameResistCount = 496.5; } catch {}
          ROOT.ActivityOrgasmPrepare(player);
          const afterTimer = Number(settings && settings.OrgasmTimer) || 0;
          const started = Number.isFinite(afterTimer) && afterTimer > 0 &&
            afterTimer !== beforeTimer;
          if (!started) {
            if (bypassSet) forcedStartBypassUntil = 0;
            return {
              ok: false,
              code: "ORGASM_NOT_STARTED",
              message: "Bondage Club did not start an orgasm; denial, edging or the current game state blocked it."
            };
          }
          return { ok: true };
        } catch (error) {
          if (bypassSet) forcedStartBypassUntil = 0;
          return {
            ok: false,
            code: "GAME_API_FAILED",
            message: "The game could not trigger the orgasm: " +
              (error && error.message ? error.message : String(error))
          };
        } finally {
          forcedPrepareBypass = false;
        }
      }

      // ---- Puppet-side permission popup -----------------------------------

      function removePopupDom() {
        if (popupEl) {
          try { popupEl.remove(); } catch {}
        }
        if (popupStyleEl) {
          try { popupStyleEl.remove(); } catch {}
        }
        popupEl = null;
        popupStyleEl = null;
        popupButtons = [];
        popupRequestId = null;
      }

      function closePopup() {
        removePopupDom();
      }

      function disablePopupButtons() {
        for (const button of popupButtons) {
          try { button.disabled = true; } catch {}
        }
      }

      function closeNotice() {
        if (noticeTimer !== null && clearTimer) {
          try { clearTimer(noticeTimer); } catch {}
        }
        noticeTimer = null;
        if (noticeEl) {
          try { noticeEl.remove(); } catch {}
        }
        noticeEl = null;
      }

      function showPuppetNotice(message) {
        const text = String(message || "");
        if (!text) return;
        closeNotice();
        const doc = ROOT.document;
        if (!doc || !doc.body || typeof doc.createElement !== "function") return;
        const node = doc.createElement("div");
        node.id = "pc-orgasm-notice";
        node.className = "pc-orgasm-notice";
        node.setAttribute("role", "status");
        node.textContent = text;
        node.style.cssText =
          "position:fixed;left:50%;top:16px;transform:translateX(-50%);" +
          "z-index:" + (POPUP_Z + 2) + ";max-width:min(420px,92vw);box-sizing:border-box;" +
          "background:linear-gradient(180deg,rgba(251,220,233,.06),rgba(251,220,233,0) 46%),radial-gradient(120% 140% at 0% 0%,rgba(194,52,123,.12),transparent 60%),linear-gradient(180deg,#27212d,#18151e);color:#f4eff6;border:1px solid #c05f8c;border-radius:11px;" +
          "padding:10px 14px;box-shadow:0 38px 104px rgba(5,3,10,.82),0 8px 24px rgba(5,3,10,.56),inset 0 1px 0 rgba(251,220,233,.08);" +
          "font:600 12px/1.45 system-ui,sans-serif;";
        doc.body.appendChild(node);
        noticeEl = node;
        if (setTimer) {
          noticeTimer = setTimer(() => {
            noticeTimer = null;
            if (noticeEl === node) {
              try { node.remove(); } catch {}
              noticeEl = null;
            }
          }, 5000);
        }
      }

      function makePopupButton(doc, label, primary, handler) {
        const button = doc.createElement("button");
        button.type = "button";
        button.className = "pc-button" + (primary ? " pc-button--primary" : "");
        button.textContent = label;
        button.style.cssText =
          "appearance:none;border:1px solid " + (primary ? "#a52368" : "#91859b") + ";" +
          "background:" + (primary ? "linear-gradient(180deg,#b83076,#9c2761)" : "linear-gradient(180deg,#211d27,#18151e)") + ";" +
          "color:" + (primary ? "#fffafc" : "#f4eff6") + ";" +
          "font:600 12px/1.2 system-ui,sans-serif;padding:9px 14px;min-height:36px;border-radius:8px;cursor:pointer;box-shadow:" + (primary ? "inset 0 1px 0 rgba(251,220,233,.26),0 6px 18px -4px rgba(126,22,82,.58),0 2px 4px rgba(5,3,10,.35)" : "inset 0 1px 0 rgba(251,220,233,.08),0 1px 2px rgba(5,3,10,.25)") + ";";
        button.style.transition = "background .14s cubic-bezier(.2,.6,.2,1),border-color .14s cubic-bezier(.2,.6,.2,1),color .14s cubic-bezier(.2,.6,.2,1),box-shadow .14s cubic-bezier(.2,.6,.2,1),transform .14s cubic-bezier(.2,.6,.2,1)";
        button.addEventListener("click", handler);
        return button;
      }

      function showPuppetPopup() {
        if (!pending) return;
        removePopupDom();
        const doc = ROOT.document;
        if (!doc || !doc.body || typeof doc.createElement !== "function") return;
        const requestId = pending.requestId;
        const isPuppetAsks = pending.permissionMode === "puppet-asks";

        let stacked = false;
        try {
          const tether = typeof doc.getElementById === "function"
            ? doc.getElementById("pc-tether-popup") : null;
          stacked = !!(tether && tether.hidden !== true);
        } catch {}
        const root = doc.createElement("div");
        root.id = "pc-orgasm-popup";
        root.className = "pc-orgasm-popup pc-orgasm-exec-popup";
        root.setAttribute("role", "dialog");
        root.setAttribute("aria-modal", "false");
        root.setAttribute("aria-label", "Orgasm request");
        root.style.cssText =
          "position:fixed;left:50%;top:" + (stacked ? "calc(50% + 180px)" : "50%") +
          ";transform:translate(-50%,-50%);" +
          "z-index:" + (POPUP_Z + 1) + ";width:min(360px,92vw);box-sizing:border-box;" +
          "max-height:" + (stacked ? "calc(50vh - 150px)" : "88vh") + ";overflow:auto;" +
          "background:linear-gradient(180deg,rgba(251,220,233,.06),rgba(251,220,233,0) 42%),radial-gradient(120% 100% at 50% 0%,rgba(194,52,123,.12),transparent 58%),linear-gradient(180deg,#27212d,#18151e);color:#f4eff6;border:1px solid #c05f8c;border-radius:15px;" +
          "padding:18px;box-shadow:0 38px 104px rgba(5,3,10,.82),0 8px 24px rgba(5,3,10,.56),inset 0 1px 0 rgba(251,220,233,.08);" +
          "font:13px/1.45 system-ui,sans-serif;";

        const kicker = doc.createElement("div");
        kicker.textContent = "ORGASM CONTROLLER";
        kicker.style.cssText =
          "font-size:10.5px;letter-spacing:.1em;font-weight:600;color:#f4aecd;margin-bottom:5px;text-transform:uppercase;";
        const title = doc.createElement("div");
        title.textContent = "Orgasm requested";
        title.style.cssText = "font-size:17.5px;font-weight:700;letter-spacing:-.016em;line-height:1.3;color:#f4eff6;margin-bottom:6px;";
        const message = doc.createElement("p");
        message.textContent = isPuppetAsks
          ? "An orgasm was requested. Ask your Puppeteer for permission, or deny it."
          : "Your Puppeteer requested an orgasm. Accept or deny it.";
        message.style.cssText = "margin:0 0 8px;font-size:12.5px;line-height:1.5;color:#d5ced9;";
        const expiry = doc.createElement("p");
        expiry.textContent = "This request expires in " +
          Math.round(SHARED.LIMITS.PERMISSION_TIMEOUT_MS / 1000) +
          " seconds without an answer.";
        expiry.style.cssText = "margin:0 0 14px;font-size:11.5px;line-height:1.5;color:#afa7b6;";
        const actions = doc.createElement("div");
        actions.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;";

        const guard = () => !closed && pending && pending.requestId === requestId;

        if (isPuppetAsks) {
          const ask = makePopupButton(doc, "Ask Puppeteer", true, () => {
            if (!guard() || pending.status !== "pending-approval") return;
            disablePopupButtons();
            pending.status = "awaiting-puppeteer";
            pending.awaitingPuppeteer = true;
            closePopup();
            announce();
          });
          const deny = makePopupButton(doc, "Deny", false, () => {
            if (!guard()) return;
            disablePopupButtons();
            finishPending("denied", "The Puppet denied the orgasm request.");
          });
          actions.append(ask, deny);
        } else {
          const accept = makePopupButton(doc, "Accept", true, () => {
            if (!guard() || pending.status !== "pending-approval") return;
            disablePopupButtons();
            const exec = executeOrgasmNow();
            finishPending(
              exec.ok ? "completed" : "failed",
              exec.ok ? "Orgasm triggered on the Puppet." : exec.message
            );
          });
          const deny = makePopupButton(doc, "Deny", false, () => {
            if (!guard()) return;
            disablePopupButtons();
            finishPending("denied", "The Puppet denied the orgasm request.");
          });
          actions.append(accept, deny);
        }

        root.append(kicker, title, message, expiry, actions);
        const styleEl = doc.createElement("style");
        styleEl.textContent =
          ".pc-orgasm-exec-popup{animation:pc-orgasm-exec-in 120ms ease-out}" +
          "@keyframes pc-orgasm-exec-in{from{opacity:0}to{opacity:1}}" +
          ".pc-orgasm-exec-popup .pc-button{transition:background .14s cubic-bezier(.2,.6,.2,1),border-color .14s cubic-bezier(.2,.6,.2,1),color .14s cubic-bezier(.2,.6,.2,1),box-shadow .14s cubic-bezier(.2,.6,.2,1),transform .14s cubic-bezier(.2,.6,.2,1)}" +
          ".pc-orgasm-exec-popup .pc-button:hover:not(:disabled){border-color:#91859b!important;background:linear-gradient(180deg,#2a2531,#211d27)!important;box-shadow:inset 0 1px 0 rgba(251,220,233,.10),0 2px 4px rgba(5,3,10,.35)!important}" +
          ".pc-orgasm-exec-popup .pc-button--primary:hover:not(:disabled){border-color:#c83b84!important;background:linear-gradient(180deg,#be357d,#a32b6c)!important;color:#fffafc!important;box-shadow:inset 0 1px 0 rgba(251,220,233,.28),0 8px 20px -4px rgba(126,22,82,.62)!important}" +
          ".pc-orgasm-exec-popup .pc-button:active:not(:disabled){transform:translateY(1px)!important;background:linear-gradient(180deg,#3d3546,#211d27)!important;box-shadow:inset 0 2px 4px rgba(5,3,10,.45)!important}" +
          ".pc-orgasm-exec-popup .pc-button--primary:active:not(:disabled){border-color:#79194f!important;background:linear-gradient(180deg,#9c2761,#79194f)!important;box-shadow:inset 0 2px 4px rgba(5,3,10,.45)!important}" +
          ".pc-orgasm-exec-popup .pc-button:disabled{opacity:1!important;cursor:not-allowed!important;background:#18151e!important;border-color:#3a3242!important;color:#8b8292!important;box-shadow:none!important}" +
          "@media(prefers-reduced-motion:reduce){.pc-orgasm-exec-popup{animation:none}.pc-orgasm-exec-popup .pc-button{transition:none!important}.pc-orgasm-exec-popup .pc-button:active:not(:disabled){transform:none!important}}" +
          "@media(forced-colors:active){.pc-orgasm-exec-popup .pc-button:focus-visible{outline:2px solid Highlight!important;outline-offset:2px!important;box-shadow:none!important}}";
        const styleHost = doc.head || doc.documentElement || doc.body;
        if (styleHost) {
          styleHost.appendChild(styleEl);
          popupStyleEl = styleEl;
        }
        doc.body.appendChild(root);
        popupEl = root;
        popupRequestId = requestId;
        popupButtons = [...actions.children];
      }

      // ---- Pending request lifecycle --------------------------------------

      function clearPendingTimeout() {
        if (pendingTimeout !== null && clearTimer) {
          try { clearTimer(pendingTimeout); } catch {}
        }
        pendingTimeout = null;
      }

      function schedulePendingExpiry(requestId) {
        clearPendingTimeout();
        if (!setTimer) return;
        pendingTimeout = setTimer(() => {
          pendingTimeout = null;
          if (!pending || pending.requestId !== requestId) return;
          finishPending("expired", "The orgasm request expired before approval.");
        }, SHARED.LIMITS.PERMISSION_TIMEOUT_MS);
      }

      function finishPending(status, message) {
        if (!pending) return null;
        const request = pending;
        pending = null;
        clearPendingTimeout();
        closePopup();
        const result = rememberResult({
          requestId: request.requestId,
          operationId: request.operationId,
          source: request.source,
          status,
          at: Date.now(),
          message: message || status
        });
        if (request.permissionMode === "puppet-asks" &&
            (request.awaitingPuppeteer === true || status === "cancelled")) {
          let noticeText;
          if (status === "completed") {
            noticeText = "Your Puppeteer approved. The orgasm was triggered.";
          } else if (status === "denied") {
            noticeText = "Your Puppeteer denied the orgasm request.";
          } else if (status === "expired") {
            noticeText = "No decision arrived from your Puppeteer. The request expired.";
          } else if (status === "cancelled") {
            noticeText = "The orgasm request was cancelled.";
          } else if (status === "failed") {
            noticeText = "Your Puppeteer approved, but the orgasm could not be started: " +
              (message || "the game refused it.");
          } else {
            noticeText = message || "The orgasm request finished.";
          }
          showPuppetNotice(noticeText);
        }
        announce();
        return clone(result);
      }

      function newRequestId() {
        let id = SHARED.createRequestId();
        let guard = 0;
        while ((pending && pending.requestId === id) && guard < 10) {
          id = SHARED.createRequestId();
          guard += 1;
        }
        return id;
      }

      function beginRequest(requestId, operationId, source) {
        if (pending) return { busy: true };
        const mode = config.permissionMode;
        if (mode === "none") {
          const exec = executeOrgasmNow();
          const result = rememberResult({
            requestId,
            operationId,
            source,
            status: exec.ok ? "completed" : "failed",
            at: Date.now(),
            message: exec.ok ? "Orgasm triggered on the Puppet." : exec.message
          });
          announce();
          return clone(result);
        }
        pending = {
          requestId,
          operationId,
          source,
          permissionMode: mode,
          status: "pending-approval",
          awaitingPuppeteer: false,
          createdAt: Date.now(),
          expiresAt: Date.now() + SHARED.LIMITS.PERMISSION_TIMEOUT_MS,
          puppeteerId: activePuppeteerId
        };
        schedulePendingExpiry(requestId);
        showPuppetPopup();
        announce();
        return clone(pendingSummary());
      }

      // ---- Authoritative timer --------------------------------------------

      function clearTimerSchedule() {
        timerToken += 1;
        if (timerHandle !== null && clearTimer) {
          try { clearTimer(timerHandle); } catch {}
        }
        timerHandle = null;
      }

      function scheduleTimer() {
        clearTimerSchedule();
        if (closed || !setTimer) return;
        if (!config.timer.enabled || config.timer.status !== "running" ||
            !Number.isFinite(timerNextRunAt)) return;
        const token = timerToken;
        const delay = Math.max(0, timerNextRunAt - Date.now());
        timerHandle = setTimer(() => onTimerFired(token), delay);
      }

      function onTimerFired(token) {
        timerHandle = null;
        if (closed || token !== timerToken) return;
        if (!config.timer.enabled || config.timer.status !== "running") return;
        const now = Date.now();
        const interval = config.timer.intervalMs;
        let due = Number.isFinite(timerNextRunAt) ? timerNextRunAt : now;
        let next = due + interval;
        while (next <= now) next += interval;
        timerNextRunAt = next;
        timerRemainingMs = null;

        if (!pending) {
          const requestId = newRequestId();
          beginRequest(requestId, "timer-" + requestId, "timer");
        }
        announce();
        scheduleTimer();
      }

      function computeTimerTransition(previous, next, restore, nextRuntime) {
        const now = Date.now();
        const interval = next.intervalMs;
        if (!next.enabled || next.status === "stopped") {
          return { status: "stopped", nextRunAt: null, remainingMs: null };
        }
        if (next.status === "paused") {
          let remaining;
          if (restore && Number.isFinite(nextRuntime.remainingMs)) {
            remaining = nextRuntime.remainingMs;
          } else if (previous.enabled && previous.status === "paused" &&
                     previous.intervalMs === interval &&
                     Number.isFinite(previous.remainingMs)) {
            remaining = previous.remainingMs;
          } else if (previous.enabled && previous.status === "running" &&
                     Number.isFinite(previous.nextRunAt)) {
            remaining = Math.max(0, previous.nextRunAt - now);
          } else {
            remaining = interval;
          }
          remaining = Math.max(0, Math.min(interval, Math.round(remaining)));
          return { status: "paused", nextRunAt: null, remainingMs: remaining };
        }
        // Running.
        if (restore) {
          let due = Number.isFinite(nextRuntime.nextRunAt)
            ? nextRuntime.nextRunAt : null;
          if (due === null) {
            const savedRemaining = Number.isFinite(nextRuntime.remainingMs)
              ? nextRuntime.remainingMs : interval;
            due = now + Math.max(0, Math.min(interval, savedRemaining));
          }
          if (due <= now) {
            const missed = Math.floor((now - due) / interval) + 1;
            due += missed * interval;
          }
          return { status: "running", nextRunAt: due, remainingMs: null };
        }
        let due;
        if (previous.enabled && previous.status === "running" &&
            previous.intervalMs === interval &&
            Number.isFinite(previous.nextRunAt)) {
          due = previous.nextRunAt;
          if (due <= now) {
            const missed = Math.floor((now - due) / interval) + 1;
            due += missed * interval;
          }
        } else if (previous.enabled && previous.status === "paused" &&
                   previous.intervalMs === interval &&
                   Number.isFinite(previous.remainingMs)) {
          due = now + Math.max(0, previous.remainingMs);
        } else {
          due = now + interval;
        }
        return { status: "running", nextRunAt: due, remainingMs: null };
      }

      function relationshipError(code, message) {
        const error = new Error(message);
        error.code = code;
        return error;
      }

      function reject(context, code, message) {
        if (context && typeof context.respond === "function") {
          context.respond("error", null, { code, message });
          return null;
        }
        throw relationshipError(code, message);
      }

      function checkRelationship(context, actorRaw) {
        const store = ROOT.PuppetClientAccountStore;
        const Controls = ROOT.PuppetClientControls;
        if (!store || !Controls ||
            typeof store.getRelationshipRecord !== "function" ||
            typeof Controls.imposedRelationshipFor !== "function") {
          return {
            ok: false,
            code: "STORAGE_UNAVAILABLE",
            message: "The Puppet account store is unavailable; nothing was executed."
          };
        }
        const relation = Controls.imposedRelationshipFor(
          store,
          actorRaw,
          store.memberNumber
        );
        if (!relation.ok) {
          const messages = {
            NOT_TETHERED: "Only the verified Puppeteer of an active tether can use the Orgasm Controller.",
            WRONG_PUPPET: "This Orgasm Controller command targets another Puppet account.",
            SEALED: "Puppeteer controls are sealed on this account.",
            DOM_BLOCKED: "The Dom Client is blocked on this account.",
            INVALID_RELATIONSHIP: "The saved tether has no valid relationship identifier."
          };
          return {
            ok: false,
            code: relation.code || "NOT_TETHERED",
            message: messages[relation.code] || "The tether is not valid for the Orgasm Controller."
          };
        }
        return { ok: true, relationshipId: relation.relationshipId };
      }

      // ---- Game hooks -----------------------------------------------------

      function addHook(path, callback) {
        const modApi = ROOT.PuppetClientModSDK && ROOT.PuppetClientModSDK.api;
        const remove = modApi.hookFunction(path, HOOK_PRIORITY, callback);
        if (typeof remove !== "function") {
          throw new Error("The hook for " + path + " did not return a cleanup function.");
        }
        hookRemovers.push(remove);
      }

      function installHooks() {
        if (!capabilities.lock) return;
        try {
          addHook("ActivityOrgasmPrepare", (args, next) => {
            if (closed) return next(args);
            const character = args && args[0];
            if (!isPlayerCharacter(character)) return next(args);
            if (config.lockEnabled === true && !forcedPrepareBypass) {
              try {
                if (character.ArousalSettings) character.ArousalSettings.Progress = 95;
              } catch {}
              return;
            }
            return next(args);
          });
          addHook("ActivityOrgasmStart", (args, next) => {
            if (closed) return next(args);
            const character = args && args[0];
            if (!isPlayerCharacter(character)) return next(args);
            if (config.lockEnabled === true) {
              if (forcedStartBypassUntil && Date.now() <= forcedStartBypassUntil) {
                forcedStartBypassUntil = 0;
              } else {
                try {
                  if (typeof ROOT.ActivityOrgasmStop === "function") {
                    ROOT.ActivityOrgasmStop(character, 95);
                  } else if (character.ArousalSettings) {
                    character.ArousalSettings.OrgasmTimer = 0;
                    character.ArousalSettings.OrgasmStage = 0;
                    character.ArousalSettings.Progress = 95;
                  }
                } catch (error) {
                  console.warn("[Puppet Client Orgasm Controller] Could not stop locked orgasm.", error);
                }
                return;
              }
            }
            return next(args);
          });
        } catch (error) {
          console.warn("[Puppet Client Orgasm Controller] Game hooks could not be installed; Orgasm Lock is unavailable.", error);
          for (let index = hookRemovers.length - 1; index >= 0; index -= 1) {
            try { hookRemovers[index](); } catch {}
          }
          hookRemovers.length = 0;
          capabilities = { ...capabilities, lock: false };
        }
      }

      // ---- Commands -------------------------------------------------------

      function onSet(payload, context) {
        updateActivePuppeteer(context);
        const restoreMode = !!(context && context.isRestore);
        let nextConfig;
        if (restoreMode) {
          nextConfig = SHARED.sanitiseConfig(payload);
        } else {
          const checked = SHARED.validateConfig(payload);
          if (!checked.ok) {
            throw new RangeError(checked.errors[0] || "Orgasm Controller settings are invalid.");
          }
          nextConfig = checked.config;
        }
        if (nextConfig.lockEnabled && !capabilities.lock) {
          throw new Error("Orgasm Lock cannot be enforced because the Bondage Club orgasm API is unavailable on this client.");
        }
        if (nextConfig.timer.enabled && !capabilities.forced) {
          throw new Error("Automatic Orgasm Timer cannot run because the Bondage Club orgasm API is unavailable on this client.");
        }

        const andRuntimeNext = restoreMode
          ? {
              nextRunAt: nextConfig.timer.nextRunAt,
              remainingMs: nextConfig.timer.remainingMs
            }
          : { nextRunAt: null, remainingMs: null };
        const previous = {
          enabled: config.timer.enabled === true,
          status: config.timer.status,
          intervalMs: config.timer.intervalMs,
          nextRunAt: timerNextRunAt,
          remainingMs: timerRemainingMs
        };
        const transition = computeTimerTransition(
          previous,
          nextConfig.timer,
          restoreMode,
          andRuntimeNext
        );

        config = {
          lockEnabled: nextConfig.lockEnabled === true,
          permissionMode: nextConfig.permissionMode,
          timer: {
            enabled: nextConfig.timer.enabled === true,
            intervalMs: nextConfig.timer.intervalMs,
            status: transition.status
          }
        };
        timerNextRunAt = transition.nextRunAt;
        timerRemainingMs = transition.remainingMs;
        if (context && context.controlRevision !== undefined &&
            context.controlRevision !== null) {
          currentRevision = context.controlRevision;
        }
        const timerPendingCancel = !restoreMode && !!pending &&
          pending.source === "timer" &&
          (config.timer.enabled !== true || config.timer.status !== "running" ||
            config.timer.intervalMs !== previous.intervalMs);
        if (restoreMode) {
          pending = null;
          lastResult = null;
          recentResults.clear();
          clearPendingTimeout();
          closePopup();
          closeNotice();
        }
        writeControlPayload(context, storedPayload());
        scheduleTimer();
        if (timerPendingCancel) {
          finishPending("cancelled", "The automatic timer changed before the request was approved.");
        } else {
          announce();
        }
        return snapshot();
      }

      function onClear(payload, context) {
        updateActivePuppeteer(context);
        if (pending) finishPending("cancelled", "The orgasm request was cancelled.");
        clearPendingTimeout();
        closePopup();
        clearTimerSchedule();
        config = SHARED.sanitiseConfig(SHARED.defaultConfig());
        timerNextRunAt = null;
        timerRemainingMs = null;
        forcedPrepareBypass = false;
        forcedStartBypassUntil = 0;
        lastResult = null;
        recentResults.clear();
        closeNotice();
        currentRevision = null;
        writeControlPayload(context, storedPayload());
        return snapshot();
      }

      function onForce(payload, context) {
        updateActivePuppeteer(context);
        const relation = checkRelationship(context, context && context.puppeteerId);
        if (!relation.ok) return reject(context, relation.code, relation.message);
        activeRelationshipId = relation.relationshipId;
        const checked = SHARED.validateForcePayload(payload);
        if (!checked.ok) return reject(context, "INVALID_PAYLOAD", checked.errors[0]);
        const operationId = checked.payload.operationId;

        if (pending && pending.operationId === operationId) {
          return { ...pendingSummary(), duplicate: true };
        }
        const cached = recentResults.get(operationId);
        if (cached && cached.relationshipId === activeRelationshipId) {
          return { ...clone(cached.result), duplicate: true };
        }
        if (cached) recentResults.delete(operationId);
        if (!capabilities.forced) {
          return reject(
            context,
            "GAME_API_UNAVAILABLE",
            "The Bondage Club orgasm API is unavailable on this client; the request was not executed."
          );
        }
        if (pending) {
          return reject(context, "BUSY", "Another orgasm request is already awaiting a decision.");
        }
        const requestId = newRequestId();
        return beginRequest(requestId, operationId, "manual");
      }

      function onDecide(payload, context) {
        updateActivePuppeteer(context);
        const relation = checkRelationship(context, context && context.puppeteerId);
        if (!relation.ok) return reject(context, relation.code, relation.message);
        activeRelationshipId = relation.relationshipId;
        const checked = SHARED.validateDecisionPayload(payload);
        if (!checked.ok) return reject(context, "INVALID_PAYLOAD", checked.errors[0]);
        const requestId = checked.payload.requestId;
        const decision = checked.payload.decision;
        if (!pending || pending.requestId !== requestId) {
          return reject(context, "STALE_REQUEST", "This orgasm request is no longer pending.");
        }
        if (Date.now() >= pending.expiresAt) {
          finishPending("expired", "The orgasm request expired before approval.");
          return reject(context, "STALE_REQUEST", "The orgasm request expired before a decision.");
        }
        if (pending.status !== "awaiting-puppeteer") {
          return reject(context, "INVALID_STATE", "This orgasm request is not waiting for the Puppeteer.");
        }
        disablePopupButtons();
        if (decision === "deny") {
          return finishPending("denied", "The Puppeteer denied the orgasm request.");
        }
        const exec = executeOrgasmNow();
        return finishPending(
          exec.ok ? "completed" : "failed",
          exec.ok ? "Orgasm triggered on the Puppet." : exec.message
        );
      }

      function onCancel(payload, context) {
        updateActivePuppeteer(context);
        const relation = checkRelationship(context, context && context.puppeteerId);
        if (!relation.ok) return reject(context, relation.code, relation.message);
        activeRelationshipId = relation.relationshipId;
        const checked = SHARED.validateCancelPayload(payload);
        if (!checked.ok) return reject(context, "INVALID_PAYLOAD", checked.errors[0]);
        const requestId = checked.payload.requestId;
        if (!pending || pending.requestId !== requestId) {
          return reject(context, "STALE_REQUEST", "This orgasm request is no longer pending.");
        }
        if (Date.now() >= pending.expiresAt) {
          finishPending("expired", "The orgasm request expired before cancellation.");
          return reject(context, "STALE_REQUEST", "The orgasm request already expired.");
        }
        return finishPending("cancelled", "The Puppeteer cancelled the orgasm request.");
      }

      try {
        installHooks();
        unregisterCommands.push(Puppet.registerCommand("orgasmController.set", onSet, {
          controlId: CONTROL_ID,
          action: "set",
          defaultPayload: SHARED.defaultConfig()
        }));
        unregisterCommands.push(Puppet.registerCommand("orgasmController.clear", onClear, {
          controlId: CONTROL_ID,
          action: "clear"
        }));
        unregisterCommands.push(Puppet.registerCommand("orgasmController.get", () => snapshot(), {
          controlId: CONTROL_ID,
          action: "get"
        }));
        unregisterCommands.push(Puppet.registerCommand("orgasmController.force", onForce, {}));
        unregisterCommands.push(Puppet.registerCommand("orgasmController.decide", onDecide, {}));
        unregisterCommands.push(Puppet.registerCommand("orgasmController.cancel", onCancel, {}));
        if (typeof Puppet.registerPresenceProvider === "function") {
          stopPresence = Puppet.registerPresenceProvider(() => ({
            orgasmController: snapshot()
          }));
        }
      } catch (error) {
        cleanup();
        throw error;
      }

      function cleanup() {
        if (closed) return;
        closed = true;
        clearTimerSchedule();
        clearPendingTimeout();
        closePopup();
        closeNotice();
        pending = null;
        forcedPrepareBypass = false;
        forcedStartBypassUntil = 0;
        for (let index = hookRemovers.length - 1; index >= 0; index -= 1) {
          try { hookRemovers[index](); }
          catch (error) {
            console.warn("[Puppet Client Orgasm Controller] Hook cleanup failed:", error);
          }
        }
        hookRemovers.length = 0;
        try { stopPresence?.(); } catch {}
        stopPresence = null;
        for (let index = unregisterCommands.length - 1; index >= 0; index -= 1) {
          try { unregisterCommands[index]?.(); }
          catch (error) {
            console.warn("[Puppet Client Orgasm Controller] Command cleanup failed:", error);
          }
        }
        unregisterCommands.length = 0;
      }

      return cleanup;
    }
  });

  console.info("[Puppet Client Orgasm Controller] Puppet executor registered.");
})();

/* ===== Puppet Client source: Features/Orgasm-Request-Popup.js ===== */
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

/* ===== Puppet Client source: Features/Position-Controller-Shared.js ===== */
/* Puppet Client Position Controller shared model.
 * Category-accurate model matching LSCG's Assume Pose and the real Bondage
 * Club pose catalogue:
 * - BodyUpper: BaseUpper, Yoked, OverTheHead, BackBoxTie, BackElbowTouch, BackCuffs
 * - BodyLower: BaseLower, LegsClosed, Kneel, KneelingSpread (Spread is not a
 *   normal menu pose and is intentionally excluded)
 * - BodyFull: AllFours (the one Full Pose shortcut; Hogtied is not substituted)
 *
 * Canonical state uses actual game pose names:
 *   { upperPose, lowerPose, fullPose, lockEnabled, lastUpperPose, lastLowerPose }
 * When fullPose is "AllFours", upperPose and lowerPose are null. Legacy
 * positionId and armPosition/legPosition/mode records migrate here; those old
 * fields are never emitted in new commands or snapshots.
 *
 * Pure helpers only: no DOM, network, timers or game globals.
 */
(() => {
  "use strict";

  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const CONTROL_ID = "position-controller";
  const LOCK_STATES = Object.freeze([
    "disabled", "enabling", "awaiting-confirmation", "active", "updating",
    "temporarily-unavailable", "failed", "disconnected", "cancelled"
  ]);
  const CATEGORIES = Object.freeze({
    UPPER: "BodyUpper",
    LOWER: "BodyLower",
    FULL: "BodyFull"
  });

  // Order is intentional and verified against the current BC menu catalogue.
  // The compact workspace keeps Arms Down, Yoked, OverTheHead, Box Tie,
  // Elbows Together, Back Cuffs on the upper side, and Standing, Legs Closed,
  // Kneeling, Knees Spread on the lower side so the reference state remains
  // second upper pose (Yoked) + third lower pose (Kneel).
  const UPPER_POSES = Object.freeze([
    Object.freeze({
      pose: "BaseUpper", key: "BaseUpper", category: "BodyUpper", icon: "base-upper",
      label: "Arms Down", shortLabel: "Arms Down",
      description: "Neutral upper-body pose with arms down.",
      tooltip: "BaseUpper (BodyUpper) — Arms Down"
    }),
    Object.freeze({
      pose: "Yoked", key: "Yoked", category: "BodyUpper", icon: "yoked",
      label: "Yoked", shortLabel: "Yoked",
      description: "Upper arms out, elbows bent, hands raised beside the head.",
      tooltip: "Yoked (BodyUpper) — Arms out, hands up"
    }),
    Object.freeze({
      pose: "OverTheHead", key: "OverTheHead", category: "BodyUpper", icon: "over-the-head",
      label: "Arms Over Head", shortLabel: "Over Head",
      description: "Both arms raised above the head.",
      tooltip: "OverTheHead (BodyUpper) — Arms raised over head"
    }),
    Object.freeze({
      pose: "BackBoxTie", key: "BackBoxTie", category: "BodyUpper", icon: "back-box-tie",
      label: "Box Tie", shortLabel: "Box Tie",
      description: "Upper arms at the sides with forearms bent behind the back.",
      tooltip: "BackBoxTie (BodyUpper) — Hands behind back, elbows out"
    }),
    Object.freeze({
      pose: "BackElbowTouch", key: "BackElbowTouch", category: "BodyUpper", icon: "back-elbow-touch",
      label: "Elbows Together", shortLabel: "Elbows",
      description: "Elbows drawn together behind the back with arms folded close.",
      tooltip: "BackElbowTouch (BodyUpper) — Elbows together behind back"
    }),
    Object.freeze({
      pose: "BackCuffs", key: "BackCuffs", category: "BodyUpper", icon: "back-cuffs",
      label: "Back Cuffs", shortLabel: "Back Cuffs",
      description: "Elbows bent with wrists brought together behind the lower back.",
      tooltip: "BackCuffs (BodyUpper) — Wrists cuffed behind back"
    })
  ]);

  const LOWER_POSES = Object.freeze([
    Object.freeze({
      pose: "BaseLower", key: "BaseLower", category: "BodyLower", icon: "base-lower",
      label: "Standing", title: "Standing", shortLabel: "Standing",
      description: "Standing with legs slightly apart.",
      tooltip: "BaseLower (BodyLower) — Standing"
    }),
    Object.freeze({
      pose: "LegsClosed", key: "LegsClosed", category: "BodyLower", icon: "legs-closed",
      label: "Legs Closed", title: "Legs Closed", shortLabel: "Legs Closed",
      description: "Standing with legs together.",
      tooltip: "LegsClosed (BodyLower) — Legs closed"
    }),
    Object.freeze({
      pose: "Kneel", key: "Kneel", category: "BodyLower", icon: "kneel",
      label: "Kneeling", title: "Kneeling", shortLabel: "Kneeling",
      description: "Kneeling with knees and lower legs close together.",
      tooltip: "Kneel (BodyLower) — Kneeling"
    }),
    Object.freeze({
      pose: "KneelingSpread", key: "KneelingSpread", category: "BodyLower", icon: "kneeling-spread",
      label: "Knees Spread", title: "Kneeling · Knees Spread", shortLabel: "Knees Spread",
      description: "Kneeling with knees spread wide.",
      tooltip: "KneelingSpread (BodyLower) — Kneeling, knees spread"
    })
  ]);

  const ALL_FOURS = Object.freeze({
    id: "allfours",
    key: "AllFours",
    pose: "AllFours",
    category: "BodyFull",
    icon: "all-fours",
    label: "All Fours",
    shortLabel: "All Fours",
    kind: "full",
    title: "All Fours",
    description: "Combined full-body pose that overrides the upper and lower poses.",
    tooltip: "AllFours (BodyFull) — All Fours; requires supporting items and AllowedActivePose"
  });

  const FULL_POSES = Object.freeze([ALL_FOURS]);
  const DEFAULT_UPPER_POSE = "BaseUpper";
  const DEFAULT_LOWER_POSE = "BaseLower";

  const UPPER_BY_POSE = new Map(UPPER_POSES.map(item => [item.pose, item]));
  const LOWER_BY_POSE = new Map(LOWER_POSES.map(item => [item.pose, item]));
  const FULL_BY_POSE = new Map(FULL_POSES.map(item => [item.pose, item]));

  // Legacy UI keys from the old compact model. Migration only; never emitted.
  const LEGACY_UPPER_KEY_TO_POSE = Object.freeze({
    down: "BaseUpper",
    yoked: "Yoked",
    up: "OverTheHead",
    back: "BackBoxTie",
    elbows: "BackElbowTouch",
    wrists: "BackCuffs"
  });
  const LEGACY_LOWER_KEY_TO_POSE = Object.freeze({
    stand: "BaseLower",
    closed: "LegsClosed",
    kneel: "Kneel",
    kneelspread: "KneelingSpread"
  });
  const LEGACY_UPPER_POSE_TO_KEY = Object.freeze(Object.fromEntries(
    Object.entries(LEGACY_UPPER_KEY_TO_POSE).map(([key, pose]) => [pose, key])
  ));
  const LEGACY_LOWER_POSE_TO_KEY = Object.freeze(Object.fromEntries(
    Object.entries(LEGACY_LOWER_KEY_TO_POSE).map(([key, pose]) => [pose, key])
  ));

  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function hasOwn(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key);
  }

  function isUpperPose(value) {
    return typeof value === "string" && UPPER_BY_POSE.has(value);
  }

  function isLowerPose(value) {
    return typeof value === "string" && LOWER_BY_POSE.has(value);
  }

  function isFullPose(value) {
    return typeof value === "string" && FULL_BY_POSE.has(value);
  }

  function getUpperPose(value) {
    return isUpperPose(value) ? UPPER_BY_POSE.get(value) : null;
  }

  function getLowerPose(value) {
    return isLowerPose(value) ? LOWER_BY_POSE.get(value) : null;
  }

  function getFullPose(value) {
    return isFullPose(value) ? FULL_BY_POSE.get(value) : null;
  }

  function listUpperPoses() {
    return UPPER_POSES.slice();
  }

  function listLowerPoses() {
    return LOWER_POSES.slice();
  }

  function listFullPoses() {
    return FULL_POSES.slice();
  }

  // Lenient resolvers used only while reading legacy stored records.
  function resolveUpperValue(value) {
    if (isUpperPose(value)) return value;
    if (typeof value === "string" && hasOwn(LEGACY_UPPER_KEY_TO_POSE, value)) {
      return LEGACY_UPPER_KEY_TO_POSE[value];
    }
    return null;
  }

  function resolveLowerValue(value) {
    if (isLowerPose(value)) return value;
    if (typeof value === "string" && hasOwn(LEGACY_LOWER_KEY_TO_POSE, value)) {
      return LEGACY_LOWER_KEY_TO_POSE[value];
    }
    return null;
  }

  function resolveFullValue(value) {
    if (value === "allfours") return "AllFours";
    return isFullPose(value) ? value : null;
  }

  function defaultPayload() {
    return {
      upperPose: DEFAULT_UPPER_POSE,
      lowerPose: DEFAULT_LOWER_POSE,
      fullPose: null,
      lockEnabled: false,
      lastUpperPose: DEFAULT_UPPER_POSE,
      lastLowerPose: DEFAULT_LOWER_POSE
    };
  }

  function parseLegacyPositionId(id) {
    if (typeof id !== "string" || !id) return null;
    if (id === "allfours") {
      return { upperPose: null, lowerPose: null, fullPose: "AllFours" };
    }
    const match = /^([a-z]+)-([a-z]+)$/.exec(id);
    if (!match) return null;
    if (!hasOwn(LEGACY_LOWER_KEY_TO_POSE, match[1]) ||
        !hasOwn(LEGACY_UPPER_KEY_TO_POSE, match[2])) {
      return null;
    }
    return {
      upperPose: LEGACY_UPPER_KEY_TO_POSE[match[2]],
      lowerPose: LEGACY_LOWER_KEY_TO_POSE[match[1]],
      fullPose: null
    };
  }

  function legacyPositionIdFromState(state) {
    const clean = sanitisePayload(state);
    if (clean.fullPose) return "allfours";
    const lowerKey = LEGACY_LOWER_POSE_TO_KEY[clean.lowerPose];
    const upperKey = LEGACY_UPPER_POSE_TO_KEY[clean.upperPose];
    return lowerKey && upperKey ? lowerKey + "-" + upperKey : "";
  }

  function getPosition(id) {
    const parsed = parseLegacyPositionId(id);
    if (!parsed) return null;
    if (parsed.fullPose) {
      return {
        id: "allfours",
        label: ALL_FOURS.label,
        shortLabel: ALL_FOURS.shortLabel,
        kind: "full",
        upperPose: null,
        lowerPose: null,
        fullPose: parsed.fullPose,
        tooltip: ALL_FOURS.tooltip
      };
    }
    const upper = getUpperPose(parsed.upperPose);
    const lower = getLowerPose(parsed.lowerPose);
    return {
      id,
      label: lower.title + ", " + upper.label,
      shortLabel: upper.label + " + " + lower.label,
      kind: "individual",
      upperPose: upper.pose,
      lowerPose: lower.pose,
      fullPose: null,
      tooltip: lower.title + ", " + upper.label +
        " (" + upper.pose + " + " + lower.pose + ")"
    };
  }

  function isSupportedPosition(id) {
    return !!getPosition(id);
  }

  // Strict validation for new commands. Legacy fields are rejected here and
  // are accepted only by sanitisePayload() for stored-record migration.
  function validatePayload(input) {
    if (!isObject(input)) {
      return { ok: false, errors: ["Position Controller settings must be an object."], payload: null };
    }
    const allowed = new Set([
      "upperPose", "lowerPose", "fullPose", "lockEnabled",
      "lastUpperPose", "lastLowerPose"
    ]);
    const errors = [];
    const keys = Object.keys(input);
    for (const key of keys) {
      if (!allowed.has(key)) errors.push("Unknown Position Controller field: " + key + ".");
    }
    if (!keys.some(key => key === "upperPose" || key === "lowerPose" ||
        key === "fullPose" || key === "lockEnabled")) {
      errors.push("Choose an upper-body pose, lower-body pose, All Fours or Position Lock.");
    }

    const hasUpper = hasOwn(input, "upperPose");
    const hasLower = hasOwn(input, "lowerPose");
    const hasFull = hasOwn(input, "fullPose");
    const fullRequested = hasFull && input.fullPose !== null && input.fullPose !== undefined;

    if (hasFull) {
      if (input.fullPose !== null && !isFullPose(input.fullPose)) {
        errors.push("Choose the supported BodyFull All Fours pose, or null for individual poses.");
      }
    }
    if (hasUpper) {
      if (input.upperPose === null) {
        if (!fullRequested) errors.push("Choose a supported BodyUpper pose.");
      } else if (!isUpperPose(input.upperPose)) {
        errors.push("Choose a supported BodyUpper pose.");
      }
    }
    if (hasLower) {
      if (input.lowerPose === null) {
        if (!fullRequested) errors.push("Choose a supported BodyLower pose.");
      } else if (!isLowerPose(input.lowerPose)) {
        errors.push("Choose a supported BodyLower pose.");
      }
    }
    if (fullRequested) {
      if ((hasUpper && input.upperPose !== null) || (hasLower && input.lowerPose !== null)) {
        errors.push("Full Pose overrides Upper and Lower; do not combine All Fours with individual poses.");
      }
    }
    if (hasFull && input.fullPose === null && !hasUpper && !hasLower && !hasOwn(input, "lockEnabled")) {
      errors.push("Choose an upper-body pose, lower-body pose, All Fours or Position Lock.");
    }
    if (input.lockEnabled !== undefined && typeof input.lockEnabled !== "boolean") {
      errors.push("Position Lock must be on or off.");
    }
    if (input.lastUpperPose !== undefined && !isUpperPose(input.lastUpperPose)) {
      errors.push("Saved Upper Body preference must be a supported BodyUpper pose.");
    }
    if (input.lastLowerPose !== undefined && !isLowerPose(input.lastLowerPose)) {
      errors.push("Saved Lower Body preference must be a supported BodyLower pose.");
    }
    if (errors.length) return { ok: false, errors, payload: null };
    const payload = {};
    for (const key of keys) payload[key] = input[key];
    return { ok: true, errors: [], payload };
  }

  // Lenient parser for stored records, restore and legacy migration:
  // - v1/v2: { positionId: "kneel-yoked" | "allfours", lockEnabled }
  // - old compact: { mode, armPosition, legPosition, lastArmPosition,
  //   lastLegPosition, lockEnabled }
  // - new: { upperPose, lowerPose, fullPose, lockEnabled, lastUpperPose,
  //   lastLowerPose }
  function sanitisePayload(input) {
    const result = defaultPayload();
    if (!isObject(input)) return result;

    const legacy = typeof input.positionId === "string"
      ? parseLegacyPositionId(input.positionId) : null;

    const oldArm = resolveUpperValue(input.armPosition);
    const oldLeg = resolveLowerValue(input.legPosition);
    const oldLastArm = resolveUpperValue(input.lastArmPosition);
    const oldLastLeg = resolveLowerValue(input.lastLegPosition);
    const directUpper = resolveUpperValue(input.upperPose);
    const directLower = resolveLowerValue(input.lowerPose);
    const directLastUpper = resolveUpperValue(input.lastUpperPose);
    const directLastLower = resolveLowerValue(input.lastLowerPose);

    const legacyPrefUpper = legacy ? legacy.upperPose : null;
    const legacyPrefLower = legacy ? legacy.lowerPose : null;
    const lastUpper = directLastUpper || oldLastArm || directUpper || oldArm ||
      legacyPrefUpper || DEFAULT_UPPER_POSE;
    const lastLower = directLastLower || oldLastLeg || directLower || oldLeg ||
      legacyPrefLower || DEFAULT_LOWER_POSE;

    // Full Pose overrides both individual categories. A non-null, unsupported
    // fullPose is ignored here and rejected by recognisedStoredPayload/restore.
    let fullPose = null;
    if (hasOwn(input, "fullPose")) {
      fullPose = resolveFullValue(input.fullPose);
    } else if (input.mode === "allfours") {
      fullPose = "AllFours";
    } else if (legacy && legacy.fullPose) {
      fullPose = legacy.fullPose;
    }

    if (fullPose) {
      result.upperPose = null;
      result.lowerPose = null;
      result.fullPose = fullPose;
      result.lastUpperPose = lastUpper;
      result.lastLowerPose = lastLower;
    } else {
      const upper = directUpper || oldArm || legacyPrefUpper || lastUpper || DEFAULT_UPPER_POSE;
      const lower = directLower || oldLeg || legacyPrefLower || lastLower || DEFAULT_LOWER_POSE;
      result.upperPose = upper;
      result.lowerPose = lower;
      result.fullPose = null;
      result.lastUpperPose = lastUpper;
      result.lastLowerPose = lastLower;
    }

    if (typeof input.lockEnabled === "boolean") result.lockEnabled = input.lockEnabled;
    else if (typeof input.locked === "boolean") result.lockEnabled = input.locked;
    else if (typeof input.lock === "boolean") result.lockEnabled = input.lock;
    return result;
  }

  // Resolve a canonical active state (actual pose names and category rules only).
  function resolveState(target) {
    if (typeof target === "string") {
      const parsed = parseLegacyPositionId(target);
      if (!parsed) return null;
      return resolveState(parsed);
    }
    if (!isObject(target)) return null;
    const lastUpper = isUpperPose(target.lastUpperPose)
      ? target.lastUpperPose : DEFAULT_UPPER_POSE;
    const lastLower = isLowerPose(target.lastLowerPose)
      ? target.lastLowerPose : DEFAULT_LOWER_POSE;
    if (hasOwn(target, "fullPose") && target.fullPose !== null && target.fullPose !== undefined) {
      if (!isFullPose(target.fullPose)) return null;
      if (target.upperPose !== null && target.upperPose !== undefined) return null;
      if (target.lowerPose !== null && target.lowerPose !== undefined) return null;
      return {
        upperPose: null,
        lowerPose: null,
        fullPose: target.fullPose,
        lastUpperPose: lastUpper,
        lastLowerPose: lastLower,
        lockEnabled: target.lockEnabled === true
      };
    }
    if (!isUpperPose(target.upperPose) || !isLowerPose(target.lowerPose)) return null;
    return {
      upperPose: target.upperPose,
      lowerPose: target.lowerPose,
      fullPose: null,
      lastUpperPose: lastUpper,
      lastLowerPose: lastLower,
      lockEnabled: target.lockEnabled === true
    };
  }

  function expectedPoseMapping(target) {
    const state = resolveState(target);
    if (!state) return null;
    if (state.fullPose) return { BodyFull: state.fullPose };
    return {
      BodyUpper: state.upperPose,
      BodyLower: state.lowerPose
    };
  }

  function componentsFromMapping(mapping) {
    if (!isObject(mapping)) return null;
    if (mapping.BodyFull) {
      if (!isFullPose(mapping.BodyFull)) return null;
      return { upperPose: null, lowerPose: null, fullPose: mapping.BodyFull };
    }
    const upper = mapping.BodyUpper || DEFAULT_UPPER_POSE;
    const lower = mapping.BodyLower || DEFAULT_LOWER_POSE;
    if (!isUpperPose(upper) || !isLowerPose(lower)) return null;
    return { upperPose: upper, lowerPose: lower, fullPose: null };
  }

  function matchesTarget(mapping, target) {
    const state = resolveState(target);
    if (!state || !isObject(mapping)) return false;
    if (state.fullPose) return mapping.BodyFull === state.fullPose;
    if (mapping.BodyFull) return false;
    const upper = mapping.BodyUpper || DEFAULT_UPPER_POSE;
    const lower = mapping.BodyLower || DEFAULT_LOWER_POSE;
    return upper === state.upperPose && lower === state.lowerPose;
  }

  function matchPosition(mapping) {
    return componentsFromMapping(mapping);
  }

  // Runtime catalogue validation. When the current Bondage Club catalogue is
  // supplied, the requested pose must exist in it with the exact category and
  // every controller option is validated against it. Without a catalogue the
  // verified static category table is used.
  function findGamePose(poseName, gameCatalogue) {
    if (!Array.isArray(gameCatalogue) || typeof poseName !== "string") return null;
    return gameCatalogue.find(entry => entry && entry.Name === poseName && typeof entry.Category === "string") || null;
  }

  function validateCategoryPose(poseName, category, gameCatalogue) {
    if (typeof poseName !== "string" || category !== CATEGORIES.UPPER &&
        category !== CATEGORIES.LOWER && category !== CATEGORIES.FULL) {
      return { ok: false, code: "UNSUPPORTED_POSE", message: "Choose a supported pose category and pose." };
    }
    const staticCategory = isUpperPose(poseName) ? CATEGORIES.UPPER
      : (isLowerPose(poseName) ? CATEGORIES.LOWER
        : (isFullPose(poseName) ? CATEGORIES.FULL : null));
    if (!staticCategory) {
      return { ok: false, code: "UNSUPPORTED_POSE", message: poseName + " is not a supported Position Controller pose." };
    }
    if (staticCategory !== category) {
      return {
        ok: false,
        code: "WRONG_CATEGORY",
        message: poseName + " belongs to " + staticCategory + ", not " + category + "."
      };
    }
    if (Array.isArray(gameCatalogue)) {
      const entry = findGamePose(poseName, gameCatalogue);
      if (!entry) {
        return {
          ok: false,
          code: "POSE_NOT_IN_CATALOGUE",
          message: poseName + " is not in the current Bondage Club pose catalogue."
        };
      }
      if (entry.Category !== category) {
        return {
          ok: false,
          code: "WRONG_CATEGORY",
          message: poseName + " belongs to " + entry.Category + " in the current game catalogue, not " + category + "."
        };
      }
      return { ok: true, code: null, message: null, source: "game-catalogue" };
    }
    return { ok: true, code: null, message: null, source: "verified-static" };
  }

  function validateCatalogue(gameCatalogue) {
    if (!Array.isArray(gameCatalogue)) {
      return {
        ok: true,
        errors: [],
        source: "verified-static",
        upper: UPPER_POSES.slice(),
        lower: LOWER_POSES.slice(),
        full: FULL_POSES.slice()
      };
    }
    const errors = [];
    const list = category => gameCatalogue
      .filter(entry => entry && entry.Category === category && typeof entry.Name === "string")
      .map(entry => entry.Name);
    const gameUpper = list(CATEGORIES.UPPER);
    const gameLower = list(CATEGORIES.LOWER);
    const gameFull = list(CATEGORIES.FULL);
    for (const entry of UPPER_POSES) {
      if (!gameUpper.includes(entry.pose)) errors.push("Upper pose missing from current BodyUpper catalogue: " + entry.pose);
    }
    for (const entry of LOWER_POSES) {
      if (!gameLower.includes(entry.pose)) errors.push("Lower pose missing from current BodyLower catalogue: " + entry.pose);
    }
    for (const entry of FULL_POSES) {
      if (!gameFull.includes(entry.pose)) errors.push("Full pose missing from current BodyFull catalogue: " + entry.pose);
    }
    return {
      ok: errors.length === 0,
      errors,
      source: "game-catalogue",
      upper: UPPER_POSES.slice(),
      lower: LOWER_POSES.slice(),
      full: FULL_POSES.slice(),
      game: { upper: gameUpper, lower: gameLower, full: gameFull }
    };
  }

  function upperLabel(pose) {
    const entry = getUpperPose(pose);
    return entry ? entry.label : (pose == null ? "None" : String(pose));
  }

  function lowerLabel(pose) {
    const entry = getLowerPose(pose);
    return entry ? entry.label : (pose == null ? "None" : String(pose));
  }

  function fullLabel(pose) {
    const entry = getFullPose(pose);
    return entry ? entry.label : (pose == null ? "None" : String(pose));
  }

  function labelForPosition(value) {
    if (typeof value === "string") {
      if (value === "allfours" || isFullPose(value)) return ALL_FOURS.label;
      if (isUpperPose(value)) return upperLabel(value);
      if (isLowerPose(value)) return lowerLabel(value);
      const legacy = getPosition(value);
      return legacy ? legacy.label : value;
    }
    if (isObject(value)) {
      const state = sanitisePayload(value);
      if (state.fullPose) return fullLabel(state.fullPose);
      return lowerLabel(state.lowerPose) + ", " + upperLabel(state.upperPose);
    }
    return "";
  }

  ROOT.PuppetClientPositionShared = Object.freeze({
    CONTROL_ID,
    LOCK_STATES,
    CATEGORIES,
    UPPER_POSES,
    LOWER_POSES,
    FULL_POSES,
    ALL_FOURS,
    DEFAULT_UPPER_POSE,
    DEFAULT_LOWER_POSE,
    LEGACY_UPPER_KEY_TO_POSE,
    LEGACY_LOWER_KEY_TO_POSE,
    clone,
    isUpperPose,
    isLowerPose,
    isFullPose,
    getUpperPose,
    getLowerPose,
    getFullPose,
    listUpperPoses,
    listLowerPoses,
    listFullPoses,
    parseLegacyPositionId,
    legacyPositionIdFromState,
    getPosition,
    isSupportedPosition,
    defaultPayload,
    validatePayload,
    sanitisePayload,
    resolveState,
    expectedPoseMapping,
    componentsFromMapping,
    matchesTarget,
    matchPosition,
    findGamePose,
    validateCategoryPose,
    validateCatalogue,
    upperLabel,
    lowerLabel,
    fullLabel,
    labelForPosition
  });
  console.info("[Puppet Client Position Controller] Shared model ready.");
})();

/* ===== Puppet Client source: Features/Executors/Position-Controller.js ===== */
/* Puppet Client Position Controller executor.
 * Category-accurate state and application matching LSCG's Assume Pose and the
 * real Bondage Club pose catalogue:
 * - BodyUpper (upperPose), BodyLower (lowerPose) and BodyFull (fullPose).
 * - Full Pose (AllFours) overrides Upper and Lower; individual changes preserve
 *   the unchanged category from the Puppet's authoritative mapping.
 *
 * Verified Bondage Club APIs:
 * - PoseSetActive(C, poseName, ForceChange = false, RefreshDialog = true)
 * - PoseAvailable(C, category, poseName)
 * - PoseCategoryAvailable(C, category)
 * - PoseFemale3DCG catalogue entries { Name, Category }
 * - Player.AllowedActivePose (AllFours requirement)
 * - ServerSend("ChatRoomCharacterPoseUpdate", { Pose: C.ActivePose })
 * - CharacterLoadCanvas(C) after chat-room pose sync
 * - CharacterRefresh(C, false) before applying as in LSCG ForcePose
 * - Manual paths: DialogSelfMenuMapping.Pose._ClickButton, ChatRoomToggleKneel,
 *   ChatRoomAttemptStandMinigameEnd, ChatRoomKneelStandAssist
 * - ChatRoomSafewordRevert for native Safeword release
 *
 * PoseSetActive is not blanket-blocked because game sync, Safeword and other
 * extensions use it legitimately. Manual player paths are blocked only while
 * the lock is active; game-driven changes are reconciled by observation.
 */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientPuppetFeatures) {
    console.error("[Puppet Client Position Controller] Puppet composer is unavailable.");
    return;
  }
  const SHARED = ROOT.PuppetClientPositionShared;
  if (!SHARED) {
    console.error("[Puppet Client Position Controller] Shared Position Controller model is unavailable.");
    return;
  }

  const CONTROL_ID = SHARED.CONTROL_ID;
  const HOOK_PRIORITY = 100;
  const RECONCILE_THROTTLE_MS = 1000;

  function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function failError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function errorMessage(error) {
    return String(error && error.message ? error.message : error || "Unknown error.");
  }

  function sameActiveState(left, right) {
    const a = SHARED.resolveState(left);
    const b = SHARED.resolveState(right);
    if (!a || !b) return false;
    return a.fullPose === b.fullPose &&
      a.upperPose === b.upperPose &&
      a.lowerPose === b.lowerPose;
  }

  ROOT.PuppetClientPuppetFeatures.registerModule({
    id: CONTROL_ID,

    register(Puppet) {
      let config = SHARED.sanitisePayload(SHARED.defaultPayload());
      let runtimeLockState = "disabled";
      let reason = null;
      let lastResult = null;
      let activePuppeteerId = null;
      let activeRelationshipId = null;
      let currentRevision = null;
      let closed = false;
      let internalApply = false;
      let lockHookInstalled = false;
      let hookRemovers = [];
      let stopPresence = null;
      const unregisterCommands = [];
      let lastReconcileAt = 0;
      let lastReconcileFailure = null;
      let safewordRevertDepth = 0;
      let pendingRollback = null;

      // ---- Capabilities and game reads -----------------------------------

      function modApi() {
        const sdk = ROOT.PuppetClientModSDK;
        return sdk && sdk.api ? sdk.api : null;
      }

      function capabilitySnapshot() {
        const poseApi = typeof ROOT.PoseSetActive === "function";
        const availabilityApi = typeof ROOT.PoseAvailable === "function";
        const categoryApi = typeof ROOT.PoseCategoryAvailable === "function";
        const catalogueApi = Array.isArray(ROOT.PoseFemale3DCG);
        const syncApi = typeof ROOT.ServerSend === "function";
        const lockEnforcement = !!(lockHookInstalled && poseApi);
        const missing = [];
        if (!poseApi) missing.push("poseApi");
        if (!availabilityApi) missing.push("availabilityApi");
        if (!categoryApi) missing.push("categoryApi");
        if (!syncApi) missing.push("syncApi");
        if (!lockEnforcement) missing.push("lockEnforcement");
        return {
          poseApi,
          availabilityApi,
          categoryApi,
          catalogueApi,
          syncApi,
          lockEnforcement,
          ready: poseApi && availabilityApi && categoryApi,
          missing
        };
      }

      function playerCharacter() {
        return ROOT.Player && typeof ROOT.Player === "object" ? ROOT.Player : null;
      }

      function isPlayerCharacter(character) {
        if (!character || typeof character !== "object") return false;
        if (ROOT.Player && character === ROOT.Player) return true;
        if (typeof character.IsPlayer === "function") {
          try { return character.IsPlayer() === true; }
          catch (error) { return false; }
        }
        return false;
      }

      function activeMapping() {
        const player = playerCharacter();
        if (!player) return {};
        if (isObject(player.ActivePoseMapping)) return player.ActivePoseMapping;
        if (isObject(player.PoseMapping)) return player.PoseMapping;
        return {};
      }

      function effectiveMapping() {
        const player = playerCharacter();
        if (!player) return {};
        if (isObject(player.PoseMapping)) return player.PoseMapping;
        if (isObject(player.ActivePoseMapping)) return player.ActivePoseMapping;
        return {};
      }

      function mappingSignature(mapping) {
        if (!isObject(mapping)) return "";
        return Object.keys(mapping).sort()
          .filter(key => typeof mapping[key] === "string" && mapping[key])
          .map(key => key + "=" + mapping[key])
          .join("|");
      }

      function activePoseList() {
        const player = playerCharacter();
        if (player && Array.isArray(player.ActivePose)) return player.ActivePose.slice();
        return Object.values(activeMapping()).filter(value => typeof value === "string" && value);
      }

      function apiIssue() {
        if (typeof ROOT.PoseSetActive !== "function") {
          return {
            code: "GAME_API_UNAVAILABLE",
            message: "The Bondage Club pose API is unavailable on this client."
          };
        }
        if (typeof ROOT.PoseAvailable !== "function") {
          return {
            code: "GAME_API_UNAVAILABLE",
            message: "The Bondage Club pose availability API is unavailable on this client."
          };
        }
        if (typeof ROOT.PoseCategoryAvailable !== "function") {
          return {
            code: "GAME_API_UNAVAILABLE",
            message: "The Bondage Club pose category availability API is unavailable on this client."
          };
        }
        if (!playerCharacter()) {
          return {
            code: "PLAYER_UNAVAILABLE",
            message: "The Bondage Club player character is unavailable on this client."
          };
        }
        return null;
      }

      function checkRoomAndUnaided(player, poseNames) {
        if (typeof ROOT.ChatRoomOwnerPresenceRule === "function") {
          let blocked = false;
          try { blocked = ROOT.ChatRoomOwnerPresenceRule("BlockChangePose", player) === true; }
          catch (error) { blocked = false; }
          if (blocked) {
            return {
              available: false,
              code: "POSITION_RESTRICTED",
              message: "Room rules prevent pose changes for this Puppet."
            };
          }
        }
        if (typeof ROOT.PoseCanChangeUnaidedStatus === "function") {
          for (const poseName of poseNames) {
            const status = ROOT.PoseCanChangeUnaidedStatus(player, poseName);
            if (status === 0) {
              return {
                available: false,
                code: "POSITION_RESTRICTED",
                message: "Bondage Club does not allow this position for the Puppet."
              };
            }
            if (status === 1) {
              return {
                available: false,
                code: "POSITION_RESTRICTED",
                message: "Room rules require aid to change this position."
              };
            }
          }
        }
        return { available: true, code: null, message: null };
      }

      function gameCatalogue() {
        return Array.isArray(ROOT.PoseFemale3DCG) ? ROOT.PoseFemale3DCG : null;
      }

      function validateTargetPose(poseName, category) {
        return SHARED.validateCategoryPose(poseName, category, gameCatalogue());
      }

      function categoryLabel(category) {
        if (category === SHARED.CATEGORIES.UPPER) return "Upper Body";
        if (category === SHARED.CATEGORIES.LOWER) return "Lower Body";
        return "Full Pose";
      }

      function categoryAvailability(category) {
        const issue = apiIssue();
        if (issue) return { available: false, ...issue };
        const player = playerCharacter();
        try {
          if (ROOT.PoseCategoryAvailable(player, category) === false) {
            return {
              available: false,
              code: "CATEGORY_UNAVAILABLE",
              message: categoryLabel(category) + " poses are unavailable with the Puppet's current restraints and items."
            };
          }
          return { available: true, code: null, message: null };
        } catch (error) {
          return {
            available: false,
            code: "AVAILABILITY_CHECK_FAILED",
            message: "The " + categoryLabel(category) + " category could not be checked: " + errorMessage(error)
          };
        }
      }

      function upperAvailability(poseName) {
        const upper = SHARED.getUpperPose(poseName);
        if (!upper) {
          return { available: false, code: "UNSUPPORTED_POSITION", message: "This Upper Body pose is not supported." };
        }
        const issue = apiIssue();
        if (issue) return { available: false, ...issue };
        const player = playerCharacter();
        try {
          const valid = validateTargetPose(upper.pose, SHARED.CATEGORIES.UPPER);
          if (!valid.ok) return { available: false, code: valid.code, message: valid.message };
          const category = categoryAvailability(SHARED.CATEGORIES.UPPER);
          if (!category.available) return category;
          if (ROOT.PoseAvailable(player, SHARED.CATEGORIES.UPPER, upper.pose) === false) {
            return {
              available: false,
              code: "POSITION_UNAVAILABLE",
              message: upper.label + " is unavailable with the Puppet's current restraints and items."
            };
          }
          const restricted = checkRoomAndUnaided(player, [upper.pose]);
          if (!restricted.available) return restricted;
          return { available: true, code: null, message: null };
        } catch (error) {
          return {
            available: false,
            code: "AVAILABILITY_CHECK_FAILED",
            message: "The Upper Body pose could not be checked: " + errorMessage(error)
          };
        }
      }

      function lowerAvailability(poseName) {
        const lower = SHARED.getLowerPose(poseName);
        if (!lower) {
          return { available: false, code: "UNSUPPORTED_POSITION", message: "This Lower Body pose is not supported." };
        }
        const issue = apiIssue();
        if (issue) return { available: false, ...issue };
        const player = playerCharacter();
        try {
          const valid = validateTargetPose(lower.pose, SHARED.CATEGORIES.LOWER);
          if (!valid.ok) return { available: false, code: valid.code, message: valid.message };
          const category = categoryAvailability(SHARED.CATEGORIES.LOWER);
          if (!category.available) return category;
          if (ROOT.PoseAvailable(player, SHARED.CATEGORIES.LOWER, lower.pose) === false) {
            return {
              available: false,
              code: "POSITION_UNAVAILABLE",
              message: lower.title + " is unavailable with the Puppet's current restraints and items."
            };
          }
          const restricted = checkRoomAndUnaided(player, [lower.pose]);
          if (!restricted.available) return restricted;
          return { available: true, code: null, message: null };
        } catch (error) {
          return {
            available: false,
            code: "AVAILABILITY_CHECK_FAILED",
            message: "The Lower Body pose could not be checked: " + errorMessage(error)
          };
        }
      }

      function allFoursAvailability() {
        const full = SHARED.getFullPose(SHARED.ALL_FOURS.pose);
        if (!full) {
          return { available: false, code: "UNSUPPORTED_POSITION", message: "All Fours is not supported." };
        }
        const issue = apiIssue();
        if (issue) return { available: false, ...issue };
        const player = playerCharacter();
        try {
          const valid = validateTargetPose(full.pose, SHARED.CATEGORIES.FULL);
          if (!valid.ok) return { available: false, code: valid.code, message: valid.message };
          const category = categoryAvailability(SHARED.CATEGORIES.FULL);
          if (!category.available) return category;
          const poseAvailable = ROOT.PoseAvailable(player, SHARED.CATEGORIES.FULL, full.pose) !== false;
          const allowed = Array.isArray(player.AllowedActivePose) &&
            player.AllowedActivePose.includes(full.pose);
          if (!poseAvailable || !allowed) {
            return {
              available: false,
              code: "POSITION_UNAVAILABLE",
              message: "All Fours is unavailable with the Puppet's current restraints and items."
            };
          }
          const restricted = checkRoomAndUnaided(player, [full.pose]);
          if (!restricted.available) return restricted;
          return { available: true, code: null, message: null };
        } catch (error) {
          return {
            available: false,
            code: "AVAILABILITY_CHECK_FAILED",
            message: "All Fours could not be checked: " + errorMessage(error)
          };
        }
      }

      function stateAvailability(stateOrInput) {
        const state = SHARED.resolveState(stateOrInput);
        if (!state) {
          return { available: false, code: "UNSUPPORTED_POSITION", message: "This position is not supported." };
        }
        if (state.fullPose) return allFoursAvailability();
        const upper = upperAvailability(state.upperPose);
        if (!upper.available) return upper;
        return lowerAvailability(state.lowerPose);
      }

      function availabilityEntry(check) {
        return check.available
          ? { available: true }
          : { available: false, code: check.code, message: check.message };
      }

      function availabilityMapSnapshot() {
        const upper = {};
        const lower = {};
        const full = {};
        const categories = {};
        const caps = capabilitySnapshot();
        const fillAll = (code, message) => {
          for (const item of SHARED.UPPER_POSES) upper[item.pose] = { available: false, code, message };
          for (const item of SHARED.LOWER_POSES) lower[item.pose] = { available: false, code, message };
          full[SHARED.ALL_FOURS.pose] = { available: false, code, message };
          for (const category of [SHARED.CATEGORIES.UPPER, SHARED.CATEGORIES.LOWER, SHARED.CATEGORIES.FULL]) {
            categories[category] = { available: false, code, message };
          }
          return { upper, lower, full, categories };
        };
        if (!caps.poseApi || !caps.availabilityApi || !caps.categoryApi) {
          return fillAll("GAME_API_UNAVAILABLE", "The Bondage Club pose API is unavailable on this client.");
        }
        if (!playerCharacter()) {
          return fillAll("PLAYER_UNAVAILABLE", "The Bondage Club player character is unavailable on this client.");
        }
        for (const item of SHARED.UPPER_POSES) {
          upper[item.pose] = availabilityEntry(upperAvailability(item.pose));
        }
        for (const item of SHARED.LOWER_POSES) {
          lower[item.pose] = availabilityEntry(lowerAvailability(item.pose));
        }
        full[SHARED.ALL_FOURS.pose] = availabilityEntry(allFoursAvailability());
        for (const category of [SHARED.CATEGORIES.UPPER, SHARED.CATEGORIES.LOWER, SHARED.CATEGORIES.FULL]) {
          categories[category] = availabilityEntry(categoryAvailability(category));
        }
        return { upper, lower, full, categories };
      }

      function syncPose() {
        if (ROOT.CurrentScreen !== "ChatRoom") return { ok: true, code: null, message: null };
        if (typeof ROOT.ServerSend !== "function") {
          return {
            ok: false,
            code: "GAME_API_UNAVAILABLE",
            message: "The Bondage Club server send API is unavailable; the pose was not synchronised."
          };
        }
        try {
          ROOT.ServerSend("ChatRoomCharacterPoseUpdate", { Pose: activePoseList() });
          if (typeof ROOT.CharacterLoadCanvas === "function") {
            try { ROOT.CharacterLoadCanvas(playerCharacter()); }
            catch (canvasError) {
              console.warn("[Puppet Client Position Controller] Pose canvas refresh failed after sync.", canvasError);
            }
          }
          return { ok: true, code: null, message: null };
        } catch (error) {
          return {
            ok: false,
            code: "SYNC_FAILED",
            message: "The position change could not be synchronised: " + errorMessage(error)
          };
        }
      }

      // ---- State helpers -------------------------------------------------

      function snapshotLockState() {
        if (config.lockEnabled === true) return runtimeLockState;
        if (runtimeLockState === "failed" || runtimeLockState === "temporarily-unavailable") {
          return runtimeLockState;
        }
        return "disabled";
      }

      function snapshot() {
        const caps = capabilitySnapshot();
        const availability = availabilityMapSnapshot();
        const lockedState = SHARED.sanitisePayload(config);
        const isLocked = config.lockEnabled === true;
        const rawMapping = effectiveMapping();
        const mapped = SHARED.componentsFromMapping(rawMapping);
        const unknownMapping = !isLocked && !mapped && Object.keys(rawMapping).length > 0;
        let mappingIssue = null;
        let displayState = lockedState;
        if (!isLocked && mapped) {
          displayState = SHARED.sanitisePayload({
            upperPose: mapped.fullPose ? null : mapped.upperPose,
            lowerPose: mapped.fullPose ? null : mapped.lowerPose,
            fullPose: mapped.fullPose || null,
            lastUpperPose: lockedState.lastUpperPose,
            lastLowerPose: lockedState.lastLowerPose,
            lockEnabled: false
          });
        } else if (unknownMapping) {
          // Never present saved defaults as the current pose when the live game
          // mapping is an unsupported item-set/full pose (for example Hogtied).
          displayState = {
            upperPose: null,
            lowerPose: null,
            fullPose: null,
            lastUpperPose: lockedState.lastUpperPose,
            lastLowerPose: lockedState.lastLowerPose,
            lockEnabled: false
          };
          mappingIssue = {
            code: "UNSUPPORTED_GAME_POSE",
            message: "The Puppet's current game pose is not supported by the Position Controller."
          };
        }
        const currentAvailability = mappingIssue
          ? { available: false, ...mappingIssue }
          : stateAvailability(isLocked ? lockedState : displayState);
        const available = currentAvailability.available === true;
        return {
          controlId: CONTROL_ID,
          revision: currentRevision,
          upperPose: displayState.fullPose ? null : displayState.upperPose,
          lowerPose: displayState.fullPose ? null : displayState.lowerPose,
          fullPose: displayState.fullPose || null,
          lastUpperPose: lockedState.lastUpperPose,
          lastLowerPose: lockedState.lastLowerPose,
          lockEnabled: isLocked,
          locked: isLocked,
          lockState: snapshotLockState(),
          available,
          reason: mappingIssue ? clone(mappingIssue)
            : (reason ? clone(reason)
              : (!available ? { code: currentAvailability.code, message: currentAvailability.message } : null)),
          pose: {
            active: activePoseList(),
            mapping: clone(effectiveMapping())
          },
          availability,
          capabilities: caps,
          lastResult: lastResult ? clone(lastResult) : null
        };
      }

      function writeControlPayload(context, payload) {
        const target = context && context.controlPayload;
        if (!target || typeof target !== "object") return;
        for (const key of Object.keys(target)) delete target[key];
        Object.assign(target, clone(payload));
      }

      function updateIdentity(context) {
        if (context && context.puppeteerId) activePuppeteerId = String(context.puppeteerId);
        if (context && context.relationshipId) activeRelationshipId = String(context.relationshipId);
      }

      function relationshipStillValid() {
        const store = ROOT.PuppetClientAccountStore;
        const Controls = ROOT.PuppetClientControls;
        if (!store || !Controls || typeof Controls.imposedRelationshipFor !== "function" ||
            !activePuppeteerId) {
          return false;
        }
        const relation = Controls.imposedRelationshipFor(store, activePuppeteerId, store.memberNumber);
        if (!relation.ok) return false;
        if (activeRelationshipId && relation.relationshipId !== activeRelationshipId) return false;
        return true;
      }

      function checkRelationship(context, actorRaw) {
        const store = ROOT.PuppetClientAccountStore;
        const Controls = ROOT.PuppetClientControls;
        if (!store || !Controls ||
            typeof store.getRelationshipRecord !== "function" ||
            typeof Controls.imposedRelationshipFor !== "function") {
          return {
            ok: false,
            code: "STORAGE_UNAVAILABLE",
            message: "The Puppet account store is unavailable; nothing was executed."
          };
        }
        const relation = Controls.imposedRelationshipFor(store, actorRaw, store.memberNumber);
        if (!relation.ok) {
          const messages = {
            NOT_TETHERED: "Only the verified Puppeteer of an active tether can use the Position Controller.",
            WRONG_PUPPET: "This Position Controller command targets another Puppet account.",
            SEALED: "Puppeteer controls are sealed on this account.",
            DOM_BLOCKED: "The Dom Client is blocked on this account.",
            INVALID_RELATIONSHIP: "The saved tether has no valid relationship identifier."
          };
          return {
            ok: false,
            code: relation.code || "NOT_TETHERED",
            message: messages[relation.code] || "The tether is not valid for the Position Controller."
          };
        }
        return { ok: true, relationshipId: relation.relationshipId };
      }

      function reject(context, code, message) {
        if (context && typeof context.respond === "function") {
          context.respond("error", null, { code, message });
          return null;
        }
        throw failError(code, message);
      }

      function resultFields(payload, lockOverride) {
        const state = SHARED.sanitisePayload(payload);
        return {
          upperPose: state.fullPose ? null : state.upperPose,
          lowerPose: state.fullPose ? null : state.lowerPose,
          fullPose: state.fullPose || null,
          lockEnabled: typeof lockOverride === "boolean" ? lockOverride : state.lockEnabled === true
        };
      }

      function recordFailure(code, message, payload) {
        lastResult = {
          ok: false,
          code: String(code || "FAILED"),
          message: String(message || "The position command failed."),
          ...resultFields(payload || config, config.lockEnabled === true),
          at: Date.now(),
          operationId: null
        };
      }

      function recordSuccess(code, message, payload, context) {
        lastResult = {
          ok: true,
          code,
          message,
          ...resultFields(payload || config),
          at: Date.now(),
          operationId: context && context.requestId ? String(context.requestId) : null
        };
      }

      function announce() {
        if (closed || !activePuppeteerId || typeof Puppet.announce !== "function") return;
        try { Puppet.announce({}, activePuppeteerId); }
        catch (error) {
          console.warn("[Puppet Client Position Controller] Presence announcement failed.", error);
        }
      }

      function setRuntimeState(nextState, nextReason, shouldAnnounce) {
        const beforeState = snapshotLockState();
        const beforeReason = reason ? reason.code : null;
        runtimeLockState = nextState;
        reason = nextReason
          ? {
            code: String(nextReason.code || "LOCK_STATE"),
            message: String(nextReason.message || "Position Lock state changed.")
          }
          : null;
        if (!shouldAnnounce) return;
        const afterState = snapshotLockState();
        const afterReason = reason ? reason.code : null;
        if (afterState !== beforeState || afterReason !== beforeReason) announce();
      }

      // ---- Pose application ----------------------------------------------

      function restoreActiveMapping(previousActive) {
        const player = playerCharacter();
        if (!player || typeof ROOT.PoseSetActive !== "function" || !isObject(previousActive)) {
          return false;
        }
        const savedInternal = internalApply;
        internalApply = true;
        try {
          if (typeof previousActive.BodyFull === "string" && previousActive.BodyFull) {
            ROOT.PoseSetActive(player, previousActive.BodyFull);
          } else {
            const upper = typeof previousActive.BodyUpper === "string" && previousActive.BodyUpper
              ? previousActive.BodyUpper : SHARED.DEFAULT_UPPER_POSE;
            const lower = typeof previousActive.BodyLower === "string" && previousActive.BodyLower
              ? previousActive.BodyLower : SHARED.DEFAULT_LOWER_POSE;
            // LSCG ForcePose applies Lower before Upper when both are selected.
            ROOT.PoseSetActive(player, lower);
            ROOT.PoseSetActive(player, upper);
          }
          return true;
        } catch (error) {
          console.warn("[Puppet Client Position Controller] Previous pose could not be restored.", error);
          return false;
        } finally {
          internalApply = savedInternal;
        }
      }

      // Validates availability and applies the verified pose following LSCG
      // ForcePose: one pre-apply CharacterRefresh, category/pose checks,
      // Full Pose alone or Lower then Upper, verification, then one chat-room
      // sync and canvas refresh. Throws on failure after restoring the previous
      // pose when the mapping changed.
      function applyTarget(target) {
        const state = SHARED.resolveState(target);
        if (!state) {
          throw failError("UNSUPPORTED_POSITION", "This position is not supported.");
        }
        const player = playerCharacter();
        if (!player) {
          throw failError("PLAYER_UNAVAILABLE", "The Bondage Club player character is unavailable on this client.");
        }
        if (typeof ROOT.PoseSetActive !== "function") {
          throw failError("GAME_API_UNAVAILABLE", "The Bondage Club pose API is unavailable on this client; the position was not changed.");
        }
        if (ROOT.CurrentScreen === "ChatRoom" && typeof ROOT.ServerSend !== "function") {
          throw failError("GAME_API_UNAVAILABLE", "The Bondage Club server send API is unavailable; the pose was not changed.");
        }
        const previousActive = clone(activeMapping());
        const previousEffective = clone(effectiveMapping());
        const previousSignature = mappingSignature(previousEffective);
        if (SHARED.matchesTarget(previousEffective, state)) {
          return { applied: false, previousActive };
        }

        const savedInternal = internalApply;
        internalApply = true;
        try {
          // LSCG calls CharacterRefresh(Player, false) before checking
          // PoseCategoryAvailable and applying the selection.
          if (typeof ROOT.CharacterRefresh === "function") {
            ROOT.CharacterRefresh(player, false);
          }
          const checked = stateAvailability(state);
          if (!checked.available) throw failError(checked.code, checked.message);
          if (SHARED.matchesTarget(effectiveMapping(), state)) {
            return { applied: false, previousActive };
          }
          if (state.fullPose) {
            // BodyFull overrides both individual categories. ForceChange stays
            // false (the game defaults), as in LSCG.
            ROOT.PoseSetActive(player, state.fullPose);
          } else {
            const current = SHARED.componentsFromMapping(effectiveMapping());
            const needLower = !current || !!current.fullPose || current.lowerPose !== state.lowerPose;
            const needUpper = !current || !!current.fullPose || current.upperPose !== state.upperPose;
            // LSCG applies Lower before Upper when selecting individual poses.
            if (needLower) ROOT.PoseSetActive(player, state.lowerPose);
            if (needUpper) ROOT.PoseSetActive(player, state.upperPose);
          }
          if (!SHARED.matchesTarget(effectiveMapping(), state)) {
            throw failError(
              "VERIFY_FAILED",
              "Bondage Club did not accept this position with the Puppet's current restraints."
            );
          }
          const sync = syncPose();
          if (!sync.ok) throw failError(sync.code, sync.message);
          return { applied: true, previousActive };
        } catch (error) {
          if (mappingSignature(effectiveMapping()) !== previousSignature) {
            restoreActiveMapping(previousActive);
          }
          throw error;
        } finally {
          internalApply = savedInternal;
        }
      }

      function storedRecord() {
        try {
          const store = ROOT.PuppetClientAccountStore;
          if (!store || !activePuppeteerId || typeof store.getImposedControl !== "function") return null;
          return store.getImposedControl(activePuppeteerId, CONTROL_ID) || null;
        } catch (error) {
          return null;
        }
      }

      function pendingRollbackMatchesStore(rollback) {
        if (!rollback) return false;
        const record = storedRecord();
        if (!record) return rollback.previousRevision === null;
        if (rollback.previousRevision === null) return false;
        if (record.revision !== rollback.previousRevision) return false;
        if (rollback.previousPayload &&
            JSON.stringify(record.payload) !== JSON.stringify(rollback.previousPayload)) {
          return false;
        }
        if (rollback.relationshipId && record.relationshipId &&
            record.relationshipId !== rollback.relationshipId) {
          return false;
        }
        return true;
      }

      // Native Bondage Club Safeword can restore its own saved pose while a
      // tether still exists. Release enforcement immediately, persist a
      // disabled tombstone when possible, and never reconcile the old lock back
      // over the emergency pose.
      function releaseForSafeword() {
        const didLock = config.lockEnabled === true;
        pendingRollback = null;
        const nextConfig = SHARED.sanitisePayload(config);
        nextConfig.lockEnabled = false;
        if (didLock) {
          const store = ROOT.PuppetClientAccountStore;
          try {
            const Controls = ROOT.PuppetClientControls;
            if (store && Controls && activePuppeteerId &&
                typeof store.getImposedControl === "function" &&
                typeof store.saveImposedControl === "function" &&
                typeof Controls.createRecord === "function") {
              const existing = store.getImposedControl(activePuppeteerId, CONTROL_ID);
              if (existing && existing.enabled === true &&
                  (!activeRelationshipId || existing.relationshipId === activeRelationshipId)) {
                const nextRevision = existing.revision + 1;
                const record = Controls.createRecord({
                  controlId: CONTROL_ID,
                  enabled: false,
                  puppetAccountId: store.memberNumber,
                  puppeteerAccountId: activePuppeteerId,
                  relationshipId: existing.relationshipId,
                  revision: nextRevision,
                  updatedAt: Date.now(),
                  updatedBy: activePuppeteerId,
                  source: "puppeteer",
                  status: "disabled",
                  payload: nextConfig,
                  applied: false,
                  appliedAt: null,
                  lastError: null,
                  operationId: "safeword-" + String(Date.now())
                });
                store.saveImposedControl(record);
                currentRevision = nextRevision;
              }
            }
          } catch (error) {
            console.warn("[Puppet Client Position Controller] Safeword lock release could not be persisted.", error);
            // Never leave an enabled lock record that could restore after reload.
            // Removing the old record is the safe fallback when tombstone persistence fails.
            try {
              if (store && activePuppeteerId &&
                  typeof store.removeImposedControl === "function" &&
                  store.removeImposedControl(activePuppeteerId, CONTROL_ID)) {
                currentRevision = null;
              }
            } catch (removeError) {
              console.warn("[Puppet Client Position Controller] Safeword lock release could not remove the stale stored lock.", removeError);
            }
          }
        }
        config = nextConfig;
        runtimeLockState = "disabled";
        reason = null;
        lastReconcileFailure = null;
        if (didLock) {
          lastResult = {
            ok: true,
            code: "SAFEWORD_RELEASED",
            message: "Position Lock released by Safeword.",
            ...resultFields(config, false),
            at: Date.now(),
            operationId: null
          };
          announce();
        }
      }

      // ---- Hooks ---------------------------------------------------------

      function isLockActiveForHooks() {
        if (closed || safewordRevertDepth > 0 || !lockHookInstalled ||
            config.lockEnabled !== true || internalApply) {
          return false;
        }
        return relationshipStillValid();
      }

      function hookCharacter(args, preferredIndex) {
        if (!args || typeof args.length !== "number") return null;
        if (preferredIndex >= 0 && preferredIndex < args.length && isPlayerCharacter(args[preferredIndex])) {
          return args[preferredIndex];
        }
        for (let index = 0; index < args.length; index += 1) {
          if (isPlayerCharacter(args[index])) return args[index];
        }
        return null;
      }

      function reconcileLockedPose() {
        if (closed || safewordRevertDepth > 0 || config.lockEnabled !== true || !lockHookInstalled) return;
        if (!relationshipStillValid()) return;
        const caps = capabilitySnapshot();
        if (!caps.poseApi || !caps.availabilityApi || !caps.categoryApi) {
          setRuntimeState("temporarily-unavailable", {
            code: "GAME_API_UNAVAILABLE",
            message: "Position Lock cannot be maintained because the Bondage Club pose or category API is unavailable."
          }, true);
          return;
        }
        const state = SHARED.resolveState(config);
        if (!state) {
          setRuntimeState("failed", {
            code: "UNSUPPORTED_POSITION",
            message: "Position Lock cannot be maintained because the locked position is unsupported."
          }, true);
          return;
        }
        // Fast path for routine refreshes while the lock is already valid.
        if (runtimeLockState === "active" && !reason &&
            SHARED.matchesTarget(effectiveMapping(), state)) {
          return;
        }
        const availability = stateAvailability(state);
        if (!availability.available) {
          lastReconcileFailure = availability.code || "POSITION_UNAVAILABLE";
          setRuntimeState("temporarily-unavailable", {
            code: availability.code,
            message: availability.message
          }, true);
          return;
        }
        if (SHARED.matchesTarget(effectiveMapping(), state)) {
          lastReconcileFailure = null;
          if (runtimeLockState !== "active" || reason) {
            setRuntimeState("active", null, true);
          }
          return;
        }
        const now = Date.now();
        if (lastReconcileFailure && lastReconcileAt && now - lastReconcileAt < RECONCILE_THROTTLE_MS) {
          return;
        }
        lastReconcileAt = now;
        try {
          applyTarget(state);
          lastReconcileFailure = null;
          setRuntimeState("active", null, true);
        } catch (error) {
          const code = error && error.code ? error.code : "RECONCILE_FAILED";
          const message = errorMessage(error);
          lastReconcileFailure = code;
          const runtimeState = code === "POSITION_UNAVAILABLE" || code === "POSITION_RESTRICTED"
            ? "temporarily-unavailable" : "failed";
          setRuntimeState(runtimeState, { code, message }, true);
        }
      }

      function installHooks() {
        const api = modApi();
        if (!api || typeof api.hookFunction !== "function") {
          lockHookInstalled = false;
          return;
        }
        const removers = [];
        const addHook = (path, callback) => {
          const remove = api.hookFunction(path, HOOK_PRIORITY, callback);
          if (typeof remove !== "function") {
            throw new Error("The hook for " + path + " did not return a cleanup function.");
          }
          removers.push(remove);
        };
        try {
          addHook("DialogSelfMenuMapping.Pose._ClickButton", (args, next) => {
            if (isLockActiveForHooks() && hookCharacter(args, 1)) return undefined;
            return next(args);
          });
          addHook("ChatRoomToggleKneel", (args, next) => {
            if (isLockActiveForHooks()) return undefined;
            return next(args);
          });
          addHook("ChatRoomAttemptStandMinigameEnd", (args, next) => {
            if (isLockActiveForHooks()) return undefined;
            return next(args);
          });
          addHook("ChatRoomKneelStandAssist", (args, next) => {
            if (isLockActiveForHooks() && hookCharacter(args, 0)) return undefined;
            return next(args);
          });
          addHook("CharacterRefresh", (args, next) => {
            const result = next(args);
            try {
              const character = args && args[0];
              if (isPlayerCharacter(character) && config.lockEnabled === true &&
                  !internalApply && !closed && safewordRevertDepth === 0) {
                reconcileLockedPose();
              }
            } catch (error) {
              console.warn("[Puppet Client Position Controller] Pose reconciliation failed.", error);
            }
            return result;
          });
          try {
            addHook("ChatRoomSafewordRevert", (args, next) => {
              safewordRevertDepth += 1;
              try {
                releaseForSafeword();
                return next(args);
              } finally {
                safewordRevertDepth -= 1;
              }
            });
          } catch (safewordHookError) {
            console.warn("[Puppet Client Position Controller] Native Safeword hook could not be installed; the relationship check and clear path still protect the lock.", safewordHookError);
          }
          hookRemovers = removers;
          lockHookInstalled = true;
        } catch (error) {
          for (let index = removers.length - 1; index >= 0; index -= 1) {
            try { removers[index](); } catch (cleanupError) { /* ignore */ }
          }
          hookRemovers = [];
          lockHookInstalled = false;
          console.warn("[Puppet Client Position Controller] Pose hooks could not be installed; Position Lock is unavailable.", error);
        }
      }

      // ---- Commands ------------------------------------------------------

      function isStoredUpper(value) {
        return SHARED.isUpperPose(value) ||
          (typeof value === "string" && Object.prototype.hasOwnProperty.call(SHARED.LEGACY_UPPER_KEY_TO_POSE, value));
      }

      function isStoredLower(value) {
        return SHARED.isLowerPose(value) ||
          (typeof value === "string" && Object.prototype.hasOwnProperty.call(SHARED.LEGACY_LOWER_KEY_TO_POSE, value));
      }

      function recognisedStoredPayload(raw) {
        if (!isObject(raw)) return false;
        if (typeof raw.positionId === "string") return SHARED.isSupportedPosition(raw.positionId);
        const hasNew = Object.prototype.hasOwnProperty.call(raw, "fullPose") ||
          Object.prototype.hasOwnProperty.call(raw, "upperPose") ||
          Object.prototype.hasOwnProperty.call(raw, "lowerPose");
        if (hasNew) {
          if (Object.prototype.hasOwnProperty.call(raw, "fullPose") &&
              raw.fullPose !== null && raw.fullPose !== undefined) {
            if (!SHARED.isFullPose(raw.fullPose)) return false;
            if (raw.upperPose !== undefined && raw.upperPose !== null) return false;
            if (raw.lowerPose !== undefined && raw.lowerPose !== null) return false;
            return true;
          }
          if (raw.fullPose !== undefined && raw.fullPose !== null) return false;
          return SHARED.isUpperPose(raw.upperPose) && SHARED.isLowerPose(raw.lowerPose);
        }
        if (raw.mode === "allfours") {
          return raw.armPosition == null && raw.legPosition == null;
        }
        if (raw.mode === "individual" || raw.armPosition !== undefined || raw.legPosition !== undefined) {
          return isStoredUpper(raw.armPosition) && isStoredLower(raw.legPosition);
        }
        return false;
      }

      function resolveDesiredState(patch, previousConfig) {
        const previousState = SHARED.resolveState(previousConfig) || SHARED.sanitisePayload(previousConfig);
        const authoritative = SHARED.componentsFromMapping(effectiveMapping());
        const previousActive = previousState.fullPose ? null : previousState;
        const lastUpper = previousState.lastUpperPose || SHARED.DEFAULT_UPPER_POSE;
        const lastLower = previousState.lastLowerPose || SHARED.DEFAULT_LOWER_POSE;
        const hasUpper = Object.prototype.hasOwnProperty.call(patch, "upperPose") &&
          typeof patch.upperPose === "string";
        const hasLower = Object.prototype.hasOwnProperty.call(patch, "lowerPose") &&
          typeof patch.lowerPose === "string";
        const hasFull = Object.prototype.hasOwnProperty.call(patch, "fullPose") &&
          typeof patch.fullPose === "string";
        const lockNext = typeof patch.lockEnabled === "boolean"
          ? patch.lockEnabled : previousState.lockEnabled === true;
        const patchHasActiveChange = hasUpper || hasLower || hasFull;
        if (!patchHasActiveChange) {
          // Lock-only change: capture the Puppet's actual confirmed pose when
          // available, otherwise keep the current confirmed configuration.
          if (authoritative) {
            return SHARED.sanitisePayload({
              upperPose: authoritative.fullPose ? null : authoritative.upperPose,
              lowerPose: authoritative.fullPose ? null : authoritative.lowerPose,
              fullPose: authoritative.fullPose || null,
              lastUpperPose: previousState.lastUpperPose,
              lastLowerPose: previousState.lastLowerPose,
              lockEnabled: lockNext
            });
          }
          return SHARED.sanitisePayload({
            ...previousState,
            lockEnabled: lockNext
          });
        }
        if (hasFull) {
          // When the live game is already individual (even if saved config says
          // Full Pose), capture those live components as the remembered
          // preferences so leaving All Fours later never restores stale values.
          const livePrefs = authoritative && !authoritative.fullPose ? authoritative : previousActive;
          return SHARED.sanitisePayload({
            upperPose: null,
            lowerPose: null,
            fullPose: patch.fullPose,
            lastUpperPose: livePrefs ? livePrefs.upperPose : lastUpper,
            lastLowerPose: livePrefs ? livePrefs.lowerPose : lastLower,
            lockEnabled: lockNext
          });
        }
        let upper;
        let lower;
        if (authoritative && !authoritative.fullPose) {
          // Use the Puppet's live individual mapping whenever the game is
          // actually in individual mode, even if the saved config still says
          // Full Pose; never restore a stale remembered component over it.
          upper = hasUpper ? patch.upperPose : (authoritative.upperPose || previousActive.upperPose);
          lower = hasLower ? patch.lowerPose : (authoritative.lowerPose || previousActive.lowerPose);
        } else if (!previousState.fullPose) {
          upper = hasUpper ? patch.upperPose : previousActive.upperPose;
          lower = hasLower ? patch.lowerPose : previousActive.lowerPose;
        } else {
          // Leaving Full Pose: requested category plus remembered preference
          // for the other category. Never restore a stale or unavailable pose.
          upper = hasUpper ? patch.upperPose : lastUpper;
          lower = hasLower ? patch.lowerPose : lastLower;
        }
        if (!SHARED.isUpperPose(upper) || !SHARED.isLowerPose(lower)) return null;
        return SHARED.sanitisePayload({
          upperPose: upper,
          lowerPose: lower,
          fullPose: null,
          lastUpperPose: upper,
          lastLowerPose: lower,
          lockEnabled: lockNext
        });
      }

      function onSet(payload, context) {
        updateIdentity(context);
        const restoreMode = !!(context && context.isRestore);
        const raw = payload;
        let next;
        pendingRollback = null;

        if (restoreMode) {
          if (!recognisedStoredPayload(raw)) {
            config = SHARED.sanitisePayload(SHARED.defaultPayload());
            setRuntimeState("failed", {
              code: "INVALID_STORED_POSITION",
              message: "The saved Position Controller record has an unsupported position and was not restored."
            }, false);
            lastResult = {
              ok: false,
              code: "INVALID_STORED_POSITION",
              message: "The saved Position Controller record has an unsupported position and was not restored.",
              ...resultFields(config, false),
              at: Date.now(),
              operationId: context && context.requestId ? String(context.requestId) : null
            };
            if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
              currentRevision = context.controlRevision;
            }
            writeControlPayload(context, config);
            if (context && typeof context.markControlInactive === "function") {
              context.markControlInactive("invalid-position");
            }
            return snapshot();
          }
          next = SHARED.sanitisePayload(raw);
        } else {
          const checked = SHARED.validatePayload(raw);
          if (!checked.ok) {
            const message = (checked.errors && checked.errors[0]) ||
              "The Position Controller settings are invalid.";
            recordFailure("INVALID_PAYLOAD", message, raw && typeof raw === "object" ? raw : null);
            if (config.lockEnabled !== true) {
              runtimeLockState = "failed";
              reason = { code: "INVALID_PAYLOAD", message };
            }
            throw failError("INVALID_PAYLOAD", message);
          }
          const previousConfig = clone(config);
          const patch = checked.payload;
          const hasComponentPatch = Object.prototype.hasOwnProperty.call(patch, "upperPose") ||
            Object.prototype.hasOwnProperty.call(patch, "lowerPose") ||
            Object.prototype.hasOwnProperty.call(patch, "fullPose");
          // Turning Position Lock off always succeeds for the current confirmed
          // position, even if the pose API or pose availability changed.
          if (!hasComponentPatch && patch.lockEnabled === false && config.lockEnabled === true) {
            const previousState = SHARED.resolveState(config) || SHARED.sanitisePayload(config);
            config = SHARED.sanitisePayload({ ...previousState, lockEnabled: false });
            setRuntimeState("disabled", null, false);
            lastReconcileFailure = null;
            if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
              currentRevision = context.controlRevision;
            }
            recordSuccess("LOCK_DISABLED", "Position Lock disabled; normal pose selection restored.", config, context);
            writeControlPayload(context, config);
            return snapshot();
          }
          next = resolveDesiredState(patch, previousConfig);
          if (!next) {
            const message = "Choose a supported Upper Body, Lower Body or All Fours pose.";
            recordFailure("INVALID_PAYLOAD", message, checked.payload);
            if (config.lockEnabled !== true) {
              runtimeLockState = "failed";
              reason = { code: "INVALID_PAYLOAD", message };
            }
            throw failError("INVALID_PAYLOAD", message);
          }
        }

        if (restoreMode && next.lockEnabled !== true) {
          config = { ...next, lockEnabled: false };
          setRuntimeState("disabled", null, false);
          lastResult = null;
          if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
            currentRevision = context.controlRevision;
          }
          writeControlPayload(context, config);
          return snapshot();
        }

        if (restoreMode && next.lockEnabled === true) {
          const target = SHARED.resolveState(next);
          const caps = capabilitySnapshot();
          if (!target || !caps.poseApi || !caps.availabilityApi || !caps.categoryApi || !caps.lockEnforcement) {
            const code = !target ? "UNSUPPORTED_POSITION" : "LOCK_ENFORCEMENT_UNAVAILABLE";
            const message = !target
              ? "The saved Position Controller pose is unsupported and was not restored."
              : "Position Lock cannot be restored because the Bondage Club pose, category or hook API is unavailable.";
            config = { ...next, lockEnabled: false };
            setRuntimeState("failed", { code, message }, false);
            lastResult = {
              ok: false, code, message,
              ...resultFields(config, false),
              at: Date.now(), operationId: context && context.requestId ? String(context.requestId) : null
            };
            if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
              currentRevision = context.controlRevision;
            }
            writeControlPayload(context, config);
            if (context && typeof context.markControlInactive === "function") context.markControlInactive(code);
            return snapshot();
          }
          const availability = stateAvailability(target);
          if (!availability.available) {
            config = { ...next, lockEnabled: false };
            setRuntimeState("temporarily-unavailable", {
              code: availability.code,
              message: availability.message
            }, false);
            lastResult = {
              ok: false, code: availability.code, message: availability.message,
              ...resultFields(config, false), at: Date.now(),
              operationId: context && context.requestId ? String(context.requestId) : null
            };
            if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
              currentRevision = context.controlRevision;
            }
            writeControlPayload(context, config);
            if (context && typeof context.markControlInactive === "function") {
              context.markControlInactive(availability.code || "position-unavailable");
            }
            return snapshot();
          }
          try {
            if (!SHARED.matchesTarget(effectiveMapping(), target)) applyTarget(target);
          } catch (error) {
            const code = error && error.code ? error.code : "RESTORE_FAILED";
            const message = errorMessage(error);
            config = { ...next, lockEnabled: false };
            const runtimeState = code === "POSITION_UNAVAILABLE" || code === "POSITION_RESTRICTED"
              ? "temporarily-unavailable" : "failed";
            setRuntimeState(runtimeState, { code, message }, false);
            lastResult = {
              ok: false, code, message,
              ...resultFields(config, false),
              at: Date.now(), operationId: context && context.requestId ? String(context.requestId) : null
            };
            if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
              currentRevision = context.controlRevision;
            }
            writeControlPayload(context, config);
            if (context && typeof context.markControlInactive === "function") context.markControlInactive(code);
            return snapshot();
          }
          config = { ...next, lockEnabled: true };
          setRuntimeState("active", null, false);
          lastResult = null;
          lastReconcileFailure = null;
          if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
            currentRevision = context.controlRevision;
          }
          writeControlPayload(context, config);
          return snapshot();
        }

        const previousConfig = clone(config);
        const previousState = SHARED.resolveState(previousConfig) || SHARED.sanitisePayload(previousConfig);
        const desiredState = SHARED.resolveState(next);
        if (!desiredState) {
          const message = "Choose a supported Upper Body, Lower Body or All Fours pose.";
          recordFailure("UNSUPPORTED_POSITION", message, next);
          if (previousConfig.lockEnabled !== true) {
            runtimeLockState = "failed";
            reason = { code: "UNSUPPORTED_POSITION", message };
          }
          throw failError("UNSUPPORTED_POSITION", message);
        }

        // Disabling the lock with the same active position must always work,
        // even when the pose API is unavailable or the pose became unavailable.
        if (next.lockEnabled === false && previousConfig.lockEnabled === true &&
            sameActiveState(previousState, desiredState)) {
          config = { ...next, lockEnabled: false };
          setRuntimeState("disabled", null, false);
          lastReconcileFailure = null;
          if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
            currentRevision = context.controlRevision;
          }
          recordSuccess("LOCK_DISABLED", "Position Lock disabled; normal pose selection restored.", config, context);
          writeControlPayload(context, config);
          return snapshot();
        }

        const caps = capabilitySnapshot();
        if (!caps.poseApi || !caps.availabilityApi || !caps.categoryApi) {
          const message = "The Bondage Club pose or category API is unavailable on this client; the position was not changed.";
          recordFailure("GAME_API_UNAVAILABLE", message, next);
          if (previousConfig.lockEnabled !== true) {
            runtimeLockState = "failed";
            reason = { code: "GAME_API_UNAVAILABLE", message };
          }
          throw failError("GAME_API_UNAVAILABLE", message);
        }
        if (next.lockEnabled === true && !caps.lockEnforcement) {
          const message = "Position Lock cannot be enforced because the Bondage Club hook API is unavailable on this client.";
          recordFailure("LOCK_ENFORCEMENT_UNAVAILABLE", message, next);
          if (previousConfig.lockEnabled !== true) {
            runtimeLockState = "failed";
            reason = { code: "LOCK_ENFORCEMENT_UNAVAILABLE", message };
          }
          throw failError("LOCK_ENFORCEMENT_UNAVAILABLE", message);
        }

        const availability = stateAvailability(desiredState);
        if (!availability.available) {
          recordFailure(availability.code, availability.message, next);
          if (previousConfig.lockEnabled !== true) {
            runtimeLockState = "failed";
            reason = { code: availability.code, message: availability.message };
          }
          throw failError(availability.code, availability.message);
        }

        const previousStored = storedRecord();
        const rollbackSnapshot = {
          previousRevision: previousStored ? previousStored.revision : null,
          previousPayload: previousStored ? clone(previousStored.payload) : null,
          relationshipId: activeRelationshipId || (previousStored && previousStored.relationshipId) || null,
          previousConfig: clone(previousConfig),
          previousActive: clone(activeMapping())
        };
        const alreadyCurrent = SHARED.matchesTarget(effectiveMapping(), desiredState);
        if (alreadyCurrent) {
          config = { ...next, lockEnabled: next.lockEnabled === true };
          setRuntimeState(config.lockEnabled ? "active" : "disabled", null, false);
          lastReconcileFailure = null;
          if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
            currentRevision = context.controlRevision;
          }
          const lockChanged = previousConfig.lockEnabled !== config.lockEnabled;
          recordSuccess(
            config.lockEnabled ? "LOCK_ACTIVE" : (lockChanged ? "LOCK_DISABLED" : "ALREADY_ACTIVE"),
            config.lockEnabled
              ? "Position Lock is active for the current position."
              : (lockChanged ? "Position Lock disabled." : "The Puppet is already in this position."),
            config,
            context
          );
          pendingRollback = rollbackSnapshot;
          writeControlPayload(context, config);
          return snapshot();
        }

        try {
          applyTarget(desiredState);
        } catch (error) {
          const code = error && error.code ? error.code : "APPLY_FAILED";
          const message = errorMessage(error);
          recordFailure(code, message, next);
          if (previousConfig.lockEnabled !== true) {
            runtimeLockState = "failed";
            reason = { code, message };
          }
          throw failError(code, message);
        }

        config = { ...next, lockEnabled: next.lockEnabled === true };
        setRuntimeState(config.lockEnabled ? "active" : "disabled", null, false);
        lastReconcileFailure = null;
        if (context && context.controlRevision !== undefined && context.controlRevision !== null) {
          currentRevision = context.controlRevision;
        }
        recordSuccess(
          config.lockEnabled ? "LOCK_ACTIVE" : "POSITION_APPLIED",
          config.lockEnabled ? "Position applied. Position Lock is active." : "Position applied.",
          config,
          context
        );
        pendingRollback = rollbackSnapshot;
        writeControlPayload(context, config);
        return snapshot();
      }

      function onClear(payload, context) {
        updateIdentity(context);
        const rollbackContext = !!(context && context.isRestore && !context.puppeteerId);
        if (rollbackContext && pendingRollback && relationshipStillValid() &&
            pendingRollbackMatchesStore(pendingRollback)) {
          const previous = pendingRollback;
          pendingRollback = null;
          if (isObject(previous.previousActive) &&
              mappingSignature(effectiveMapping()) !== mappingSignature(previous.previousActive)) {
            if (restoreActiveMapping(previous.previousActive)) {
              if (ROOT.CurrentScreen === "ChatRoom" && typeof ROOT.ServerSend === "function") {
                try {
                  ROOT.ServerSend("ChatRoomCharacterPoseUpdate", { Pose: activePoseList() });
                } catch (error) {
                  console.warn("[Puppet Client Position Controller] Rolled-back pose sync failed.", error);
                }
              }
            }
          }
          config = SHARED.sanitisePayload(previous.previousConfig || SHARED.defaultPayload());
          setRuntimeState(config.lockEnabled ? "active" : "disabled", null, false);
          lastResult = null;
          lastReconcileFailure = null;
          currentRevision = previous.previousRevision !== null ? previous.previousRevision : null;
          writeControlPayload(context, config);
          return snapshot();
        }
        pendingRollback = null;
        config = SHARED.sanitisePayload(SHARED.defaultPayload());
        config.lockEnabled = false;
        setRuntimeState("disabled", null, false);
        lastResult = null;
        lastReconcileFailure = null;
        currentRevision = context && context.controlRevision !== undefined && context.controlRevision !== null
          ? context.controlRevision : null;
        writeControlPayload(context, config);
        return snapshot();
      }

      function onGet(payload, context) {
        const relation = checkRelationship(context, context && context.puppeteerId);
        if (!relation.ok) return reject(context, relation.code, relation.message);
        activePuppeteerId = context && context.puppeteerId ? String(context.puppeteerId) : activePuppeteerId;
        activeRelationshipId = relation.relationshipId;
        return snapshot();
      }

      function cleanup() {
        if (closed) return;
        closed = true;
        internalApply = false;
        for (let index = hookRemovers.length - 1; index >= 0; index -= 1) {
          try { hookRemovers[index](); }
          catch (error) {
            console.warn("[Puppet Client Position Controller] Hook cleanup failed:", error);
          }
        }
        hookRemovers = [];
        lockHookInstalled = false;
        try { stopPresence?.(); } catch (error) { /* ignore */ }
        stopPresence = null;
        for (let index = unregisterCommands.length - 1; index >= 0; index -= 1) {
          try { unregisterCommands[index]?.(); }
          catch (error) {
            console.warn("[Puppet Client Position Controller] Command cleanup failed:", error);
          }
        }
        unregisterCommands.length = 0;
        config = SHARED.sanitisePayload(SHARED.defaultPayload());
        runtimeLockState = "disabled";
        reason = null;
        lastResult = null;
        activePuppeteerId = null;
        activeRelationshipId = null;
        currentRevision = null;
        lastReconcileFailure = null;
        safewordRevertDepth = 0;
        pendingRollback = null;
      }

      try {
        installHooks();
        unregisterCommands.push(Puppet.registerCommand("positionController.set", onSet, {
          controlId: CONTROL_ID,
          action: "set",
          defaultPayload: SHARED.defaultPayload()
        }));
        unregisterCommands.push(Puppet.registerCommand("positionController.clear", onClear, {
          controlId: CONTROL_ID,
          action: "clear"
        }));
        unregisterCommands.push(Puppet.registerCommand("positionController.get", onGet, {
          controlId: CONTROL_ID,
          action: "get"
        }));
        if (typeof Puppet.registerPresenceProvider === "function") {
          stopPresence = Puppet.registerPresenceProvider(() => ({
            positionController: snapshot()
          }));
        }
      } catch (error) {
        cleanup();
        console.warn("[Puppet Client Position Controller] Registration failed.", error);
        return;
      }

      return cleanup;
    }
  });
  console.info("[Puppet Client Position Controller] executor registered.");
})();
