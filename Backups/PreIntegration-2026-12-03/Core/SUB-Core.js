/* Lucy SUB Core: generic listener, command registry and request/response handling.
 * Load before SUB-Executors.js. Supply a transport implementing send/subscribe.
 */
(() => {
  "use strict";

  const ROOT = typeof window !== "undefined" ? window : globalThis;
  const PROTOCOL = "LUCY/1";

  function create(options = {}) {
    const listenerId = String(options.id || `listener-${Math.random().toString(36).slice(2, 9)}`);
    const commands = new Map();
    const controllers = new Map();
    const responseCache = new Map();
    let transport = null;
    let unsubscribe = null;
    let heartbeat = null;
    let active = true;

    function send(fields) {
      if (!active || !transport) return false;
      return transport.send({ protocol: PROTOCOL, from: listenerId, sentAt: Date.now(), ...fields });
    }

    function respond(request, status, result, error) {
      send({
        kind: "response", to: String(request.from), requestId: request.requestId,
        feature: request.feature || "", command: request.command,
        status, result: result === undefined ? null : result,
        error: error || null
      });
    }

    async function runCommand(packet) {
      const requestId = String(packet.requestId || "");
      if (!requestId) return;
      const cacheKey = `${packet.from}:${requestId}`;
      if (responseCache.has(cacheKey)) {
        send(responseCache.get(cacheKey));
        return;
      }
      const command = String(packet.command || "");
      const handler = commands.get(command);
      if (!handler) {
        const reply = { protocol: PROTOCOL, kind: "response", from: listenerId, to: String(packet.from), requestId, feature: packet.feature || "", command, status: "unsupported", result: null, error: { code: "UNKNOWN_COMMAND", message: `No handler is registered for '${command}'.` } };
        responseCache.set(cacheKey, reply); send(reply); return;
      }
      const controller = controllers.get(String(packet.from));
      if (!controller) return;
      try {
        const value = await handler(packet.payload ?? {}, Object.freeze({
          controllerId: String(packet.from), listenerId, feature: packet.feature || "",
          command, requestId, metadata: { ...controller.metadata },
          respond: (status, result, error) => respond(packet, status, result, error)
        }));
        const reply = { protocol: PROTOCOL, kind: "response", from: listenerId, to: String(packet.from), requestId, feature: packet.feature || "", command, status: "ok", result: value === undefined ? null : value, error: null };
        responseCache.set(cacheKey, reply); send(reply);
      } catch (error) {
        const reply = { protocol: PROTOCOL, kind: "response", from: listenerId, to: String(packet.from), requestId, feature: packet.feature || "", command, status: "error", result: null, error: { code: "EXECUTION_ERROR", message: error instanceof Error ? error.message : "Command execution failed." } };
        responseCache.set(cacheKey, reply); send(reply);
      }
      while (responseCache.size > (options.responseCacheSize || 100)) responseCache.delete(responseCache.keys().next().value);
    }

    function receive(packet) {
      if (!active || !packet || packet.protocol !== PROTOCOL || typeof packet.kind !== "string") return;
      if (packet.to && String(packet.to) !== listenerId) return;
      const sender = String(packet.from || "");
      if (!sender || sender === listenerId) return;
      if (packet.kind === "hello" && packet.metadata?.role === "controller") {
        controllers.set(sender, { id: sender, label: packet.label || sender, metadata: packet.metadata || {}, lastSeen: Date.now() });
        send({ kind: "hello", to: sender, label: options.label || "Lucy Listener", metadata: { role: "listener", ...(options.metadata || {}) } });
      } else if (packet.kind === "presence" && packet.metadata?.role === "controller") {
        const previous = controllers.get(sender) || { id: sender, label: packet.label || sender, metadata: packet.metadata || {} };
        controllers.set(sender, { ...previous, lastSeen: Date.now() });
      } else if (packet.kind === "goodbye" && controllers.has(sender)) {
        controllers.delete(sender);
      } else if (packet.kind === "command" && controllers.has(sender)) {
        void runCommand(packet);
      }
    }

    function attachTransport(nextTransport) {
      if (unsubscribe) unsubscribe();
      transport = nextTransport || null;
      unsubscribe = null;
      if (transport) {
        if (typeof transport.send !== "function" || typeof transport.subscribe !== "function") throw new TypeError("Transport must provide send(packet) and subscribe(handler).");
        unsubscribe = transport.subscribe(receive);
        send({ kind: "hello", label: options.label || "Lucy Listener", metadata: { role: "listener", ...(options.metadata || {}) } });
      }
    }

    function registerCommand(name, handler, metadata = {}) {
      if (typeof name !== "string" || !/^[a-z0-9][a-z0-9._-]*$/i.test(name)) throw new TypeError("Command name must use letters, numbers, dot, underscore or hyphen.");
      if (typeof handler !== "function") throw new TypeError("Command handler must be a function.");
      if (commands.has(name)) throw new Error(`Command already registered: ${name}`);
      commands.set(name, handler);
      return () => commands.delete(name);
    }

    function unregisterCommand(name) { return commands.delete(String(name)); }
    function announce() { return send({ kind: "presence", label: options.label || "Lucy Listener", metadata: { role: "listener", ...(options.metadata || {}) } }); }

    function stop() {
      if (!active) return;
      send({ kind: "goodbye", metadata: { role: "listener" } });
      active = false;
      if (heartbeat) clearInterval(heartbeat);
      if (unsubscribe) unsubscribe();
      commands.clear(); controllers.clear(); responseCache.clear();
      if (ROOT.LucySUB === api) delete ROOT.LucySUB;
    }

    const api = Object.freeze({
      id: listenerId,
      protocol: PROTOCOL,
      registerCommand,
      unregisterCommand,
      getCommands: () => [...commands.keys()],
      getControllers: () => [...controllers.values()].map(item => ({ ...item, metadata: { ...item.metadata } })),
      attachTransport,
      announce,
      stop
    });

    if (options.transport) attachTransport(options.transport);
    heartbeat = setInterval(() => {
      const cutoff = Date.now() - (options.controllerTimeoutMs || 35000);
      for (const [id, controller] of controllers) if (controller.lastSeen < cutoff) controllers.delete(id);
      announce();
    }, options.heartbeatMs || 10000);
    return api;
  }

  ROOT.LucySUBCore = Object.freeze({ create, protocol: PROTOCOL });
})();
