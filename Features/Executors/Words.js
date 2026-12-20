/* Puppet Client Words executor: count outgoing chat words and coordinate Sedate's communication lock. */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientPuppetFeatures) {
    console.error("[Puppet Client Words] Puppet feature composer is not loaded.");
    return;
  }

  ROOT.PuppetClientPuppetFeatures.registerModule({
    id: "words",
    dependencies: ["sedate"],

    register(Puppet) {
      const sedate = ROOT.PuppetClientSedateIntegration;
      if (!sedate || typeof sedate.setWordsLock !== "function") {
        throw new Error("Puppet Client Sedate must be installed before the Words executor.");
      }

      let enabled = false;
      let total = 0;
      let remaining = 0;
      let controllerId = null;
      let closed = false;
      let exhaustionAnnounced = false;

      function snapshot() {
        return {
          enabled,
          total,
          remaining,
          locked: enabled && remaining === 0
        };
      }

      const whitespaceCharacter = /\s/u;
      function countWords(text) {
        let count = 0;
        let insideWord = false;
        for (const character of text) {
          if (whitespaceCharacter.test(character)) {
            insideWord = false;
          } else if (!insideWord) {
            count += 1;
            insideWord = true;
          }
        }
        return count;
      }

      function applyLock() {
        const locked = enabled && remaining === 0;
        sedate.setWordsLock(locked);
        return locked;
      }

      function notifyExhausted() {
        if (exhaustionAnnounced) return false;
        if (
          typeof ROOT.ServerSend !== "function" ||
          !ROOT.Player ||
          typeof ROOT.Player.MemberNumber !== "number"
        ) {
          return false;
        }

        const playerName = typeof ROOT.CharacterNickname === "function"
          ? ROOT.CharacterNickname(ROOT.Player)
          : String(ROOT.Player.Name || ROOT.Player.Nickname || "Puppet");

        try {
          // Reuse Sedate's BCX-style Action message format. Type "Action"
          // makes the game display this as a parenthesised room action.
          ROOT.ServerSend("ChatRoomChat", {
            Content: "BCX_PLAYER_CUSTOM_DIALOG",
            Type: "Action",
            Target: undefined,
            Dictionary: [
              {
                Tag: 'MISSING TEXT IN "Interface.csv": BCX_PLAYER_CUSTOM_DIALOG',
                Text: "SourceCharacter Has Ran Out Of Words"
              },
              {
                Tag: "SourceCharacter",
                MemberNumber: ROOT.Player.MemberNumber,
                Text: playerName
              }
            ]
          });
          exhaustionAnnounced = true;
          return true;
        } catch (error) {
          console.warn("[Puppet Client Words] Could not announce word exhaustion:", error);
          return false;
        }
      }

      function publishStatus() {
        if (!controllerId || closed) return false;
        try {
          return Puppet.announce({ words: snapshot() }, controllerId);
        } catch (error) {
          console.warn("[Puppet Client Words] Could not publish word count:", error);
          return false;
        }
      }

      function setAllowance(payload, context) {
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          throw new TypeError("Word allowance must be an object.");
        }

        const limit = Number(payload.limit);
        if (!Number.isSafeInteger(limit) || limit < 0 || limit > 1000000) {
          throw new RangeError("Word allowance must be a whole number from 0 to 1,000,000.");
        }

        enabled = true;
        total = limit;
        remaining = limit;
        controllerId = context && context.puppeteerId != null
          ? String(context.puppeteerId)
          : null;
        exhaustionAnnounced = false;

        const locked = applyLock();
        if (locked) notifyExhausted();
        publishStatus();

        return { ...snapshot(), locked };
      }

      function clearAllowance(payload, context) {
        controllerId = context && context.puppeteerId != null
          ? String(context.puppeteerId)
          : null;
        enabled = false;
        total = 0;
        remaining = 0;
        exhaustionAnnounced = false;
        applyLock();
        publishStatus();
        return snapshot();
      }

      function onChatSent(message) {
        if (!enabled || remaining <= 0 || closed) return;

        const rawText = typeof message === "string" ? message.trim() : "";
        if (!rawText) return;

        // Chat text, whisper text, and the spoken body of /me, /action and /do
        // all count. Other slash commands are controls rather than spoken words.
        const lower = rawText.toLowerCase();
        let text = rawText;
        if (lower.startsWith("/me ") || lower.startsWith("/action ") || lower.startsWith("/do ")) {
          text = rawText.slice(rawText.indexOf(" ") + 1).trim();
        } else if (rawText.startsWith("/")) {
          return;
        } else if (rawText.startsWith("*")) {
          text = rawText.replace(/^\*+\s*/, "").trim();
        }

        if (!text) return;

        // Count whitespace-separated words once per submitted chat message.
        // This runs only after ChatRoomSendChat has passed Sedate's block hook.
        const wordCount = countWords(text);
        if (wordCount <= 0) return;

        const previousRemaining = remaining;
        remaining = Math.max(0, remaining - wordCount);
        const locked = applyLock();

        if (previousRemaining > 0 && remaining === 0) {
          notifyExhausted();
        }

        publishStatus();
      }

      const counterApi = Object.freeze({ onChatSent });
      ROOT.PuppetClientWordsCounter = counterApi;

      let unregisterSet = null;
      let unregisterClear = null;
      try {
        unregisterSet = Puppet.registerCommand("words.set", setAllowance, { controlId: "words", action: "set" });
        unregisterClear = Puppet.registerCommand("words.clear", clearAllowance, { controlId: "words", action: "clear" });
      } catch (error) {
        // Never leave a half-installed executor behind (counter or one command).
        try { unregisterClear?.(); } catch {}
        try { unregisterSet?.(); } catch {}
        if (ROOT.PuppetClientWordsCounter === counterApi) delete ROOT.PuppetClientWordsCounter;
        throw error;
      }

      return () => {
        closed = true;
        enabled = false;
        total = 0;
        remaining = 0;
        controllerId = null;
        exhaustionAnnounced = false;
        if (ROOT.PuppetClientWordsCounter === counterApi) delete ROOT.PuppetClientWordsCounter;
        // Sedate's own cleanup resets the shared automatic lock when the
        // Puppet addon is stopped; this is also safe for isolated removal.
        ROOT.PuppetClientSedateIntegration?.setWordsLock(false);
        unregisterSet?.();
        unregisterClear?.();
      };
    }
  });

  console.info("[Puppet Client Words] Puppet executor registered.");
})();