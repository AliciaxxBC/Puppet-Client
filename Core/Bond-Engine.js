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
      allowControlRestriction: false,
      restrictionPermissionRevision: 0,
      controlRestriction: null,
      restrictionRevision: 0,
      lastRestrictionOperationId: null,
      allowSafewordBlock: false,
      safewordBlockPermissionRevision: 0,
      safewordBlock: null,
      safewordBlockRevision: 0,
      lastSafewordBlockOperationId: null,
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

  function resetRestrictionFields(record) {
    if (!record) return;
    record.allowControlRestriction = false;
    record.restrictionPermissionRevision = 0;
    record.controlRestriction = null;
    record.restrictionRevision = 0;
    record.lastRestrictionOperationId = null;
    record.allowSafewordBlock = false;
    record.safewordBlockPermissionRevision = 0;
    record.safewordBlock = null;
    record.safewordBlockRevision = 0;
    record.lastSafewordBlockOperationId = null;
  }

  function clearRestrictionPermissionsMutable(record) {
    if (!record) return;
    record.allowControlRestriction = false;
    record.restrictionPermissionRevision = (Number.isSafeInteger(record.restrictionPermissionRevision) && record.restrictionPermissionRevision >= 0 ? record.restrictionPermissionRevision : 0) + 1;
    record.controlRestriction = null;
    record.restrictionRevision = (Number.isSafeInteger(record.restrictionRevision) && record.restrictionRevision >= 0 ? record.restrictionRevision : 0) + 1;
    record.lastRestrictionOperationId = null;
    record.allowSafewordBlock = false;
    record.safewordBlockPermissionRevision = (Number.isSafeInteger(record.safewordBlockPermissionRevision) && record.safewordBlockPermissionRevision >= 0 ? record.safewordBlockPermissionRevision : 0) + 1;
    record.safewordBlock = null;
    record.safewordBlockRevision = (Number.isSafeInteger(record.safewordBlockRevision) && record.safewordBlockRevision >= 0 ? record.safewordBlockRevision : 0) + 1;
    record.lastSafewordBlockOperationId = null;
  }

  function validRestrictionBondId(value) {
    return typeof value === "string" && value.length > 0 && value.length <= 200;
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
    // Legacy permission fields are never retained across tether changes.
    if (hadParent) {
      delete puppet.allowPuppeteerSafemode;
      delete puppet.allowForcedSpeech;
      delete puppet.safemode;
      clearRestrictionPermissionsMutable(puppet);
    }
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
      delete puppet.allowPuppeteerSafemode;
      delete puppet.allowForcedSpeech;
      delete puppet.safemode;
      resetRestrictionFields(puppet);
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
      delete newPuppet.allowPuppeteerSafemode;
      delete newPuppet.allowForcedSpeech;
      delete newPuppet.safemode;
      resetRestrictionFields(newPuppet);
      resetRestrictionFields(newPuppeteer);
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
  // Safeword always clears it; it is independent of any other feature.
  function isSafewordBlocked(record) {
    return !!(record && record.domBlocked);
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
    // It is never blocked by control restrictions or permissions. Since the
    // bond is removed, the active restriction and permission are cleared too.
    record.domBlocked = null;
    const parent = state.accounts[parentId];
    if (parent) {
      removeBondMutable(state, parentId, actor);
    } else {
      record.parent = null;
      record.seal = null;
      delete record.allowPuppeteerSafemode;
      delete record.allowForcedSpeech;
      delete record.safemode;
      clearRestrictionPermissionsMutable(record);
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
      restrictionReleased: true,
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
      let restrictionCleared = false;
      let safewordBlockCleared = false;
      if (child.controlRestriction && (child.controlRestriction.by !== parentId ||
          child.controlRestriction.bondId !== listed.bondId ||
          child.allowControlRestriction !== true)) {
        child.controlRestriction = null;
        child.restrictionRevision = (Number.isSafeInteger(child.restrictionRevision) && child.restrictionRevision >= 0 ? child.restrictionRevision : 0) + 1;
        child.lastRestrictionOperationId = null;
        child.revision += 1;
        restrictionCleared = true;
      }
      if (child.safewordBlock && (child.safewordBlock.by !== parentId ||
          child.safewordBlock.bondId !== listed.bondId ||
          child.allowSafewordBlock !== true)) {
        child.safewordBlock = null;
        child.safewordBlockRevision = (Number.isSafeInteger(child.safewordBlockRevision) && child.safewordBlockRevision >= 0 ? child.safewordBlockRevision : 0) + 1;
        child.lastSafewordBlockOperationId = null;
        child.revision += 1;
        safewordBlockCleared = true;
      }
      if (restrictionCleared || safewordBlockCleared) {
        return success(state, {
          status: restrictionCleared ? "restriction_cleared" : "safeword_block_cleared",
          clearedRestriction: restrictionCleared,
          clearedSafewordBlock: safewordBlockCleared
        });
      }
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
      delete child.allowPuppeteerSafemode;
      delete child.allowForcedSpeech;
      delete child.safemode;
      resetRestrictionFields(child);
      changed = true;
    } else if (child.seal && child.seal.puppeteer === parentId) {
      child.seal = null;
      changed = true;
    }
    if (child.controlRestriction && child.controlRestriction.by === parentId) {
      child.controlRestriction = null;
      child.restrictionRevision = (Number.isSafeInteger(child.restrictionRevision) && child.restrictionRevision >= 0 ? child.restrictionRevision : 0) + 1;
      child.lastRestrictionOperationId = null;
      changed = true;
    }
    if (child.safewordBlock && child.safewordBlock.by === parentId) {
      child.safewordBlock = null;
      child.safewordBlockRevision = (Number.isSafeInteger(child.safewordBlockRevision) && child.safewordBlockRevision >= 0 ? child.safewordBlockRevision : 0) + 1;
      child.lastSafewordBlockOperationId = null;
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
    const clearedRestrictions = [];
    const clearedSafewordBlocks = [];
    for (const pair of pairs) {
      const [parentId, childId] = pair.split(":");
      const result = reconcilePair(state, parentId, childId);
      if (!result.ok) return failure(world, result.code, result.message);
      state = result.state;
      if (result.status === "one_sided_bond_cleared" || result.status === "seal_mismatch_cleared") cleared.push(pair);
      if (result.status === "restriction_cleared" || result.clearedRestriction === true) clearedRestrictions.push(pair);
      if (result.status === "safeword_block_cleared" || result.clearedSafewordBlock === true) clearedSafewordBlocks.push(pair);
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
    const consistencyIssue = graphError(state);
    if (consistencyIssue) return failure(state, "RECONCILE_INCOMPLETE", "Relationship reconciliation remains inconsistent: " + consistencyIssue);
    return success(state, {
      cleared, cyclesCleared, cancelled, orphanedLocks, clearedDomBlocks, clearedRestrictions,
      clearedSafewordBlocks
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

  function setControlRestrictionPermission(world, actorRaw, enabledRaw, now) {
    const actor = memberNumber(actorRaw);
    if (!actor || typeof enabledRaw !== "boolean" || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT", "A valid member number, boolean state and timestamp are required.");
    }
    const state = clone(world);
    const record = state.accounts[actor];
    if (!record) return failure(world, "ACCOUNT_MISSING", "The account record is required.");
    const existingParentId = record.parent && memberNumber(record.parent.memberNumber);
    const existingParent = existingParentId ? state.accounts[existingParentId] : null;
    if (locked(record) || (existingParent && locked(existingParent))) {
      return failure(world, "TRANSACTION_BUSY", "Finish or cancel the pending relationship transaction before changing restriction permission.");
    }
    if (enabledRaw) {
      if (!existingParentId || !activeBond(state, existingParentId, actor)) {
        return failure(world, "NOT_BONDED", "Control restriction permission requires an active Puppet tether.");
      }
    }
    if (record.allowControlRestriction === enabledRaw) {
      return success(state, {
        allowControlRestriction: enabledRaw,
        restrictionPermissionRevision: record.restrictionPermissionRevision || 0,
        changed: false
      });
    }
    if (!enabledRaw && record.controlRestriction && record.controlRestriction.active) {
      return failure(world, "RESTRICTION_ACTIVE", "Restrictions are active. Ask your Puppeteer to release them first.");
    }
    record.allowControlRestriction = enabledRaw;
    record.restrictionPermissionRevision = (Number.isSafeInteger(record.restrictionPermissionRevision) && record.restrictionPermissionRevision >= 0 ? record.restrictionPermissionRevision : 0) + 1;
    // Only the Puppet's own record changes; the Puppeteer peer snapshot must
    // keep the same revision as the Puppeteer's authoritative own record.
    record.revision += 1;
    return success(state, {
      allowControlRestriction: enabledRaw,
      restrictionPermissionRevision: record.restrictionPermissionRevision,
      changed: true
    });
  }

  function setControlRestriction(world, actorRaw, puppetRaw, enabledRaw, now, operationId, permissionRevision, baseRevision, bondIdRaw) {
    const actor = memberNumber(actorRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!actor || !puppetId || actor === puppetId || typeof enabledRaw !== "boolean" ||
        !validNow(now) || !validTransactionId(operationId) ||
        !Number.isSafeInteger(permissionRevision) || permissionRevision < 0 ||
        !Number.isSafeInteger(baseRevision) || baseRevision < 0 ||
        !validRestrictionBondId(bondIdRaw)) {
      return failure(world, "INVALID_ARGUMENT",
        "Valid member numbers, boolean state, timestamp, operation ID, revisions and bond ID are required.");
    }
    const state = clone(world);
    const puppeteer = state.accounts[actor];
    const puppet = state.accounts[puppetId];
    if (!puppeteer || !puppet) return failure(world, "ACCOUNT_MISSING", "Both account records are required.");
    const authorized = authorizeCommand(state, actor, puppetId);
    if (!authorized.ok) return failure(world, authorized.code, authorized.message);
    const currentBondId = puppet.parent && puppet.parent.bondId;
    if (typeof currentBondId !== "string" || currentBondId !== bondIdRaw) {
      return failure(world, "STALE_SESSION", "This restriction command belongs to a different tether session.");
    }
    const activeNow = !!(puppet.controlRestriction && puppet.controlRestriction.active === true);
    if (puppet.lastRestrictionOperationId === operationId) {
      if (activeNow === enabledRaw) {
        return success(state, {
          duplicate: true,
          changed: false,
          restriction: clone(puppet.controlRestriction),
          restrictionRevision: puppet.restrictionRevision || 0,
          permissionRevision: puppet.restrictionPermissionRevision || 0,
          bondId: currentBondId
        });
      }
      return failure(world, "DUPLICATE_OPERATION", "This operation ID was already used for a different restriction state.");
    }
    if (baseRevision !== (puppet.restrictionRevision || 0)) {
      return failure(world, "STALE_RESTRICTION_REVISION", "The restriction state changed. Refresh and try again.");
    }
    if (enabledRaw) {
      if (puppet.allowControlRestriction !== true) {
        return failure(world, "PERMISSION_REQUIRED", "The Puppet has not allowed control restrictions.");
      }
      if ((puppet.restrictionPermissionRevision || 0) !== permissionRevision) {
        return failure(world, "STALE_PERMISSION_REVISION", "The permission changed. Refresh and try again.");
      }
      if (activeNow) return failure(world, "ALREADY_RESTRICTED", "Control restrictions are already active for this Puppet.");
      puppet.controlRestriction = {
        active: true,
        by: actor,
        bondId: currentBondId,
        operationId,
        permissionRevision,
        startedAt: now
      };
      puppet.restrictionRevision = (puppet.restrictionRevision || 0) + 1;
      puppet.lastRestrictionOperationId = operationId;
      // Do not bump the peer Puppeteer copy here: the Puppet is authoritative
      // for its own restriction fields, and the Puppeteer's own record did not change.
      puppet.revision += 1;
      return success(state, {
        changed: true,
        restriction: clone(puppet.controlRestriction),
        restrictionRevision: puppet.restrictionRevision,
        permissionRevision: puppet.restrictionPermissionRevision || 0,
        bondId: currentBondId
      });
    }
    if (activeNow) {
      if (puppet.controlRestriction.by !== actor) {
        return failure(world, "FORBIDDEN", "Only the Puppet's current Puppeteer can release control restrictions.");
      }
      puppet.controlRestriction = null;
      puppet.restrictionRevision = (puppet.restrictionRevision || 0) + 1;
      puppet.lastRestrictionOperationId = operationId;
      puppet.revision += 1;
      return success(state, {
        changed: true,
        restriction: null,
        restrictionRevision: puppet.restrictionRevision,
        permissionRevision: puppet.restrictionPermissionRevision || 0,
        bondId: currentBondId
      });
    }
    return success(state, {
      changed: false,
      restriction: null,
      restrictionRevision: puppet.restrictionRevision || 0,
      permissionRevision: puppet.restrictionPermissionRevision || 0,
      bondId: currentBondId
    });
  }

  function setSafewordBlockPermission(world, actorRaw, enabledRaw, now) {
    const actor = memberNumber(actorRaw);
    if (!actor || typeof enabledRaw !== "boolean" || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT", "A valid member number, boolean state and timestamp are required.");
    }
    const state = clone(world);
    const record = state.accounts[actor];
    if (!record) return failure(world, "ACCOUNT_MISSING", "The account record is required.");
    const existingParentId = record.parent && memberNumber(record.parent.memberNumber);
    const existingParent = existingParentId ? state.accounts[existingParentId] : null;
    if (locked(record) || (existingParent && locked(existingParent))) {
      return failure(world, "TRANSACTION_BUSY", "Finish or cancel the pending relationship transaction before changing Safeword block permission.");
    }
    if (enabledRaw) {
      if (!existingParentId || !activeBond(state, existingParentId, actor)) {
        return failure(world, "NOT_BONDED", "Safeword block permission requires an active Puppet tether.");
      }
    }
    if (record.allowSafewordBlock === enabledRaw) {
      return success(state, {
        allowSafewordBlock: enabledRaw,
        safewordBlockPermissionRevision: record.safewordBlockPermissionRevision || 0,
        changed: false
      });
    }
    if (!enabledRaw && record.safewordBlock && record.safewordBlock.active === true) {
      return failure(world, "SAFEWORD_BLOCK_ACTIVE", "Safeword is blocked. Ask your Puppeteer to release the block first.");
    }
    record.allowSafewordBlock = enabledRaw;
    record.safewordBlockPermissionRevision = (Number.isSafeInteger(record.safewordBlockPermissionRevision) && record.safewordBlockPermissionRevision >= 0 ? record.safewordBlockPermissionRevision : 0) + 1;
    // Only the Puppet's own record changes; the Puppeteer peer snapshot must
    // keep the same revision as the Puppeteer's authoritative own record.
    record.revision += 1;
    return success(state, {
      allowSafewordBlock: enabledRaw,
      safewordBlockPermissionRevision: record.safewordBlockPermissionRevision,
      changed: true
    });
  }

  function setSafewordBlock(world, actorRaw, puppetRaw, enabledRaw, now, operationId, permissionRevision, baseRevision, bondIdRaw) {
    const actor = memberNumber(actorRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!actor || !puppetId || actor === puppetId || typeof enabledRaw !== "boolean" ||
        !validNow(now) || !validTransactionId(operationId) ||
        !Number.isSafeInteger(permissionRevision) || permissionRevision < 0 ||
        !Number.isSafeInteger(baseRevision) || baseRevision < 0 ||
        !validRestrictionBondId(bondIdRaw)) {
      return failure(world, "INVALID_ARGUMENT",
        "Valid member numbers, boolean state, timestamp, operation ID, revisions and bond ID are required.");
    }
    const state = clone(world);
    const puppeteer = state.accounts[actor];
    const puppet = state.accounts[puppetId];
    if (!puppeteer || !puppet) return failure(world, "ACCOUNT_MISSING", "Both account records are required.");
    const authorized = authorizeCommand(state, actor, puppetId);
    if (!authorized.ok) return failure(world, authorized.code, authorized.message);
    const currentBondId = puppet.parent && puppet.parent.bondId;
    if (typeof currentBondId !== "string" || currentBondId !== bondIdRaw) {
      return failure(world, "STALE_SESSION", "This Safeword block command belongs to a different tether session.");
    }
    const activeNow = !!(puppet.safewordBlock && puppet.safewordBlock.active === true);
    if (puppet.lastSafewordBlockOperationId === operationId) {
      if (activeNow === enabledRaw) {
        return success(state, {
          duplicate: true,
          changed: false,
          safewordBlock: clone(puppet.safewordBlock),
          safewordBlockRevision: puppet.safewordBlockRevision || 0,
          permissionRevision: puppet.safewordBlockPermissionRevision || 0,
          bondId: currentBondId
        });
      }
      return failure(world, "DUPLICATE_OPERATION", "This operation ID was already used for a different Safeword block state.");
    }
    if (baseRevision !== (puppet.safewordBlockRevision || 0)) {
      return failure(world, "STALE_SAFEWORD_BLOCK_REVISION", "The Safeword block state changed. Refresh and try again.");
    }
    if (enabledRaw) {
      if (puppet.allowSafewordBlock !== true) {
        return failure(world, "PERMISSION_REQUIRED", "The Puppet has not allowed Safeword blocking.");
      }
      if ((puppet.safewordBlockPermissionRevision || 0) !== permissionRevision) {
        return failure(world, "STALE_PERMISSION_REVISION", "The permission changed. Refresh and try again.");
      }
      if (activeNow) return failure(world, "ALREADY_SAFEWORD_BLOCKED", "The Safeword button is already blocked for this Puppet.");
      puppet.safewordBlock = {
        active: true,
        by: actor,
        bondId: currentBondId,
        operationId,
        permissionRevision,
        startedAt: now
      };
      puppet.safewordBlockRevision = (puppet.safewordBlockRevision || 0) + 1;
      puppet.lastSafewordBlockOperationId = operationId;
      // Do not bump the peer Puppeteer copy: the Puppet is authoritative for
      // its own Safeword block state and the Puppeteer's own record did not change.
      puppet.revision += 1;
      return success(state, {
        changed: true,
        safewordBlock: clone(puppet.safewordBlock),
        block: clone(puppet.safewordBlock),
        safewordBlockRevision: puppet.safewordBlockRevision,
        permissionRevision: puppet.safewordBlockPermissionRevision || 0,
        bondId: currentBondId
      });
    }
    if (activeNow) {
      if (puppet.safewordBlock.by !== actor) {
        return failure(world, "FORBIDDEN", "Only the Puppet's current Puppeteer can release the Safeword block.");
      }
      puppet.safewordBlock = null;
      puppet.safewordBlockRevision = (puppet.safewordBlockRevision || 0) + 1;
      puppet.lastSafewordBlockOperationId = operationId;
      puppet.revision += 1;
      return success(state, {
        changed: true,
        safewordBlock: null,
        block: null,
        safewordBlockRevision: puppet.safewordBlockRevision,
        permissionRevision: puppet.safewordBlockPermissionRevision || 0,
        bondId: currentBondId
      });
    }
    return success(state, {
      changed: false,
      safewordBlock: null,
      block: null,
      safewordBlockRevision: puppet.safewordBlockRevision || 0,
      permissionRevision: puppet.safewordBlockPermissionRevision || 0,
      bondId: currentBondId
    });
  }

  function releaseSafewordBlockLocal(world, actorRaw, now) {
    const actor = memberNumber(actorRaw);
    if (!actor || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT", "A valid member number and timestamp are required.");
    }
    const state = clone(world);
    const record = state.accounts[actor];
    if (!record) return failure(world, "ACCOUNT_MISSING", "The account record is required.");
    if (!record.safewordBlock || record.safewordBlock.active !== true) {
      return success(state, {
        changed: false,
        released: false,
        safewordBlockRevision: record.safewordBlockRevision || 0
      });
    }
    record.safewordBlock = null;
    record.safewordBlockRevision = (record.safewordBlockRevision || 0) + 1;
    record.revision += 1;
    return success(state, {
      changed: true,
      released: true,
      safewordBlockRevision: record.safewordBlockRevision
    });
  }

  function isSafewordButtonBlocked(world, rawId) {
    const id = memberNumber(rawId);
    const record = id && world && world.accounts ? world.accounts[id] : null;
    return !!(record && record.safewordBlock && record.safewordBlock.active === true);
  }

  function validateSafewordBlockPermissionNotification(world, senderPuppetRaw, puppeteerRaw, packet) {
    const puppetId = memberNumber(senderPuppetRaw);
    const puppeteerId = memberNumber(puppeteerRaw);
    if (!puppetId || !puppeteerId || !packet || typeof packet !== "object" || Array.isArray(packet) ||
        !validTransactionId(packet.operationId) || typeof packet.enabled !== "boolean" ||
        !Number.isSafeInteger(packet.permissionRevision) || packet.permissionRevision < 0 ||
        !validRestrictionBondId(packet.bondId)) {
      return failure(world, "INVALID_ARGUMENT", "The Safeword block permission notification is malformed.");
    }
    if (!activeBond(world, puppeteerId, puppetId)) {
      return failure(world, "NOT_BONDED", "Only the current Puppeteer can confirm Safeword block permission.");
    }
    const puppet = world.accounts[puppetId];
    if (!puppet.parent || puppet.parent.bondId !== packet.bondId) {
      return failure(world, "STALE_SESSION", "This permission update belongs to a different tether session.");
    }
    if (puppet.allowSafewordBlock !== packet.enabled) {
      return failure(world, "STALE_PERMISSION_STATE", "The permission state does not match the Puppet's saved state.");
    }
    if ((puppet.safewordBlockPermissionRevision || 0) !== packet.permissionRevision) {
      return failure(world, "STALE_PERMISSION_REVISION", "The permission revision is out of date.");
    }
    return success(world, {
      operationId: packet.operationId,
      enabled: packet.enabled,
      permissionRevision: packet.permissionRevision,
      bondId: packet.bondId
    });
  }

  function validateSafewordBlockPermissionAck(world, senderPuppeteerRaw, puppetRaw, packet) {
    const puppeteerId = memberNumber(senderPuppeteerRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!puppeteerId || !puppetId || !packet || typeof packet !== "object" || Array.isArray(packet) ||
        !validTransactionId(packet.operationId) || typeof packet.enabled !== "boolean" ||
        !Number.isSafeInteger(packet.permissionRevision) || packet.permissionRevision < 0 ||
        !validRestrictionBondId(packet.bondId)) {
      return failure(world, "INVALID_ARGUMENT", "The Safeword block permission acknowledgement is malformed.");
    }
    if (!activeBond(world, puppeteerId, puppetId)) {
      return failure(world, "NOT_BONDED", "Only the current Puppeteer can acknowledge Safeword block permission.");
    }
    const puppet = world.accounts[puppetId];
    if (!puppet.parent || puppet.parent.bondId !== packet.bondId) {
      return failure(world, "STALE_SESSION", "This permission acknowledgement belongs to a different tether session.");
    }
    if (puppet.allowSafewordBlock !== packet.enabled) {
      return failure(world, "STALE_PERMISSION_STATE", "The permission state does not match the saved permission.");
    }
    if ((puppet.safewordBlockPermissionRevision || 0) !== packet.permissionRevision) {
      return failure(world, "STALE_PERMISSION_REVISION", "The permission revision is out of date.");
    }
    return success(world, {
      operationId: packet.operationId,
      enabled: packet.enabled,
      permissionRevision: packet.permissionRevision,
      bondId: packet.bondId
    });
  }

  function validateSafewordBlockAck(world, senderPuppetRaw, puppeteerRaw, packet) {
    const puppetId = memberNumber(senderPuppetRaw);
    const puppeteerId = memberNumber(puppeteerRaw);
    if (!puppetId || !puppeteerId || !packet || typeof packet !== "object" || Array.isArray(packet) ||
        !validTransactionId(packet.operationId) || typeof packet.enabled !== "boolean" ||
        typeof packet.accepted !== "boolean" || !validRestrictionBondId(packet.bondId) ||
        !Number.isSafeInteger(packet.permissionRevision) || packet.permissionRevision < 0 ||
        !Number.isSafeInteger(packet.safewordBlockRevision) || packet.safewordBlockRevision < 0) {
      return failure(world, "INVALID_ARGUMENT", "The Safeword block acknowledgement is malformed.");
    }
    if (!activeBond(world, puppeteerId, puppetId)) {
      return failure(world, "NOT_BONDED", "Only the current Puppet can acknowledge a Safeword block.");
    }
    const puppet = world.accounts[puppetId];
    if (!puppet.parent || puppet.parent.bondId !== packet.bondId) {
      return failure(world, "STALE_SESSION", "This Safeword block acknowledgement belongs to a different tether session.");
    }
    if ((puppet.safewordBlockPermissionRevision || 0) !== packet.permissionRevision) {
      return failure(world, "STALE_PERMISSION_REVISION", "The Safeword block permission revision is out of date.");
    }
    if ((puppet.safewordBlockRevision || 0) !== packet.safewordBlockRevision) {
      return failure(world, "STALE_SAFEWORD_BLOCK_REVISION", "The Safeword block revision is out of date.");
    }
    if (packet.accepted === true) {
      const activeNow = !!(puppet.safewordBlock && puppet.safewordBlock.active === true);
      if (packet.enabled) {
        if (!activeNow || puppet.safewordBlock.operationId !== packet.operationId ||
            puppet.safewordBlock.by !== puppeteerId) {
          return failure(world, "STALE_SAFEWORD_BLOCK_STATE", "The acknowledged Safeword block is not active.");
        }
      } else if (activeNow) {
        return failure(world, "STALE_SAFEWORD_BLOCK_STATE", "The acknowledged Safeword block is still active.");
      }
    }
    return success(world, {
      operationId: packet.operationId,
      enabled: packet.enabled,
      accepted: packet.accepted,
      safewordBlockRevision: packet.safewordBlockRevision,
      bondId: packet.bondId
    });
  }

  function releaseControlRestrictionLocal(world, actorRaw, now) {
    const actor = memberNumber(actorRaw);
    if (!actor || !validNow(now)) {
      return failure(world, "INVALID_ARGUMENT", "A valid member number and timestamp are required.");
    }
    const state = clone(world);
    const record = state.accounts[actor];
    if (!record) return failure(world, "ACCOUNT_MISSING", "The account record is required.");
    if (!record.controlRestriction || record.controlRestriction.active !== true) {
      return success(state, {
        changed: false,
        released: false,
        restrictionRevision: record.restrictionRevision || 0
      });
    }
    record.controlRestriction = null;
    record.restrictionRevision = (record.restrictionRevision || 0) + 1;
    record.revision += 1;
    return success(state, {
      changed: true,
      released: true,
      restrictionRevision: record.restrictionRevision
    });
  }

  function isControlRestricted(world, rawId) {
    const id = memberNumber(rawId);
    const record = id && world && world.accounts ? world.accounts[id] : null;
    return !!(record && record.controlRestriction && record.controlRestriction.active === true);
  }

  function validateControlPermissionNotification(world, senderPuppetRaw, puppeteerRaw, packet) {
    const puppetId = memberNumber(senderPuppetRaw);
    const puppeteerId = memberNumber(puppeteerRaw);
    if (!puppetId || !puppeteerId || !packet || typeof packet !== "object" || Array.isArray(packet) ||
        !validTransactionId(packet.operationId) || typeof packet.enabled !== "boolean" ||
        !Number.isSafeInteger(packet.permissionRevision) || packet.permissionRevision < 0 ||
        !validRestrictionBondId(packet.bondId)) {
      return failure(world, "INVALID_ARGUMENT", "The permission notification is malformed.");
    }
    if (!activeBond(world, puppeteerId, puppetId)) {
      return failure(world, "NOT_BONDED", "Only the current Puppeteer can confirm control restriction permission.");
    }
    const puppet = world.accounts[puppetId];
    if (!puppet.parent || puppet.parent.bondId !== packet.bondId) {
      return failure(world, "STALE_SESSION", "This permission update belongs to a different tether session.");
    }
    if (puppet.allowControlRestriction !== packet.enabled) {
      return failure(world, "STALE_PERMISSION_STATE", "The permission state does not match the Puppet's saved state.");
    }
    if ((puppet.restrictionPermissionRevision || 0) !== packet.permissionRevision) {
      return failure(world, "STALE_PERMISSION_REVISION", "The permission revision is out of date.");
    }
    return success(world, {
      operationId: packet.operationId,
      enabled: packet.enabled,
      permissionRevision: packet.permissionRevision,
      bondId: packet.bondId
    });
  }

  function validateControlPermissionAck(world, senderPuppeteerRaw, puppetRaw, packet) {
    const puppeteerId = memberNumber(senderPuppeteerRaw);
    const puppetId = memberNumber(puppetRaw);
    if (!puppeteerId || !puppetId || !packet || typeof packet !== "object" || Array.isArray(packet) ||
        !validTransactionId(packet.operationId) || typeof packet.enabled !== "boolean" ||
        !Number.isSafeInteger(packet.permissionRevision) || packet.permissionRevision < 0 ||
        !validRestrictionBondId(packet.bondId)) {
      return failure(world, "INVALID_ARGUMENT", "The permission acknowledgement is malformed.");
    }
    if (!activeBond(world, puppeteerId, puppetId)) {
      return failure(world, "NOT_BONDED", "Only the current Puppeteer can acknowledge control restriction permission.");
    }
    const puppet = world.accounts[puppetId];
    if (!puppet.parent || puppet.parent.bondId !== packet.bondId) {
      return failure(world, "STALE_SESSION", "This permission acknowledgement belongs to a different tether session.");
    }
    if (puppet.allowControlRestriction !== packet.enabled) {
      return failure(world, "STALE_PERMISSION_STATE", "The permission state does not match the saved permission.");
    }
    if ((puppet.restrictionPermissionRevision || 0) !== packet.permissionRevision) {
      return failure(world, "STALE_PERMISSION_REVISION", "The permission revision is out of date.");
    }
    return success(world, {
      operationId: packet.operationId,
      enabled: packet.enabled,
      permissionRevision: packet.permissionRevision,
      bondId: packet.bondId
    });
  }

  function validateControlRestrictionAck(world, senderPuppetRaw, puppeteerRaw, packet) {
    const puppetId = memberNumber(senderPuppetRaw);
    const puppeteerId = memberNumber(puppeteerRaw);
    if (!puppetId || !puppeteerId || !packet || typeof packet !== "object" || Array.isArray(packet) ||
        !validTransactionId(packet.operationId) || typeof packet.enabled !== "boolean" ||
        typeof packet.accepted !== "boolean" || !validRestrictionBondId(packet.bondId) ||
        !Number.isSafeInteger(packet.restrictionRevision) || packet.restrictionRevision < 0) {
      return failure(world, "INVALID_ARGUMENT", "The restriction acknowledgement is malformed.");
    }
    if (!activeBond(world, puppeteerId, puppetId)) {
      return failure(world, "NOT_BONDED", "Only the current Puppet can acknowledge control restrictions.");
    }
    const puppet = world.accounts[puppetId];
    if (!puppet.parent || puppet.parent.bondId !== packet.bondId) {
      return failure(world, "STALE_SESSION", "This restriction acknowledgement belongs to a different tether session.");
    }
    if ((puppet.restrictionRevision || 0) !== packet.restrictionRevision) {
      return failure(world, "STALE_RESTRICTION_REVISION", "The restriction revision is out of date.");
    }
    if (packet.accepted === true) {
      const activeNow = !!(puppet.controlRestriction && puppet.controlRestriction.active === true);
      if (packet.enabled) {
        if (!activeNow || puppet.controlRestriction.operationId !== packet.operationId ||
            puppet.controlRestriction.by !== puppeteerId) {
          return failure(world, "STALE_RESTRICTION_STATE", "The acknowledged restriction is not active.");
        }
      } else if (activeNow) {
        return failure(world, "STALE_RESTRICTION_STATE", "The acknowledged restriction is still active.");
      }
    }
    return success(world, {
      operationId: packet.operationId,
      enabled: packet.enabled,
      accepted: packet.accepted,
      restrictionRevision: packet.restrictionRevision,
      bondId: packet.bondId
    });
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
      case "control-restriction":
        return setControlRestriction(world, sender, packet.puppet, packet.enabled, now,
          packet.operationId, packet.permissionRevision, packet.baseRevision, packet.bondId);
      case "safeword-block":
        return setSafewordBlock(world, sender, packet.puppet, packet.enabled, now,
          packet.operationId, packet.permissionRevision, packet.baseRevision, packet.bondId);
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
      const current = state.accounts[id];
      if (rawRecord.allowControlRestriction === undefined) current.allowControlRestriction = false;
      else if (typeof rawRecord.allowControlRestriction !== "boolean") {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid control restriction permission value.");
      }
      if (rawRecord.restrictionPermissionRevision === undefined) current.restrictionPermissionRevision = 0;
      else if (!Number.isSafeInteger(rawRecord.restrictionPermissionRevision) || rawRecord.restrictionPermissionRevision < 0) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid restriction permission revision.");
      }
      if (rawRecord.restrictionRevision === undefined) current.restrictionRevision = 0;
      else if (!Number.isSafeInteger(rawRecord.restrictionRevision) || rawRecord.restrictionRevision < 0) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid restriction revision.");
      }
      if (rawRecord.lastRestrictionOperationId === undefined || rawRecord.lastRestrictionOperationId === null) {
        current.lastRestrictionOperationId = null;
      } else if (!validTransactionId(rawRecord.lastRestrictionOperationId)) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid restriction operation ID.");
      }
      if (rawRecord.controlRestriction === undefined || rawRecord.controlRestriction === null) {
        current.controlRestriction = null;
      } else if (typeof rawRecord.controlRestriction !== "object" || Array.isArray(rawRecord.controlRestriction) ||
          rawRecord.controlRestriction.active !== true ||
          !memberNumber(rawRecord.controlRestriction.by) ||
          !validRestrictionBondId(rawRecord.controlRestriction.bondId) ||
          !validTransactionId(rawRecord.controlRestriction.operationId) ||
          !Number.isSafeInteger(rawRecord.controlRestriction.permissionRevision) ||
          rawRecord.controlRestriction.permissionRevision < 0 ||
          !validNow(rawRecord.controlRestriction.startedAt)) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid active control restriction value.");
      } else {
        current.controlRestriction = {
          active: true,
          by: memberNumber(rawRecord.controlRestriction.by),
          bondId: rawRecord.controlRestriction.bondId,
          operationId: rawRecord.controlRestriction.operationId,
          permissionRevision: rawRecord.controlRestriction.permissionRevision,
          startedAt: rawRecord.controlRestriction.startedAt
        };
      }
      if (rawRecord.allowSafewordBlock === undefined) current.allowSafewordBlock = false;
      else if (typeof rawRecord.allowSafewordBlock !== "boolean") {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid Safeword block permission value.");
      }
      if (rawRecord.safewordBlockPermissionRevision === undefined) current.safewordBlockPermissionRevision = 0;
      else if (!Number.isSafeInteger(rawRecord.safewordBlockPermissionRevision) || rawRecord.safewordBlockPermissionRevision < 0) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid Safeword block permission revision.");
      }
      if (rawRecord.safewordBlockRevision === undefined) current.safewordBlockRevision = 0;
      else if (!Number.isSafeInteger(rawRecord.safewordBlockRevision) || rawRecord.safewordBlockRevision < 0) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid Safeword block revision.");
      }
      if (rawRecord.lastSafewordBlockOperationId === undefined || rawRecord.lastSafewordBlockOperationId === null) {
        current.lastSafewordBlockOperationId = null;
      } else if (!validTransactionId(rawRecord.lastSafewordBlockOperationId)) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid Safeword block operation ID.");
      }
      if (rawRecord.safewordBlock === undefined || rawRecord.safewordBlock === null) {
        current.safewordBlock = null;
      } else if (typeof rawRecord.safewordBlock !== "object" || Array.isArray(rawRecord.safewordBlock) ||
          rawRecord.safewordBlock.active !== true ||
          !memberNumber(rawRecord.safewordBlock.by) ||
          !validRestrictionBondId(rawRecord.safewordBlock.bondId) ||
          !validTransactionId(rawRecord.safewordBlock.operationId) ||
          !Number.isSafeInteger(rawRecord.safewordBlock.permissionRevision) ||
          rawRecord.safewordBlock.permissionRevision < 0 ||
          !validNow(rawRecord.safewordBlock.startedAt)) {
        return failure(state, "ACCOUNT_RECORD_INVALID", "An account record has an invalid active Safeword block value.");
      } else {
        current.safewordBlock = {
          active: true,
          by: memberNumber(rawRecord.safewordBlock.by),
          bondId: rawRecord.safewordBlock.bondId,
          operationId: rawRecord.safewordBlock.operationId,
          permissionRevision: rawRecord.safewordBlock.permissionRevision,
          startedAt: rawRecord.safewordBlock.startedAt
        };
      }
      // Legacy Safemode and Forced Speech permission fields are obsolete.
      // Ignore them on hydrate so old saved records never break startup.
      delete state.accounts[id].allowPuppeteerSafemode;
      delete state.accounts[id].allowForcedSpeech;
      delete state.accounts[id].safemode;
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
    RELEASE_CONFIRM_DELAY_MS,
    TRANSFER_CONFIRM_DELAY_MS,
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
    isSafewordBlocked,
    setLocalBlock,
    setDomBlock,
    canBlockDom,
    isDomBlocked,
    revalidateDomBlocks,
    setControlRestrictionPermission,
    setControlRestriction,
    releaseControlRestrictionLocal,
    isControlRestricted,
    validateControlPermissionNotification,
    validateControlPermissionAck,
    validateControlRestrictionAck,
    setSafewordBlockPermission,
    setSafewordBlock,
    releaseSafewordBlockLocal,
    isSafewordButtonBlocked,
    validateSafewordBlockPermissionNotification,
    validateSafewordBlockPermissionAck,
    validateSafewordBlockAck,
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
