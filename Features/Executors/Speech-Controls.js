/* Puppet Client Speech Controls executor: enforces blocked words, replacements,
 * shouting and message limits on ordinary room chat, and executes validated
 * forced-speech commands. Independent of BCX.
 */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientPuppetFeatures) {
    console.error("[Puppet Client Speech Controls] Puppet feature composer is not loaded.");
    return;
  }
  const RULES = ROOT.PuppetClientSpeechRules;
  if (!RULES) {
    console.error("[Puppet Client Speech Controls] Shared speech rules are not loaded.");
    return;
  }

  const ROOM_CONTENT = "PuppetClient";
  const HOOK_PRIORITY = 100;
  const MAX_OPERATIONS = 100;
  const FEEDBACK_WINDOW_MS = 250;

  ROOT.PuppetClientPuppetFeatures.registerModule({
    id: "speech-controls",

    register(Puppet) {
      const modApi = ROOT.PuppetClientModSDK?.api;
      if (!modApi || typeof modApi.hookFunction !== "function") {
        throw new Error("Puppet Client Mod SDK is unavailable; Speech Controls hooks cannot be installed.");
      }

      let config = RULES.defaultConfig();
      let engine = RULES.createEngine(config);
      let closed = false;
      let suppressed = 0;
      const hookRemovers = [];
      const unregisterCommands = [];
      const operations = new Map();
      const recentFeedback = new Map();
      const toastTimers = new Set();
      let toastEl = null;

      function playerName() {
        try {
          if (typeof ROOT.CharacterNickname === "function") {
            const name = ROOT.CharacterNickname(ROOT.Player);
            if (name) return String(name);
          }
        } catch {}
        return String(ROOT.Player?.Nickname || ROOT.Player?.Name || "Puppet");
      }

      function chatLimit() {
        try {
          const input = ROOT.document?.getElementById?.("InputChat");
          const maxLength = Number(input?.maxLength);
          if (Number.isSafeInteger(maxLength) && maxLength > 0) return maxLength;
        } catch {}
        return RULES.LIMITS.DEFAULT_CHAT_LENGTH;
      }

      function hook(path, callback) {
        const remove = modApi.hookFunction(path, HOOK_PRIORITY, callback);
        if (typeof remove !== "function") {
          throw new Error("The hook for " + path + " did not return a cleanup function.");
        }
        hookRemovers.push(remove);
      }

      function isOrdinaryChat(text) {
        const value = String(text || "").trim();
        if (!value) return false;
        if (value === ROOM_CONTENT) return false;
        // Slash commands, whispers, emotes, dot commands, exclamation
        // commands, OOC and bracket syntax are not ordinary room chat.
        if (/^[\/.!\*$\(\[]/u.test(value)) return false;
        return true;
      }

      function notify(message, dedupDetail) {
        const text = String(message || "");
        if (!text) return false;
        const key = text + "|" + String(dedupDetail || "");
        const now = Date.now();
        for (const [oldKey, at] of recentFeedback) {
          if (now - at > FEEDBACK_WINDOW_MS * 4) recentFeedback.delete(oldKey);
        }
        if (recentFeedback.has(key) && now - recentFeedback.get(key) < FEEDBACK_WINDOW_MS) {
          return false;
        }
        recentFeedback.set(key, now);
        if (
          typeof ROOT.ServerSend !== "function" ||
          !ROOT.Player ||
          typeof ROOT.Player.MemberNumber !== "number"
        ) {
          console.info("[Puppet Client Speech Controls] Room feedback:", key);
          return false;
        }
        try {
          ROOT.ServerSend("ChatRoomChat", {
            Content: "BCX_PLAYER_CUSTOM_DIALOG",
            Type: "Action",
            Target: undefined,
            Dictionary: [
              {
                Tag: 'MISSING TEXT IN "Interface.csv": BCX_PLAYER_CUSTOM_DIALOG',
                Text: text
              },
              {
                Tag: "SourceCharacter",
                MemberNumber: ROOT.Player.MemberNumber,
                Text: playerName()
              }
            ]
          });
          return true;
        } catch (error) {
          console.warn("[Puppet Client Speech Controls] Could not display room feedback:", error);
          return false;
        }
      }

      function showPuppetNotice(message) {
        try {
          const document = ROOT.document;
          if (!document || !document.body || typeof document.createElement !== "function") return;
          if (toastEl && typeof toastEl.remove === "function") toastEl.remove();
          const node = document.createElement("div");
          node.className = "pc-forced-speech-toast";
          node.setAttribute("role", "status");
          node.textContent = message;
          node.style.cssText =
            "position:fixed;right:18px;bottom:18px;z-index:2147483645;" +
            "max-width:300px;padding:10px 12px;border-radius:8px;" +
            "background:#161216;color:#f5edf2;border:1px solid #e85a9e;" +
            "font:12px/1.45 sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.45)";
          document.body.appendChild(node);
          toastEl = node;
          const timer = setTimeout(() => {
            toastTimers.delete(timer);
            if (toastEl === node && typeof node.remove === "function") node.remove();
            if (toastEl === node) toastEl = null;
          }, 4000);
          toastTimers.add(timer);
        } catch {}
      }

      function setConfig(raw) {
        const validated = RULES.validateConfig(raw);
        if (!validated.ok) {
          const error = new TypeError(validated.errors.join(" "));
          error.code = "INVALID_SPEECH_CONFIG";
          throw error;
        }
        config = validated.config;
        engine = RULES.createEngine(config);
        return JSON.parse(JSON.stringify(config));
      }

      function getConfig() {
        return JSON.parse(JSON.stringify(config));
      }

      const integration = Object.freeze({
        getConfig,
        evaluate(text) {
          return engine.evaluate(String(text == null ? "" : text));
        }
      });
      ROOT.PuppetClientSpeechControlsIntegration = integration;

      try {
        hook("ChatRoomSendChat", (args, next) => {
          if (closed || suppressed > 0) return next(args);
          const input = ROOT.document?.getElementById?.("InputChat");
          let draft = input && typeof input.value === "string" ? input.value : "";
          if (!draft && typeof args?.[0] === "string") draft = args[0];
          if (!draft || !isOrdinaryChat(draft)) return next(args);

          const outcome = engine.evaluate(draft);
          if (!outcome.ok) {
            // Keep the unsent message in the chat input. Returning true
            // consumes the send attempt so the game does not clear or send it.
            notify(RULES.feedbackFor(outcome.reason, playerName(), outcome.value), draft);
            return true;
          }
          if (outcome.output !== draft) {
            if (input) {
              input.value = outcome.output;
            } else if (Array.isArray(args) && typeof args[0] === "string") {
              args[0] = outcome.output;
            } else {
              notify(RULES.feedbackFor("blocked-word", playerName()), draft);
              return true;
            }
          }
          return next(args);
        });

        unregisterCommands.push(Puppet.registerCommand("speech-controls.set", payload => setConfig(payload), {
          controlId: "speech-controls",
          action: "set",
          defaultPayload: RULES.defaultConfig()
        }));

        unregisterCommands.push(Puppet.registerCommand("speech-controls.clear", () => {
          config = RULES.defaultConfig();
          engine = RULES.createEngine(config);
          return { cleared: true };
        }, {
          controlId: "speech-controls",
          action: "clear"
        }));

        unregisterCommands.push(Puppet.registerCommand("speech-controls.say", (payload, context) => {
          const respond = (status, result, error) => {
            if (context && typeof context.respond === "function") {
              context.respond(status, result, error);
            }
          };
          if (closed) {
            respond("error", null, { code: "UNAVAILABLE", message: "Speech Controls is not running." });
            return;
          }
          const store = ROOT.PuppetClientAccountStore;
          const Controls = ROOT.PuppetClientControls;
          if (!store || !Controls ||
              typeof store.getRelationshipRecord !== "function" ||
              typeof Controls.imposedRelationshipFor !== "function") {
            respond("error", null, {
              code: "STORAGE_UNAVAILABLE",
              message: "The Puppet account store is unavailable; nothing was sent."
            });
            return;
          }
          const relation = Controls.imposedRelationshipFor(store, context?.puppeteerId, store.memberNumber);
          if (!relation.ok) {
            const messages = {
              NOT_TETHERED: "Only the verified Puppeteer of an active tether can use Forced Speech.",
              WRONG_PUPPET: "This Forced Speech command targets another Puppet account.",
              SEALED: "Puppeteer controls are sealed on this account.",
              DOM_BLOCKED: "The Dom Client is blocked on this account.",
              INVALID_RELATIONSHIP: "The saved tether has no valid relationship identifier."
            };
            respond("error", null, {
              code: relation.code || "NOT_TETHERED",
              message: messages[relation.code] || "The tether is not valid for Forced Speech."
            });
            return;
          }
          const record = store.getRelationshipRecord();
          if (record && record.allowForcedSpeech === false) {
            respond("error", null, {
              code: "PERMISSION_DENIED",
              message: "Forced Speech is turned off on the Puppet's client."
            });
            return;
          }
          if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
            respond("error", null, {
              code: "INVALID_PAYLOAD",
              message: "Forced Speech requires a message and an operation ID."
            });
            return;
          }
          const operationId = typeof payload.operationId === "string" &&
            /^[A-Za-z0-9._:-]{1,160}$/.test(payload.operationId)
            ? payload.operationId : null;
          if (!operationId) {
            respond("error", null, {
              code: "INVALID_OPERATION_ID",
              message: "A valid Forced Speech operation ID is required."
            });
            return;
          }
          // Idempotency: a retried operation never sends twice, even when a
          // previous acknowledgement was lost after the message was sent.
          if (operations.has(operationId)) {
            const prior = operations.get(operationId);
            respond("ok", { ...prior.result, duplicate: true }, null);
            return;
          }
          const validated = RULES.validateForcedMessage(payload.message, chatLimit());
          if (!validated.ok) {
            respond("error", null, { code: validated.code, message: validated.error });
            return;
          }
          const outcome = engine.evaluate(validated.text);
          if (!outcome.ok) {
            // Forced Speech is rejected back to the Puppeteer without a
            // room-visible rejection message.
            respond("error", null, {
              code: "SPEECH_REJECTED",
              reason: outcome.reason,
              message: RULES.feedbackFor(outcome.reason, playerName(), outcome.value)
            });
            return;
          }
          if (typeof ROOT.ServerSend !== "function" ||
              !ROOT.Player || typeof ROOT.Player.MemberNumber !== "number") {
            respond("error", null, {
              code: "CHAT_UNAVAILABLE",
              message: "The game chat service is unavailable."
            });
            return;
          }
          const sedate = ROOT.PuppetClientSedateIntegration;
          if (sedate && typeof sedate.isCommunicationBlocked === "function" &&
              sedate.isCommunicationBlocked()) {
            respond("error", null, {
              code: "COMMUNICATION_BLOCKED",
              message: "The Puppet's communication is currently blocked by Sedate."
            });
            return;
          }
          const room = ROOT.ChatRoomCharacter;
          if (Array.isArray(room) &&
              !room.some(character =>
                character && Number(character.MemberNumber) === Number(ROOT.Player.MemberNumber))) {
            respond("error", null, {
              code: "NOT_IN_ROOM",
              message: "The Puppet is not in a chat room."
            });
            return;
          }
          try {
            suppressed += 1;
            ROOT.ServerSend("ChatRoomChat", { Content: outcome.output, Type: "Chat" });
          } catch (error) {
            console.warn("[Puppet Client Speech Controls] Forced Speech send failed:", error);
            respond("error", null, {
              code: "SEND_FAILED",
              message: "The chat message could not be sent."
            });
            return;
          } finally {
            suppressed -= 1;
          }
          const result = {
            operationId,
            sent: true,
            text: outcome.output,
            changed: outcome.output !== validated.text,
            timestamp: Date.now()
          };
          operations.set(operationId, { result, at: Date.now() });
          while (operations.size > MAX_OPERATIONS) {
            operations.delete(operations.keys().next().value);
          }
          showPuppetNotice("Your Puppeteer used Forced Speech (" + operationId + ").");
          respond("ok", result, null);
        }, {}));
      } catch (error) {
        cleanup();
        throw error;
      }

      function cleanup() {
        if (closed) return;
        closed = true;
        config = RULES.defaultConfig();
        engine = RULES.createEngine(config);
        if (ROOT.PuppetClientSpeechControlsIntegration === integration) {
          delete ROOT.PuppetClientSpeechControlsIntegration;
        }
        for (const timer of toastTimers) clearTimeout(timer);
        toastTimers.clear();
        if (toastEl && typeof toastEl.remove === "function") toastEl.remove();
        toastEl = null;
        operations.clear();
        recentFeedback.clear();
        for (let index = hookRemovers.length - 1; index >= 0; index -= 1) {
          try { hookRemovers[index](); }
          catch (error) { console.warn("[Puppet Client Speech Controls] Hook cleanup failed:", error); }
        }
        hookRemovers.length = 0;
        for (let index = unregisterCommands.length - 1; index >= 0; index -= 1) {
          try { unregisterCommands[index]?.(); }
          catch (error) { console.warn("[Puppet Client Speech Controls] Command cleanup failed:", error); }
        }
        unregisterCommands.length = 0;
      }

      return cleanup;
    }
  });

  console.info("[Puppet Client Speech Controls] Puppet executor registered.");
})();
