/* Puppet Client PUPPET Features: central puppet-side feature composer.
 *
 * Load after PUPPET/Core/PUPPET-Core.js and before individual PUPPET feature modules.
 * Modules register with:
 *   window.PuppetClientPuppetFeatures.registerModule({
 *     id: "example",
 *     dependencies: ["other-module"],
 *     register(puppet) { return puppet.registerCommand(...); }
 *   });
 *
 * Dependencies are installed first, in a deterministic topological order.
 * A module is never installed when a declared dependency is missing, failed
 * or part of a cycle. The affected module is reported with the real reason;
 * unrelated modules still install.
 */
(() => {
  "use strict";

  const ROOT = window;
  const MODULE_ID = /^[a-z0-9][a-z0-9._-]*$/i;
  const modules = new Map();
  const installations = new Map();
  const failures = new Map();
  let activeListener = null;

  function getListener(puppet) {
    const target = puppet || ROOT.PuppetClientPuppet;
    if (!target || typeof target.registerCommand !== "function") {
      throw new Error("A valid Puppet Client PUPPET puppet is required.");
    }
    return target;
  }

  function errorDetail(error) {
    return String(error && error.message || error);
  }

  function normalizeDependencies(definition) {
    if (definition.dependencies === undefined) return [];
    if (!Array.isArray(definition.dependencies)) {
      throw new TypeError("Feature module dependencies must be an array of module ids.");
    }
    const seen = new Set();
    for (const dependency of definition.dependencies) {
      if (typeof dependency !== "string" || !MODULE_ID.test(dependency)) {
        throw new TypeError("Feature module dependency must be a valid module id.");
      }
      if (dependency === definition.id) {
        throw new TypeError("Feature module cannot depend on itself: " + dependency);
      }
      if (seen.has(dependency)) {
        throw new TypeError("Feature module lists a duplicate dependency: " + dependency);
      }
      seen.add(dependency);
    }
    return [...seen];
  }

  function reportFailure(id, detail) {
    failures.set(id, detail);
    ROOT.PuppetClientCompat?.setFeatureStatus?.("puppet:" + id, "failed", detail);
    console.error(`[Puppet Client PUPPET Features] Failed to install '${id}': ${detail}`);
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

    for (const dependency of definition.dependencies) {
      if (!installations.has(dependency) ||
          installations.get(dependency).puppet !== puppet) {
        reportFailure(id, `Feature module '${id}' requires module '${dependency}', which is not installed.`);
        return false;
      }
    }

    try {
      const result = definition.register(puppet);
      let cleanup = null;

      if (typeof result === "function") {
        cleanup = result;
      } else if (result && typeof result.unmount === "function") {
        cleanup = () => result.unmount();
      }

      installations.set(id, { puppet, cleanup });
      failures.delete(id);
      ROOT.PuppetClientCompat?.setFeatureStatus?.("puppet:" + id, "active");
      console.info(`[Puppet Client PUPPET Features] Installed '${id}'.`);
      return true;
    } catch (error) {
      reportFailure(id, errorDetail(error));
      return false;
    }
  }

  // Resolve the deterministic dependency order once per compose. Unknown
  // dependencies and cycles fail only the modules that depend on them.
  function resolveOrder() {
    const order = [];
    const orderErrors = new Map();
    const visited = new Set();
    const visiting = [];

    function visit(id) {
      if (visited.has(id)) return true;
      if (orderErrors.has(id)) return false;
      const cycleIndex = visiting.indexOf(id);
      if (cycleIndex !== -1) {
        const cycle = visiting.slice(cycleIndex).concat(id);
        orderErrors.set(id, "Circular feature dependency: " + cycle.join(" -> ") + ".");
        return false;
      }
      const definition = modules.get(id);
      if (!definition) return false;

      visiting.push(id);
      let ok = true;
      for (const dependency of definition.dependencies) {
        if (!modules.has(dependency)) {
          orderErrors.set(id, `Feature module '${id}' requires missing module '${dependency}'.`);
          ok = false;
          continue;
        }
        if (!visit(dependency)) {
          if (!orderErrors.has(id)) {
            orderErrors.set(id, `Feature module '${id}' requires '${dependency}', which cannot be installed.`);
          }
          ok = false;
        }
      }
      visiting.pop();
      if (ok) {
        visited.add(id);
        order.push(id);
      }
      return ok;
    }

    for (const id of modules.keys()) visit(id);
    return { order, orderErrors };
  }

  function registerModule(definition) {
    if (!definition || typeof definition.id !== "string" ||
        !MODULE_ID.test(definition.id)) {
      throw new TypeError("Feature module requires a valid id.");
    }
    if (typeof definition.register !== "function") {
      throw new TypeError("Feature module must provide register(puppet).");
    }
    if (modules.has(definition.id)) {
      throw new Error(`Feature module already exists: ${definition.id}`);
    }

    const dependencies = normalizeDependencies(definition);
    modules.set(definition.id, { ...definition, dependencies });
    failures.delete(definition.id);
    if (activeListener) compose(activeListener);
    return () => unregisterModule(definition.id);
  }

  function unregisterModule(moduleId) {
    const id = String(moduleId);
    if (!modules.has(id)) return false;
    uninstallModule(id);
    modules.delete(id);
    failures.delete(id);
    return true;
  }

  function compose(puppet) {
    const target = getListener(puppet);

    if (activeListener && activeListener !== target) {
      // Remove dependents before the modules they depend on.
      for (const id of [...installations.keys()].reverse()) uninstallModule(id);
    }

    activeListener = target;
    const { order, orderErrors } = resolveOrder();
    const outcomes = new Map();

    for (const [id, detail] of orderErrors.entries()) {
      reportFailure(id, detail);
      outcomes.set(id, { installed: false, error: detail });
    }

    for (const id of order) {
      const definition = modules.get(id);
      const failedDependency = definition.dependencies.find(dependency =>
        !installations.has(dependency) ||
        installations.get(dependency).puppet !== target
      );
      if (failedDependency) {
        const detail = `Feature module '${id}' requires '${failedDependency}', which is not installed.`;
        reportFailure(id, detail);
        outcomes.set(id, { installed: false, error: detail });
        continue;
      }
      const installed = installModule(id, target);
      outcomes.set(id, installed
        ? { installed: true }
        : { installed: false, error: failures.get(id) || "Installation failed." });
    }

    return [...modules.keys()].map(id => ({ id, ...outcomes.get(id) }));
  }

  function stop() {
    // Remove dependents before the modules they depend on.
    for (const id of [...installations.keys()].reverse()) uninstallModule(id);
    activeListener = null;
    failures.clear();
  }

  ROOT.PuppetClientPuppetFeatures = Object.freeze({
    registerModule,
    unregisterModule,
    compose,
    getModules: () => [...modules.keys()],
    getInstalledModules: () => [...installations.keys()],
    getModuleFailures: () => Object.fromEntries(failures),
    stop
  });

  console.info("[Puppet Client PUPPET Features] Composer ready.");
})();
