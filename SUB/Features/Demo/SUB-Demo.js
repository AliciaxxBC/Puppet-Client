/* Lucy SUB Demo feature: harmless example command handlers. */
(() => {
  "use strict";

  const ROOT = window;

  ROOT.LucySUBFeatures.registerModule({
    id: "demo",

    register(listener) {
      let counter = 0;

      const removeIncrement = listener.registerCommand(
        "demo.increment",
        payload => {
          const by = Number(payload?.by ?? 1);
          if (!Number.isInteger(by) || by < 1 || by > 10) {
            throw new RangeError("Increment must be a whole number from 1 to 10.");
          }
          counter += by;
          return {
            counter,
            added: by,
            message: `Counter is now ${counter}.`
          };
        }
      );

      const removeEcho = listener.registerCommand(
        "demo.echo",
        payload => {
          const value = String(payload?.text ?? "").slice(0, 120);
          return {
            echoed: value,
            message: value
              ? `Echo: ${value}`
              : "Echo received an empty message."
          };
        }
      );

      return () => {
        removeIncrement();
        removeEcho();
      };
    }
  })();
})();
