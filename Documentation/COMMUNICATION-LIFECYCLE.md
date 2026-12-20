# Communication lifecycle and reliability gate

This document records the existing Puppet Client communication path before any performance or Timed Blindness change. The reliability gate applies to every later change: if a change cannot preserve these safeguards, it must be rejected or redesigned.

## 1. Loader and startup

- `Puppet-Client.user.js` is the one permanent loader. It refuses duplicate starts through `window.__PUPPET_CLIENT_REMOTE_LOADER__`.
- It resolves `main` to a commit SHA through the GitHub API, falling back to cache-busted `main` URLs when the API is unavailable.
- It downloads and validates `dist/manifest.json`: manifest version, channel, app version, build ID, minimum loader, runtime contract, protocol, exact bundle list/order, byte length and SHA-256.
- It downloads every required bundle from the same pinned commit before any execution. Each bundle is checked for UTF-8 byte length, minimum size, HTML rejection, expected IIFE marker and SHA-256.
- It executes the Mod SDK bootstrap, verifies the registered `PuppetClient` identity, then executes runtime bundles in order. It does not claim readiness if the health check fails. No partial application executes.
- `startRuntime()` runs one pre-login panel and, when logged in, one account runtime. It creates `PuppetClientAccountStore`, `PuppetBondSession`, `PuppetClientPuppet`, both transports, installs local feature modules, restores persisted controls, attaches transports, and cleans everything on logout/account change/page hide.

## 2. Transport

- `Core/Transport.js` uses `PUPPET/1` version `1` only. Unsupported protocols/versions and malformed packets are rejected and counted.
- Receive identity comes only from the game envelope (`ChatRoomMessage` sender or `ServerAccountBeep` member number). Packet-body sender fields are deleted.
- Hooks are installed once through `PuppetClientCompat.registerHook` with owner `transport` and removed on `stop()`/`reinstall()`.
- Room packets are hidden chat messages with content `PuppetClient`; beeps use `BeepType: "BCX"` and namespace `PuppetClient`.
- `sendRoom`, `sendBeep` and `sendTargeted` preserve senderless outbound packets and stable `messageId`; beeps over 900 JSON characters are refused.
- `sendToPeer` in `Session.js` prefers room delivery when the target is in the room and falls back to account beep when room delivery is refused; otherwise it uses account beep. The same logical envelope/message ID is reused for fallback.

## 3. Session discovery and reconciliation (`Core/Session.js`)

- Saved account records and the local relationship record are hydrated through `PuppetBondEngine`; invalid records fail startup rather than silently dropping data.
- `reconcileKnownPeers` considers direct tether peers and all saved peer records, prioritised by last controlled peer and room presence. It never truncates saved peers.
- `requestPeerRecord` sends `record-request` with the local record. It is guarded by `waitingForRecords`, per-peer request cooldown (`4000 ms`) and bounded exponential retry (`4000 ms` base, `120000 ms` cap). A successful request timeout marks the peer `unavailable` without deleting the relationship.
- Incoming `record-request`, `record-response`, `bond-active`, `bond-sync` are processed by `processPeerRecord`: stale/conflicting records are rejected, one-sided corrections are allowed only when the local pair edge is absent, and `Engine.reconcilePair` produces verification state. `verifiedPeers` contains only independently reconciled peers in the live session.
- Duplicate packets are rejected by sender + message ID for `120000 ms` with a `512` entry bound, except `request`/`swap` which use transaction IDs. Journaled event kinds are re-acknowledged on duplicates.
- Room presence is polled by `scheduleRoomScan` every `ROOM_SCAN_MS = 2000 ms`. On room membership change it clears retry/cooldown/waiting state for newly present players, names players, reconciles and notifies UI.
- Maintenance runs on `scheduleMaintenance` (base `15000 ms`, bounded `50 ms` minimum). It expires transactions/requests, retries journal entries and reconciles peers. Safemode and its timed override were removed; legacy stored fields are stripped during hydration.
- `visibilitychange` (visible), `online` and `offline` listeners trigger recovery/backoff reset. `stop()` clears both timers, listeners, transport subscription, peer/seen/journal state and global session references.

## 4. Relationship events, journal and acknowledgements

- Durable events: `release`, `safeword`, `dom-block`, `dom-unblock`, `seal` are journaled in account storage and retried in batches of `16`, with `5000 ms` base and `120000 ms` capped exponential backoff.
- Packet handlers validate sender identity via engine authorization/reconciliation before applying relationship events. Release/Safeword/Dom-block clear only that peer’s controls and queued control commands; other Puppets remain untouched.
- Ack packets `event-ack` are accepted only from the peer that the journal entry is addressed to. Duplicate journal events are re-acknowledged.
- Journal entries are never silently truncated; the hard limit causes an error instead of deleting unacknowledged events.

## 5. Command and control lifecycle

- Puppeteer `sendCommand` requires verified selected Puppet authorization. Persistent controls are written to requested-control storage with monotonic revision and operation ID before any send.
- Commands are queued in the durable outbox (`ctrl-<requestId>`) through `Session.queueControlCommand`. Newer changes supersede the old queued request; the old journal entry is cancelled. Pending responses have timeouts and queued retries.
- Puppet `executeCommand` requires a registered command handler, authorized sender relationship (`imposedRelationshipFor`), non-sealed/non-DOM-blocked state, valid control revision, and idempotent operation ID. Same revision + same operation returns cached success without re-applying; stale/conflicting revisions are rejected.
- Runtime handler failure rolls back to the previous applied control. Persistence failure rolls back runtime and returns `PERSISTENCE_FAILED`. Response is cached by sender/request ID and sent once.
- `controlState.get` lets a Puppeteer read authoritative imposed control records. `applyControlSnapshot` merges confirmed remote records without overwriting a newer local revision.
- `restorePersistedCommands` re-applies only controls whose ownership matches the current tether; control status/history are updated after restore.
- Release/Safeword/Dom-block/ended relationships call `clearPeerControls` and cancel pending requests for only that peer.

## 6. Storage and synchronisation (`Core/Storage.js`)

- `Player.ExtensionSettings.PuppetClient` is the canonical server-synchronised account record, schema `3`.
- Each mutation clones data, mutates, compares the comparable record without `revision`, increments revision, then writes through `sync()`.
- `sync()` checks size limit, sets `Player.ExtensionSettings[KEY]`, calls `ServerPlayerExtensionSettingsSync(KEY, true)`, and verifies the read-back equals the serialised snapshot. It retries up to `3` attempts and restores the previous value on failure.
- Journal, control records, relationship records, libraries, settings and activity logs live in the same verified account store. Critical writes must remain immediate and acknowledged; no optimisation may report saved before read-back verification.

## 7. Baseline reliability measurements to preserve

Automated suites covering this lifecycle: `Tests/Loader.test.js`, `Tests/Connectivity.test.js`, `Tests/Session-Reconcile.test.js`, `Tests/ControlState.test.js`, `Tests/ControlPersistence.test.js`, `Tests/ControlSync.test.js`, `Tests/Protocol.test.js`, `Tests/Persistence.test.js`, `Tests/Migration.test.js`.

The mandatory regression gate is:

- command delivery success must not drop;
- connection establishment/reconnection must not regress;
- state consistency must not regress;
- lost, duplicated and misdirected commands must not increase;
- multiple simultaneous clients/multiple Puppets must continue to work;
- no reliability safeguard may be removed or bypassed for speed.

Before changing room reconciliation or storage, the benchmark records idle activity/detection latency and write counts. After each change, the same benchmark and full communication/regression suites must pass, and new tests must cover simultaneous peers, disconnects/reconnects, delayed/duplicate/out-of-order packets, stale sessions and interrupted storage writes.
