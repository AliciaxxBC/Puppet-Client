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
- **Block Requests**: stop new tether requests from one selected player.
- **Block Dom Client / Block Puppeteer**: Puppeteer restriction that removes a Puppet's Dom-side controls.
- **Block Puppeteer (legacy local flag)**: saved self-block that prevents new bonds when untethered.

## GUI entry point

There is no Bondage Club profile integration. Puppet Client does not inject buttons, hooks or listeners into player profiles.

All tethering is in the **Tethering** tab inside the existing Puppet Client panel, next to **Dashboard** and **Control**. It reuses the existing panel dimensions, colours, typography and `.pc-*` components.

The Tethering tab has clear sections:

- **Your Relationship Status**: name, member ID, role (Puppet, Puppeteer, both or neither), request availability, Dom Client block notice, connection summary.
- **Your Puppeteer**: the current Puppeteer's display name, stable ID, actual status badge and tether explanation.
- **Your Puppets**: one row per saved Puppet with display name, stable ID, status badge and separate management actions: View Controls, Swap Control, Release, Block/Unblock Dom Client. Saved relationships appear immediately after reload or re-enable.
- **Manage Tethers**: room-player selector built from live `ChatRoomCharacter` with stable member numbers as values, Request Tether, and a separate **Selected Player Management** area for Block Requests/Unblock Requests. Block Requests only stops new tether requests from that player; it does not release a tether, block a Dom Client or change current control.
- **Preferences**: Allow/Disable Tether Requests. This section is hidden while the player has an active Puppeteer. The saved preference is preserved and restored when untethered.
- **Safety**: Safeword, always separate from preferences and always available while the Puppet-side interface is shown, including while Dom Client blocked.
- **Synchronisation**: status text only. There is no Reconcile Now button or manual reconciliation control. Pending journal events and connecting peers are reported without exposing a manual button.

Timers and subscriptions are cleaned up when the tab unmounts. The tab refreshes room players on a timer and when the session changes.

## Incoming request popup

Incoming tether and swap requests appear in a small, centered, square-style popup attached to the page body, above the Puppet Client panel (`z-index` above the panel). It does not depend on the Tethering tab being open and stays visible while another Puppet Client section is open.

The popup shows:

- Requester display name and stable member/account ID.
- **No / Decline** enabled immediately.
- **Yes / Accept** disabled for five seconds with a visible countdown.
- A separate confirmation view with its own five-second disabled **Confirm** countdown and a deliberate click.
- A Cancel action on the confirmation view.

Both five-second gates are also enforced by the relationship engine (`ACCEPT_NOT_READY`, `CONFIRM_NOT_READY`). The popup hides when no valid pending request remains, is restored from saved pending state after reload, and removes its timers and listeners on cleanup. Duplicate delivery of the same transaction does not create a second popup.

## Consent gates (engine-enforced)

1. Incoming bond request: **No** declines immediately. **Yes** is refused by the engine with `ACCEPT_NOT_READY` until `acceptReadyAt = createdAt + 5000`.
2. After Yes: a separate confirmation screen. **Confirm** is refused with `CONFIRM_NOT_READY` until `confirmReadyAt = acceptedAt + 5000`.
3. Only after explicit Confirm does the existing two-account prepare/finalize commit create the tether.
4. Requests expire after 60 seconds. Late Accept/Confirm is rejected and locks clear on both accounts.

## Relationship rules and release

- One verified Puppeteer per Puppet; multiple Puppets per Puppeteer.
- A player can be both a Puppet and a Puppeteer, including multi-level chains.
- Direct reverse relationships and indirect cycles are rejected against the whole active graph.
- Existing unrelated relationships and saved settings are never removed by Request, Release or Swap Control.
- Normal Release is a Puppeteer-only action. The Puppet does not accept or confirm relinquishment, and no pending release request waits for them. Only the authenticated current Puppeteer can release. Duplicate release events are harmless; a stale release cannot remove a newer relationship. If the Puppet is offline, the release is journaled and delivered/reconciled when they return.
- Safeword is separate from normal Release. It is the Puppet's emergency escape and is never disabled by ordinary control restrictions.
- Swap Control requires both participants to Accept and both to Confirm after the gate. The original tether stays active until the atomic two-account commit; cancellation, decline, offline or stale state rolls back. A swap never creates reciprocal tethers and keeps both players' other relationships.

## Dom Client access and blocking

- A Puppet keeps Dom Client functionality by default while tethered. If Bob controls Charlie and Alice controls Bob, Bob still uses Dom Client for Charlie.
- A Puppeteer may block a Puppet's Dom Client only while that Puppet has no active Puppets of their own. The rule is enforced in the engine and transport, including crafted packets and reconciliation. Invalid blocks are rejected with `TARGET_HAS_PUPPETS` and cleared during reconciliation while keeping the Puppet's own relationship.
- When a valid block is received by the target client, it applies immediately without reload, room change or reopening Puppet Client:
  - Dom-side navigation entries (Dashboard, Control and other Dom-only features) are removed.
  - The Dom dashboard and Control management views are hidden and cleared.
  - Stale navigation references cannot reopen Dom-only views.
  - Outgoing tether management, player selection/request controls, Puppet management controls and Dom commands are removed or rejected with `DOM_BLOCKED`.
  - The target is left with the Puppet-side Tethering interface: who their Puppeteer is, relationship status, tether information and Safeword.
- Unblocking restores the Dom navigation and views immediately and preserves settings and outgoing relationships. Unblock is accepted from the blocking Puppeteer or as Puppet self-recovery; Release and Safeword also clear the block.
- Block state is persisted in the account record (`domBlocked: { by, at }`). If the Sub is offline, the saved state applies on reconnection.

## Automatic reconciliation and recovery

- On reload or re-enable the store is read first. All saved relationships are shown immediately with accurate status labels. The client then sends authenticated `record-request` messages for known peers.
- Reconciliation runs automatically when a known player enters the current room, and on startup/maintenance. A room scan checks `ChatRoomCharacter` for known stable member IDs every two seconds and starts a handshake immediately. No user action is required.
- Pending handshakes and per-peer cooldowns prevent duplicate requests. Failed handshakes retry after their timeout. Known peers are processed in bounded batches to avoid message floods, but no saved peer is truncated or dropped.
- A relationship is labelled **Connected** only after both sides verify it in the current session. Saved records without current-session verification show **Saved relationship**, **Connecting**, **Awaiting verification** or **Offline**. They are never called verified merely because an ID exists in storage.
- The GUI also distinguishes **Synchronisation error** when storage reports an unhealthy pending-event queue.

## Persistence and journal safety

- Canonical store: `Player.ExtensionSettings.PuppetClient`, written through `ServerPlayerExtensionSettingsSync`.
- Storage schema version 2. Schema 1 data migrates additively and repeat-safely. Relationship records, peers, feature settings, control settings, block lists and panel positions are kept; `domBlocked` defaults to `null`; the journal starts empty.
- All valid peer records are persisted and restored. There is no silent 24-peer cap or truncation. `MAX_GRAPH_BUNDLE_RECORDS` only bounds one ancestry chain, and an over-limit request is explicitly rejected rather than truncated.
- Every write clones state, checks size, writes, syncs and verifies read-back. Transient failures retry up to three times; persistent failure rolls back and throws so the GUI reports failure.
- Durable journal entries record Release, Safeword and Dom Client block/unblock events. Entries are preserved across reload and are never silently dropped when the journal grows past its 80-event soft limit. The store reports health as unhealthy instead of deleting evidence.
- Acknowledged event IDs are remembered (bounded LRU) so replay cannot re-add them. Pending entries are deduplicated by ID. Events are resent automatically in bounded batches until the peer acknowledges with `event-ack`. Replay handling is idempotent.
- When both clients are present, records are exchanged and compared, transitions are reconciled, and only then is a relationship marked Connected. Absence of a remote record is never treated as Release.
- A disabled userscript cannot process messages while off. Changes are recovered at the next meeting through saved records and reconciliation. This is not real-time while disabled.

## Protocol and security

- Existing `PUPPET/1` transport is reused: hidden room messages and account beeps. Sender identity comes only from the game envelope (`ChatRoomMessage.Sender`, `ServerAccountBeep.MemberNumber`); packet-body identity claims are ignored.
- Relationship transaction IDs, revisions, expiry, phases and sender checks are validated by the engine. Forged, duplicate, replayed, stale, expired and unauthorised packets are rejected.
- Relationship packets: request, swap, accept, decline, confirm, prepare, finalize, cancel, release, safeword, seal, dom-block, dom-unblock, event-ack, record-request/response, bond-active/sync, request-denied/pending.
- The GUI does not authorise anything; the engine rejects invalid operations even if a modified client sends a packet or calls the session directly.

## Safeword

Safeword is in the Tethering tab wherever the Puppet-side interface is shown, including while Dom Client blocked. It clears the local parent tether and Dom block immediately even when the peer is offline, then writes a durable journal event and sends best-effort authenticated reconciliation. It never removes unrelated relationships.

## Verification boundary

Automated tests cover the engine and protocol, session automatic room reconciliation and Puppeteer-only release, storage journal/peer safety, Dom Client block GUI removal in the core and Tethering panel, central popup gates, and accurate status labels. Real Bondage Club login, live room/beep delivery, ExtensionSettings server sync, real multi-account flows and browser visual review are NOT TESTED until observed in the live game.
