/* Puppet Client Luck executor: SDK hook for this Puppet's outgoing ActionDice messages. */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientPuppetFeatures) {
    console.error("[Puppet Client Luck] Puppet feature composer is not loaded.");
    return;
  }

  ROOT.PuppetClientPuppetFeatures.registerModule({
    id: "luck",

    register(Puppet) {
      const modApi = ROOT.PuppetClientModSDK?.api;
      if (!modApi || typeof modApi.hookFunction !== "function") {
        throw new Error("Puppet Client Mod SDK is unavailable; Luck cannot install its ServerSend hook.");
      }

      let enabled = false;
      let luck = 0;

      function weightedRoll(sides) {
        if (!enabled || luck === 0) return Math.floor(Math.random() * sides) + 1;
        const multiplier = 1 + luck / 100;
        const random = Math.random();
        const value = multiplier >= 1
          ? Math.pow(random, 1 / multiplier)
          : 1 - Math.pow(1 - random, multiplier);
        return Math.min(sides, Math.max(1, Math.floor(value * sides) + 1));
      }

      function modifyDice(message, data) {
        if (
          !enabled ||
          message !== "ChatRoomChat" ||
          data?.Content !== "ActionDice" ||
          !Array.isArray(data.Dictionary)
        ) return;

        const type = data.Dictionary.find(item => item?.Tag === "DiceType");
        const result = data.Dictionary.find(item => item?.Tag === "DiceResult");
        if (!type || !result) return;

        const match = /^(\d+)D(\d+)$/i.exec(type.Text || "");
        if (!match) return;

        const count = Number(match[1]);
        const sides = Number(match[2]);
        if (
          !Number.isInteger(count) || count < 1 || count > 100 ||
          !Number.isInteger(sides) || sides < 2 || sides > 100
        ) return;

        const rolls = Array.from({ length: count }, () => weightedRoll(sides));
        const total = rolls.reduce((sum, roll) => sum + roll, 0);
        if (count > 1) {
          rolls.sort((a, b) => a - b);
          result.Text = rolls.join(",") + " = " + total;
        } else {
          result.Text = String(total);
        }
      }

      const removeHook = modApi.hookFunction("ServerSend", 100, (args, next) => {
        try {
          modifyDice(args[0], args[1]);
        } catch (error) {
          console.error("[Puppet Client Luck]", error);
        }
        return next(args);
      });

      const unregister = Puppet.registerCommand("luck.set", payload => {
        if (!payload || typeof payload.enabled !== "boolean") {
          throw new TypeError("Luck enabled state must be true or false.");
        }

        const nextLuck = Number(payload.luck);
        if (!Number.isInteger(nextLuck) || nextLuck < -99 || nextLuck > 10000) {
          throw new RangeError("Luck must be an integer from -99 to +10,000.");
        }

        enabled = payload.enabled;
        luck = nextLuck;
        return { enabled, luck, multiplier: 1 + luck / 100 };
      }, {
        controlId: "luck",
        action: "set",
        defaultPayload: { enabled: false, luck: 0 }
      });

      return () => {
        enabled = false;
        luck = 0;
        unregister?.();
        removeHook?.();
      };
    }
  });

  console.info("[Puppet Client Luck] Puppet executor registered.");
})();
