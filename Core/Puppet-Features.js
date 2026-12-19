/* Puppet Client PUPPET Features: central puppet-side feature composer.
 *
 * Load after PUPPET/Core/PUPPET-Core.js and before individual PUPPET feature modules.
 * Modules register with:
 *   window.PuppetClientPuppetFeatures.registerModule({
 *     id: "example",
 *     register(puppet) { return puppet.registerCommand(...); }
 *   });
 */
(() => {
  "use strict";

  const ROOT = window;
  const modules = new Map();
  const installations = new Map();
  let activeListener = null;

  function getListener(puppet) {
    const target = puppet || ROOT.PuppetClientPuppet;
    if (!target || typeof target.registerCommand !== "function") {
      throw new Error("A valid Puppet Client PUPPET puppet is required.");
    }
    return target;
  }

  function uninstallModule(id) {
    const installed = installations.get(id);
    if (!installed) return false;

    installations.delete(id);
    try {
      installed.cleanup?.();
    } catch (error) {
      console.error(`[Puppet Client PUPPET Features] Cleanup failed for '${id}':`, error);
    }
    ROOT.PuppetClientCompat?.setFeatureStatus?.("puppet:" + id, "stopped");
    return true;
  }

  function installModule(id, puppet) {
    const definition = modules.get(id);
    if (!definition) return false;

    const current = installations.get(id);
    if (current?.puppet === puppet) return true;
    if (current) uninstallModule(id);

    try {
      const result = definition.register(puppet);
      let cleanup = null;

      if (typeof result === "function") {
        cleanup = result;
      } else if (result && typeof result.unmount === "function") {
        cleanup = () => result.unmount();
      }

      installations.set(id, { puppet, cleanup });
      ROOT.PuppetClientCompat?.setFeatureStatus?.("puppet:" + id, "active");
      console.info(`[Puppet Client PUPPET Features] Installed '${id}'.`);
      return true;
    } catch (error) {
      ROOT.PuppetClientCompat?.setFeatureStatus?.("puppet:" + id, "failed", String(error && error.message || error));
      console.error(`[Puppet Client PUPPET Features] Failed to install '${id}':`, error);
      return false;
    }
  }

  function registerModule(definition) {
    if (!definition || typeof definition.id !== "string" ||
        !/^[a-z0-9][a-z0-9._-]*$/i.test(definition.id)) {
      throw new TypeError("Feature module requires a valid id.");
    }
    if (typeof definition.register !== "function") {
      throw new TypeError("Feature module must provide register(puppet).");
    }
    if (modules.has(definition.id)) {
      throw new Error(`Feature module already exists: ${definition.id}`);
    }

    modules.set(definition.id, definition);
    if (activeListener) installModule(definition.id, activeListener);
    return () => unregisterModule(definition.id);
  }

  function unregisterModule(moduleId) {
    const id = String(moduleId);
    if (!modules.has(id)) return false;
    uninstallModule(id);
    modules.delete(id);
    return true;
  }

  function compose(puppet) {
    const target = getListener(puppet);

    if (activeListener && activeListener !== target) {
      for (const id of [...installations.keys()]) uninstallModule(id);
    }

    activeListener = target;
    return [...modules.keys()].map(id => ({
      id,
      installed: installModule(id, target)
    }));
  }

  function stop() {
    for (const id of [...installations.keys()]) uninstallModule(id);
    activeListener = null;
  }

  ROOT.PuppetClientPuppetFeatures = Object.freeze({
    registerModule,
    unregisterModule,
    compose,
    getModules: () => [...modules.keys()],
    getInstalledModules: () => [...installations.keys()],
    stop
  });

  console.info("[Puppet Client PUPPET Features] Composer ready.");
})();
