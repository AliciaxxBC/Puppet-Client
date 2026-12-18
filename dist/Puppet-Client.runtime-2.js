
/* ===== Puppet Client source: Core/Session.js ===== */
/* Puppet Client relationship session.
 * The engine remains pure; this module connects account storage, authenticated
 * transport envelopes and the plain-text relationship dialogs.
 */
(() => {
  "use strict";
  const ROOT = window;
  const Engine = ROOT.PuppetBondEngine;
  const KEY = "PuppetBondSession";
  const VERSION = Engine && Engine.VERSION;
  const MAX_PEERS = 24;
  const MAX_GRAPH_BUNDLE_RECORDS = MAX_PEERS + 1;
  const RECORD_REVALIDATE_MS = 60000;
  const RECORD_RESPONSE_TIMEOUT_MS = 15000;
  const IDLE_MAINTENANCE_MS = 15000;
  const MIN_MAINTENANCE_DELAY_MS = 50;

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
    return canonical(stable);
  }

  function isStaleOrConflictingRecord(incoming, known) {
    if (!known || !validAccountRecord(known, incoming.memberNumber)) return false;
    if (incoming.revision < known.revision) return true;
    return incoming.revision === known.revision &&
      relationshipFingerprint(incoming) !== relationshipFingerprint(known);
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
      (value.allowRequests === undefined || typeof value.allowRequests === "boolean") &&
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
    const dialogs = options.dialogs || ROOT.PuppetBondDialogs || null;
    if (!ownId || !store || store.memberNumber !== ownId ||
        typeof transport.subscribe !== "function") {
      throw new TypeError("The relationship session requires the current account store and transport.");
    }

    const now = typeof options.now === "function" ? options.now : Date.now;
    const setTimeoutFn = options.setTimeout || setTimeout;
    const clearTimeoutFn = options.clearTimeout || clearTimeout;
    const verifiedPeers = new Set();
    const changeListeners = new Set();
    const pendingOutgoing = new Map();
    const peerNames = new Map();
    const waitingForRecords = new Map();
    const lastPeerSyncAt = new Map();
    let world = null;
    let active = true;
    let timer = null;
    let unsubscribe = null;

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

    function changeSnapshot() {
      return { record: getLocalRecord(), verifiedPeers: [...verifiedPeers] };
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
      const peers = Object.values(nextWorld.accounts)
        .filter(record => record && record.memberNumber !== ownId)
        .slice(0, MAX_PEERS);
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
      const character = findRoomCharacter(key);
      if (character) {
        const name = String(character.Nickname || character.Name || "").trim();
        if (name) {
          peerNames.set(key, name);
          return name;
        }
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

    function sendRoom(packet, target) {
      return transport.sendRoom({ ...packet, version: VERSION }, target);
    }

    function sendBeep(packet, target) {
      return transport.sendBeep({ ...packet, version: VERSION }, target);
    }

    function sendToPeer(packet, target, preferRoom = false) {
      const id = memberNumber(target);
      if (!id) return false;
      if (preferRoom && findRoomCharacter(id)) return sendRoom(packet, id);
      return sendBeep(packet, id);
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
      if (!dialogs) return;
      setName(sender, packet.requesterName || nameFor(sender));
      const pending = localRecord() && localRecord().pendingTransaction;
      dialogs.showIncomingRequest({
        requesterMemberNumber: Number(sender),
        requesterName: nameFor(sender),
        transactionId: String(packet.transactionId || ""),
        readyAt: pending && Number.isFinite(pending.acceptReadyAt)
          ? pending.acceptReadyAt : now() + Engine.ACCEPT_DELAY_MS
      });
    }

    function showIncomingSwap(sender, packet) {
      if (!dialogs) return;
      setName(sender, packet.requesterName || nameFor(sender));
      dialogs.showIncomingSwapRequest({
        requesterMemberNumber: Number(sender),
        requesterName: nameFor(sender),
        transactionId: String(packet.transactionId || "")
      });
    }

    function transactionSnapshot(tx) {
      return tx ? clone(tx) : null;
    }

    function showConfirm(tx, peerId) {
      if (!dialogs || !tx) return;
      dialogs.showConfirm({
        transactionId: tx.id,
        kind: tx.kind,
        readyAt: tx.confirmReadyAt,
        otherName: nameFor(peerId),
        otherMemberNumber: Number(peerId)
      });
    }

    function showStatus(title, message, isError = false) {
      dialogs?.showMessage?.(title, message, isError);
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
        if (result.active) publishCompleted(result.transaction);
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
        return { ok: true, message: "Request sent. It creates no bond unless the target Accepts, waits five seconds and clicks Confirm." };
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
        }
      } else if (type === "release") {
        const target = id;
        result = Engine.releaseBond(world, ownId, target);
        peerId = target;
        message = { kind: "release", puppet: target };
      } else if (type === "safeword") {
        const parentId = localRecord()?.parent && memberNumber(localRecord().parent.memberNumber);
        if (!parentId) return { ok: false, message: "No active Puppet bond to release." };
        result = Engine.emergencyRelease(world, ownId, nowValue);
        peerId = parentId;
        message = { kind: "safeword" };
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
      } else if (type === "swap") {
        const target = id;
        if (!target) return false;
        const txId = generateTransactionId(target);
        result = Engine.requestSwap(world, ownId, target, nowValue, txId);
        peerId = target;
        if (result.ok) {
          message = {
            kind: "swap",
            puppet: target,
            transactionId: txId,
            accountRecords: requestGraphBundle()
          };
        }
      } else {
        return false;
      }

      if (!result || !result.ok) {
        return { ok: false, message: result?.message || result?.code || "The relationship action was rejected." };
      }
      saveWorld(result.state);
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
      if (message && peerId) sendToPeer(message, peerId, type === "swap");
      if (type === "confirm" && result.transaction) {
        advanceTransaction(result.transaction.id);
      }
      if ((type === "release" || type === "seal") && peerId) {
        // A release removes this account's child relationship. Sealing does
        // not: the Puppeteer must retain its verified child entry while the
        // Puppet independently loses its Puppeteer authorization on receipt.
        if (type === "release") verifiedPeers.delete(peerId);
        notifyChange();
        sendToPeer({ kind: "bond-sync", record: localRecord() }, peerId);
      }
      if (type === "safeword" && peerId) {
        verifiedPeers.delete(peerId);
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
      saveWorld();
      pendingOutgoing.delete(sender);
      if (dialogs) dialogs.showWaiting(
        "Request received",
        "Your request is pending. The other player must still Accept and both players must Confirm.",
        tx.id
      );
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

    function handleRelationshipPacket(message) {
      const sender = memberNumber(message.sender);
      const packet = message.packet;
      if (!sender || sender === ownId || !packet ||
          packet.protocol !== "PUPPET/1" || packet.version !== VERSION ||
          !active) return;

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
        if (packet.kind === "accept" && currentTx) {
          const peer = currentTx.requester === ownId ? currentTx.target : currentTx.requester;
          if (currentTx.kind === "swap" && currentTx.acceptedBy.length < 2 && dialogs) {
            dialogs.showSwapAcceptance({
              transactionId: currentTx.id,
              otherName: nameFor(peer),
              otherMemberNumber: Number(peer)
            });
          } else if (currentTx.phase === "accepted") {
            if (currentTx.kind === "bond" && currentTx.requester === ownId) {
              dialogs?.showWaiting?.(
                "Request accepted",
                "The target has accepted. They must wait five seconds and click Confirm; the bond is not active until the two-account commit completes.",
                currentTx.id
              );
            } else if (currentTx.kind === "swap") {
              showConfirm(currentTx, peer);
            }
          }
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
          publishCompleted(currentTx);
        }
        return;
      }

      if (packet.kind === "release" || packet.kind === "seal" || packet.kind === "safeword") {
        const result = Engine.receive(world, { sender }, {
          version: VERSION,
          kind: packet.kind,
          puppet: packet.puppet
        }, now());
        if (!result.ok) return;
        saveWorld(result.state);
        if (packet.kind === "release" || packet.kind === "safeword") verifiedPeers.delete(sender);
        else verifiedPeers.add(sender);
        notifyChange();
        sendBeep({ kind: "bond-sync", record: localRecord() }, sender);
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
        if (changed) notifyChange();
        return true;
      }

      // A stale record can only be used as a corrective input when this
      // account no longer claims the edge. Reconciliation can then clear the
      // remote one-sided claim, but can never recreate a verified bond.
      const allowOneSidedCorrection = !localPair && !!pair;
      const applied = applySnapshot(sender, record, allowOneSidedCorrection);
      if (!applied.ok) return false;
      const reconciled = Engine.reconcilePair(world, pair[0], pair[1]);
      if (!reconciled.ok) return false;
      world = reconciled.state;
      if (reconciled.status === "matched" &&
          Engine.activeBond(world, pair[0], pair[1])) {
        verifiedPeers.add(sender);
      } else {
        verifiedPeers.delete(sender);
      }
      saveWorld();
      waitingForRecords.delete(sender);
      lastPeerSyncAt.set(sender, now());
      if (reconciled.status === "one_sided_bond_cleared" ||
          reconciled.status === "seal_mismatch_cleared") {
        sendToPeer({ kind: "bond-sync", record: localRecord() }, sender, true);
      }
      if (packetKind === "bond-active") {
        sendToPeer({ kind: "record-response", record: localRecord() }, sender, true);
      }
      return true;
    }

    function nameRoomPlayers() {
      for (const character of roomCharacters()) {
        const id = memberNumber(character && character.MemberNumber);
        if (id) setName(id, String(character.Nickname || character.Name || ""));
      }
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
        !record.seal);
    }

    function isVerifiedPuppet(id) {
      const peer = memberNumber(id);
      const record = localRecord();
      return !!(peer && verifiedPeers.has(peer) &&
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
      const ids = new Set(directPeerIds());
      for (const record of baseRecords()) {
        const peer = memberNumber(record.memberNumber);
        if (peer && peer !== ownId) ids.add(peer);
      }
      return [...ids].slice(0, MAX_PEERS);
    }

    function requestPeerRecord(peerId, current = now()) {
      const peer = memberNumber(peerId);
      if (!peer || waitingForRecords.has(peer)) return false;
      // Register before sending: transports/tests may deliver a response
      // synchronously from inside send(), and it must not look unsolicited.
      waitingForRecords.set(peer, current + RECORD_RESPONSE_TIMEOUT_MS);
      const sent = sendToPeer({ kind: "record-request", record: localRecord() }, peer, true);
      if (!sent) waitingForRecords.delete(peer);
      return sent;
    }

    function reconcileKnownPeers() {
      if (!active) return;
      nameRoomPlayers();
      for (const peer of reconciliationPeerIds()) requestPeerRecord(peer, now());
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
          verificationChanged = verifiedPeers.delete(peer) || verificationChanged;
        }
      }
      if (verificationChanged) notifyChange();
      for (const [peer, pending] of pendingOutgoing) {
        if (current >= pending.expiresAt) {
          pendingOutgoing.delete(peer);
          showStatus("Request expired", "No answer arrived within 60 seconds. No bond was created.");
        }
      }
      for (const peer of reconciliationPeerIds()) {
        const lastSync = lastPeerSyncAt.get(peer) || 0;
        const revalidationDue = current - lastSync >= RECORD_REVALIDATE_MS;
        if ((!verifiedPeers.has(peer) || revalidationDue) &&
            !waitingForRecords.has(peer)) {
          requestPeerRecord(peer, current);
        }
      }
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
      for (const peer of reconciliationPeerIds()) {
        if (verifiedPeers.has(peer)) {
          const lastSync = lastPeerSyncAt.get(peer) || current;
          nextAt = Math.min(nextAt, lastSync + RECORD_REVALIDATE_MS);
        } else if (!waitingForRecords.has(peer)) {
          nextAt = Math.min(nextAt, current + IDLE_MAINTENANCE_MS);
        }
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

    function startup() {
      world = hydrate();
      const reconciled = Engine.reconcileAll(world, now());
      if (!reconciled.ok) throw new Error(reconciled.message || reconciled.code);
      world = reconciled.state;
      saveWorld();
      verifiedPeers.clear();
      notifyChange();
      nameRoomPlayers();
      reconcileKnownPeers();
      scheduleMaintenance();
    }

    function stop() {
      if (!active) return;
      active = false;
      if (timer !== null) clearTimeoutFn(timer);
      timer = null;
      if (unsubscribe) {
        try { unsubscribe(); } catch {}
        unsubscribe = null;
      }
      try { transport.close?.(); } catch {}
      verifiedPeers.clear();
      changeListeners.clear();
      pendingOutgoing.clear();
      waitingForRecords.clear();
      lastPeerSyncAt.clear();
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
      getWorld: () => clone(world),
      isVerifiedPuppeteer,
      isVerifiedPuppet,
      isSealed: () => !!(localRecord() && localRecord().seal),
      isLocallyBlocked: () => !!(localRecord() && localRecord().blocked),
      isRequestsAllowed: () => !(localRecord() && localRecord().allowRequests === false),
      getVerifiedPeers: () => [...verifiedPeers],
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

/* ===== Puppet Client source: UI/Profile-Menu.js ===== */
/* Adds the universal Puppet Client profile entry for every player profile.
 * Own profiles open the dashboard menu; other profiles open the request menu.
 * Hooks follow BCX: build after the game's and BCX's hooks, then resolve click
 * positions against the actual live button array. No game function is overwritten.
 */
(() => {
  "use strict";

  const ROOT = window;
  const KEY = "__PUPPET_PROFILE_MENU__";
  const BUTTON = "PuppetClient";
  const TITLE = "Puppet Client";
  const ICON_SOURCE = "Icons/Heart.png";
  const ALLOWED_MODES = new Set(["items", "permissions"]);
  const BUILD_HOOK_PRIORITY = 2;  // After Divine (1), BCX (0) and the vanilla build.
  const CLICK_HOOK_PRIORITY = 4;  // After BCX's click dispatcher (5), before vanilla.
  const CELL = 110;
  const LEFT_MOST_X = 1885;
  const TOP_Y = 15;
  const SIZE = 90;
  const MIN_X = 15;
  const MAX_RIGHT = 1990;
  let fallbackReported = false;
  let badButtonArrayReported = false;
  const previous = ROOT[KEY];
  if (previous && typeof previous.stop === "function") {
    try { previous.stop(); } catch {}
  }

  const sdk = ROOT.PuppetClientModSDK?.api;
  if (!sdk || typeof sdk.hookFunction !== "function") {
    console.error("[Puppet Client] Mod SDK is unavailable; profile menu was not installed.");
    return;
  }

  const removers = [];
  let stopped = false;

  function profileTarget(character) {
    const player = ROOT.Player;
    const ownMember = Number(player?.MemberNumber);
    const targetMember = Number(character?.MemberNumber);
    if (!character || !Number.isSafeInteger(ownMember) || ownMember <= 0 ||
        !Number.isSafeInteger(targetMember) || targetMember <= 0 ||
        !character.FocusGroup ||
        !ALLOWED_MODES.has(String(ROOT.DialogMenuMode || ""))) return null;
    const own = targetMember === ownMember;
    return {
      own,
      memberNumber: targetMember,
      name: String(character.Nickname || character.Name || (own ? player.Name : "Unknown player")).trim() || "Unknown player"
    };
  }

  function isOwnProfile(character) {
    const target = profileTarget(character);
    return !!(target && target.own);
  }

  function isLocallyBlocked() {
    return ROOT.PuppetBondSession?.isLocallyBlocked?.() === true;
  }

  function removeAllCopies(buttons) {
    for (let index = buttons.length - 1; index >= 0; index -= 1) {
      if (buttons[index] === BUTTON) buttons.splice(index, 1);
    }
  }

  function addButtonAfterExistingMods(character) {
    const target = profileTarget(character);
    const buttons = ROOT.DialogMenuButton;
    if (!target) return;
    if (isLocallyBlocked()) {
      if (Array.isArray(buttons)) removeAllCopies(buttons);
      return;
    }
    if (!Array.isArray(buttons)) {
      if (!badButtonArrayReported) {
        badButtonArrayReported = true;
        console.warn("[Puppet Client] DialogMenuButtonBuild ran for a profile, but DialogMenuButton was not an array.");
        ROOT.PuppetClientShowError?.("The game did not expose its DialogMenuButton array while building the profile menu.");
      }
      return;
    }
    if (buttons.includes(BUTTON)) return;

    // The live game/BCX click grid is x = 1885 - index*110, y = 15, 90x90.
    // Preferred: append to the left of the existing row, after vanilla, BCX
    // and Divine have built their buttons. If that slot would clip outside the
    // visible canvas, fall back to the top/beginning (index 0) so the entry
    // stays visible and clickable instead of disappearing.
    const leftIndex = buttons.length;
    const left = LEFT_MOST_X - leftIndex * CELL;
    if (left >= MIN_X && left + SIZE <= MAX_RIGHT) {
      buttons.push(BUTTON);
      console.info("[Puppet Client] Added profile button left of the menu at live slot", leftIndex, "mode", String(ROOT.DialogMenuMode || "unknown"), "x", left + ".");
      return;
    }
    buttons.unshift(BUTTON);
    if (!fallbackReported) {
      fallbackReported = true;
      console.info("[Puppet Client] Left-side profile slot was full; placed the profile button at the start of the menu so it remains visible.");
    }
  }

  function openMenu(character) {
    const dialogs = ROOT.PuppetBondDialogs;
    const target = profileTarget(character);
    if (!target) return;
    if (!dialogs || typeof dialogs.showMenu !== "function") {
      console.error("[Puppet Client] Relationship dialogs are not ready.");
      return;
    }
    if (isLocallyBlocked()) {
      dialogs.showMessage?.("Block Puppeteer", "Block Puppeteer is enabled. Use the local Unblock control to disable it.", true);
      return;
    }

    const memberNumber = Number(ROOT.Player?.MemberNumber);
    const roomPlayers = Array.isArray(ROOT.ChatRoomCharacter)
      ? ROOT.ChatRoomCharacter.map(character => ({
          memberNumber: Number(character?.MemberNumber),
          name: String(character?.Nickname || character?.Name || "Unknown player")
        }))
      : [];

    let record = null;
    try {
      // Never display persisted-but-unverified parent/child edges in the menu.
      record = ROOT.PuppetBondSession?.getVerifiedRecord?.() || null;
    } catch (error) {
      console.warn("[Puppet Client] Could not read the relationship snapshot:", error);
    }

    try {
      if (target.own) {
        dialogs.showMenu({
          memberNumber,
          playerName: String(ROOT.Player?.Nickname || ROOT.Player?.Name || "Player"),
          roomPlayers,
          record
        });
        console.info("[Puppet Client] Opened Puppet Client menu for own profile", memberNumber + ".");
      } else if (typeof dialogs.showPeerMenu === "function") {
        dialogs.showPeerMenu({
          memberNumber,
          playerName: String(ROOT.Player?.Nickname || ROOT.Player?.Name || "Player"),
          targetMemberNumber: target.memberNumber,
          targetName: target.name,
          record
        });
        console.info("[Puppet Client] Opened Puppet Client request menu for profile", target.memberNumber + ".");
      }
    } catch (error) {
      console.error("[Puppet Client] Could not open Puppet Client profile menu:",error);
      ROOT.PuppetClientShowError?.("Profile menu failed: "+String(error&&error.message||error));
    }
  }

  // Mod SDK calls higher priorities first. We call next() before appending, and
  // use priority 2 so vanilla, Divine (1) and BCX (0) have all built their icons.
  removers.push(sdk.hookFunction("DialogMenuButtonBuild", BUILD_HOOK_PRIORITY, (args, next) => {
    const result = next(args);
    addButtonAfterExistingMods(args && args[0]);
    return result;
  }));

  // BCX's real dispatcher uses priority 5 and the current array index. Run at 4:
  // let BCX handle its own entries first, then consume only PuppetClient.
  removers.push(sdk.hookFunction("DialogMenuButtonClick", CLICK_HOOK_PRIORITY, (args, next) => {
    const character = typeof ROOT.CharacterGetCurrent === "function"
      ? ROOT.CharacterGetCurrent()
      : null;
    if (profileTarget(character) && Array.isArray(ROOT.DialogMenuButton)) {
      const index = ROOT.DialogMenuButton.indexOf(BUTTON);
      if (index >= 0 && typeof ROOT.MouseIn === "function" &&
          ROOT.MouseIn(LEFT_MOST_X - index * CELL, TOP_Y, SIZE, SIZE)) {
        openMenu(character);
        return true;
      }
    }
    return next(args);
  }));

  removers.push(sdk.hookFunction("InterfaceTextGet", 11, (args, next) => {
    if (args && args[0] === "DialogMenu" + BUTTON) return TITLE;
    return next(args);
  }));

  removers.push(sdk.hookFunction("DrawGetImage", 11, (args, next) => {
    if (args && args[0] === "Icons/" + BUTTON + ".png") {
      args[0] = ICON_SOURCE;
    }
    return next(args);
  }));

  const api = Object.freeze({
    button: BUTTON,
    stop() {
      if (stopped) return;
      stopped = true;
      for (const remove of removers.splice(0)) {
        try { remove(); } catch (error) {
          console.warn("[Puppet Client] Profile hook cleanup failed:", error);
        }
      }
      ROOT.PuppetBondDialogs?.close?.();
      if (ROOT[KEY] === api) delete ROOT[KEY];
      if (ROOT.PuppetProfileMenu === api) delete ROOT.PuppetProfileMenu;
    },
    isOwnProfile,
    profileTarget
  });

  ROOT[KEY] = api;
  ROOT.PuppetProfileMenu = api;
  console.info("[Puppet Client] Profile hook installed; button placement/click routing use the live DialogMenuButton array and BC coordinate grid.");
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

      console.info(`[Puppet Client Features] Installed '${moduleId}'.`);

      return true;
    } catch (error) {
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
  let featureApi=null, indexView=null, detailView=null, grid=null, search=null;
  let selectedLabel=null, detailBody=null, detailTitle=null, detailDescription=null;
  const make=(tag,cls,value)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value!==undefined)n.textContent=String(value);return n;};
  function selected(){return featureApi?.getSelectedParticipant?.()||null;}
  function updateTarget(){if(!selectedLabel)return;const p=selected();selectedLabel.textContent=p?"Target Puppet: "+(p.label||p.id)+" · ID "+p.id:"Target Puppet: none selected — choose one on Dashboard";}
  function render(){
    if(!grid)return;
    const q=String(search?.value||"").trim().toLocaleLowerCase();
    const items=[...controls.values()].filter(x=>[x.title,x.description,...x.keywords].join(" ").toLocaleLowerCase().includes(q)).sort((a,b)=>a.title.localeCompare(b.title));
    grid.replaceChildren();
    if(!items.length){grid.appendChild(make("p","pc-control-empty",controls.size?"No controls match your search.":"No controls have been added yet."));return;}
    for(const item of items){const b=make("button","pc-control-card");b.type="button";b.append(make("span","pc-control-card-title",item.title),make("span","pc-control-card-description",item.description||"Open control"));b.addEventListener("click",()=>open(item.id));grid.appendChild(b);}
  }
  function close(){
    try{activeCleanup?.();}catch(e){console.error("[Puppet Client Control] Cleanup failed:",e);}
    activeCleanup=null;activeControl=null;
    if(detailBody)detailBody.replaceChildren();
    if(detailView)detailView.hidden=true;
    if(indexView)indexView.hidden=false;
    render();
  }
  function open(id){
    const item=controls.get(String(id));if(!item||!featureApi)return;
    close();activeControl=item.id;indexView.hidden=true;detailView.hidden=false;
    detailTitle.textContent=item.title;detailDescription.textContent=item.description;
    const back=make("button","pc-button pc-control-back","← All controls");back.type="button";back.addEventListener("click",close);detailBody.appendChild(back);
    const mountPoint=make("div","pc-control-detail-body");detailBody.appendChild(mountPoint);
    const context=Object.freeze({
      getSelectedParticipant:selected,getParticipants:()=>featureApi.getParticipants(),
      sendCommand:(command,payload,participantId)=>featureApi.sendCommand(command,payload,participantId),
      onResponse:fn=>featureApi.onResponse(fn),onSelectionChange:fn=>featureApi.onSelectionChange(fn),
      onParticipantStatus:fn=>featureApi.onParticipantStatus(fn),
      getSetting:(key,fallback,id)=>featureApi.getSetting(key,fallback,id),
      setSetting:(key,value,id)=>featureApi.setSetting(key,value,id),
      setStatus:message=>featureApi.setStatus(message)
    });
    try{const result=item.mount(context,mountPoint);if(typeof result==="function")activeCleanup=result;else if(result?.unmount)activeCleanup=()=>result.unmount();}
    catch(e){console.error("[Puppet Client Control] Open failed:",e);mountPoint.appendChild(make("p","pc-control-error","Could not open this control: "+(e.message||e)));}
  }
  function mount(apiRef,workspace){
    featureApi=apiRef;
    const style=make("style");style.id=STYLE_ID;
    style.textContent = `
      .pc-control-heading{font-size:20px;font-weight:800;color:#ff9bcc;margin:0 0 5px}
      .pc-control-intro{color:#bba5b3;font-size:12px;margin:0 0 14px}
      .pc-control-target{color:#ffd2e8;background:#211421;border:1px solid #63334f;border-radius:8px;padding:9px 11px;font-size:12px;margin:0 0 13px}
      .pc-control-search{width:100%;box-sizing:border-box;background:#100c11;color:#ffe4f1;border:1px solid #68415a;border-radius:8px;padding:11px 12px;font:inherit;outline:none;margin:0 0 13px}
      .pc-control-search:focus{border-color:#ff8fc6}
      .pc-control-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
      .pc-control-card{min-width:0;text-align:left;display:flex;flex-direction:column;gap:6px;padding:13px;background:#171019;color:#f8eaf2;border:1px solid #512b43;border-radius:10px;cursor:pointer}
      .pc-control-card:hover{background:#291522;border-color:#e879b1}
      .pc-control-card-title{font-size:14px;font-weight:800;color:#ff9bcc}
      .pc-control-card-description{font-size:11px;line-height:1.4;color:#bba5b3}
      .pc-control-empty,.pc-control-error{color:#c6aebe;font-size:12px;padding:12px}
      .pc-control-detail-title{font-size:20px;font-weight:800;color:#ff9bcc;margin:0 0 4px}
      .pc-control-detail-description{font-size:12px;color:#bba5b3;margin:0 0 12px}
      .pc-control-field{display:grid;gap:6px;margin:13px 0}
      .pc-control-field label{font-size:12px;color:#d9c4d1}
      .pc-control-field input[type=number]{width:100%;box-sizing:border-box;background:#100c11;color:#ffe4f1;border:1px solid #68415a;border-radius:7px;padding:10px;font:inherit}
      .pc-control-toggle{display:flex;align-items:center;gap:9px;color:#f5dce9;font-size:13px;margin:13px 0}
      .pc-control-toggle input{accent-color:#ed78b3;width:16px;height:16px}
      .pc-control-value{color:#ff9bcc;font-weight:800}
      .pc-control-scale{display:flex;justify-content:space-between;color:#9e8998;font-size:10px;margin-top:5px}
      .pc-control-multiplier{background:#211421;border:1px solid #63334f;border-radius:8px;padding:11px;color:#ffb5d8;text-align:center;font-size:12px;margin-top:12px}
      .pc-control-note{font-size:11px;color:#a9909e;line-height:1.5;margin:10px 0}
      .pc-control-state{font-size:12px;color:#ffb5d8;min-height:18px;margin:10px 0}
      .pc-control-back{margin-bottom:12px}
      @media(max-width:460px){.pc-control-grid{gap:7px}.pc-control-card{padding:10px}.pc-control-card-title{font-size:12px}.pc-control-card-description{font-size:10px}}
    `;
    document.head.appendChild(style);
    indexView=make("section");
    indexView.append(make("h1","pc-control-heading","Control"),make("p","pc-control-intro","Search and open controls for your selected Puppet."));
    selectedLabel=make("div","pc-control-target");indexView.appendChild(selectedLabel);
    search=make("input","pc-control-search");search.type="search";search.placeholder="Search your controls…";search.setAttribute("aria-label","Search controls");search.addEventListener("input",render);indexView.appendChild(search);
    grid=make("div","pc-control-grid");indexView.appendChild(grid);
    detailView=make("section");detailView.hidden=true;
    detailTitle=make("h1","pc-control-detail-title");detailDescription=make("p","pc-control-detail-description");detailBody=make("div");
    detailView.append(detailTitle,detailDescription,detailBody);workspace.append(indexView,detailView);
    updateTarget();render();
    const off=apiRef.onSelectionChange(updateTarget);
    return()=>{close();off?.();style.remove();featureApi=null;indexView=detailView=grid=search=selectedLabel=detailBody=detailTitle=detailDescription=null;};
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
  unregisterFeature=puppeteer.registerFeature({id:"control",title:"Control",mount});
  console.info("[Puppet Client Control] Workspace ready.");
})();

/* ===== Puppet Client source: Core/Puppet-Features.js ===== */
/* Puppet Client PUPPET Features: central puppet-side feature composer.
 *
 * Load after PUPPET/Core/PUPPET-Core.js and before individual PUPPET feature modules.
 * Modules register with:
 *   window.PuppetClientPuppetFeatures.registerModule({
 *     id: "example",
 *     register(puppet) { return puppet.registerCommand(...); }
 *   });
 */
(() => {
  "use strict";

  const ROOT = window;
  const modules = new Map();
  const installations = new Map();
  let activeListener = null;

  function getListener(puppet) {
    const target = puppet || ROOT.PuppetClientPuppet;
    if (!target || typeof target.registerCommand !== "function") {
      throw new Error("A valid Puppet Client PUPPET puppet is required.");
    }
    return target;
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
    return true;
  }

  function installModule(id, puppet) {
    const definition = modules.get(id);
    if (!definition) return false;

    const current = installations.get(id);
    if (current?.puppet === puppet) return true;
    if (current) uninstallModule(id);

    try {
      const result = definition.register(puppet);
      let cleanup = null;

      if (typeof result === "function") {
        cleanup = result;
      } else if (result && typeof result.unmount === "function") {
        cleanup = () => result.unmount();
      }

      installations.set(id, { puppet, cleanup });
      console.info(`[Puppet Client PUPPET Features] Installed '${id}'.`);
      return true;
    } catch (error) {
      console.error(`[Puppet Client PUPPET Features] Failed to install '${id}':`, error);
      return false;
    }
  }

  function registerModule(definition) {
    if (!definition || typeof definition.id !== "string" ||
        !/^[a-z0-9][a-z0-9._-]*$/i.test(definition.id)) {
      throw new TypeError("Feature module requires a valid id.");
    }
    if (typeof definition.register !== "function") {
      throw new TypeError("Feature module must provide register(puppet).");
    }
    if (modules.has(definition.id)) {
      throw new Error(`Feature module already exists: ${definition.id}`);
    }

    modules.set(definition.id, definition);
    if (activeListener) installModule(definition.id, activeListener);
    return () => unregisterModule(definition.id);
  }

  function unregisterModule(moduleId) {
    const id = String(moduleId);
    if (!modules.has(id)) return false;
    uninstallModule(id);
    modules.delete(id);
    return true;
  }

  function compose(puppet) {
    const target = getListener(puppet);

    if (activeListener && activeListener !== target) {
      for (const id of [...installations.keys()]) uninstallModule(id);
    }

    activeListener = target;
    return [...modules.keys()].map(id => ({
      id,
      installed: installModule(id, target)
    }));
  }

  function stop() {
    for (const id of [...installations.keys()]) uninstallModule(id);
    activeListener = null;
  }

  ROOT.PuppetClientPuppetFeatures = Object.freeze({
    registerModule,
    unregisterModule,
    compose,
    getModules: () => [...modules.keys()],
    getInstalledModules: () => [...installations.keys()],
    stop
  });

  console.info("[Puppet Client PUPPET Features] Composer ready.");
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

/* ===== Puppet Client source: Features/Executors/Blindness.js ===== */
/* Puppet Client Blindness executor: persistent, click-through screen overlays. */
(() => {
  "use strict";
  const ROOT=window;
  if(!ROOT.PuppetClientPuppetFeatures){console.error("[Puppet Client Blindness] Puppet composer unavailable.");return;}
  ROOT.PuppetClientPuppetFeatures.registerModule({
    id:"blindness",
    register(Puppet){
      let state={blurEnabled:false,blackoutEnabled:false,blurCoverage:"room",blackoutCoverage:"room",blurStrength:50,blackoutOpacity:100};
      let style=null,blurLayer=null,blackoutLayer=null,closed=false,unregister=null;
      const validCoverage=v=>["room","chat","both"].includes(v)?v:"room";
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
        style=document.createElement("style");style.textContent="#pc-blindness-blur,#pc-blindness-blackout{position:fixed;display:none;pointer-events:none!important;z-index:2147483000;box-sizing:border-box;}#pc-blindness-blur{backdrop-filter:blur(0);-webkit-backdrop-filter:blur(0);transition:backdrop-filter .08s;}#pc-blindness-blackout{transition:background-color .08s;}";
        blurLayer=document.createElement("div");blurLayer.id="pc-blindness-blur";
        blackoutLayer=document.createElement("div");blackoutLayer.id="pc-blindness-blackout";
        document.documentElement.append(style,blurLayer,blackoutLayer);
        window.addEventListener("resize",render,true);
      }
      function unmount(){
        window.removeEventListener("resize",render,true);
        blurLayer?.remove();blackoutLayer?.remove();style?.remove();
        blurLayer=blackoutLayer=style=null;
      }
      unregister=Puppet.registerCommand("blindness.set",payload=>{
        if(!payload||typeof payload!=="object"||Array.isArray(payload))throw new TypeError("Blindness settings must be an object.");
        if(typeof payload.blurEnabled!=="boolean"||typeof payload.blackoutEnabled!=="boolean")throw new TypeError("Effect toggles must be boolean.");
        const num=(v,name)=>{const n=Number(v);if(!Number.isFinite(n))throw new TypeError(name+" must be a number.");return Math.max(0,Math.min(100,Math.round(n)));};
        state={blurEnabled:payload.blurEnabled,blackoutEnabled:payload.blackoutEnabled,blurCoverage:validCoverage(payload.blurCoverage),blackoutCoverage:validCoverage(payload.blackoutCoverage),blurStrength:num(payload.blurStrength,"Blur strength"),blackoutOpacity:num(payload.blackoutOpacity,"Blackout opacity")};
        if(state.blurEnabled||state.blackoutEnabled){mount();render();}else unmount();
        return {...state};
      });
      return()=>{closed=true;unregister?.();unmount();};
    }
  });
  console.info("[Puppet Client Blindness] Puppet executor registered.");
})();

/* ===== Puppet Client source: Features/Executors/Type.js ===== */
/* Puppet Client Type executor: private full-screen typing task overlay. */
(() => {
  "use strict";

  const ROOT = window;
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
          "#pc-type-overlay{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:24px;overflow:auto;background:rgba(12,7,15,.82);backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);pointer-events:auto;font-family:Arial,Helvetica,sans-serif;color:#fff1f8}",
          "#pc-type-overlay.lt-blackout{background:#000;backdrop-filter:none;-webkit-backdrop-filter:none}",
          "#pc-type-overlay *{box-sizing:border-box}",
          ".lt-panel{width:min(660px,100%);padding:clamp(22px,4vw,38px);border:1px solid rgba(255,164,211,.62);border-radius:26px;background:linear-gradient(145deg,rgba(49,20,43,.98),rgba(22,12,25,.99));box-shadow:0 24px 90px rgba(0,0,0,.62),0 0 42px rgba(226,91,157,.16);text-align:center}",
          ".lt-bubble{display:inline-flex;align-items:center;gap:8px;margin:0 auto 15px;padding:7px 13px;border:1px solid rgba(255,178,218,.35);border-radius:999px;background:rgba(236,115,177,.13);color:#ffc1df;font-size:11px;font-weight:800;letter-spacing:1.7px;text-transform:uppercase}",
          ".lt-title{margin:0 0 9px;color:#ffb1d5;font-size:clamp(25px,4vw,36px);font-weight:900;letter-spacing:-.7px;text-shadow:0 2px 18px rgba(255,117,185,.24)}",
          ".lt-description{margin:0 auto 23px;color:#d9bdcd;font-size:14px;line-height:1.55}",
          ".lt-prompt{width:100%;margin:0 0 20px;padding:20px 21px;border:1px solid rgba(255,170,213,.42);border-radius:17px;background:linear-gradient(135deg,rgba(255,151,204,.16),rgba(120,49,94,.20));color:#fff3fa;font-size:clamp(18px,2.7vw,25px);font-weight:800;line-height:1.5;overflow-wrap:anywhere;white-space:pre-wrap;box-shadow:inset 0 1px 0 rgba(255,255,255,.07)}",
          ".lt-input{display:block;width:100%;min-height:54px;padding:14px 17px;border:2px solid #c75c96;border-radius:14px;outline:none;background:#fff7fb;color:#341629;font-size:16px;font-weight:600;box-shadow:0 5px 22px rgba(0,0,0,.20);transition:border-color .15s,box-shadow .15s}",
          ".lt-input:focus{border-color:#ffacd3;box-shadow:0 0 0 4px rgba(255,160,207,.18),0 5px 22px rgba(0,0,0,.20)}",
          ".lt-input::placeholder{color:#aa879a;font-weight:400}",
          ".lt-progress-row{display:flex;justify-content:space-between;gap:12px;margin:18px 1px 8px;color:#e7c7d9;font-size:12px;font-weight:700}",
          ".lt-progress-track{height:8px;overflow:hidden;border-radius:99px;background:rgba(255,255,255,.12)}",
          ".lt-progress-fill{height:100%;width:0;border-radius:99px;background:linear-gradient(90deg,#d65b9d,#ffb2d8);box-shadow:0 0 14px rgba(255,132,191,.45);transition:width .18s ease}",
          ".lt-feedback{min-height:20px;margin:13px 0 0;color:#ffcae4;font-size:12px;font-weight:700}",
          ".lt-feedback-error{color:#ff9fbd}",
          "@media(max-width:480px){#pc-type-overlay{padding:12px}.lt-panel{border-radius:19px;padding:22px 16px}.lt-prompt{padding:16px;font-size:18px}}"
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

      unregisterSet = Puppet.registerCommand("type.set", setTask);
      unregisterClear = Puppet.registerCommand("type.clear", clearTask);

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
