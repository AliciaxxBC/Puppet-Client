/* Puppet Client Mod SDK bootstrap.
 * Loaded by the PUPPET userscript before the puppet runtime and before account login.
 * Keep one Mod SDK identity for the whole addon; feature modules must reuse this API.
 */
(() => {
  "use strict";

  const ROOT = window;
  const REGISTRATION_KEY = "__PUPPET_CLIENT_MOD_SDK_REGISTRATION__";
  const IDENTITY = Object.freeze({
    name: "PuppetClient",
    fullName: "Puppet Client",
    version: "1.30.0",
    repository: "https://github.com/AliciaxxBC/Puppet-Client"
  });

  const previous = ROOT[REGISTRATION_KEY];
  if (previous?.api) {
    ROOT.PuppetClientModSDK = previous;
    return;
  }

  const sdk = ROOT.bcModSdk;
  if (!sdk || typeof sdk.registerMod !== "function") {
    console.error("[Puppet Client Mod SDK] Bondage Club Mod SDK 1.2.0 is unavailable.");
    return;
  }

  try {
    const registeredMods = typeof sdk.getModsInfo === "function"
      ? sdk.getModsInfo()
      : [];
    if (registeredMods.some(mod => mod && mod.name === IDENTITY.name)) {
      console.error(
        "[Puppet Client Mod SDK] The PuppetClientPuppet identity is already registered outside this loader; " +
        "refusing to register a duplicate instance."
      );
      return;
    }

    const api = sdk.registerMod(IDENTITY);
    if (!api || typeof api.hookFunction !== "function") {
      throw new Error("registerMod() did not return a valid Mod SDK API.");
    }

    const registration = Object.freeze({ api, identity: IDENTITY });
    ROOT[REGISTRATION_KEY] = registration;
    ROOT.PuppetClientModSDK = registration;

    console.info(
      "[Puppet Client Mod SDK] Registered " + IDENTITY.fullName +
      " v" + IDENTITY.version + " before account login."
    );
  } catch (error) {
    console.error("[Puppet Client Mod SDK] Registration failed:", error);
  }
})();
