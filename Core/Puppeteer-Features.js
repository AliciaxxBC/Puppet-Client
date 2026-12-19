
/* Puppet Client Puppeteer UI Features: central feature composer and module registry.
 *
 * Load order:
 *   1. Core/Puppeteer UI-Core.js
 *   2. Features/Puppeteer UI-Features.js
 *   3. Individual Features/Puppeteer UI-*.js files
 *
 * Each feature module registers itself through:
 *   window.PuppetClientPuppeteerFeatures.registerModule({
 *     id: "example",
 *     register(Puppeteer UI) { ... }
 *   });
 */
(() => {
  "use strict";

  const ROOT = typeof window !== "undefined" ? window : globalThis;

  const modules = new Map();
  const installations = new Map();

  let activePuppeteer = null;

  function getPuppeteer(puppeteer) {
    const target = puppeteer || ROOT.PuppetClientPuppeteer;

    if (!target) {
      throw new Error("A Puppet Client Puppeteer UI puppeteer is required.");
    }

    if (
      typeof target.registerFeature !== "function" ||
      typeof target.getFeatureIds !== "function"
    ) {
      throw new TypeError("The supplied puppeteer is not a valid Puppet Client Puppeteer UI instance.");
    }

    return target;
  }

  function reportError(moduleId, error) {
    console.error(
      `[Puppet Client Features] Failed to install '${moduleId}':`,
      error
    );
  }

  function uninstallModule(moduleId) {
    const installation = installations.get(moduleId);

    if (!installation) return false;

    installations.delete(moduleId);

    try {
      installation.cleanup?.();
    } catch (error) {
      console.error(
        `[Puppet Client Features] Failed to clean up '${moduleId}':`,
        error
      );
    }
    ROOT.PuppetClientCompat?.setFeatureStatus?.("ui:" + moduleId, "stopped");

    return true;
  }

  function installModule(moduleId, puppeteer) {
    const definition = modules.get(moduleId);

    if (!definition) return false;

    const existing = installations.get(moduleId);

    if (existing && existing.puppeteer === puppeteer) {
      return true;
    }

    if (existing) {
      uninstallModule(moduleId);
    }

    // Avoid registering a feature twice if it was installed independently.
    if (puppeteer.getFeatureIds().includes(moduleId)) {
      console.warn(
        `[Puppet Client Features] '${moduleId}' is already registered outside the composer.`
      );

      installations.set(moduleId, {
        puppeteer,
        cleanup: null,
        externallyRegistered: true
      });

      return true;
    }

    try {
      const result = definition.register(puppeteer);

      let cleanup = null;

      if (typeof result === "function") {
        cleanup = result;
      } else if (result && typeof result.unmount === "function") {
        cleanup = () => result.unmount();
      }

      installations.set(moduleId, {
        puppeteer,
        cleanup,
        externallyRegistered: false
      });

      ROOT.PuppetClientCompat?.setFeatureStatus?.("ui:" + moduleId, "active");
      console.info(`[Puppet Client Features] Installed '${moduleId}'.`);

      return true;
    } catch (error) {
      ROOT.PuppetClientCompat?.setFeatureStatus?.("ui:" + moduleId, "failed", String(error && error.message || error));
      reportError(moduleId, error);
      return false;
    }
  }

  function registerModule(definition) {
    if (
      !definition ||
      typeof definition.id !== "string" ||
      !/^[a-z0-9][a-z0-9._-]*$/i.test(definition.id)
    ) {
      throw new TypeError(
        "Feature module requires a valid id."
      );
    }

    if (typeof definition.register !== "function") {
      throw new TypeError(
        "Feature module must provide register(puppeteer)."
      );
    }

    if (modules.has(definition.id)) {
      throw new Error(
        `Feature module already exists: ${definition.id}`
      );
    }

    modules.set(definition.id, definition);

    // If a puppeteer is already active, install immediately.
    if (activePuppeteer) {
      installModule(definition.id, activePuppeteer);
    }

    return () => unregisterModule(definition.id);
  }

  function unregisterModule(moduleId) {
    const id = String(moduleId);

    if (!modules.has(id)) return false;

    uninstallModule(id);
    modules.delete(id);

    console.info(`[Puppet Client Features] Unregistered '${id}'.`);

    return true;
  }

  function compose(puppeteer) {
    const target = getPuppeteer(puppeteer);

    // If switching puppeteers, clean up installations on the old one.
    if (activePuppeteer && activePuppeteer !== target) {
      for (const moduleId of [...installations.keys()]) {
        uninstallModule(moduleId);
      }
    }

    activePuppeteer = target;

    const results = [];

    for (const moduleId of modules.keys()) {
      results.push({
        id: moduleId,
        installed: installModule(moduleId, target)
      });
    }

    return results;
  }

  function getModules() {
    return [...modules.keys()];
  }

  function getInstalledModules() {
    return [...installations.entries()].map(([id, installation]) => ({
      id,
      installed: true,
      externallyRegistered: installation.externallyRegistered
    }));
  }

  function getModuleStatus(moduleId) {
    const id = String(moduleId);
    const installation = installations.get(id);

    return {
      id,
      registered: modules.has(id),
      installed: Boolean(installation),
      externallyRegistered: Boolean(
        installation?.externallyRegistered
      )
    };
  }

  function stop() {
    for (const moduleId of [...installations.keys()]) {
      uninstallModule(moduleId);
    }

    activePuppeteer = null;
  }

  const moduleApi = Object.freeze({
    registerModule,
    unregisterModule,
    compose,
    getModules,
    getInstalledModules,
    getModuleStatus,
    stop
  });

  ROOT.PuppetClientPuppeteerFeatures = moduleApi;

  // Automatically install any modules already registered.
  if (ROOT.PuppetClientPuppeteer) {
    compose(ROOT.PuppetClientPuppeteer);
  }

  console.info("[Puppet Client Features] Composer ready.");
})();
