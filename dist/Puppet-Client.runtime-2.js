
/* ===== Puppet Client source: Core/Session.js ===== */
/* Puppet Client relationship session.
 * The engine remains pure; this module connects account storage, authenticated
 * transport envelopes and the in-panel Tethering tab.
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
      (value.domBlocked === undefined || value.domBlocked === null ||
        (!!value.domBlocked && typeof value.domBlocked === "object" &&
          !!memberNumber(value.domBlocked.by))) &&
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
    let lastNotice = null;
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
        pendingOutgoing: [...pendingOutgoing.keys()],
        journal: typeof store.getJournal === "function" ? store.getJournal() : []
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

    function retryJournal() {
      if (!active) return;
      const entries = typeof store.getJournal === "function" ? store.getJournal() : [];
      for (const entry of entries) {
        if (!entry || !entry.peer) continue;
        const payload = { ...(entry.payload || {}), eventId: entry.id };
        sendToPeer(payload, entry.peer, true);
      }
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
      if (message && (type === "release" || type === "safeword" ||
          type === "dom-block" || type === "dom-unblock")) {
        const eventId = journalEvent(type, peerId,
          { kind: type, puppet: type === "safeword" ? undefined : (type === "release" ? id : peerId) },
          type === "release" ? `rel-${ownId}-${id}-${nowValue.toString(36)}-${Math.random().toString(36).slice(2, 7)}` : null);
        if (eventId) message.eventId = eventId;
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
        // The Tethering tab renders the next gate from the persisted pending
        // transaction; saveWorld() above already notifies change subscribers.
        if (packet.kind === "accept" && currentTx && currentTx.phase === "accepted" &&
            currentTx.kind === "bond" && currentTx.requester === ownId) {
          lastNotice = {
            title: "Request accepted",
            message: "The target has accepted. They must wait five seconds and click Confirm; the tether is not active until the two-account commit completes.",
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
          publishCompleted(currentTx);
        }
        return;
      }

      if (packet.kind === "event-ack") {
        if (packet.eventId && typeof store.ackJournal === "function") {
          if (store.ackJournal(String(packet.eventId))) notifyChange();
        }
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
        if (!result.ok) return;
        saveWorld(result.state);
        if (packet.kind === "release" || packet.kind === "safeword") verifiedPeers.delete(sender);
        else if (packet.kind === "seal") verifiedPeers.add(sender);
        notifyChange();
        if (packet.eventId) sendToPeer({ kind: "event-ack", eventId: packet.eventId }, sender, true);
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
          reconciled.status === "seal_mismatch_cleared" ||
          reconciled.status === "dom_block_cleared") {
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
      retryJournal();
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

/* ===== Puppet Client source: UI/Tethering-Panel.js ===== */
/* Puppet Client Tethering tab: the complete tethering interface inside the
 * existing Puppet Client panel. No Bondage Club profile hooks or popups are
 * used. All player text is rendered with textContent.
 */
(() => {
  "use strict";
  const ROOT = window;
  const STYLE_ID = "pc-tethering-style";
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

  const mountedControllers = new Set();

  function mount(api, workspace) {
    let stopped = false;
    let snapshot = null;
    let feedback = null;
    let selectedTarget = "";
    let confirmTxId = null;
    let gates = [];
    let countdownTimer = null;
    let roomTimer = null;
    let roomSignature = "";
    let changeOff = null;
    let boundSession = null;

    function bindSession() {
      const current = session();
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

    const style = make("style");
    style.id = STYLE_ID;
    style.textContent = `
      .pc-tether{display:grid;gap:12px}
      .pc-tether-heading{font-size:20px;font-weight:800;color:#ff9bcc;margin:0}
      .pc-tether-intro{color:#bba5b3;font-size:12px;margin:2px 0 0;line-height:1.5}
      .pc-tether-notice{background:#211421;border:1px solid #70415b;border-radius:9px;padding:10px 12px;font-size:12px;color:#ffd2e8}
      .pc-tether-notice.error{border-color:#a9506f;color:#ffd9e2}
      .pc-tether-notice[hidden]{display:none}
      .pc-tether-section{background:#151017;border:1px solid #48273b;border-radius:11px;padding:13px}
      .pc-tether-section h3{font-size:13px;color:#ff9bcc;letter-spacing:.4px;margin:0 0 8px}
      .pc-tether-row{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;padding:9px 0;border-top:1px solid #33202d}
      .pc-tether-row:first-of-type{border-top:0;padding-top:0}
      .pc-tether-name{font-weight:700;overflow-wrap:anywhere}
      .pc-tether-meta{font-size:11px;color:#bba5b3;line-height:1.5;margin:3px 0 0}
      .pc-tether-actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
      .pc-tether-status{font-size:11px;font-weight:800;color:#ff8fc6}
      .pc-tether-status.offline{color:#9e8998}
      .pc-tether-status.pending{color:#ffd08a}
      .pc-tether-empty{font-size:12px;color:#bba5b3;margin:2px 0}
      .pc-tether-countdown{font-size:13px;font-weight:800;color:#ffd2e8;margin:8px 0}
      .pc-tether-select{width:100%;box-sizing:border-box;background:#100c11;color:#ffe4f1;border:1px solid #68415a;border-radius:8px;padding:9px 10px;font:inherit;margin:4px 0 8px}
      .pc-tether-safety{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
      .pc-tether-safety .pc-button{background:#492b42;border-color:#9c638d}
      .pc-tether-confirm{background:#1b121b;border:1px solid #824365;border-radius:11px;padding:14px}
      .pc-tether-confirm h3{font-size:15px;color:#ff9bcc;margin:0 0 8px}
      @media(max-width:460px){.pc-tether-row{flex-direction:column}}
    `;

    const root = make("div", "pc-tether");
    const header = make("div");
    header.append(
      make("h1", "pc-tether-heading", "Tethering"),
      make("p", "pc-tether-intro",
        "Your tether status, Puppets, Puppeteer, consent requests and safety controls. All actions are checked by the relationship engine.")
    );
    const notice = make("div", "pc-tether-notice");
    notice.hidden = true;
    const mainView = make("div", "pc-tether-main");
    const confirmView = make("div", "pc-tether-confirm");
    confirmView.hidden = true;
    root.append(header, notice, mainView, confirmView);
    workspace.append(style, root);

    function session() {
      return ROOT.PuppetBondSession || null;
    }

    function ownId() {
      return memberNumber(session()?.memberNumber || ROOT.Player?.MemberNumber);
    }

    function readSnapshot() {
      const current = session();
      if (!current) {
        return {
          record: null, verifiedRecord: null, verifiedPeers: [], notice: null,
          domBlocked: false, requestsAllowed: true, pendingOutgoing: [], journal: []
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
        pendingOutgoing: [], journal: []
      };
    }

    function roomPlayers() {
      const own = ownId();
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

    function currentRoomSignature() {
      return roomPlayers().map(p => p.memberNumber + ":" + p.name).join("|");
    }

    function setFeedback(title, message, isError = false) {
      feedback = { title: String(title || "Tethering"), message: String(message || ""), isError: !!isError };
      render();
    }

    function act(action, successFeedback) {
      const current = session();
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

    function section(title) {
      const node = make("section", "pc-tether-section");
      if (title) node.appendChild(make("h3", "", title));
      return node;
    }

    function statusBadge(text, kind = "") {
      return make("span", "pc-tether-status" + (kind ? " " + kind : ""), text);
    }

    function connectionFor(id) {
      const peer = memberNumber(id);
      const verified = (snapshot?.verifiedPeers || []).map(String).includes(peer);
      if (verified) return { text: "Connected", kind: "" };
      const inRoom = roomPlayers().some(player => String(player.memberNumber) === peer);
      if (inRoom) return { text: "Awaiting reconciliation", kind: "pending" };
      return { text: "Offline", kind: "offline" };
    }

    function findPending(record, own) {
      const tx = record?.pendingTransaction;
      if (!tx || !tx.id || record.pendingTransactionId !== tx.id) return null;
      if (String(tx.requester) !== own && String(tx.target) !== own) return null;
      if (tx.phase === "completed" || tx.phase === "cancelled") return null;
      return tx;
    }

    function needsConfirmView(tx, own) {
      if (!tx) return false;
      if (tx.phase === "requested") return false;
      const accepted = Array.isArray(tx.acceptedBy) && tx.acceptedBy.map(String).includes(own);
      const confirmed = Array.isArray(tx.confirmedBy) && tx.confirmedBy.map(String).includes(own);
      if (tx.phase === "accepting") return !accepted;
      if (tx.phase === "accepted" || tx.phase === "confirming") {
        return !confirmed;
      }
      if (tx.phase === "confirmed" || tx.phase === "preparing" ||
          tx.phase === "prepared" || tx.phase === "finalizing") return true;
      return false;
    }

    function renderConfirm(tx, own) {
      const record = snapshot?.record || {};
      const players = roomPlayers();
      const otherId = String(tx.requester) === own ? String(tx.target) : String(tx.requester);
      const otherRecord = record?.children?.find(c => String(c.memberNumber) === otherId) ||
        (record?.parent && String(record.parent.memberNumber) === otherId ? record.parent : null);
      const otherName = players.find(p => String(p.memberNumber) === otherId)?.name ||
        otherRecord?.name || ("Player " + otherId);
      const kind = tx.kind === "swap" ? "swap" : "bond";
      const confirmed = Array.isArray(tx.confirmedBy) && tx.confirmedBy.map(String).includes(own);
      const accepted = Array.isArray(tx.acceptedBy) && tx.acceptedBy.map(String).includes(own);

      confirmView.replaceChildren();
      if (kind === "swap" && tx.phase === "accepting" && !accepted) {
        confirmView.appendChild(make("h3", "", "Swap Control Requested"));
        confirmView.appendChild(make("p", "pc-tether-meta",
          otherName + " (" + otherId + ") wants to swap control with you. Your current tether stays active unless both players Accept and Confirm."));
        confirmView.appendChild(make("p", "pc-tether-meta",
          "If both confirm, " + otherName + " becomes your Puppet and you become their Puppeteer. Unrelated relationships are kept."));
        const actions = make("div", "pc-tether-actions");
        const decline = make("button", "pc-button", "Decline");
        decline.type = "button";
        decline.addEventListener("click", () => {
          act({ type: "decline", transactionId: tx.id }, {
            title: "Swap declined", message: "Your original tether is unchanged.", isError: false
          });
        });
        const accept = make("button", "pc-button", "Accept");
        accept.type = "button";
        accept.addEventListener("click", () => {
          act({ type: "accept", transactionId: tx.id });
        });
        actions.append(decline, accept);
        confirmView.appendChild(actions);
        return true;
      }

      if (confirmed || tx.phase === "confirmed" || tx.phase === "preparing" ||
          tx.phase === "prepared" || tx.phase === "finalizing") {
        confirmView.appendChild(make("h3", "", kind === "swap" ? "Finalizing Swap Control" : "Finalizing Tether"));
        confirmView.appendChild(make("p", "pc-tether-meta", confirmed
          ? "Your Confirm is recorded. The two-account commit is being completed."
          : "Both players have confirmed. The two-account commit is being completed."));
        const actions = make("div", "pc-tether-actions");
        const cancel = make("button", "pc-button", "Cancel Transaction");
        cancel.type = "button";
        cancel.disabled = !!confirmed;
        cancel.addEventListener("click", () => {
          act({ type: "cancel", transactionId: tx.id, reason: "USER_CANCELLED" },
            { title: "Cancelled", message: "The pending transaction was cancelled. No new tether or swap is active.", isError: false });
        });
        actions.appendChild(cancel);
        confirmView.appendChild(actions);
        return true;
      }

      if (tx.phase !== "accepted" && tx.phase !== "confirming") return false;

      confirmView.appendChild(make("h3", "", kind === "swap" ? "Confirm Control Swap" : "Confirm Tether"));
      confirmView.appendChild(make("p", "pc-tether-meta",
        kind === "swap"
          ? otherName + " (" + otherId + ") wants to swap control with you. If you confirm, " + otherName + " becomes your Puppet and you become their Puppeteer."
          : otherName + " (" + otherId + ") will become your sole Puppeteer."));
      confirmView.appendChild(make("p", "pc-tether-meta",
        "This is a separate confirmation screen. Confirm stays disabled for five seconds and needs a deliberate click. No automatic confirmation is possible."));
      const countdown = make("div", "pc-tether-countdown", "");
      confirmView.appendChild(countdown);
      const actions = make("div", "pc-tether-actions");
      const confirm = make("button", "pc-button", "Confirm");
      confirm.type = "button";
      confirm.addEventListener("click", () => {
        if (confirm.disabled) return;
        act({ type: "confirm", transactionId: tx.id });
      });
      const cancel = make("button", "pc-button", "Cancel");
      cancel.type = "button";
      cancel.addEventListener("click", () => {
        act({ type: "cancel", transactionId: tx.id, reason: "USER_CANCELLED" },
          { title: "Cancelled", message: "The pending transaction was cancelled. No tether or swap is active.", isError: false });
      });
      actions.append(confirm, cancel);
      confirmView.appendChild(actions);
      const readyAt = Number.isFinite(tx.confirmReadyAt) ? tx.confirmReadyAt : Date.now() + 5000;
      registerGate({
        button: confirm,
        label: "Confirm",
        readyAt,
        countdown,
        waitingText: "Confirm available in",
        readyText: "You may now confirm. A separate click is required."
      });
      return true;
    }

    function renderMain() {
      const current = session();
      const own = ownId();
      const record = snapshot?.record || null;
      const pending = findPending(record, own);
      const players = roomPlayers();
      const inRoom = new Set(players.map(player => String(player.memberNumber)));
      mainView.replaceChildren();

      // Incoming bond request with the two consent gates.
      if (pending && pending.kind === "bond" && pending.phase === "requested" &&
          String(pending.target) === own) {
        const requesterId = String(pending.requester);
        const requester = players.find(player => String(player.memberNumber) === requesterId);
        const requesterName = requester?.name || ("Player " + requesterId);
        const card = section("Incoming Tether Request");
        card.appendChild(make("div", "pc-tether-name", playerLabel(requesterName, requesterId)));
        card.appendChild(make("p", "pc-tether-meta",
          requesterName + " (" + requesterId + ") wants to become your sole Puppeteer."));
        card.appendChild(make("p", "pc-tether-meta",
          "No is available immediately. Yes stays disabled for five seconds. Yes opens a separate confirmation screen with its own five-second countdown."));
        const countdown = make("div", "pc-tether-countdown", "");
        card.appendChild(countdown);
        const actions = make("div", "pc-tether-actions");
        const no = make("button", "pc-button", "No");
        no.type = "button";
        no.addEventListener("click", () => {
          act({ type: "decline", transactionId: pending.id },
            { title: "Request declined", message: "No tether was created.", isError: false });
        });
        const yes = make("button", "pc-button", "Yes");
        yes.type = "button";
        yes.addEventListener("click", () => {
          if (yes.disabled) return;
          const result = act({ type: "accept", transactionId: pending.id });
          if (result) confirmTxId = pending.id;
        });
        actions.append(no, yes);
        card.appendChild(actions);
        mainView.appendChild(card);
        const readyAt = Number.isFinite(pending.acceptReadyAt) ? pending.acceptReadyAt : Date.now() + 5000;
        registerGate({
          button: yes, label: "Yes", readyAt, countdown,
          waitingText: "Yes available in",
          readyText: "You may now choose Yes or No. Yes opens the separate confirmation screen."
        });
      }

      // Incoming swap request.
      if (pending && pending.kind === "swap" && pending.phase === "requested" &&
          String(pending.target) === own) {
        const requesterId = String(pending.requester);
        const requester = players.find(player => String(player.memberNumber) === requesterId);
        const requesterName = requester?.name || ("Player " + requesterId);
        const card = section("Swap Control Request");
        card.appendChild(make("div", "pc-tether-name", playerLabel(requesterName, requesterId)));
        card.appendChild(make("p", "pc-tether-meta",
          requesterName + " proposes a control swap. Your current tether stays active unless both players Accept and Confirm."));
        const actions = make("div", "pc-tether-actions");
        const decline = make("button", "pc-button", "Decline");
        decline.type = "button";
        decline.addEventListener("click", () => {
          act({ type: "decline", transactionId: pending.id },
            { title: "Swap declined", message: "Your original tether is unchanged.", isError: false });
        });
        const accept = make("button", "pc-button", "Accept");
        accept.type = "button";
        accept.addEventListener("click", () => { act({ type: "accept", transactionId: pending.id }); });
        actions.append(decline, accept);
        card.appendChild(actions);
        mainView.appendChild(card);
      }

      // Pending outgoing or waiting transaction.
      if (pending && !(pending.kind === "bond" && pending.phase === "requested" && String(pending.target) === own) &&
          !(pending.kind === "swap" && pending.phase === "requested" && String(pending.target) === own)) {
        const otherId = String(pending.requester) === own ? String(pending.target) : String(pending.requester);
        const other = players.find(player => String(player.memberNumber) === otherId);
        const card = section("Pending Transaction");
        card.appendChild(make("div", "pc-tether-name",
          (pending.kind === "swap" ? "Swap Control" : "Tether Request") + " with " + playerLabel(other?.name || ("Player " + otherId), otherId)));
        card.appendChild(make("p", "pc-tether-meta", "Phase: " + String(pending.phase || "pending")));
        card.appendChild(make("p", "pc-tether-meta",
          "No relationship change is active until both accounts complete the two-sided commit. You can cancel this transaction at any time."));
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

      // Your status.
      const ownName = String(ROOT.Player?.Nickname || ROOT.Player?.Name || "Player");
      const status = section("Your Status");
      const roleBits = [];
      if (record?.parent) roleBits.push("Puppet");
      if ((record?.children || []).length) roleBits.push("Puppeteer");
      status.appendChild(make("div", "pc-tether-name", playerLabel(ownName, own)));
      status.appendChild(make("p", "pc-tether-meta",
        "Role: " + (roleBits.length ? roleBits.join(" and ") : "Not tethered") +
        " · Tether requests: " + (snapshot?.requestsAllowed === false ? "Disabled" : "Enabled")));
      if (snapshot?.domBlocked) {
        status.appendChild(make("p", "pc-tether-meta",
          "Your Puppeteer has blocked your Dom Client. You keep your Puppet-side controls and safety actions. You cannot manage outgoing Puppets until the block is removed."));
      }
      if (record?.seal) {
        status.appendChild(make("p", "pc-tether-meta",
          "Puppeteer access is currently blocked for this tether by your Puppeteer."));
      }
      if (!record?.parent && !pending) {
        status.appendChild(make("p", "pc-tether-empty", "You are not tethered to a Puppeteer."));
      }
      const safety = make("div", "pc-tether-safety");
      if (record?.parent) {
        const parentId = String(record.parent.memberNumber);
        const parent = players.find(player => String(player.memberNumber) === parentId);
        const parentName = parent?.name || record.parent.name || ("Player " + parentId);
        const parentCard = section("Tethered By");
        const conn = connectionFor(parentId);
        const row = make("div", "pc-tether-row");
        const info = make("div");
        info.append(
          make("div", "pc-tether-name", playerLabel(parentName, parentId)),
          make("p", "pc-tether-meta", "This player controls your Puppet Client. Only your Puppeteer can normally Release this tether. Safeword stays available for emergencies.")
        );
        row.append(info, statusBadge(conn.text, conn.kind));
        parentCard.appendChild(row);
        mainView.appendChild(parentCard);
      }
      const safeword = make("button", "pc-button", "Safeword");
      safeword.type = "button";
      safeword.disabled = !record?.parent;
      safeword.title = "Emergency release from your current Puppeteer tether";
      safeword.addEventListener("click", () => {
        act({ type: "safeword" }, {
          title: "Safeword used",
          message: "Your tether was cleared locally. The other client will reconcile the release when it is online.",
          isError: false
        });
      });
      safety.appendChild(safeword);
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
      safety.appendChild(allow);
      const reconcile = make("button", "pc-button", "Reconcile Now");
      reconcile.type = "button";
      reconcile.addEventListener("click", () => {
        try { session()?.reconcile?.(); } catch (error) {
          setFeedback("Reconcile failed", error instanceof Error ? error.message : String(error), true);
          return;
        }
        setFeedback("Reconciliation requested", "Saved relationships are checked with online accounts. Unverified entries stay marked until the other client answers.", false);
      });
      safety.appendChild(reconcile);
      status.appendChild(safety);
      mainView.appendChild(status);

      // Your Puppets.
      const puppetsSection = section("Your Puppets");
      const puppets = Array.isArray(record?.children) ? record.children : [];
      const world = typeof current?.getWorld === "function" ? current.getWorld() : null;
      if (!puppets.length) {
        puppetsSection.appendChild(make("p", "pc-tether-empty",
          "You do not currently have any Puppets. Saved Puppets appear here immediately after Puppet Client is re-enabled."));
      }
      for (const puppet of puppets) {
        const puppetId = String(puppet.memberNumber);
        const roomPlayer = players.find(player => String(player.memberNumber) === puppetId);
        const name = roomPlayer?.name || puppet.name || ("Player " + puppetId);
        const conn = connectionFor(puppetId);
        const row = make("div", "pc-tether-row");
        const info = make("div");
        info.append(
          make("div", "pc-tether-name", playerLabel(name, puppetId)),
          make("p", "pc-tether-meta", "Verified tether · Puppet")
        );
        const peerRecord = world?.accounts?.[puppetId] || null;
        const blockedBy = peerRecord?.domBlocked?.by ? String(peerRecord.domBlocked.by) : null;
        const ownPuppets = Array.isArray(peerRecord?.children) ? peerRecord.children.length : 0;
        const blockCheck = typeof current?.canBlockDom === "function"
          ? current.canBlockDom(puppetId)
          : { ok: false, message: "Block eligibility is unavailable." };
        if (blockedBy === own) {
          info.appendChild(make("p", "pc-tether-meta", "Dom Client blocked by you. The Puppet keeps their Puppet-side controls and Safeword."));
        } else if (blockedBy) {
          info.appendChild(make("p", "pc-tether-meta", "Dom Client blocked by another relation."));
        } else if (ownPuppets > 0) {
          info.appendChild(make("p", "pc-tether-meta",
            "Dom Client cannot be blocked: this Puppet controls " + ownPuppets + " of their own. Their Dom Client stays enabled."));
        }
        const actions = make("div", "pc-tether-actions");
        const view = make("button", "pc-button", "View Controls");
        view.type = "button";
        const selectable = (ROOT.PuppetClientPuppeteer?.getParticipants?.() || [])
          .some(item => String(item.id) === puppetId && item.bonded);
        view.disabled = !!snapshot?.domBlocked || conn.text !== "Connected" || !selectable;
        view.addEventListener("click", () => {
          ROOT.PuppetClientPuppeteer?.selectParticipant?.(puppetId);
          api.setStatus && api.setStatus("Selected " + playerLabel(name, puppetId) + " in the Control tab.");
          setFeedback("Puppet selected", "Use the Control tab to manage " + playerLabel(name, puppetId) + ".", false);
        });
        actions.appendChild(view);

        const swap = make("button", "pc-button", "Swap Control");
        swap.type = "button";
        swap.disabled = !!snapshot?.domBlocked || conn.text !== "Connected" || !!pending;
        swap.addEventListener("click", () => {
          const result = act({ type: "swap", puppetMemberNumber: Number(puppetId) });
          if (result) {
            setFeedback("Swap Control requested",
              "Your current tether stays active until both players Accept, wait five seconds, Confirm and complete the two-sided commit.", false);
          }
        });
        actions.appendChild(swap);

        const release = make("button", "pc-button", "Release");
        release.type = "button";
        release.disabled = !!snapshot?.domBlocked || conn.text !== "Connected" || !!pending;
        release.addEventListener("click", () => {
          act({ type: "release", puppetMemberNumber: Number(puppetId) },
            { title: "Tether released", message: "Released " + playerLabel(name, puppetId) + ". Unrelated relationships and settings are kept.", isError: false });
        });
        actions.appendChild(release);

        const block = make("button", "pc-button", blockedBy === own ? "Unblock Dom Client" : "Block Dom Client");
        block.type = "button";
        if (blockedBy === own) {
          block.addEventListener("click", () => {
            act({ type: "dom-unblock", puppetMemberNumber: Number(puppetId) },
              { title: "Dom Client unblocked", message: "Dom Client access is restored for " + playerLabel(name, puppetId) + ". Saved settings and relationships are kept.", isError: false });
          });
        } else {
          block.disabled = !!blockedBy || !blockCheck.ok || conn.text !== "Connected";
          block.title = blockedBy ? "Already blocked by another relation." :
            (!blockCheck.ok ? blockCheck.message : "Block this Puppet's Dom Client. Allowed only while they have no Puppets of their own.");
          block.addEventListener("click", () => {
            act({ type: "dom-block", puppetMemberNumber: Number(puppetId) },
              { title: "Dom Client blocked", message: "Dom Client controls are disabled for " + playerLabel(name, puppetId) + ". Their Puppet-side controls and Safeword stay available.", isError: false });
          });
        }
        actions.appendChild(block);

        row.append(info, actions);
        row.appendChild(statusBadge(conn.text, conn.kind));
        puppetsSection.appendChild(row);
      }
      mainView.appendChild(puppetsSection);

      // Request Tether from room players.
      const requestSection = section("Request Tether");
      requestSection.appendChild(make("p", "pc-tether-meta",
        "Choose a player in your current room. You ask to become their sole Puppeteer. Both players must stay in the same room to send and answer."));
      if (snapshot?.domBlocked) {
        requestSection.appendChild(make("p", "pc-tether-meta",
          "Your Dom Client is blocked, so outgoing tether requests are disabled. Release or unblock first."));
      }
      if (!players.length) {
        requestSection.appendChild(make("p", "pc-tether-empty",
          "No other players are in this room right now."));
      } else {
        const select = make("select", "pc-tether-select");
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
        requestSection.appendChild(select);
        const actions = make("div", "pc-tether-actions");
        const request = make("button", "pc-button", "Request Tether");
        request.type = "button";
        request.disabled = !selectedTarget || !!snapshot?.domBlocked || !!pending;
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
              ". No tether exists until they decline or wait five seconds, click Yes, then Confirm on the separate screen.", false);
          }
        });
        actions.appendChild(request);
        if (selectedTarget) {
          const blockedMembers = (record?.blockedMembers || []).map(String);
          const isBlocked = blockedMembers.includes(selectedTarget);
          const toggle = make("button", "pc-button", isBlocked ? "Unblock Requests" : "Block Requests");
          toggle.type = "button";
          toggle.addEventListener("click", () => {
            act({ type: isBlocked ? "unblock" : "block", memberNumber: Number(selectedTarget) },
              { title: isBlocked ? "Requests unblocked" : "Requests blocked",
                message: isBlocked ? "This player can request a tether again." : "Requests from this player are blocked on your account.",
                isError: false });
          });
          actions.appendChild(toggle);
        }
        requestSection.appendChild(actions);
      }
      mainView.appendChild(requestSection);

      // Durable outbox / recovery information.
      const journal = Array.isArray(snapshot?.journal) ? snapshot.journal : [];
      if (journal.length) {
        const recovery = section("Pending Synchronisation");
        recovery.appendChild(make("p", "pc-tether-meta",
          journal.length + " relationship event" + (journal.length === 1 ? "" : "s") +
          " waiting for confirmation from the other account. They are saved and retried automatically when the player is available."));
        mainView.appendChild(recovery);
      }
    }

    function render() {
      if (stopped) return;
      stopCountdown();
      snapshot = readSnapshot();
      const own = ownId();
      const record = snapshot?.record || null;
      const pending = findPending(record, own);

      if (feedback) {
        notice.hidden = false;
        notice.className = "pc-tether-notice" + (feedback.isError ? " error" : "");
        notice.textContent = feedback.title + ": " + feedback.message;
      } else if (snapshot?.notice && snapshot.notice.message) {
        notice.hidden = false;
        notice.className = "pc-tether-notice" + (snapshot.notice.isError ? " error" : "");
        notice.textContent = snapshot.notice.title + ": " + snapshot.notice.message;
      } else {
        notice.hidden = true;
        notice.textContent = "";
      }

      let showingConfirm = false;
      if (pending && needsConfirmView(pending, own)) {
        confirmView.replaceChildren();
        showingConfirm = renderConfirm(pending, own);
      }
      if (!pending) confirmTxId = null;

      if (showingConfirm) {
        mainView.hidden = true;
        confirmView.hidden = false;
      } else {
        confirmView.hidden = true;
        mainView.hidden = false;
        renderMain();
      }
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
      }
    }, 2000);

    render();
    const apiState = {
      featureId: "tethering",
      hasActionHandler: () => typeof session()?.handleAction === "function",
      getSnapshot: () => readSnapshot(),
      refresh() {
        bindSession();
        render();
      },
      stop() {
        if (stopped) return;
        stopped = true;
        stopCountdown();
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
    return () => { mountedControllers.delete(apiState); apiState.stop(); };
  }

  const registered = puppeteer.registerFeature({
    id: "tethering",
    title: "Tethering",
    mount
  });

  ROOT.PuppetClientTethering = Object.freeze({
    featureId: "tethering",
    refresh() {
      for (const controller of [...mountedControllers]) controller.refresh();
    },
    stop() {
      try { registered(); } catch {}
      if (ROOT.PuppetClientTethering) {
        try { delete ROOT.PuppetClientTethering; } catch {}
      }
    }
  });
  console.info("[Puppet Client Tethering] Tethering tab registered in the Puppet Client panel.");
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
