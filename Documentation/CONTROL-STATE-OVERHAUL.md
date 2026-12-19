# Puppet Client — Persistent Control-State Overhaul

This document records the control-state architecture, audit findings, authority rules, migration, recovery and diagnostics.

## Stage 0 audit (baseline `80ebbda`, v0.15.0)

### Control inventory

| Control ID | UI | Set / clear commands | Executor state | Previous persistence |
|---|---|---|---|---|
| `luck` | `Features/Controls/Luck.js` | `luck.set` | `enabled`, `luck` | `features.luck` via `Puppet-Core.persistCommandState` |
| `blindness` | `Features/Controls/Blindness.js` | `blindness.set` | blur/blackout settings, two DOM layers | `features.blindness` |
| `sedate` | `Features/Controls/Sedate.js` | `sedate.set` | `blockSelfEscape`, `blockTyingOthers`, `blockCommunication` (speaking restriction) | `features.sedate` |
| `type` | `Features/Controls/Type.js` | `type.set`, `type.clear` | active typing task and overlay | `features.type`; clear deleted the record |
| `words` | `Features/Controls/Words.js` | `words.set`, `words.clear` | allowance, remaining count, automatic Sedate speech lock | `features.words`; clear deleted the record |
| `text-overlay` | `Features/Controls/Text-Overlay.js` | `textOverlay.set`, `textOverlay.clear`, `textOverlay.get` | overlay text/style and DOM layer | separate `features["text-overlay"]` with own revision |
| `text-overlay-watermark` | `Features/Controls/Text-Overlay.js` | `textOverlay.watermark.set`, `.clear`, `.get` | watermark SVG tile and layer | separate `features["text-overlay-watermark"]` with own revision |

### Root causes of unreliable imposed controls

1. **No authoritative control record.** `Core/Puppet-Core.js` saved one generic `features[prefix]` snapshot (`{command, payload}`). It had no puppet/puppeteer ownership, relationship ID, schema version, revision, status, applied state or operation ID. It could not prove which relationship imposed it.
2. **Speaking restriction (`sedate.set` / `blockCommunication`) depended on that generic snapshot.** A save failure was reported only after the handler had already applied the restriction; the response error did not roll back enforcement. On page load, restoration was fire-and-forget (`void restorePersistedCommands()`), and failures were only logged with `console.warn`. A Puppeteer control screen also re-sent its local `controlSettings.state` on reconnect, which could overwrite a restored value because no revision comparison existed.
3. **Clear deleted state instead of recording a tombstone.** `type.clear` and `words.clear` called `removeFeatureState`. A delayed or replayed older `set` could then recreate an obsolete control.
4. **No cross-restart idempotence or ordering.** Completed command IDs lived only in the runtime response cache. After reconnect/reload, a duplicated command executed again. No command carried a control revision.
5. **Controls were not in the durable journal.** `Puppeteer-Core.sendCommand` used one direct transport attempt and a 15-second pending timeout. An offline Puppet produced no durable pending update; after timeout the command was dropped. Nothing separated requested, pending, persisted, applied and confirmed states.
6. **Relationship lifecycle did not clear enforced controls.** Release and Safeword removed the tether record but left the Sub's executors enforcing the old controller's restrictions. `isVerifiedPuppeteer` also did not reject a controller whose Dom Client was blocked on the Sub, so a blocked controller could still send commands.
7. **Puppeteer UI treated the local desired value as saved state.** `controlSettings` stores desired form values. No confirmed authoritative snapshot was kept per control, and timeout/offline states were not distinguishable as pending.
8. **Restore had no relationship validation.** Legacy `features` snapshots were replayed regardless of whether the account still had an active parent relationship to that controller.

### Target architecture

- `Core/Storage.js` schema 3 adds account-scoped `controls` (Sub's imposed records), `controlRequests` (Puppeteer's per-puppet request/confirmation records) and bounded `controlHistory`. Schema 1 and 2 migrate additively; existing relationships, peers, `features`, `controlSettings`, libraries, journal, activity log and migrations are preserved.
- `Core/Control-State.js` owns the shared record schema, ownership/revision checks, command classification, runtime apply/reset registry and public `PuppetClientControls` API. Every command registered with `Puppet.registerCommand` is persisted automatically; `set`, `clear` and read-only `get` are classified from metadata or command suffix.
- `Core/Puppet-Core.js` validates Sender → verified Puppeteer relationship → control operation → revision, applies through the registered executor, persists the authoritative Sub record, and only then sends `ok`. A persistence failure rolls the executor back if possible and reports `PERSISTENCE_FAILED`.
- `Core/Puppeteer-Core.js` persists a requested record before transmission, queues the command in the Session journal, retries until acknowledged, and records confirmation/error only when a matching revision response arrives.
- `Core/Session.js` clears only the ended relationship's control records and resets the matching Sub runtime controls on Release, Safeword and Dom Client block; it preserves controls during temporary disconnects. It exposes verified relationship context and journal acknowledgement for control commands.
- Startup restores enabled records for the account's current valid relationship, marks applied/unapplied status and retries restoration when the runtime or relationship becomes available.

### Authority model

- The Puppeteer is authoritative for the **requested** value and its monotonic control revision.
- The Sub is authoritative for the **imposed** record: it validates its own verified relationship, applies the control and persists it before confirming.
- The runtime-enforced value is separate: an enabled persisted record can be `unapplied` if a runtime piece is unavailable. UI must not report it as confirmed/enforced in that case.
- Nothing executes while no client code runs (browser closed or userscript disabled). Saved records remain and restore when the addon next runs.

### Data lifecycle

| Event | Relationship | Imposed controls |
|---|---|---|
| Temporary disconnect / offline / room change | Preserved | Preserved; pending commands retried with backoff |
| Refresh / browser close / addon off-on | Preserved | Persisted; restored at next startup |
| Release (authorised Puppeteer) | Ended for that pair | Cleared for that pair only; runtime reset; unrelated puppets kept |
| Safeword (Puppet) | Ended for that pair | Cleared; runtime reset |
| Dom Client block | Tether preserved; Dom commands blocked | Cleared for that pair and runtime reset |
| Legitimate transfer/swap | Old pair replaced with new bond ID | Old controller records do not authorise the new relationship; mismatch clears on reconciliation |
| One-sided stale record removed by reconciliation | Pair ended | Cleared for that pair |

## Stage 1 — Storage foundation (complete)

Schema 3 adds validated `controls` (Sub imposed records), `controlRequests` (Puppeteer requested/confirmed records) and a bounded `controlHistory`. Legacy `features` and `controlSettings` remain readable and are migrated lazily only with valid relationship ownership. Shared `Core/Control-State.js` exposes classification, validation, revision rules, record creation and `commandForControl`. Account storage remains `Player.ExtensionSettings.PuppetClient` with read-back verification, retries and rollback on failed sync.

## Stage 2 — Executor and command integration (complete)

All existing controls use metadata registration: `luck`, `blindness`, `sedate` (speaking, self-escape, tying others), `type`, `words`, `text-overlay`, `text-overlay-watermark`. `Core/Puppet-Core.js` classifies every control command, validates sender/relationship/revision, applies the executor, persists the imposed record, then acknowledges. Persistence failure rolls the executor back and returns `PERSISTENCE_FAILED`. Restore reapplies enabled records and marks unavailable ones `unapplied`; clear commands persist disabled tombstones at a higher revision.

## Stage 3 — Reliable delivery and lifecycle (complete)

The Puppeteer persists a requested record before sending. Control commands are queued as durable Session journal entries (`ctrl-<requestId>`) carrying the exact packet, and retry through existing room/beep routing until acknowledged. Exact replay is idempotent via `operationId`; stale revisions are rejected; superseded queued requests are cancelled. Release, Safeword, Dom Client block and one-sided reconciliation clear only that relationship's controls, cancel its queued controls and reset its runtime enforcement (after capturing its records and before deleting them from storage). Temporary disconnects and room changes preserve controls.

## Stage 4 — UI diagnostics and adversarial tests (complete)

Controls no longer auto-send stale saved state when selected. Selection shows the authoritative saved/pending/failed status; responses distinguish confirmed from pending/queued delivery. Text Overlay keeps a timed-out request identity so a late retry can still confirm, while allowing new edits. Startup creates the Puppet runtime handle, installs the shared future-control runtime adapter, awaits restore reporting, and shows a badge if restore fails.

Automated tests cover: speaking through the real Sedate hooks (blocks, persists, restores after restart, releases on disable); actual executor rollback and persistence failure; stale/conflicting revisions and replay; legacy schema 2 migration; wrong-sender rejection; multi-puppet pending isolation; durable queue/snapshot convergence; release cleanup preserving another Puppet; storage validation/corruption; and all prior features (151+ tests).

## Stage 5 — Release (complete)

Version 0.16.0; rebuilt `dist` bundles and manifest; updated `PROGRESS.md` and `AI_STATE.txt`; full test suite and loader manifest/hash checks pass. Pushed to `main`. **Live Bondage Club, real browser UI, real server settings synchronization and real BCX beep delivery: NOT TESTED.**
