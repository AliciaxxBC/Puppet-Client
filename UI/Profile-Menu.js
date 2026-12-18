/* Adds the universal Puppet Client profile entry for every player profile.
 * Own profiles open the dashboard menu; other profiles open the request menu.
 * Hooks follow BCX: build after the game's and BCX's hooks, then resolve click
 * positions against the actual live button array. No game function is overwritten.
 */
(() => {
  "use strict";

  const ROOT = window;
  const KEY = "__PUPPET_PROFILE_MENU__";
  const BUTTON = "PuppetClient";
  const TITLE = "Puppet Client";
  const ICON_SOURCE = "Icons/Heart.png";
  const ALLOWED_MODES = new Set(["items", "permissions"]);
  const BUILD_HOOK_PRIORITY = 2;  // After Divine (1), BCX (0) and the vanilla build.
  const CLICK_HOOK_PRIORITY = 4;  // After BCX's click dispatcher (5), before vanilla.
  let noFreeSlotReported = false;
  let badButtonArrayReported = false;
  const previous = ROOT[KEY];
  if (previous && typeof previous.stop === "function") {
    try { previous.stop(); } catch {}
  }

  const sdk = ROOT.PuppetClientModSDK?.api;
  if (!sdk || typeof sdk.hookFunction !== "function") {
    console.error("[Puppet Client] Mod SDK is unavailable; profile menu was not installed.");
    return;
  }

  const removers = [];
  let stopped = false;

  function profileTarget(character) {
    const player = ROOT.Player;
    const ownMember = Number(player?.MemberNumber);
    const targetMember = Number(character?.MemberNumber);
    if (!character || !Number.isSafeInteger(ownMember) || ownMember <= 0 ||
        !Number.isSafeInteger(targetMember) || targetMember <= 0 ||
        !character.FocusGroup ||
        !ALLOWED_MODES.has(String(ROOT.DialogMenuMode || ""))) return null;
    const own = targetMember === ownMember;
    return {
      own,
      memberNumber: targetMember,
      name: String(character.Nickname || character.Name || (own ? player.Name : "Unknown player")).trim() || "Unknown player"
    };
  }

  function isOwnProfile(character) {
    const target = profileTarget(character);
    return !!(target && target.own);
  }

  function isLocallyBlocked() {
    return ROOT.PuppetBondSession?.isLocallyBlocked?.() === true;
  }

  function addButtonAfterExistingMods(character) {
    const target = profileTarget(character);
    const buttons = ROOT.DialogMenuButton;
    if (!target) return;
    if (isLocallyBlocked()) {
      if (Array.isArray(buttons)) {
        const staleIndex = buttons.indexOf(BUTTON);
        if (staleIndex >= 0) buttons.splice(staleIndex, 1);
      }
      return;
    }
    if (!Array.isArray(buttons)) {
      if (!badButtonArrayReported) {
        badButtonArrayReported = true;
        console.warn("[Puppet Client] DialogMenuButtonBuild ran for the self profile, but DialogMenuButton was not an array.");
        ROOT.PuppetClientShowError?.("The game did not expose its DialogMenuButton array while building your profile menu.");
      }
      return;
    }
    if (buttons.includes(BUTTON)) return;

    // The game/BCX click grid is x = 1885 - index*110, y = 15, 90x90.
    // We append after all post-next hooks, so vanilla, BCX and Divine buttons
    // already occupy their live indices. Refuse rather than overlap or clip.
    const index = buttons.length;
    const left = 1885 - index * 110;
    if (left < 15 || left + 90 > 1990) {
      if (!noFreeSlotReported) {
        noFreeSlotReported = true;
        console.warn("[Puppet Client] No free profile icon slot for PuppetClient; existing vanilla/BCX buttons were left untouched.", {index,left});
        ROOT.PuppetClientShowError?.("No free profile icon slot is available. Existing vanilla and BCX icons were left untouched.");
      }
      return;
    }
    buttons.push(BUTTON);
    console.info("[Puppet Client] Added Puppeteer profile button at live slot",index,"mode",String(ROOT.DialogMenuMode||"unknown"),"x",left+".");
  }

  function openMenu(character) {
    const dialogs = ROOT.PuppetBondDialogs;
    const target = profileTarget(character);
    if (!target) return;
    if (!dialogs || typeof dialogs.showMenu !== "function") {
      console.error("[Puppet Client] Relationship dialogs are not ready.");
      return;
    }
    if (isLocallyBlocked()) {
      dialogs.showMessage?.("Block Puppeteer", "Block Puppeteer is enabled. Use the local Unblock control to disable it.", true);
      return;
    }

    const memberNumber = Number(ROOT.Player?.MemberNumber);
    const roomPlayers = Array.isArray(ROOT.ChatRoomCharacter)
      ? ROOT.ChatRoomCharacter.map(character => ({
          memberNumber: Number(character?.MemberNumber),
          name: String(character?.Nickname || character?.Name || "Unknown player")
        }))
      : [];

    let record = null;
    try {
      // Never display persisted-but-unverified parent/child edges in the menu.
      record = ROOT.PuppetBondSession?.getVerifiedRecord?.() || null;
    } catch (error) {
      console.warn("[Puppet Client] Could not read the relationship snapshot:", error);
    }

    try {
      if (target.own) {
        dialogs.showMenu({
          memberNumber,
          playerName: String(ROOT.Player?.Nickname || ROOT.Player?.Name || "Player"),
          roomPlayers,
          record
        });
        console.info("[Puppet Client] Opened Puppet Client menu for own profile", memberNumber + ".");
      } else if (typeof dialogs.showPeerMenu === "function") {
        dialogs.showPeerMenu({
          memberNumber,
          playerName: String(ROOT.Player?.Nickname || ROOT.Player?.Name || "Player"),
          targetMemberNumber: target.memberNumber,
          targetName: target.name,
          record
        });
        console.info("[Puppet Client] Opened Puppet Client request menu for profile", target.memberNumber + ".");
      }
    } catch (error) {
      console.error("[Puppet Client] Could not open Puppet Client profile menu:",error);
      ROOT.PuppetClientShowError?.("Profile menu failed: "+String(error&&error.message||error));
    }
  }

  // Mod SDK calls higher priorities first. We call next() before appending, and
  // use priority 2 so vanilla, Divine (1) and BCX (0) have all built their icons.
  removers.push(sdk.hookFunction("DialogMenuButtonBuild", BUILD_HOOK_PRIORITY, (args, next) => {
    const result = next(args);
    addButtonAfterExistingMods(args && args[0]);
    return result;
  }));

  // BCX's real dispatcher uses priority 5 and the current array index. Run at 4:
  // let BCX handle its own entries first, then consume only PuppetClient.
  removers.push(sdk.hookFunction("DialogMenuButtonClick", CLICK_HOOK_PRIORITY, (args, next) => {
    const character = typeof ROOT.CharacterGetCurrent === "function"
      ? ROOT.CharacterGetCurrent()
      : null;
    if (profileTarget(character) && Array.isArray(ROOT.DialogMenuButton)) {
      const index = ROOT.DialogMenuButton.indexOf(BUTTON);
      if (index >= 0 && typeof ROOT.MouseIn === "function" &&
          ROOT.MouseIn(1885 - index * 110, 15, 90, 90)) {
        openMenu(character);
        return true;
      }
    }
    return next(args);
  }));

  removers.push(sdk.hookFunction("InterfaceTextGet", 11, (args, next) => {
    if (args && args[0] === "DialogMenu" + BUTTON) return TITLE;
    return next(args);
  }));

  removers.push(sdk.hookFunction("DrawGetImage", 11, (args, next) => {
    if (args && args[0] === "Icons/" + BUTTON + ".png") {
      args[0] = ICON_SOURCE;
    }
    return next(args);
  }));

  const api = Object.freeze({
    button: BUTTON,
    stop() {
      if (stopped) return;
      stopped = true;
      for (const remove of removers.splice(0)) {
        try { remove(); } catch (error) {
          console.warn("[Puppet Client] Profile hook cleanup failed:", error);
        }
      }
      ROOT.PuppetBondDialogs?.close?.();
      if (ROOT[KEY] === api) delete ROOT[KEY];
      if (ROOT.PuppetProfileMenu === api) delete ROOT.PuppetProfileMenu;
    },
    isOwnProfile,
    profileTarget
  });

  ROOT[KEY] = api;
  ROOT.PuppetProfileMenu = api;
  console.info("[Puppet Client] Profile hook installed; button placement/click routing use the live DialogMenuButton array and BC coordinate grid.");
})();
