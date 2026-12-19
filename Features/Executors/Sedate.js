/* Puppet Client Sedate executor: reversible Puppet-side restrictions using BC Mod SDK hooks. */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientPuppetFeatures) {
    console.error("[Puppet Client Sedate] Puppet feature composer is not loaded.");
    return;
  }

  ROOT.PuppetClientPuppetFeatures.registerModule({
    id: "sedate",

    register(Puppet) {
      const modApi = ROOT.PuppetClientModSDK?.api;
      if (!modApi || typeof modApi.hookFunction !== "function") {
        throw new Error("Puppet Client Mod SDK is unavailable; Sedate hooks cannot be installed.");
      }

      let blockSelfEscape = false;
      let blockTyingOthers = false;
      let blockCommunication = false;
      let wordsCommunicationLock = false;
      let closed = false;
      let unregisterCommand = null;
      let statusCallbacks = null;
      let statusKey = null;
      let previousStatusCallback;
      let hadPreviousStatusCallback = false;
      let sedateStatusCallback = null;

      const hookRemovers = [];

      function isCommunicationBlocked() {
        return blockCommunication || wordsCommunicationLock;
      }

      const integration = Object.freeze({
        setWordsLock(enabled) {
          wordsCommunicationLock = enabled === true;
          return isCommunicationBlocked();
        },
        isCommunicationBlocked
      });
      ROOT.PuppetClientSedateIntegration = integration;

      const disabledButtons = new Map([
        ["Remove", "Puppet Client_RemoveDisabled"],
        ["Struggle", "Puppet Client_StruggleDisabled"],
        ["Dismount", "Puppet Client_DismountDisabled"],
        ["Escape", "Puppet Client_EscapeDisabled"]
      ]);
      const disabledButtonNames = new Set([
        ...disabledButtons.values(),
        "BCX_RemoveDisabled",
        "BCX_StruggleDisabled",
        "BCX_DismountDisabled",
        "BCX_EscapeDisabled"
      ]);
      const disabledImageRedirects = new Map([
        ["Icons/Puppet Client_Remove.png", "Icons/Remove.png"],
        ["Icons/Puppet Client_Struggle.png", "Icons/Struggle.png"],
        ["Icons/Puppet Client_Dismount.png", "Icons/Dismount.png"],
        ["Icons/Puppet Client_Escape.png", "Icons/Escape.png"]
      ]);

      function notify(action) {
        try {
          // Reproduce BCX's ChatRoomActionMessage payload directly. The game
          // renders Type "Action" in its grey, parenthesised action style.
          // SourceCharacter is resolved by the server using this dictionary entry.
          if (
            typeof ROOT.ServerSend !== "function" ||
            !ROOT.Player ||
            typeof ROOT.Player.MemberNumber !== "number"
          ) {
            console.info("[Puppet Client Sedate] Blocked:", action);
            return;
          }

          const playerNickname = typeof ROOT.CharacterNickname === "function"
            ? ROOT.CharacterNickname(ROOT.Player)
            : String(ROOT.Player.Name || "");

          ROOT.ServerSend("ChatRoomChat", {
            Content: "BCX_PLAYER_CUSTOM_DIALOG",
            Type: "Action",
            Target: undefined,
            Dictionary: [
              {
                Tag: 'MISSING TEXT IN "Interface.csv": BCX_PLAYER_CUSTOM_DIALOG',
                Text: `Silly SourceCharacter Puppet Client forbids ${action} :3`
              },
              {
                Tag: "SourceCharacter",
                MemberNumber: ROOT.Player.MemberNumber,
                Text: playerNickname
              }
            ]
          });
        } catch (error) {
          console.warn("[Puppet Client Sedate] Could not display blocked-action feedback:", error);
        }
      }

      function hook(path, priority, callback) {
        const remove = modApi.hookFunction(path, priority, callback);
        if (typeof remove !== "function") {
          throw new Error("The hook for " + path + " did not return a cleanup function.");
        }
        hookRemovers.push(remove);
      }

      function isOtherCharacter(character) {
        return !!character &&
          typeof character.IsPlayer === "function" &&
          !character.IsPlayer();
      }

      function isSelfCharacter(character) {
        return !!character &&
          typeof character.IsPlayer === "function" &&
          character.IsPlayer();
      }

      // BCX's swap restriction is slot-aware: it only disables a choice when
      // that body group already has an equipped item and the selected item
      // would replace it. Empty groups therefore remain available.
      function isDifferentItem(currentItem, equippedItem) {
        if (!currentItem || !equippedItem || !currentItem.Asset || !equippedItem.Asset) {
          return false;
        }
        return currentItem.Asset.Name !== equippedItem.Asset.Name ||
          currentItem.Craft !== equippedItem.Craft;
      }

      function isBlockedSelfSwap(character, currentItem, equippedItem) {
        return blockSelfEscape &&
          isSelfCharacter(character) &&
          !!equippedItem &&
          isDifferentItem(currentItem, equippedItem);
      }

      function getDialogMenuButtons() {
        const buttons = ROOT.DialogMenuButton;
        return Array.isArray(buttons) ? buttons : null;
      }

      function isSelfEscapeButton(button) {
        return disabledButtons.has(button) || disabledButtonNames.has(button);
      }

      function cleanup() {
        if (closed) return;
        closed = true;

        blockSelfEscape = false;
        blockTyingOthers = false;
        blockCommunication = false;
        wordsCommunicationLock = false;

        if (ROOT.PuppetClientSedateIntegration === integration) {
          delete ROOT.PuppetClientSedateIntegration;
        }

        unregisterCommand?.();

        if (
          statusCallbacks &&
          sedateStatusCallback &&
          statusCallbacks[statusKey] === sedateStatusCallback
        ) {
          if (hadPreviousStatusCallback) {
            statusCallbacks[statusKey] = previousStatusCallback;
          } else {
            delete statusCallbacks[statusKey];
          }
        }

        for (let index = hookRemovers.length - 1; index >= 0; index--) {
          try {
            hookRemovers[index]();
          } catch (error) {
            console.warn("[Puppet Client Sedate] Hook cleanup failed:", error);
          }
        }

      }

      try {
        // Match BCX's disabled-button presentation: use a distinct *Disabled
        // button name, its own tooltip text, and the normal icon as the base art.
        hook("InterfaceTextGet", 100, (args, next) => {
          const key = String(args[0] ?? "");
          if (key.startsWith("DialogMenuPuppet Client_") && key.endsWith("Disabled")) {
            return "Usage blocked by Puppet Client";
          }
          return next(args);
        });

        hook("DrawGetImage", 100, (args, next) => {
          const redirect = disabledImageRedirects.get(args[0]);
          if (redirect) args[0] = redirect;
          return next(args);
        });

        // Replace the self-removal buttons after the game builds the menu.
        // The Disabled suffix makes the game render them in its disabled state.
        hook("DialogMenuButtonBuild", 0, (args, next) => {
          const result = next(args);
          const character = args[0];
          // BCX uses Character.ID === 0 for the local player. Match that
          // condition rather than relying on IsPlayer(), which is not the
          // reliable identity check used by the game's own menu restriction.
          if (
            !blockSelfEscape ||
            !character ||
            character.ID !== 0 ||
            !character.FocusGroup
          ) {
            return result;
          }

          const buttons = getDialogMenuButtons();
          if (!Array.isArray(buttons)) return result;

          for (let index = 0; index < buttons.length; index++) {
            const disabledName = disabledButtons.get(buttons[index]);
            if (disabledName) buttons[index] = disabledName;
          }
          return result;
        });

        // Follow BCX's DialogMenuButtonClick interception pattern: identify
        // the clicked menu icon from the current button array and mouse hitbox,
        // then consume the click before the game's original action executes.
        hook("DialogMenuButtonClick", 0, (args, next) => {
          if (!blockSelfEscape) return next(args);

          const character = typeof ROOT.CharacterGetCurrent === "function"
            ? ROOT.CharacterGetCurrent()
            : null;
          const buttons = getDialogMenuButtons();
          if (
            !character ||
            character.ID !== 0 ||
            !Array.isArray(buttons) ||
            typeof ROOT.MouseIn !== "function"
          ) {
            return next(args);
          }

          for (let index = 0; index < buttons.length; index++) {
            if (
              isSelfEscapeButton(buttons[index]) &&
              ROOT.MouseIn(1885 - index * 110, 15, 90, 90)
            ) {
              notify("escaping");
              return true;
            }
          }

          return next(args);
        });

        const itemMenu = ROOT.DialogMenuMapping?.items;
        if (!itemMenu || typeof itemMenu !== "object") {
          throw new Error("DialogMenuMapping.items is unavailable.");
        }

        if (!itemMenu.clickStatusCallbacks ||
            typeof itemMenu.clickStatusCallbacks !== "object") {
          throw new Error("DialogMenuMapping.items.clickStatusCallbacks is unavailable.");
        }

        statusCallbacks = itemMenu.clickStatusCallbacks;
        statusKey = "lucy_sedate_tying_others";
        hadPreviousStatusCallback = Object.prototype.hasOwnProperty.call(statusCallbacks, statusKey);
        previousStatusCallback = statusCallbacks[statusKey];

        // BCX uses clickStatusCallbacks to disable item-use buttons for a target.
        sedateStatusCallback = function (character, currentItem, equippedItem) {
          if (blockTyingOthers && isOtherCharacter(character)) {
            return "Restricted by Puppet Client Sedate";
          }
          if (isBlockedSelfSwap(character, currentItem, equippedItem)) {
            return "Restricted by Puppet Client Sedate";
          }
          if (typeof previousStatusCallback === "function") {
            return previousStatusCallback.apply(this, arguments);
          }
          return undefined;
        };

        statusCallbacks[statusKey] = sedateStatusCallback;

        // Match BCX's item-menu enforcement. The click-status callback above
        // greys out replacement choices only for occupied groups; these hooks
        // provide a second enforcement path and feedback for disabled attempts.
        hook("DialogMenuMapping.items._ClickButton", 100, (args, next) => {
          const character = args[1];
          const currentItem = args[2];
          const equippedItem = args[3];
          if (isBlockedSelfSwap(character, currentItem, equippedItem)) {
            notify("escaping");
            return false;
          }
          return next(args);
        });

        hook("DialogMenuMapping.items.eventListeners._ClickDisabledButton", 100, function (args, next) {
          const items = ROOT.DialogMenuMapping?.items;
          const character = items?.C;
          if (blockTyingOthers && isOtherCharacter(character)) {
            notify("tying others");
          } else if (
            blockSelfEscape &&
            isSelfCharacter(character) &&
            items?._GetClickedObject &&
            items.focusGroup
          ) {
            const currentItem = items._GetClickedObject(this);
            const equippedItem = ROOT.InventoryGet?.(character, items.focusGroup.Name);
            if (isDifferentItem(currentItem, equippedItem)) {
              notify("escaping");
            }
          }
          return next(args);
        });

        // Block public chat, commands, emotes, whispers and outgoing beeps.
        // Puppet Client's hidden browser interface/Puppet transport uses ServerSend directly and remains
        // untouched by these user-facing send hooks.
        const blockSpeech = (args, next) => {
          if (isCommunicationBlocked()) {
            notify("talking");
            return true;
          }
          return next(args);
        };

        function readChatInputDraft() {
          const input = ROOT.document?.getElementById("InputChat");
          if (input && typeof input.value === "string") return input.value.trim();

          if (typeof ROOT.ElementValue === "function") {
            try {
              const value = ROOT.ElementValue("InputChat");
              return typeof value === "string" ? value.trim() : "";
            } catch {
              return "";
            }
          }
          return "";
        }

        function readOutgoingChatDraft(args) {
          return readChatInputDraft() ||
            (typeof args?.[0] === "string" ? args[0].trim() : "");
        }

        function readOutgoingWhisperDraft(args) {
          // Whispers normally use the shared chat input. If that is not
          // available, accept the final string argument only when more than
          // one argument exists, avoiding accidentally counting a lone target name.
          const inputDraft = readChatInputDraft();
          if (inputDraft) return inputDraft;

          if (Array.isArray(args) && args.length > 1) {
            for (let index = args.length - 1; index >= 0; index--) {
              if (typeof args[index] === "string" && args[index].trim()) {
                return args[index].trim();
              }
            }
          }
          return "";
        }

        let lastCountedDraft = "";
        let countDeduplicationQueued = false;
        function countSubmittedDraft(draft) {
          const text = typeof draft === "string" ? draft.trim() : "";
          if (!text) return;

          // A game send path can pass through both chat and whisper hooks.
          // Deduplicate only within the current synchronous send operation.
          if (countDeduplicationQueued && text === lastCountedDraft) return;

          lastCountedDraft = text;
          countDeduplicationQueued = true;
          const reset = () => {
            lastCountedDraft = "";
            countDeduplicationQueued = false;
          };
          if (typeof ROOT.queueMicrotask === "function") {
            ROOT.queueMicrotask(reset);
          } else {
            Promise.resolve().then(reset);
          }

          ROOT.PuppetClientWordsCounter?.onChatSent?.(text);
        }

        // Capture submitted text before the game clears its shared chat input.
        // The Words executor decides which slash commands contain spoken text.
        hook("ChatRoomSendChat", 100, (args, next) => {
          if (isCommunicationBlocked()) {
            notify("talking");
            return true;
          }

          const draft = readOutgoingChatDraft(args);
          const result = next(args);

          if (draft) {
            try {
              countSubmittedDraft(draft);
            } catch (error) {
              console.error("[Puppet Client Sedate] Word counter callback failed:", error);
            }
          }

          return result;
        });

        hook("CommandParse", 100, blockSpeech);
        hook("ChatRoomSendAttemptEmote", 100, blockSpeech);
        hook("ChatRoomSendEmote", 100, blockSpeech);

        // Whisper is a separate game send path. Count it after a successful
        // send too; the short synchronous deduplicator prevents double-counting
        // if the normal chat path delegates to this hook internally.
        hook("ChatRoomSendWhisper", 100, (args, next) => {
          if (isCommunicationBlocked()) {
            notify("talking");
            return true;
          }

          const draft = readOutgoingWhisperDraft(args);
          const result = next(args);

          if (draft) {
            try {
              countSubmittedDraft(draft);
            } catch (error) {
              console.error("[Puppet Client Sedate] Word counter callback failed:", error);
            }
          }

          return result;
        });

        hook("ServerSendBeepMessage", 100, blockSpeech);

        unregisterCommand = Puppet.registerCommand("sedate.set", payload => {
          if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
            throw new TypeError("Sedate settings must be an object.");
          }

          for (const key of [
            "blockSelfEscape",
            "blockTyingOthers",
            "blockCommunication"
          ]) {
            if (typeof payload[key] !== "boolean") {
              throw new TypeError("Sedate setting '" + key + "' must be true or false.");
            }
          }

          blockSelfEscape = payload.blockSelfEscape;
          blockTyingOthers = payload.blockTyingOthers;
          blockCommunication = payload.blockCommunication;

          return {
            blockSelfEscape,
            blockTyingOthers,
            blockCommunication
          };
        }, {
          controlId: "sedate",
          action: "set",
          defaultPayload: {
            blockSelfEscape: false,
            blockTyingOthers: false,
            blockCommunication: false
          }
        });
      } catch (error) {
        cleanup();
        throw error;
      }

      return cleanup;
    }
  });

  console.info("[Puppet Client Sedate] Puppet executor registered.");
})();
