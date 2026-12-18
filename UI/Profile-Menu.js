/* Adds the same self-profile menu entry for every Puppet Client installation.
 * Hooks follow BCX: build after the game's and BCX's hooks, then resolve click positions
 * against the actual live button array. No game function is overwritten.
 */
(() => {
  "use strict";

  const ROOT = window;
  const KEY = "__PUPPET_PROFILE_MENU__";
  const BUTTON = "PuppetClient";
  const TITLE = "Puppeteer";
  const ICON_SOURCE = "Icons/Heart.png";
  const ALLOWED_MODES = new Set(["items", "permissions"]);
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

  function isOwnProfile(character) {
    const player = ROOT.Player;
    if (!character || !player || Number(character.ID) !== 0) return false;
    const memberNumber = Number(player.MemberNumber);
    return Number.isSafeInteger(memberNumber) && memberNumber > 0 &&
      Number(character.MemberNumber) === memberNumber &&
      !!character.FocusGroup &&
      ALLOWED_MODES.has(String(ROOT.DialogMenuMode || ""));
  }

  function addButtonAfterExistingMods(character) {
    if (!isOwnProfile(character)) return;
    const buttons = ROOT.DialogMenuButton;
    if (!Array.isArray(buttons) || buttons.includes(BUTTON)) return;

    // Vanilla and BCX use x = 1885 - index*110, width 90, on a 2000px canvas.
    // Append to the end of the current list: this places our button to the left
    // of BCX and vanilla icons. Refuse rather than draw off-screen or overlap.
    const index = buttons.length;
    const left = 1885 - index * 110;
    if (left < 15 || left + 90 > 1990) return;
    buttons.push(BUTTON);
  }

  function openMenu() {
    const dialogs = ROOT.PuppetBondDialogs;
    if (!dialogs || typeof dialogs.showMenu !== "function") {
      console.error("[Puppet Client] Relationship dialogs are not ready.");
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

    dialogs.showMenu({
      memberNumber,
      playerName: String(ROOT.Player?.Nickname || ROOT.Player?.Name || "Player"),
      roomPlayers,
      record
    });
  }

  // Mod SDK calls higher priorities first. A priority above BCX (0) means our
  // post-next append happens after BCX and vanilla have finished building buttons.
  removers.push(sdk.hookFunction("DialogMenuButtonBuild", 1, (args, next) => {
    const result = next(args);
    addButtonAfterExistingMods(args && args[0]);
    return result;
  }));

  // BCX uses DialogMenuButtonClick priority 5. We consume only our own button,
  // by its current live array index, and pass every other click to BCX/game.
  removers.push(sdk.hookFunction("DialogMenuButtonClick", 10, (args, next) => {
    const character = typeof ROOT.CharacterGetCurrent === "function"
      ? ROOT.CharacterGetCurrent()
      : null;
    if (isOwnProfile(character) && Array.isArray(ROOT.DialogMenuButton)) {
      const index = ROOT.DialogMenuButton.indexOf(BUTTON);
      if (index >= 0 && typeof ROOT.MouseIn === "function" &&
          ROOT.MouseIn(1885 - index * 110, 15, 90, 90)) {
        openMenu();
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
    isOwnProfile
  });

  ROOT[KEY] = api;
  ROOT.PuppetProfileMenu = api;
  console.info("[Puppet Client] Profile hook installed; button placement/click routing use the live DialogMenuButton array and BC coordinate grid.");
})();
