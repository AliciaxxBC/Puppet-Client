

/* Puppet Client Puppet Core: generic listener, command registry and request/response handling.
 * Load before SUB-Executors.js. Supply a transport implementing send/subscribe.
 */
(() => {
  "use strict";

  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const PROTOCOL = "PUPPET/1";
  const MESSAGE_VERSION = 1;

  function create(options = {}) {
    const listenerId = String(
      options.id || `listener-${Math.random().toString(36).slice(2, 9)}`
    );

    const commands = new Map();
    const controllers = new Map();
    const responseCache = new Map();
    const inFlight = new Map();
    const presenceProviders = new Set();

    let transport = null;
    let unsubscribe = null;
    let heartbeat = null;
    let active = true;
    const authorizeController = typeof options.authorizeController === "function"
      ? options.authorizeController : () => false;

    function controllerIsAuthorized(memberNumber) {
      try { return authorizeController(String(memberNumber)) === true; }
      catch (error) {
        console.warn("[Puppet Client] Controller authorization check failed closed.", error);
        return false;
      }
    }

    const heartbeatMs = Math.max(1000, Number(options.heartbeatMs) || 10000);
    const controllerTimeoutMs = Math.max(
      heartbeatMs,
      Number(options.controllerTimeoutMs) || 35000
    );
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
          from: listenerId,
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

    function getPresenceMetadata() {
      const metadata = {};
      for (const provider of [...presenceProviders]) {
        try {
          const value = provider();
          if (value && typeof value === "object" && !Array.isArray(value)) {
            Object.assign(metadata, value);
          }
        } catch (error) {
          console.warn("[Puppet Client Puppet] Presence metadata provider failed:", error);
        }
      }
      return metadata;
    }

    function registerPresenceProvider(provider) {
      if (typeof provider !== "function") {
        throw new TypeError("Presence metadata provider must be a function.");
      }
      presenceProviders.add(provider);
      return () => presenceProviders.delete(provider);
    }

    function createResponse(request, status, result, error) {
      return {
        protocol: PROTOCOL,
        version: MESSAGE_VERSION,
        kind: "response",
        from: listenerId,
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
      const controller = controllers.get(sender);

      if (!controller) return;
      if (!controllerIsAuthorized(sender)) {
        controllers.delete(sender);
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

      function respond(status, result, error) {
        if (responded || !active) return false;

        responded = true;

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
        controllerId: sender,
        listenerId,
        feature,
        command,
        requestId,
        metadata: { ...controller.metadata },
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

        // A handler may respond manually. Do not send a second response.
        if (!responded) {
          respond("ok", value);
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
      if (!sender || !controllers.has(sender) || !controllerIsAuthorized(sender)) {
        if (sender) controllers.delete(sender);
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
      if (
        !active ||
        !packet ||
        packet.protocol !== PROTOCOL ||
        packet.version !== MESSAGE_VERSION ||
        typeof packet.kind !== "string"
      ) {
        return;
      }

      if (packet.to && String(packet.to) !== listenerId) return;

      const sender = String(packet.from || "");

      if (!sender || sender === listenerId) return;

      if (
        packet.kind === "hello" &&
        packet.metadata?.role === "puppeteer"
      ) {
        if (!controllerIsAuthorized(sender)) {
          controllers.delete(sender);
          return;
        }
        controllers.set(sender, {
          id: sender,
          label: packet.label || sender,
          metadata: { ...packet.metadata },
          lastSeen: Date.now()
        });

        send({
          kind: "hello",
          to: sender,
          label: options.label || "Puppet",
          metadata: {
            ...(options.metadata || {}),
            ...getPresenceMetadata(),
            role: "puppet"
          }
        });

        return;
      }

      if (
        packet.kind === "presence" &&
        packet.metadata?.role === "puppeteer"
      ) {
        if (!controllerIsAuthorized(sender)) {
          controllers.delete(sender);
          return;
        }
        const previous = controllers.get(sender);

        controllers.set(sender, {
          id: sender,
          label: packet.label || previous?.label || sender,
          metadata: {
            ...(previous?.metadata || {}),
            ...packet.metadata
          },
          lastSeen: Date.now()
        });

        return;
      }

      if (
        packet.kind === "goodbye" &&
        controllers.has(sender)
      ) {
        controllers.delete(sender);
        return;
      }

      if (packet.kind === "command" && controllers.has(sender)) {
        if (!controllerIsAuthorized(sender)) {
          controllers.delete(sender);
          return;
        }
        void runCommand(packet);
      }
    }

    function stopHeartbeat() {
      if (heartbeat !== null) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
    }

    function startHeartbeat() {
      stopHeartbeat();

      if (!active || !transport) return;

      heartbeat = setInterval(() => {
        if (!active || !transport) return;

        const cutoff = Date.now() - controllerTimeoutMs;

        for (const [id, controller] of controllers) {
          if (!controllerIsAuthorized(id) || controller.lastSeen < cutoff) {
            controllers.delete(id);
          }
        }

        announce();
      }, heartbeatMs);
    }

    function attachTransport(nextTransport) {
      // Validate before disturbing the currently attached transport.
      if (nextTransport !== null && nextTransport !== undefined) {
        if (
          typeof nextTransport.send !== "function" ||
          typeof nextTransport.subscribe !== "function"
        ) {
          throw new TypeError(
            "Transport must provide send(packet) and subscribe(handler)."
          );
        }
      }

      let nextUnsubscribe = null;

      if (nextTransport) {
        nextUnsubscribe = nextTransport.subscribe(receive);

        if (typeof nextUnsubscribe !== "function") {
          throw new TypeError(
            "Transport subscribe(handler) must return an unsubscribe function."
          );
        }
      }

      stopHeartbeat();

      if (unsubscribe) {
        try {
          unsubscribe();
        } catch (error) {
          console.warn("[Puppet Client Puppet] Previous transport unsubscribe failed:", error);
        }
      }

      transport = nextTransport || null;
      unsubscribe = nextUnsubscribe;

      if (transport) {
        send({
          kind: "hello",
          label: options.label || "Puppet",
          metadata: {
            ...(options.metadata || {}),
            ...getPresenceMetadata(),
            role: "puppet"
          }
        });

        startHeartbeat();
      }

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
          controllerId: null,
          listenerId,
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

    function announce(extraMetadata = {}, targetControllerId = null) {
      if (
        !extraMetadata ||
        typeof extraMetadata !== "object" ||
        Array.isArray(extraMetadata)
      ) {
        throw new TypeError("Presence metadata must be an object.");
      }

      let target = null;
      if (targetControllerId !== null && targetControllerId !== undefined) {
        target = String(targetControllerId).trim();
        if (!target || !controllers.has(target)) return false;
      }

      return send({
        kind: "presence",
        ...(target ? { to: target } : {}),
        label: options.label || "Puppet",
        metadata: {
          role: "puppet",
          ...(options.metadata || {}),
          ...extraMetadata
        }
      });
    }

    function stop() {
      if (!active) return;

      // Send goodbye while the transport is still active.
      send({
        kind: "goodbye",
        metadata: { role: "puppet" }
      });

      active = false;

      stopHeartbeat();

      if (unsubscribe) {
        try {
          unsubscribe();
        } catch (error) {
          console.warn("[Puppet Client Puppet] Transport unsubscribe failed:", error);
        }
      }

      unsubscribe = null;
      transport = null;

      commands.clear();
      controllers.clear();
      presenceProviders.clear();
      responseCache.clear();
      inFlight.clear();

      if (ROOT.LucySUB === api) {
        delete ROOT.LucySUB;
      }
    }

    const api = Object.freeze({
      id: listenerId,
      protocol: PROTOCOL,
      registerCommand,
      unregisterCommand,
      registerPresenceProvider,
      getCommands: () => [...commands.keys()],
      getControllers: () =>
        [...controllers.values()].map(item => ({
          ...item,
          metadata: { ...item.metadata }
        })),
      attachTransport,
      announce,
      restorePersistedCommands,
      stop
    });

    if (options.transport) {
      attachTransport(options.transport);
    }

    return api;
  }

  ROOT.LucySUBCore = Object.freeze({
    create,
    protocol: PROTOCOL
  });
})();
