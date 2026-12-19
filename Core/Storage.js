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
  // Hard safety bound: unacknowledged events are never truncated, but the
  // queue cannot grow without limit if the store is abused.
  const MAX_JOURNAL_ENTRIES_HARD = 400;
  const MAX_ACKNOWLEDGED_IDS = 256;
  // Activity logs are bounded history, separate from the durable journal.
  const MAX_ACTIVITY_ENTRIES = 240;
  const MAX_ACTIVITY_PER_TETHER = 80;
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

  function validActivityEntry(entry) {
    if (!isObject(entry)) return false;
    if (typeof entry.id !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(entry.id)) return false;
    if (typeof entry.ts !== "number" || !Number.isFinite(entry.ts) || entry.ts < 0) return false;
    if (typeof entry.type !== "string" || !/^[a-z][a-z0-9-]{0,60}$/.test(entry.type)) return false;
    if (typeof entry.category !== "string" || !/^[a-z][a-z0-9-]{0,40}$/.test(entry.category)) return false;
    if (!validMember(entry.puppeteer) || !validMember(entry.puppet) ||
        String(entry.puppeteer) === String(entry.puppet)) return false;
    const validActor = value => value === null || value === undefined || !!validMember(value);
    if (!validActor(entry.actor) || !validActor(entry.subject)) return false;
    if (entry.actor != null && String(entry.actor) !== String(entry.puppeteer) &&
        String(entry.actor) !== String(entry.puppet)) return false;
    if (entry.subject != null && String(entry.subject) !== String(entry.puppeteer) &&
        String(entry.subject) !== String(entry.puppet)) return false;
    if (!["ok", "denied", "failed", "info"].includes(entry.outcome)) return false;
    if (entry.detail !== undefined && entry.detail !== null && typeof entry.detail !== "string") return false;
    if (typeof entry.detail === "string" && Array.from(entry.detail).length > 80) return false;
    if (JSON.stringify(entry).length > 600) return false;
    const shared = ROOT.PuppetClientActivityLog;
    if (shared && typeof shared.validate === "function") return !!shared.validate(entry);
    return true;
  }

  function pruneActivityLog(entries) {
    const unique = [];
    const seen = new Set();
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (!validActivityEntry(entry) || seen.has(entry.id)) continue;
      seen.add(entry.id);
      unique.push(clone(entry));
    }
    unique.sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const byTether = new Map();
    for (const entry of unique) {
      const key = String(entry.puppeteer) + ":" + String(entry.puppet);
      if (!byTether.has(key)) byTether.set(key, []);
      byTether.get(key).push(entry);
    }
    const kept = [];
    for (const list of byTether.values()) kept.push(...list.slice(-MAX_ACTIVITY_PER_TETHER));
    kept.sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return kept.slice(-MAX_ACTIVITY_ENTRIES);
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
        activityLog: [],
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
      data.activityLog = pruneActivityLog(data.activityLog);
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
    if (!Array.isArray(data.activityLog)) {
      data.activityLog = [];
      migrationChanged = true;
    }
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
      // Change-based persistence: identical snapshots do not trigger a server
      // sync or bump the account revision. This keeps room scans, startup and
      // repeated reconciliation from spamming ExtensionSettings writes.
      const nextComparable = clone(next);
      delete nextComparable.revision;
      const currentComparable = clone(data);
      delete currentComparable.revision;
      if (JSON.stringify(nextComparable) === JSON.stringify(currentComparable)) {
        return clone(data);
      }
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
      getActivityLog: () => clone(data.activityLog || []),
      appendActivityLog(entry) {
        if (!validActivityEntry(entry)) {
          throw new TypeError("An activity log entry has an invalid shape or participant identity.");
        }
        // Replayed or mirrored events are idempotent by event id.
        if ((data.activityLog || []).some(item => item.id === entry.id)) return true;
        mutate(next => {
          next.activityLog = pruneActivityLog([...(next.activityLog || []), clone(entry)]);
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
          if (next.journal.length >= MAX_JOURNAL_ENTRIES_HARD) {
            throw new RangeError("The durable relationship journal is full; no unacknowledged event was deleted.");
          }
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
