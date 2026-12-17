/* Lucy SUB Executors: example command handlers for the generic SUB Core.
 * Load after Core/SUB-Core.js. Application-specific actions belong in
 * separate executor modules; this file only demonstrates harmless data work.
 */
(() => {
  "use strict";
  const ROOT = typeof window !== "undefined" ? window : globalThis;

  function registerDemo(listener) {
    if (!listener || typeof listener.registerCommand !== "function") throw new TypeError("A Lucy SUB listener is required.");
    let counter = 0;
    const unregister = [
      listener.registerCommand("demo.increment", payload => {
        const by = Number(payload?.by ?? 1);
        if (!Number.isInteger(by) || by < 1 || by > 10) throw new RangeError("Increment must be a whole number from 1 to 10.");
        counter += by;
        return { counter, added: by, message: `Counter is now ${counter}.` };
      }, { description: "Increase the demo counter." }),
      listener.registerCommand("demo.echo", payload => {
        const value = String(payload?.text ?? "").slice(0, 120);
        return { echoed: value, message: value ? `Echo: ${value}` : "Echo received an empty message." };
      }, { description: "Return a short text value." })
    ];
    return () => unregister.forEach(remove => remove());
  }

  function createDemoListener(options = {}) {
    if (!ROOT.LucySUBCore) throw new Error("Load Core/SUB-Core.js before SUB-Executors.js.");
    const listener = ROOT.LucySUBCore.create(options);
    const removeCommands = registerDemo(listener);
    const stop = listener.stop;
    return Object.freeze({
      ...listener,
      stop() { removeCommands(); stop(); }
    });
  }

  ROOT.LucySUBExecutors = Object.freeze({ registerDemo, createDemoListener });
})();
