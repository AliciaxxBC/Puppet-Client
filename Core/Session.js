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
