# Puppet Client — Tethering specification

Stable feature specification for the in-GUI tethering system. It describes intended behaviour, not development history.

## Terminology

- **Puppeteer**: the player who controls another connected player.
- **Puppet**: the player controlled by their Puppeteer.
- **Tether**: the active, mutually verified relationship.
- **Request Tether**: ask another player to become your Puppet.
- **Release**: the Puppeteer removes one Puppet from the tether.
- **Swap Control**: consensual reversal of who controls whom.
- **Safeword**: emergency release, always available to the Puppet.
- **Block Dom Client**: optional Puppeteer restriction of a Puppet's Dom Client.

## GUI entry point

There is no Bondage Club profile integration. Puppet Client does not inject buttons, hooks or listeners into player profiles, and no longer depends on the profile menu in any way.

All tethering is in the **Tethering** tab inside the existing Puppet Client panel, next to **Dashboard** and **Control**. It reuses the existing panel dimensions, colours, typography, `.pc-*` components and navigation. No separate window, popup or floating safety dock is created.

The Tethering tab shows:

- **Your Status**: name, member ID, role (Puppet, Puppeteer, both or neither), request availability, Dom Client block notice, Safeword, Allow/Disable Tether Requests and Reconcile Now.
- **Tethered By**: your Puppeteer, with Connected, Awaiting reconciliation or Offline status.
- **Your Puppets**: one row per saved Puppet with name, member ID, connection status and actions: View Controls, Swap Control, Release, Block/Unblock Dom Client. Saved relationships appear immediately after reload or re-enable, even before the peer is online.
- **Incoming Tether Request**: requester name and ID, No (available immediately), Yes disabled for five seconds with countdown. Yes opens a separate Confirm screen inside the tab with its own five-second disabled countdown and explicit Confirm click.
- **Swap Control**: incoming request Accept/Decline, acceptance from both sides, then the same two-sided five-second Confirm gate.
- **Pending Transaction**: phase, Cancel Transaction, and the current gate.
- **Request Tether**: a selector built from the live `ChatRoomCharacter` list using stable member numbers as values and names only for display. Includes Block/Unblock Requests for the selected player.
- **Pending Synchronisation**: shows saved journal events that still wait for acknowledgement.
- Empty states, disabled reasons and engine rejection messages are shown in the tab. Player text is written with `textContent` only.

Timers and change subscriptions are cleaned up when the tab unmounts. The tab refreshes room players on a timer and when the session changes.

## Consent gates (engine-enforced)

1. Incoming bond request: **No** declines immediately. **Yes** is refused by the engine with `ACCEPT_NOT_READY` until `acceptReadyAt = createdAt + 5000`.
2. After Yes: a separate confirmation screen. **Confirm** is refused with `CONFIRM_NOT_READY` until `confirmReadyAt = acceptedAt + 5000`.
3. Only after explicit Confirm does the existing two-account prepare/finalize commit create the tether.
4. Requests expire after 60 seconds. Late Accept/Confirm is rejected and locks clear on both accounts.

## Relationship rules

- One verified Puppeteer per Puppet; multiple Puppets per Puppeteer.
- A player can be both a Puppet and a Puppeteer, including multi-level chains.
- Direct reverse relationships and indirect cycles are rejected against the whole active graph.
- Existing unrelated relationships and saved settings are never removed by Request, Release or Swap Control.
- Only the verified Puppeteer can normally Release. A Puppet has no ordinary leave action; Safeword is the emergency escape.
- Release clears only that tether on both sides, revokes control authorization and is reconciled on reconnect when the peer is offline.
- Swap Control requires both participants to Accept and both to Confirm after the gate. The original tether stays active until the atomic two-account commit; cancellation, decline, offline or stale state rolls back. A swap never creates reciprocal tethers and keeps both players' other relationships.

## Dom Client access and blocking

- A Puppet keeps Dom Client functionality by default while tethered. If Bob controls Charlie and Alice controls Bob, Bob still uses Dom Client for Charlie.
- A Puppeteer may block a Puppet's Dom Client only while that Puppet has no active Puppets of their own. The rule is enforced in the engine, including crafted packets and reconciliation. Inconsistent saved blocks are not honoured; the engine rejects new blocks with `TARGET_HAS_PUPPETS`, and reconciliation clears an invalid block while keeping the Puppet's own relationship.
- A valid block disables the Puppet's Dom Client actions: authorization for their Puppets is withdrawn, outgoing Request Tether, Swap Control and Release are rejected with `DOM_BLOCKED`, and the Control tab shows no selected Puppet. The Puppet-side interface, saved settings and Safeword stay available.
- Unblock restores Dom Client access. It is accepted from the blocking Puppeteer or from the Puppet. Release and Safeword also clear the block.
- Block state is persisted in the account record (`domBlocked: { by, at }`).

## Persistence and recovery

- Canonical store: `Player.ExtensionSettings.PuppetClient`, written through `ServerPlayerExtensionSettingsSync`.
- Storage schema version 2. Schema 1 data migrates additively: relationship records, peers, feature settings, control settings, block lists and panel positions are kept; `domBlocked` defaults to `null`; the journal starts empty. Migration is repeat-safe. Legacy Text Overlay and panel position import still runs.
- Persisted relationship data includes stable member IDs, cached names in peer snapshots, parent and children with bond IDs, revisions, pending transactions, Allow Tether Requests, Block Puppeteer compatibility flag, `domBlocked`, blocked request list, cooldowns and an idempotent durable journal of pending relationship events.
- Relationship record schema stays version 1; new fields hydrate with safe defaults. Unknown or invalid versions are rejected without overwriting the saved data.
- Every write clones the state, checks the size limit, assigns it, calls `ServerPlayerExtensionSettingsSync`, and reads the value back to confirm it. Transient failures retry up to three times; a persistent failure rolls back the saved value and throws, so the GUI reports failure instead of success. Concurrent writes are serialised through one store mutator.
- Durable journal entries (`id`, `kind`, `peer`, `createdAt`, `payload`) record Release, Safeword and Dom Client block/unblock events. Events are resent on maintenance/startup until the peer acknowledges them with `event-ack`; duplicate IDs are stored once.
- On reload or re-enable the store is read first. All saved relationships are shown immediately with connection status. The client then sends authenticated `record-request` messages for known peers. When both clients are present, records are exchanged and compared, transitions are reconciled, and a relationship is marked Connected only after both records match. In-room reconciliation uses the existing `PUPPET/1` room channel; account beeps cover other rooms when available.
- Absence of a remote record is never treated as Release. One-sided stale entries are handled by explicit engine reconciliation and the pair cannot silently overwrite a newer revision. If snapshots conflict, the relationship is cancelled or fails closed rather than guessing.
- A disabled userscript cannot process messages while it is off. Changes made by the other running client are recovered at the next meeting through saved records and reconciliation. This is not real-time while a client is disabled.

## Protocol and security

- Existing `PUPPET/1` transport is reused: hidden room messages and account beeps. Sender identity comes only from the game envelope (`ChatRoomMessage.Sender`, `ServerAccountBeep.MemberNumber`); packet-body identity claims are deleted and the envelope sender is injected.
- Relationship transaction IDs, revisions, expiry, phases and sender checks are validated by the engine. Forged, duplicate, replayed, stale, expired and unauthorised packets are rejected.
- New relationship packets: `dom-block` and `dom-unblock` (target Puppet), acknowledged with `event-ack`. Existing packets: request, swap, accept, decline, confirm, prepare, finalize, cancel, release, safeword, seal, record-request/response, bond-active/sync, request-denied/pending.
- The GUI does not authorise anything; the engine rejects invalid operations even if a modified client sends a packet or calls the session directly.

## Safeword

Safeword is in the Tethering tab wherever the Puppet-side interface is shown, including while Dom Client blocked. It clears the local parent tether and Dom block immediately even when the peer is offline, then writes a durable journal event and sends best-effort authenticated reconciliation. It never removes unrelated relationships.

## Verification boundary

Automated tests cover the engine and protocol, storage migration/journal/write failures, offline reconciliation and the in-panel Tethering UI in a VM DOM harness. Real Bondage Club login, live room delivery, ExtensionSettings server sync, real multi-account flows and browser visual review are NOT TESTED until observed in the live game.
