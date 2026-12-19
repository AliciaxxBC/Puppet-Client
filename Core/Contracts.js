/* Puppet Client internal module contracts.
 * Documents and validates the public interfaces modules rely on. Validation
 * reports the module and missing member; it never substitutes fake methods.
 */
(() => {
  "use strict";
  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const CONTRACT_VERSION = 1;

  const CONTRACTS = Object.freeze({
    PuppetClientCompat: {
      required: true,
      requiredMethods: ["defineCapability", "describeCapability", "probe", "safeCall", "registerHook", "setFeatureStatus", "getFeatureStatuses", "getStats"],
      optionalMethods: ["waitForElement", "releaseHook"]
    },
    PuppetClientStorage: {
      required: true,
      requiredProps: ["key", "version"],
      requiredMethods: ["create"],
      instanceRequiredMethods: [
        "getSnapshot", "getRelationshipRecord", "saveRelationshipRecord", "saveWorldRecords",
        "getPeerRecord", "savePeerRecord", "removePeerRecord", "getAllRecords",
        "getFeatureState", "setFeatureState", "removeFeatureState",
        "getControlSettings", "setControlSettings", "getControlLibrary", "setControlLibrary",
        "getImposedControls", "getImposedControl", "saveImposedControl", "removeImposedControl", "clearImposedControls",
        "getRequestedControls", "getRequestedControl", "saveRequestedControl", "removeRequestedControl", "clearRequestedControls",
        "clearControlsForPeer", "getControlHistory", "appendControlHistory",
        "getActivityLog", "appendActivityLog", "getJournal", "appendJournal", "ackJournal", "getJournalHealth",
        "getLastControlledPeer", "setLastControlledPeer", "getPanelPositions", "setPanelPositions",
        "getMigrationStatus", "sync"
      ]
    },
    PuppetClientTransport: {
      required: true,
      requiredProps: ["protocol", "version"],
      requiredMethods: ["create", "createSession", "sendRoom", "sendBeep", "sendTargeted", "status", "stop"],
      optionalMethods: ["reinstall", "nextMessageId"]
    },
    PuppetBondEngine: {
      required: true,
      requiredProps: ["VERSION"],
      requiredMethods: [
        "createWorld", "snapshot", "hydrateWorld", "activeBond", "requestBond", "acceptRequest",
        "confirmTransaction", "prepareTransaction", "finalizeTransaction", "releaseBond",
        "reconcileAll", "reconcilePair", "authorizeCommand", "receive", "emergencyRelease",
        "getSafemode", "setSafemode", "setDomBlock", "canBlockDom"
      ],
      optionalMethods: ["setAllowForcedSpeech", "setAllowPuppeteerSafemode", "setPuppetSafemode"]
    },
    PuppetClientSession: {
      required: true,
      requiredMethods: ["create"]
    },
    PuppetClientPuppeteerCore: {
      required: true,
      requiredMethods: ["create"]
    },
    PuppetClientPuppetCore: {
      required: true,
      requiredProps: ["protocol"],
      requiredMethods: ["create"]
    },
    PuppetClientControls: {
      required: true,
      requiredProps: ["SCHEMA_VERSION"],
      requiredMethods: ["classifyCommand", "commandForControl", "createRecord", "attachRuntime", "get", "set", "sync", "resetForPeer"]
    },
    PuppetClientPuppeteerFeatures: {
      required: true,
      requiredMethods: ["registerModule", "unregisterModule", "compose", "getModules", "getInstalledModules", "stop"]
    },
    PuppetClientPuppetFeatures: {
      required: true,
      requiredMethods: ["registerModule", "unregisterModule", "compose", "getModules", "getInstalledModules", "stop"]
    },
    PuppetClientActivityLog: {
      required: false,
      requiredMethods: ["validate", "build", "describe"]
    },
    PuppetClientPuppeteer: {
      required: true,
      requiredMethods: ["registerFeature", "getFeatureIds", "attachTransport", "setIdentity"]
    },
    PuppetClientPuppet: {
      required: false,
      requiredMethods: ["registerCommand", "attachTransport", "stop"]
    }
  });

  function validateModule(name, target = ROOT) {
    const contract = CONTRACTS[name];
    if (!contract) {
      return { module: name, ok: false, required: false, missing: ["contract definition"], errors: ["Unknown module contract: " + name] };
    }
    const api = target ? target[name] : undefined;
    if (!api || typeof api !== "object") {
      return {
        module: name,
        ok: false,
        required: contract.required,
        missing: [name],
        errors: [name + " is not loaded"]
      };
    }
    const missing = [];
    for (const prop of contract.requiredProps || []) {
      if (api[prop] === undefined || api[prop] === null) missing.push(prop);
    }
    for (const method of contract.requiredMethods || []) {
      if (typeof api[method] !== "function") missing.push(method + "()");
    }
    return {
      module: name,
      ok: missing.length === 0,
      required: contract.required,
      missing,
      errors: missing.length ? [name + " is missing: " + missing.join(", ")] : []
    };
  }

  function validateInstance(contractName, instance) {
    const contract = CONTRACTS[contractName];
    if (!contract || !Array.isArray(contract.instanceRequiredMethods)) {
      return { module: contractName, ok: false, missing: ["instance contract"], errors: ["No instance contract for " + contractName] };
    }
    if (!instance || typeof instance !== "object") {
      return { module: contractName, ok: false, missing: [contractName + " instance"], errors: ["Instance is unavailable"] };
    }
    const missing = contract.instanceRequiredMethods.filter(method => typeof instance[method] !== "function");
    return {
      module: contractName + " instance",
      ok: missing.length === 0,
      missing,
      errors: missing.length ? ["Missing instance methods: " + missing.join(", ")] : []
    };
  }

  function validateAll(target = ROOT, options = {}) {
    const results = [];
    for (const name of Object.keys(CONTRACTS)) {
      const contract = CONTRACTS[name];
      if (options.loadedOnly && !target[name]) continue;
      results.push(validateModule(name, target));
    }
    const failed = results.filter(result => !result.ok && result.required).map(result => result.module);
    const optionalMissing = results.filter(result => !result.ok && !result.required).map(result => result.module);
    return {
      contractVersion: CONTRACT_VERSION,
      ok: failed.length === 0,
      failed,
      optionalMissing,
      modules: results
    };
  }

  function assertModule(name, target = ROOT) {
    const result = validateModule(name, target);
    if (!result.ok && result.required) {
      const error = new Error("Module contract failed for " + name + ": missing " + result.missing.join(", "));
      error.code = "CONTRACT_MISMATCH";
      error.module = name;
      error.missing = result.missing;
      throw error;
    }
    return result;
  }

  const api = Object.freeze({
    CONTRACT_VERSION,
    CONTRACTS: Object.freeze(Object.keys(CONTRACTS)),
    validateModule,
    validateInstance,
    validateAll,
    assertModule,
    getContract: name => CONTRACTS[name] ? JSON.parse(JSON.stringify(CONTRACTS[name])) : null
  });
  ROOT.PuppetClientContracts = api;
  console.info("[Puppet Client Contracts] Module contracts ready.");
})();
