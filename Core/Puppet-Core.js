

/* Puppet Client Puppet Core: generic puppet, command registry and request/response handling.
 * Load before the feature executor modules. Supply a transport implementing send/subscribe.
 */
(() => {
  "use strict";

  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const PROTOCOL = "PUPPET/1";
  const MESSAGE_VERSION = 1;

  function create(options = {}) {
    const puppetId = String(
      options.id || `puppet-${Math.random().toString(36).slice(2, 9)}`
    );

    const commands = new Map();
    const puppeteers = new Map();
    const presenceProviders = new Set();
    const responseCache = new Map();
    const inFlight = new Map();

    let transport = null;
    let unsubscribe = null;
    let active = true;
    const authorizePuppeteer = typeof options.authorizePuppeteer === "function"
      ? options.authorizePuppeteer : () => false;

    function puppeteerIsAuthorized(memberNumber) {
      try { return authorizePuppeteer(String(memberNumber)) === true; }
      catch (error) {
        console.warn("[Puppet Client] Puppeteer authorization check failed closed.", error);
        return false;
      }
    }

    function presenceSnapshot() {
      const merged = {};
      for (const provider of [...presenceProviders]) {
        try {
          const value = provider();
          if (value && typeof value === "object" && !Array.isArray(value)) {
            Object.assign(merged, value);
          }
        } catch (error) {
          console.warn("[Puppet Client Puppet] Presence provider failed.", error);
        }
      }
      return merged;
    }

    function announcePresence(metadata, targetRaw) {
      const target = String(targetRaw ?? "");
      if (!/^[1-9][0-9]*$/.test(target)) return false;
      if (!puppeteerIsAuthorized(target)) return false;
      const extra = metadata && typeof metadata === "object" && !Array.isArray(metadata)
        ? metadata : {};
      return send({
        kind: "presence",
        to: target,
        metadata: { ...presenceSnapshot(), ...extra }
      });
    }

    function registerPresenceProvider(provider) {
      if (typeof provider !== "function") {
        throw new TypeError("Presence provider must be a function.");
      }
      presenceProviders.add(provider);
      for (const id of puppeteers.keys()) announcePresence({}, id);
      return () => presenceProviders.delete(provider);
    }

    const responseCacheSize = Math.max(
      1,
      Math.floor(Number(options.responseCacheSize) || 100)
    );

    function send(fields) {
      if (!active || !transport) return false;

      try {
        return transport.send({
          ...fields,
          protocol: PROTOCOL,
          version: MESSAGE_VERSION,
          from: puppetId,
          sentAt: Date.now()
        });
      } catch (error) {
        console.warn("[Puppet Client Puppet] Transport send failed:", error);
        return false;
      }
    }

    function trimResponseCache() {
      while (responseCache.size > responseCacheSize) {
        const oldestKey = responseCache.keys().next().value;
        responseCache.delete(oldestKey);
      }
    }

    function createResponse(request, status, result, error) {
      return {
        protocol: PROTOCOL,
        version: MESSAGE_VERSION,
        kind: "response",
        from: puppetId,
        to: String(request.from),
        requestId: String(request.requestId),
        feature: request.feature || "",
        command: String(request.command || ""),
        status,
        result: result === undefined ? null : result,
        error: error || null
      };
    }

    function cacheAndSend(cacheKey, reply) {
      responseCache.set(cacheKey, reply);
      trimResponseCache();
      return send(reply);
    }

    async function executeCommand(packet, cacheKey) {
      const sender = String(packet.from);
      const requestId = String(packet.requestId);
      const command = String(packet.command || "");
      const feature = packet.feature || "";
      const handler = commands.get(command);
      const puppeteer = puppeteers.get(sender);

      if (!puppeteer) return;
      if (!puppeteerIsAuthorized(sender)) {
        puppeteers.delete(sender);
        return;
      }

      if (!handler) {
        const reply = createResponse(
          packet,
          "unsupported",
          null,
          {
            code: "UNKNOWN_COMMAND",
            message: `No handler is registered for '${command}'.`
          }
        );

        cacheAndSend(cacheKey, reply);
        return;
      }

      let responded = false;
      let respondedStatus = null;

      function respond(status, result, error) {
        if (responded || !active) return false;

        responded = true;
        respondedStatus = status || "ok";

        const reply = createResponse(
          packet,
          status || "ok",
          result,
          error
        );

        cacheAndSend(cacheKey, reply);
        return true;
      }

      const context = Object.freeze({
        puppeteerId: sender,
        puppetId,
        feature,
        command,
        requestId,
        metadata: { ...puppeteer.metadata },
        respond
      });

      try {
        const value = await handler(packet.payload ?? {}, context);
        try {
          persistCommandState(command, packet.payload ?? {});
        } catch (error) {
          respond("error", null, {
            code: "PERSISTENCE_FAILED",
            message: "The command ran, but its settings could not be saved to the Puppet account."
          });
          console.error("[Puppet Client] Feature-state persistence failed.", error);
          return;
        }

        if (presenceProviders.size) {
          announcePresence({}, sender);
        }

        // A handler may respond manually. Do not send a second response.
        if (!responded) {
          respond("ok", value);
        }
        // Observational activity logging only; it never changes the command.
        if (respondedStatus === "ok") {
          try {
            ROOT.PuppetBondSession?.recordControlActivity?.({
              actorId: sender,
              action: command,
              requestId: packet.requestId,
              ok: true
            });
          } catch (error) {
            console.warn("[Puppet Client] Control activity could not be logged.", error);
          }
        }
      } catch (error) {
        // If the handler already responded, do not send another response.
        if (!responded) {
          respond(
            "error",
            null,
            {
              code: "EXECUTION_ERROR",
              message: error instanceof Error
                ? error.message
                : "Command execution failed."
            }
          );
        }
      }
    }

    async function runCommand(packet) {
      const requestId =
        typeof packet.requestId === "string" ||
        typeof packet.requestId === "number"
          ? String(packet.requestId)
          : "";

      if (!requestId) return;

      const sender = String(packet.from || "");
      if (!sender || !puppeteers.has(sender) || !puppeteerIsAuthorized(sender)) {
        if (sender) puppeteers.delete(sender);
        return;
      }

      const cacheKey = `${sender}:${requestId}`;

      // A completed request is answered from cache, not executed again.
      if (responseCache.has(cacheKey)) {
        send(responseCache.get(cacheKey));
        return;
      }

      // A request already being processed must not execute a second time.
      if (inFlight.has(cacheKey)) return;

      // Schedule execution after recording the in-flight request.
      const task = Promise.resolve().then(() =>
        executeCommand(packet, cacheKey)
      );

      inFlight.set(cacheKey, task);

      try {
        await task;
      } catch (error) {
        console.error("[Puppet Client Puppet] Unexpected command processing error:", error);
      } finally {
        if (inFlight.get(cacheKey) === task) {
          inFlight.delete(cacheKey);
        }
      }
    }

    function receive(packet) {
      if (!active || !packet || packet.protocol !== PROTOCOL ||
          packet.version !== MESSAGE_VERSION || packet.kind !== "command") return;
      if (packet.to && String(packet.to) !== puppetId) return;
      const sender = String(packet.from || "");
      if (!sender || sender === puppetId) return;
      if (!puppeteerIsAuthorized(sender)) {
        puppeteers.delete(sender);
        return;
      }
      puppeteers.set(sender, { id: sender, label: sender, metadata: {}, lastSeen: Date.now() });
      void runCommand(packet);
    }

    function attachTransport(nextTransport) {
      if (nextTransport !== null && nextTransport !== undefined) {
        if (typeof nextTransport.send !== "function" ||
            typeof nextTransport.subscribe !== "function") {
          throw new TypeError("Transport must provide send(packet) and subscribe(handler).");
        }
      }
      let nextUnsubscribe = null;
      if (nextTransport) {
        nextUnsubscribe = nextTransport.subscribe(receive);
        if (typeof nextUnsubscribe !== "function") {
          throw new TypeError("Transport subscribe(handler) must return an unsubscribe function.");
        }
      }
      if (unsubscribe) {
        try { unsubscribe(); }
        catch (error) { console.warn("[Puppet Client Puppet] Previous transport unsubscribe failed:", error); }
      }
      transport = nextTransport || null;
      unsubscribe = nextUnsubscribe;
      return true;
    }

    function registerCommand(name, handler, metadata = {}) {
      if (
        typeof name !== "string" ||
        !/^[a-z0-9][a-z0-9._-]*$/i.test(name)
      ) {
        throw new TypeError(
          "Command name must use letters, numbers, dot, underscore or hyphen."
        );
      }

      if (typeof handler !== "function") {
        throw new TypeError("Command handler must be a function.");
      }

      if (commands.has(name)) {
        throw new Error(`Command already registered: ${name}`);
      }

      commands.set(name, handler);

      return () => commands.delete(name);
    }

    function unregisterCommand(name) {
      return commands.delete(String(name));
    }

    function persistCommandState(command, payload) {
      const store = ROOT.PuppetClientAccountStore;
      if (!store) return;
      const featureId = String(command).split(".")[0];
      if (!featureId || featureId === "textOverlay") return;
      if (String(command).endsWith(".set")) {
        store.setFeatureState(featureId, {
          command: String(command),
          payload
        });
      } else if (String(command).endsWith(".clear")) {
        store.removeFeatureState(featureId);
      }
    }

    async function restorePersistedCommands() {
      const store = ROOT.PuppetClientAccountStore;
      if (!store || typeof store.getSnapshot !== "function") return [];
      const features = store.getSnapshot().features || {};
      const restored = [];
      for (const [featureId, saved] of Object.entries(features)) {
        if (featureId === "text-overlay" || !saved ||
            typeof saved.command !== "string" ||
            !commands.has(saved.command) ||
            !saved.command.endsWith(".set")) continue;
        const handler = commands.get(saved.command);
        const context = Object.freeze({
          puppeteerId: null,
          puppetId,
          feature: featureId,
          command: saved.command,
          requestId: "restore",
          metadata: {},
          isRestore: true,
          respond: () => false
        });
        try {
          await handler(clonePayload(saved.payload), context);
          restored.push(featureId);
        } catch (error) {
          console.warn("[Puppet Client] Could not restore Puppet feature state '" + featureId + "'.", error);
        }
      }
      return restored;
    }

    function clonePayload(value) {
      try { return JSON.parse(JSON.stringify(value)); }
      catch { return null; }
    }

    function stop() {
      if (!active) return;
      active = false;
      if (unsubscribe) {
        try { unsubscribe(); }
        catch (error) { console.warn("[Puppet Client Puppet] Transport unsubscribe failed:", error); }
      }
      unsubscribe = null;
      transport = null;
      commands.clear();
      puppeteers.clear();
      presenceProviders.clear();
      responseCache.clear();
      inFlight.clear();
      if (ROOT.PuppetClientPuppet === api) delete ROOT.PuppetClientPuppet;
    }

    const api = Object.freeze({
      id: puppetId,
      protocol: PROTOCOL,
      registerCommand,
      unregisterCommand,
      registerPresenceProvider,
      announce: announcePresence,
      getPresence: presenceSnapshot,
      getCommands: () => [...commands.keys()],
      getPuppeteers: () =>
        [...puppeteers.values()].map(item => ({
          ...item,
          metadata: { ...item.metadata }
        })),
      attachTransport,
      restorePersistedCommands,
      stop
    });

    if (options.transport) {
      attachTransport(options.transport);
    }

    return api;
  }

  ROOT.PuppetClientPuppetCore = Object.freeze({
    create,
    protocol: PROTOCOL
  });
})();
