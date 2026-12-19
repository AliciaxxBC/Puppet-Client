# Puppet Client — Tethering specification

Stable feature specification for the in-GUI tethering system. It describes intended behaviour, not development history.

## Terminology

- **Puppeteer**: the player who controls another connected player.
- **Puppet**: the player controlled by their Puppeteer.
- **Tether**: the active, mutually verified relationship.
- **Request Tether**: ask another player to become your Puppet.
- **Transfer Control** (engine transaction kind `swap`): consensual reversal of who controls whom.
- **Release**: the Puppeteer removes one Puppet from the tether.
- **Safeword**: emergency release, always available to the Puppet, independent of Safemode.
- **Safemode**: local self-protection that blocks new tether requests and accepts until overridden.
- **Allow Puppeteer to turn off Safemode**: Puppet-owned permission (default off) that lets the current Puppeteer turn the Puppet's Safemode ON and OFF. It locks ON while the Puppet's Dom Client is blocked by the Dom.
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
- **Safety**: Safeword, always separate and always available while the Puppet-side interface is shown, including while Dom Client blocked, and beside it the checkbox **Allow Puppeteer to turn off Safemode**. There is no direct Safemode section in Tethering anymore. When locked, the checkbox stays checked and disabled with a compact **Locked** pill and the explanation `Locked while your Safeword is blocked by your DOM.`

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
- **Safeword** is separate from normal Release and from Safemode. It is the Puppet's emergency escape and is never disabled by ordinary control restrictions or an active Safemode timer. It clears the local parent tether and Dom block immediately, journals the event and reconciles when possible. It never removes unrelated relationships. There is no timed Safeword-disable feature in this repository; the only timed safety override is the separate Safemode temporary override.

## Safemode and the Puppeteer permission

Safemode is a local self-protection state stored in the account relationship record. When active it blocks new tether requests to or from that account and blocks accepting incoming tether requests or transfers. It does not block Release or Safeword.

- The direct Tethering Safemode controls were removed. The engine still supports local `setSafemode` / `setSafemodeOverride`, temporary/permanent overrides, expiry and automatic restore for preserved functionality.
- **Allow Puppeteer to turn off Safemode** is stored in the Puppet's own account record as `allowPuppeteerSafemode` (boolean, default `false`; older/missing data is `false`; reset to `false` on release, new bond, swap and one-sided reconcile). The Puppet owns it; no remote packet or Puppeteer action can grant it, and enabling requires an active Puppeteer bond.
- When enabled, the current Puppeteer's Tethering **Your Puppets** row offers **Safemode On** and **Safemode Off** and shows `Safemode: On/Off`. The Puppeteer sends `safemode-set { puppet, requestId, enabled }`; the Puppet's Session validates the authenticated sender, active bond, ancestry, transaction locks and current permission in the engine (`setPuppetSafemode`), applies `setSafemode` on the Puppet for both ON and OFF, replies `safemode-result` and syncs the updated record. The controller shows a pending notice and only reports success after the receiver confirms; unknown/stale request ids and wrong senders are ignored. Without permission both ON and OFF are rejected (`PERMISSION_DENIED`).
- **Safeword-dependent lock**: the existing authoritative DOM block `relationship.domBlocked` (Block Dom Client) is the block condition. If `allowPuppeteerSafemode` is ON while `domBlocked` is set, the permission is locked ON: the engine rejects disabling with `PERMISSION_LOCKED`, Storage refuses to persist a locked-off own record, and the checkbox is checked + disabled with a visible Locked indicator and tooltip. Reload/reconnection reconstructs the lock from saved state. When the Dom unblocks (`dom-unblock`) the checkbox unlocks while staying ON; the Puppet can then uncheck it. OFF + blocked remains OFF and editable. The lock never changes actual Safemode state. Release/Safeword clear `domBlocked` and the bond (and its permission) without touching unrelated relationships.
- While Safemode is active the engine still supports **Temporary Override** with a fixed duration from one minute to thirty days or **Permanent Override**.
- Temporary Override stores an absolute `expiresAt` timestamp and a persisted rollback high-water mark. It survives reload, logout/login and userscript re-enable. It expires automatically and restores Safemode even when the peer is offline.
- Reopening the interface or reconnecting never resets or extends the expiry.
- The UI shows active/overridden state, remaining time and expiry time, and a **Restore Safemode** action before expiry.
- Permanent Override is a distinct persisted mode (`{ mode: "permanent" }`), not an extremely large timer, and lasts until Restore Safemode.
- Clock handling: the engine uses `max(current time, persisted high-water mark)` for expiry, so moving the wall clock backwards cannot extend an override. During a live page session the session uses a monotonic `performance.now()` anchor and never lets its clock move backwards. Advancing the clock can only restore Safemode earlier.
- Security limitation: Puppet Client has no trusted backend. A player who controls their browser, edits their userscript or modifies ExtensionSettings can bypass any local timer. No cryptographic anti-tamper guarantee is claimed. Safeword is never blocked.

## Dom Client access and blocking

- A Puppet keeps Dom Client functionality by default while tethered.
- A Puppeteer may block a Puppet's Dom Client only while that Puppet has no active Puppets of their own. Engine and transport enforce this, including crafted packets and reconciliation.
- A valid block applies immediately without reload: Dom navigation/views are removed, dashboard rows clear, stale navigation cannot reopen Dom views, outgoing requests/controls are removed or rejected with `DOM_BLOCKED`, and the Puppet keeps Puppet-side Tethering status and Safeword.
- Unblock restores the Dom GUI immediately and keeps settings and relationships. Release and Safeword also clear the block. State persists in `domBlocked`.
- While a valid Dom block is present and the Puppet has enabled **Allow Puppeteer to turn off Safemode**, that permission is locked ON and cannot be unchecked until the block is cleared. Safeword remains fully functional and clears the block; it never depends on the permission.

## Automatic reconciliation and reconnection

- On reload or re-enable the store is read first. Saved relationships appear immediately with accurate labels, then authenticated `record-request` messages reconcile known peers.
- A room scan checks `ChatRoomCharacter` for known stable member IDs every two seconds and starts handshakes automatically when a known player enters the room. No dashboard reselection is required.
- The most recently selected/controlled verified Puppet ID is persisted per account (`lastControlledPeer`). It is revalidated against the current verified bonded participants before restoring selection. Released, blocked, unauthorised or Dom-blocked peers are never restored, and the client never silently switches to a different player. A saved target restores across ordinary reloads without opening the dashboard.
- Pending handshakes and per-peer cooldowns prevent duplicate requests/sessions; bounded batches avoid floods without truncating saved peers. The most recently controlled peer is prioritised during reconciliation.
- Labels distinguish **Connected**, **Connecting**, **Awaiting verification**, **Offline**, **Saved relationship**, **Synchronisation error**. A saved record is never called verified until both sides reconcile in the current session.

## Persistence and journal safety

- Canonical store: `Player.ExtensionSettings.PuppetClient` through `ServerPlayerExtensionSettingsSync`.
- Storage schema version 3; additive migration from schema 1 and 2. Relationships, peers, feature/control settings, control records/history, libraries, block lists, panel positions, Safemode state, activity log, journal and `lastControlledPeer` are kept. Missing optional fields default safely for older data; unknown fields are preserved for supported schemas. See `Documentation/COMPATIBILITY.md` and `Documentation/MIGRATION` notes in `PROGRESS.md`.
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
- Relationship packets: request, swap, accept, decline, confirm, prepare, finalize, cancel, release, safeword, seal, dom-block, dom-unblock, safemode-set, safemode-result, event-ack, record-request/response, bond-active/sync, request-denied/pending.
- GUI never authorises anything; the engine rejects invalid operations even if a modified client sends packets or calls the session directly.

## Verification boundary

Automated tests cover engine/protocol, loader manifest and bundle integrity, layer ordering, Safemode persistence/rollback/expiry, the Puppeteer Safemode permission and Safeword-dependent lock (including reload, reconnection, revocation, delayed/forged packets), secure remote Safemode ON/OFF confirmation, transfer/release gates, session room reconciliation and release, storage journal/peers/control libraries, Dom-block core UI and remembered selection, Open Control workflow, saved Text Overlays, overlay customisation and watermark control/executor behaviour, VM DOM Tethering UI, shared activity log schema/storage/sync/observability, the Logs sidebar UI with DOM participant switching and SUB isolation, and exact-logo branding. A local headless Chrome harness visually checked the logo header/bubble and Logs layout; that is not live-game testing. Real Bondage Club login, live room/beep delivery, ExtensionSettings server sync, real multi-account flows and browser visual review in the live game are NOT TESTED until observed in the live game.
