# Puppet Client — Tethering specification

Stable feature specification for the in-GUI tethering system. It describes intended behaviour, not development history.

## Terminology

- **Puppeteer**: the player who controls another connected player.
- **Puppet**: the player controlled by their Puppeteer.
- **Tether**: the active, mutually verified relationship.
- **Request Tether**: ask another player to become your Puppet.
- **Transfer Control** (engine transaction kind `swap`): consensual reversal of who controls whom.
- **Release**: the Puppeteer removes one Puppet from the tether.
- **Safeword**: emergency release, always available to the Puppet, independent of Position Lock and Dom blocking.
- **Block Tether Requests / Disable Tether Requests**: independent request controls retained after Safemode removal; blocking/disable never accepts requests.
- **Safemode**: removed feature; legacy stored fields are stripped during hydration. No active state, control, badge, notice, permission or hook remains.
- **Block Requests**: stop new tether requests from one selected player.
- **Block Dom Client / Block Puppeteer**: Puppeteer restriction that removes a Puppet's Dom-side controls.
- **Block Puppeteer (legacy local flag)**: saved self-block that prevents new bonds when untethered.

## GUI entry point

There is no Bondage Club profile integration. All tethering is in the **Tethering** tab inside the existing Puppet Client panel, next to **Dashboard** and **Control**.

The Tethering tab has these sections:

- **Your Relationship Status**: name, member ID, role, request availability, Dom Client block notice, connection summary, and essential pending-event or synchronisation-error feedback.
- **Your Puppeteer**: the current Puppeteer's display name, stable ID, actual status badge and tether explanation.
- **Your Puppets**: one row per saved Puppet with display name, stable ID, status badge and management actions: Open Control, Transfer Control, Release, Block/Unblock Dom Client.

## Open Control

When a connected, verified Puppet row is shown, **Open Control** selects that exact Puppet (by stable member ID) and opens the Control tab in one synchronous operation (`selectParticipantAndOpen`). The active-player state updates immediately, the panel is restored if minimised, and the Control workspace shows the correct player without a manual Dashboard selection. The button is disabled until the Puppet is connected and verified, and the core re-checks stopped/sealed/Dom-blocked state, bond, authorisation and workspace availability before changing selection. Already-selected Puppets simply reopen Control. Ineligible, revoked or disconnected players are not selected and a clear message is shown. Selection alone never sends a control command.
- **Manage Tethers**: room-player selector built from live `ChatRoomCharacter` with stable member numbers, Request Tether, and a separate **Selected Player Management** area for Block Requests/Unblock Requests.
- **Preferences**: Allow/Disable Tether Requests. Hidden while the player has an active Puppeteer; the saved preference is preserved and restored when untethered.
- **Safety**: Safeword only, always separate and always available while the Puppet-side interface is shown, including while Dom Client blocked. Safemode controls and the Forced Speech permission checkbox are removed; no empty card or placeholder remains.

The old bottom **Synchronisation** section is removed. The automatic synchronisation engine, durable journal, peer verification, recovery and reconciliation remain. Pending or unhealthy event information appears in Your Relationship Status only.

## Incoming request popup

Incoming tether and transfer requests appear in a centered, square-style popup attached to the page body, above the Puppet Client panel and overlays. It works while the menu is closed or another section is open. It shows requester display name and stable member ID.

- **No / Decline** is available immediately.
- **Yes / Accept** is available immediately. There is no countdown on Yes for an incoming tether request.
- For a tether request, Yes opens a separate confirmation screen. **Confirm** is disabled for three seconds with a visible countdown, then requires a deliberate click. The request is never accepted automatically.
- For Transfer Control, the receiving Puppet sees immediate **Accept** and **Decline** with no countdown and no second confirmation. Accept is the receiver's only consent step; the atomic prepare/finalize commit still runs.

The engine enforces the three-second Confirm gate (`CONFIRM_NOT_READY`). Request expiry, duplicate delivery, stale revision, sender authentication and timer/listener cleanup are preserved.

## Consent gates (engine-enforced)

1. Incoming bond request: **No** declines immediately. **Yes** is accepted immediately (`ACCEPT_DELAY_MS = 0`).
2. After Yes: separate confirmation screen. **Confirm** is refused with `CONFIRM_NOT_READY` until `confirmReadyAt = acceptedAt + 3000`.
3. Only after explicit Confirm does the existing two-account prepare/finalize commit create the tether.
4. Requests expire after 60 seconds. Late Accept/Confirm is rejected and locks clear on both accounts.

## Transfer Control

1. The current controller opens management for that Puppet and clicks **Transfer Control**.
2. The same button shows a three-second countdown with remaining time, then changes to **Confirm Transfer**.
3. The user must click that same button again. The engine validates `initiatedAt` and rejects early or stale initiation with `TRANSFER_NOT_READY` / `TRANSFER_CONFIRM_EXPIRED`.
4. Only after the second click is the authenticated request sent. The current tether remains active until the two-account commit completes.
5. The receiving Puppet clicks **Accept** or **Decline** immediately. Accept advances both confirmations and the atomic prepare/finalize handshake. Decline or expiry leaves the original relationship intact.
6. Duplicate/stale/unauthorised messages are rejected; no temporary dual-control state exists; unrelated and nested relationships are kept; cycles are still rejected. The engine transaction kind remains `swap` for packet compatibility.

## Release and Safeword

- Normal **Release** is Puppeteer-only. The Puppet does not accept or confirm.
- Clicking Release starts a same-button three-second countdown and changes the button to **Confirm Release**. A second click is required. No automatic release occurs. The engine enforces the same three-second gate (`RELEASE_NOT_READY`) and expiry.
- The authenticated current Puppeteer only may release. A stale or duplicate release cannot remove a newer relationship. If the Puppet is offline, the release is journaled and reconciled on return, and invalidates automatic reconnect for that relationship.
- **Safeword** is separate from normal Release. It is the Puppet's emergency escape and is never disabled by ordinary control restrictions or an active Position Lock. It clears the local parent tether and Dom block immediately, journals the event and reconciles when possible. It never removes unrelated relationships. There is no timed Safeword-disable feature in this repository.

## Safemode removal, Block Tether Requests and Forced Speech

Safemode is **removed** from Puppet Client: no GUI control, blue status chip, badge, notice, notification, setting, engine state, pending action, packet handler, timer, background hook or feature registration remains. Legacy `safemode` / `allowPuppeteerSafemode` / `allowForcedSpeech` fields in saved records are stripped safely during hydration and repeated saves; unrelated relationships, peers, control records, block lists and settings are preserved. Old Safemode and permission activity types are rejected from new logs and pruned from stored logs.

- **Block Tether Requests remains** in its intended places: **Selected Player Management** has **Block Requests/Unblock Requests** (`blockedMembers`) and **Preferences** has **Disable Tether Requests/Enable Tether Requests** (`allowRequests`). Disabling requests cancels pending incoming requests and rejects new ones. Incoming requests are never automatically accepted; Yes/Accept and the separate bond Confirm gate are unchanged.
- **Tethering Safety** contains only Safeword. Redundant Safemode and Block Tether Requests controls are removed from the Safety box; no empty cards, dead controls or status placeholders remain.
- **Forced Speech** is authorised by a valid active tether: the Puppet executor verifies the current verified Puppeteer, correct Puppet, active non-sealed relationship and no Dom block through `imposedRelationshipFor`. Non-tethered players, previous or transferred Puppeteers and commands targeting the wrong Puppet are rejected. All existing plain-chat syntax, message limit, blocked-word, replacement, shouting, Sedate block, room presence, operation ID, deduplication and acknowledgement checks remain. There is no separate permission checkbox or stored permission field.
- Independent security protections remain in the engine and session: sender identity from the server envelope, tether authentication, relationship and permission checks, request acceptance rules, transfer protections and gates, Dom Client blocking, untethering cleanup and Safeword.

## Dom Client access and blocking

- A Puppet keeps Dom Client functionality by default while tethered.
- A Puppeteer may block a Puppet's Dom Client only while that Puppet has no active Puppets of their own. Engine and transport enforce this, including crafted packets and reconciliation.
- A valid block applies immediately without reload: Dom navigation/views are removed, dashboard rows clear, stale navigation cannot reopen Dom views, outgoing requests/controls are removed or rejected with `DOM_BLOCKED`, and the Puppet keeps Puppet-side Tethering status and Safeword.
- Unblock restores the Dom GUI immediately and keeps settings and relationships. Release and Safeword also clear the block. State persists in `domBlocked`.
- Safeword remains fully functional while Dom-blocked and clears the block immediately; it never depends on any permission or removed Safemode state.

## Automatic reconciliation and reconnection

- On reload or re-enable the store is read first. Saved relationships appear immediately with accurate labels, then authenticated `record-request` messages reconcile known peers.
- A room scan checks `ChatRoomCharacter` for known stable member IDs every two seconds and starts handshakes automatically when a known player enters the room. No dashboard reselection is required.
- The most recently selected/controlled verified Puppet ID is persisted per account (`lastControlledPeer`). It is revalidated against the current verified bonded participants before restoring selection. Released, blocked, unauthorised or Dom-blocked peers are never restored, and the client never silently switches to a different player. A saved target restores across ordinary reloads without opening the dashboard.
- Pending handshakes and per-peer cooldowns prevent duplicate requests/sessions; bounded batches avoid floods without truncating saved peers. The most recently controlled peer is prioritised during reconciliation.
- Labels distinguish **Connected**, **Connecting**, **Awaiting verification**, **Offline**, **Saved relationship**, **Synchronisation error**. A saved record is never called verified until both sides reconcile in the current session.

## Persistence and journal safety

- Canonical store: `Player.ExtensionSettings.PuppetClient` through `ServerPlayerExtensionSettingsSync`.
- Storage schema version 3; additive migration from schema 1 and 2. Relationships, peers, feature/control settings, control records/history, libraries, block lists, panel positions, activity log, journal and `lastControlledPeer` are kept. Legacy Safemode and Forced Speech permission fields are stripped during schema-safe hydration/save; unrelated data is preserved. Missing optional fields default safely for older data; unknown fields are preserved for supported schemas. See `Documentation/COMPATIBILITY.md` and `Documentation/MIGRATION` notes in `PROGRESS.md`.
- All valid peer records persist; there is no silent peer cap or truncation.
- Writes clone, check size, sync and verify read-back; transient failures retry and roll back on failure. Journal entries are preserved, never silently truncated past the 80-event soft limit; health is reported instead. Acknowledged IDs are remembered; replay is idempotent.
- Absence of a remote record is never treated as Release. A disabled userscript cannot process messages while off; changes reconcile at the next meeting.

## Layering policy

`Core/Layers.js` is the single source of stacking priorities:

- Blindness effects and Words presentation stay below the Puppet Client menu.
- The menu stays usable with both Blindness settings and a Words task active.
- Active Text Overlay sits above the Puppet Client menu, so the menu never covers displayed Text Overlay text. Turning Text Overlay off removes its layer and normal menu visibility returns immediately.
- The repeating full-screen watermark sits above Blindness/Words and the game, but below the Puppet Client menu, so it never hides application controls. It is click-through (`pointer-events: none`) and does not create scrollbars.
- Request popups sit above Text Overlay; full-screen Type task and startup error badge stay highest.

## Protocol and security

- Existing `PUPPET/1` transport: hidden room messages and account beeps. Sender identity comes only from the game envelope; packet-body claims are ignored.
- Engine validates transaction IDs, revisions, expiry, phases and sender. Forged, duplicate, replayed, stale, expired and unauthorised packets are rejected.
- Relationship packets: request, swap, accept, decline, confirm, prepare, finalize, cancel, release, safeword, seal, dom-block, dom-unblock, event-ack, record-request/response, bond-active/sync, request-denied/pending. Removed `safemode-set` / `safemode-result` packets are rejected as unsupported.
- GUI never authorises anything; the engine rejects invalid operations even if a modified client sends packets or calls the session directly.

## Verification boundary

Automated tests (350 across 34 files) cover engine/protocol, Safemode removal and legacy-field migration, Block Tether Requests and request acceptance rules, active-tether Forced Speech authorization, Safeword, transfer/release gates, loader manifest and bundle integrity, layer ordering, session room reconciliation and release, storage journal/peers/control libraries, Dom-block core UI and remembered selection, Open Control workflow, saved Text Overlays, overlay customisation and watermark control/executor behaviour, VM DOM Tethering UI, shared activity log schema/storage/sync/observability, Logs sidebar UI with participant switching and SUB isolation, immediate logo startup/build and compact Control header DOM/build assertions, and category-accurate Position Controller BodyUpper/BodyLower/BodyFull catalogue, per-option application/independence, Full Pose override, corrected icons and Position Lock tests. A local headless-Chrome harness earlier checked the compact Control header and earlier Position workspace layouts (desktop, 504 px and 360 px widths); the corrected Position workspace/icons are verified by DOM/SVG tests and official silhouette comparison, not yet re-rendered in a browser harness; this is not live-game testing. Real Bondage Club login, live room/beep delivery, ExtensionSettings server sync, real multi-account flows, live pose/lock hooks, browser visual review inside the game and BCX/LSCG coexistence are **NOT TESTED** until observed in the live game.
