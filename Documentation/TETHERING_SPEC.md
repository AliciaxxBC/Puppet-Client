# Puppet Client — Tethering specification

This is the stable feature specification for the universal Puppeteer/Puppet tethering experience. It describes intended behaviour, not development history.

## Terminology

- **Puppeteer**: the player who controls another connected player.
- **Puppet**: the player controlled by their Puppeteer.
- **Tether**: the active, mutually verified relationship.
- **Request Tether**: ask another player to become your Puppet.
- **Release**: the Puppeteer removes one Puppet from the tether.
- **Swap Control**: consensual reversal of who controls whom.
- **Safeword**: emergency release, always available to the Puppet.
- **Block Puppeteer**: local hide/disable option for an unconnected account.

## Profile entry and placement

- One universal profile entry appears for every player profile (own and peers).
- The entry prefers the free slot immediately to the left of the live profile button row.
- If that left slot would be outside the visible canvas, the entry falls back to the start (top/first position) of the profile menu so it stays visible and clickable.
- Positions and click hitboxes come from the same live `DialogMenuButton` array index (`x = 1885 - index * 110`, `y = 15`, 90x90).
- The entry never adds duplicates. It is removed while Block Puppeteer is active. Hooks and dialogs clean up when the client stops or reloads.
- Existing vanilla, BCX and Divine icons are not overwritten. Live BCX/Divine coexistence still requires in-game confirmation.

## Own profile — Puppeteer Control Centre

Opening your own profile shows a compact status and settings interface:

- **Identity**: player name, member ID, current role(s).
- **Tether status**: Not tethered; Tethered as a Puppet; Acting as a Puppeteer; Both a Puppet and a Puppeteer; relationship request pending; Block Puppeteer enabled.
- **TETHERED BY**: Puppeteer name and member ID when tethered as a Puppet.
- **YOUR PUPPETS**: one card per verified Puppet with name, member ID, verification status and actions: View, Swap Control, Release.
- **Pending transaction**: review/continue and cancel when a transaction is open.
- **Allow Tether Requests**: persistent Enabled/Disabled toggle (default Enabled). Disabling blocks new incoming requests and cancels pending incoming bond requests. Outgoing requests still work. It does not hide the client.
- **Block Puppeteer**: available only with no active parent, no active children and no pending transaction. Hides the entry, panel and requests; persists across reloads. Separate from Allow Tether Requests.
- **Room request list**: quick request/block controls for players in the current room.
- **Safety**: Safeword stays available in a persistent dock.

## Peer profile — Request Tether

Opening another player's profile shows the target name and member ID and explains: "You are requesting to become this player's Puppeteer."

- **Request Tether** sends a request through the existing `PUPPET/1` relationship transport.
- Sending is refused with a clear reason if the sender is blocked, already busy, or any eligibility rule fails.
- A request is never a tether by itself.

## Incoming tether request — two consent gates

1. **PUPPETEER REQUEST popup**: shows `Username (Member ID) wants to become your sole Puppeteer.`
   - **No** is available immediately and declines the request.
   - **Yes** is greyed out and disabled for five seconds with a visible countdown.
   - The engine rejects early Accept with `ACCEPT_NOT_READY` even if the UI is bypassed.
   - Yes becomes enabled after the full five seconds; the user must still click Yes.
2. **Separate Confirm screen**: shown after Yes. It identifies the requester and consequences again.
   - **Confirm** is disabled with its own five-second countdown.
   - The engine rejects early Confirm with `CONFIRM_NOT_READY`.
   - The user must explicitly click Confirm.
3. Only after Confirm does the existing two-account prepare/finalize commit create the tether.
4. If nobody answers, the request expires (60 seconds) and is treated as a decline. Locks clear on both accounts. Late Yes/Confirm is rejected.

## Relationship rules

- One verified Puppeteer per Puppet; multiple Puppets per Puppeteer.
- Direct and indirect cycles are rejected. Non-circular Puppet/Puppeteer chains remain allowed with ancestry verification.
- Only the verified Puppeteer can Release a Puppet. A Puppet has no ordinary leave action; Safeword remains the emergency escape.
- Release clears both sides, revokes control authorization, preserves unrelated relationships and settings, and reconciles on reconnect when the peer is offline.
- Swap Control requires both participants to Accept, then both to Confirm after the five-second gate. The original tether stays active until the atomic commit; cancellation, decline, offline or stale state rolls back to the original tether. A swap never creates two reciprocal tethers.
- Safeword clears the local parent relationship first even when sealed, stale, offline, hidden or blocked by UI state, then sends best-effort authenticated reconciliation.

## Persistence and protocol

- Canonical store: `Player.ExtensionSettings.PuppetClient` via `ServerPlayerExtensionSettingsSync`.
- Stored relationship fields include `allowRequests` and `blocked`; old records missing them load as `true` and `false` respectively. Existing relationship data and all feature settings are preserved.
- Transport remains `PUPPET/1` room hidden messages and account beeps. Sender identity comes only from the game envelope; packet-body identity/role claims are ignored.
- Transactions carry IDs, revisions, expiry and phase. Duplicate, stale, forged and replayed packets are rejected.
- Control feature commands (Sedate, Luck, Blindness, Type, Words, Text Overlay) keep using the existing authorization path and work only for an active verified tether.

## Acceptance evidence

Automated acceptance is in `Tests/Bond-Engine.test.js`, `Tests/UI.test.js` and `Tests/Loader.test.js`. Live Bondage Club verification (profile placement with BCX/Divine, real multi-account delivery, ExtensionSettings sync, reload persisting) is NOT TESTED until observed in the game.
