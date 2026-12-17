
(() => {
  "use strict";

  const KEY = "__LUCY_SUB_V3__";
  if (window[KEY]) window[KEY].stop();

  const PROTOCOL = "LUCY3";
  const CONTENT = "LUCY_DOMSUB_V3";
  const VERSION = "3.0.0";
  const SELF = Number(window.Player?.MemberNumber);

  if (!SELF || typeof window.ServerSend !== "function" ||
      typeof window.ChatRoomMessage !== "function") {
    console.error("[LUCY SUB] Join a Bondage Club room first.");
    return;
  }

  const knownDoms = new Map();
  const handlers = new Map();
  let active = true;
  let timer = null;

  // Shared local message bus. Allows this SUB to communicate with
  // a DOM script running in the same browser session.
  function getBus() {
    if (window.__LUCY_BUS_V3__) return window.__LUCY_BUS_V3__;

    const original = window.ChatRoomMessage;
    const listeners = new Set();

    const bus = {
      listeners,

      add(callback) {
        listeners.add(callback);
        return () => {
          listeners.delete(callback);
          if (!listeners.size) {
            if (window.ChatRoomMessage === bus.wrapper) {
              window.ChatRoomMessage = original;
            }
            delete window.__LUCY_BUS_V3__;
          }
        };
      },

      local(packet, target) {
        if (target !== null && target !== SELF) return;
        const data = {
          Content: CONTENT,
          Type: "Hidden",
          Sender: SELF,
          Dictionary: packet
        };
        for (const callback of [...listeners]) {
          try { callback(data); } catch (error) {
            console.error("[LUCY BUS]", error);
          }
        }
      },

      wrapper: null
    };

    bus.wrapper = function (...args) {
      const result = original.apply(this, args);
      const data = args[0];

      for (const callback of [...listeners]) {
        try { callback(data); } catch (error) {
          console.error("[LUCY BUS]", error);
        }
      }

      return result;
    };

    window.__LUCY_BUS_V3__ = bus;
    window.ChatRoomMessage = bus.wrapper;
    return bus;
  }

  const bus = getBus();
  const removeBusListener = bus.add(handleMessage);

  function inRoom() {
    return typeof window.ServerPlayerIsInChatRoom !== "function" ||
      window.ServerPlayerIsInChatRoom();
  }

  function send(type, message = {}, target = null) {
    if (!active || !inRoom()) return false;

    const packet = {
      protocol: PROTOCOL,
      type,
      message
    };

    // Local delivery for same-browser testing.
    bus.local(packet, target);

    // Normal Bondage Club room transport.
    window.ServerSend("ChatRoomChat", {
      Content: CONTENT,
      Type: "Hidden",
      Target: target,
      Dictionary: packet
    });

    return true;
  }

  function announce() {
    send("hello", {
      role: "sub",
      version: VERSION
    });
  }

  function respond(memberNumber, text, status = "ok", requestId = null) {
    send("response", {
      text,
      status,
      requestId
    }, memberNumber);
  }

  function handleMessage(data) {
    if (!active || !data || data.Content !== CONTENT ||
        data.Type !== "Hidden" || !data.Dictionary) return;

    const packet = data.Dictionary;
    const sender = Number(data.Sender);

    if (packet.protocol !== PROTOCOL ||
        !Number.isInteger(sender) || sender <= 0) return;

    const type = packet.type;
    const message = packet.message || {};

    if (type === "hello" && message.role === "dom") {
      knownDoms.set(sender, {
        id: sender,
        lastSeen: Date.now(),
        version: message.version || "unknown"
      });

      // Reply directly to the DOM that announced itself.
      send("hello", {
        role: "sub",
        version: VERSION
      }, sender);

      return;
    }

    if (type === "goodbye" && message.role === "dom") {
      knownDoms.delete(sender);
      return;
    }

    if (type !== "command") return;

    // Only process commands from a DOM that has announced itself.
    if (!knownDoms.has(sender)) return;

    const command = String(message.command || "");
    const payload = message.payload || {};
    const requestId = message.requestId || null;
    const handler = handlers.get(command);

    if (!handler) {
      respond(sender, `Unsupported command: ${command}`,
        "unsupported", requestId);
      return;
    }

    try {
      Promise.resolve(handler(payload, sender))
        .then(result => {
          respond(
            sender,
            result?.text || `${command} completed.`,
            result?.status || "ok",
            requestId
          );
        })
        .catch(error => {
          respond(
            sender,
            error?.message || "Command execution failed.",
            "error",
            requestId
          );
        });
    } catch (error) {
      respond(
        sender,
        error?.message || "Command execution failed.",
        "error",
        requestId
      );
    }
  }

  // Built-in connection test.
  handlers.set("ping", payload => ({
    text: `PONG — ${String(payload.text || "Connection verified")}`
  }));

  function stop() {
    if (!active) return;

    send("goodbye", { role: "sub" });
    active = false;

    if (timer) clearInterval(timer);
    removeBusListener();

    handlers.clear();
    knownDoms.clear();

    delete window[KEY];
    console.log("[LUCY SUB] Listener stopped.");
  }

  window[KEY] = {
    stop,
    announce,
    handlers,
    knownDoms,

    registerCommand(name, callback) {
      if (typeof name !== "string" || typeof callback !== "function") {
        throw new Error("registerCommand requires a command name and function.");
      }

      handlers.set(name, callback);
    },

    removeCommand(name) {
      return handlers.delete(name);
    }
  };

  announce();
  timer = setInterval(announce, 12000);

  console.log("[LUCY SUB] Listener active. Member Number:", SELF);
})();
