
/*
 * Lucy BC V3 Transport Adapter
 * File: Core/BC-V3-Transport.js
 *
 * Bridges the generic Lucy LUCY/1 transport to the existing
 * Bondage Club V3 hidden-message protocol (LUCY3).
 *
 * Load after the game has initialized and before attaching
 * the transport to LucyDOMCore or LucySUBCore.
 *
 * Does not modify BCX permissions, BCX settings, or BCX APIs.
 */

(() => {
  "use strict";

  const ROOT = typeof window !== "undefined" ? window : globalThis;

  const V3_PROTOCOL = "LUCY3";
  const V3_CONTENT = "LUCY_DOMSUB_V3";
  const V3_TYPE = "Hidden";
  const GENERIC_PROTOCOL = "LUCY/1";

  const BUS_KEY = "__LUCY_BC_V3_TRANSPORT_BUS__";

  const own = (value, key) =>
    Object.prototype.hasOwnProperty.call(value, key);

  function getMemberNumber() {
    const value = Number(ROOT.Player?.MemberNumber);

    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error(
        "[Lucy V3 Transport] Player.MemberNumber is unavailable."
      );
    }

    return value;
  }

  function getBus() {
    const existing = ROOT[BUS_KEY];

    if (existing && typeof existing.subscribe === "function") {
      return existing;
    }

    if (typeof ROOT.ChatRoomMessage !== "function") {
      throw new Error(
        "[Lucy V3 Transport] ChatRoomMessage is unavailable. " +
        "Load this script after the game has initialized."
      );
    }

    const modApi = ROOT.LucyModSDK?.api;
    if (!modApi || typeof modApi.hookFunction !== "function") {
      throw new Error(
        "[Lucy V3 Transport] Lucy Mod SDK is unavailable; " +
        "the incoming-message hook cannot be installed."
      );
    }

    const listeners = new Set();

    function dispatch(data) {
      if (!data || typeof data !== "object") return;
      if (data.Content !== V3_CONTENT || data.Type !== V3_TYPE) return;

      const dictionary = data.Dictionary;
      if (!dictionary || dictionary.protocol !== V3_PROTOCOL) return;

      const message = dictionary.message;
      if (!message || typeof message !== "object") return;

      const sender = Number(data.Sender);
      if (!Number.isSafeInteger(sender) || sender <= 0) return;

      const type = String(dictionary.type || "");
      if (
        type !== "hello" &&
        type !== "goodbye" &&
        type !== "command" &&
        type !== "response"
      ) return;

      for (const listener of [...listeners]) {
        try {
          listener({ type, message, sender });
        } catch (error) {
          console.error("[Lucy V3 Transport] Incoming listener failed:", error);
        }
      }
    }

    const removeHook = modApi.hookFunction("ChatRoomMessage", 100, (args, next) => {
      const result = next(args);

      for (const arg of args) {
        if (arg && typeof arg === "object" && arg.Content === V3_CONTENT) {
          dispatch(arg);
          break;
        }
      }

      return result;
    });

    const bus = {
      subscribe(listener) {
        if (typeof listener !== "function") {
          throw new TypeError("Lucy V3 Transport listener must be a function.");
        }

        listeners.add(listener);
        let subscribed = true;

        return () => {
          if (!subscribed) return false;

          subscribed = false;
          listeners.delete(listener);

          if (listeners.size === 0 && ROOT[BUS_KEY] === bus) {
            try {
              removeHook();
            } finally {
              delete ROOT[BUS_KEY];
            }
          }

          return true;
        };
      },

      get listenerCount() {
        return listeners.size;
      }
    };

    ROOT[BUS_KEY] = bus;
    return bus;
  }

  function getLegacyRole(role) {
    if (role === "controller") return "dom";
    if (role === "listener") return "sub";

    throw new TypeError(
      'Lucy V3 Transport role must be "controller" or "listener".'
    );
  }

  function normalizeIncoming(event, localId) {
    const message = event.message;
    const legacyRole = message.role;

    let metadata = {};

    if (
      message.metadata &&
      typeof message.metadata === "object" &&
      !Array.isArray(message.metadata)
    ) {
      metadata = { ...message.metadata };
    }

    // Support both the new framework and original V3 peers.
    if (!metadata.role) {
      if (legacyRole === "dom") {
        metadata.role = "controller";
      } else if (legacyRole === "sub") {
        metadata.role = "listener";
      }
    }

    const kind =
      typeof message._lucyKind === "string"
        ? message._lucyKind
        : event.type;

    if (
      kind !== "hello" &&
      kind !== "presence" &&
      kind !== "goodbye" &&
      kind !== "command" &&
      kind !== "response"
    ) {
      return null;
    }

    const packet = {
      ...message,

      protocol: GENERIC_PROTOCOL,

      // Never trust the sender ID inside the message.
      // The BC hidden-message envelope supplies the real sender.
      from: String(event.sender),

      // A packet delivered to this client belongs to this
      // adapter's local Lucy core instance.
      to: localId,

      kind,

      metadata,

      receivedAt: Date.now()
    };

    delete packet._lucyKind;

    return packet;
  }

  function create(options = {}) {
    const role = String(options.role || "");
    const legacyRole = getLegacyRole(role);

    const memberNumber = getMemberNumber();

    const localId = String(options.localId || "");

    if (!localId.trim()) {
      throw new TypeError(
        "[Lucy V3 Transport] localId is required. " +
        "Use the ID returned by LucyDOMCore.create() " +
        "or LucySUBCore.create()."
      );
    }

    let closed = false;
    let unsubscribeBus = null;

    const listeners = new Set();

    function deliver(event) {
      if (closed) return;

      const packet = normalizeIncoming(event, localId);

      if (!packet) return;
      // Keep same-account messages: DOM and SUB may intentionally run
      // together in one game client and must be able to discover each other.

for (const listener of [...listeners]) {
        try {
          listener(packet);
        } catch (error) {
          console.error(
            "[Lucy V3 Transport] Packet handler failed:",
            error
          );
        }
      }
    }

    function ensureSubscribed() {
      if (unsubscribeBus || closed) return;

      const bus = getBus();
      unsubscribeBus = bus.subscribe(deliver);
    }

    function send(packet) {
      if (closed) return false;

      if (!packet || typeof packet !== "object") {
        throw new TypeError(
          "[Lucy V3 Transport] Packet must be an object."
        );
      }

      if (packet.protocol !== GENERIC_PROTOCOL) {
        throw new Error(
          "[Lucy V3 Transport] Unexpected generic protocol."
        );
      }

      if (typeof ROOT.ServerSend !== "function") {
        throw new Error(
          "[Lucy V3 Transport] ServerSend is unavailable."
        );
      }

      const kind = String(packet.kind || "");

      const supportedKinds = new Set([
        "hello",
        "presence",
        "goodbye",
        "command",
        "response"
      ]);

      if (!supportedKinds.has(kind)) {
        throw new Error(
          `[Lucy V3 Transport] Unsupported packet kind: ${kind}`
        );
      }

      let target;

      if (packet.to != null && packet.to !== "") {
        const parsedTarget = Number(packet.to);

        if (
          !Number.isSafeInteger(parsedTarget) ||
          parsedTarget <= 0
        ) {
          throw new Error(
            "[Lucy V3 Transport] Recipient must be a valid " +
            "Bondage Club member number."
          );
        }

        target = parsedTarget;
      }

      const metadata =
        packet.metadata &&
        typeof packet.metadata === "object" &&
        !Array.isArray(packet.metadata)
          ? { ...packet.metadata }
          : {};

      // Preserve the generic core's packet fields while adding
      // the legacy V3 role information expected by older peers.
      const message = {
        ...packet,

        role: legacyRole,

        metadata,

        _lucyKind: kind
      };

      delete message.protocol;
      delete message.sentAt;
      delete message.receivedAt;

      const legacyType =
        kind === "presence" ? "hello" : kind;

      const outgoing = {
        Content: V3_CONTENT,
        Type: V3_TYPE,
        Dictionary: {
          protocol: V3_PROTOCOL,
          type: legacyType,
          message
        }
      };

      if (target !== undefined) {
        outgoing.Target = target;
      }

      ROOT.ServerSend("ChatRoomChat", outgoing);

      return true;
    }

    function subscribe(listener) {
      if (closed) {
        throw new Error(
          "[Lucy V3 Transport] Cannot subscribe after close()."
        );
      }

      if (typeof listener !== "function") {
        throw new TypeError(
          "[Lucy V3 Transport] Subscriber must be a function."
        );
      }

      ensureSubscribed();

      listeners.add(listener);

      let subscribed = true;

      return () => {
        if (!subscribed) return false;

        subscribed = false;
        listeners.delete(listener);

        if (listeners.size === 0 && unsubscribeBus) {
          unsubscribeBus();
          unsubscribeBus = null;
        }

        return true;
      };
    }

    function close() {
      if (closed) return;

      closed = true;
      listeners.clear();

      if (unsubscribeBus) {
        unsubscribeBus();
        unsubscribeBus = null;
      }
    }

    return Object.freeze({
      protocol: GENERIC_PROTOCOL,
      transportProtocol: V3_PROTOCOL,
      role,
      memberNumber,
      localId,
      send,
      subscribe,
      close,
      get closed() {
        return closed;
      }
    });
  }

  ROOT.LucyBCV3Transport = Object.freeze({
    create,
    protocol: V3_PROTOCOL,
    genericProtocol: GENERIC_PROTOCOL
  });

  console.info(
    "[Lucy V3 Transport] Adapter loaded. " +
    "Create a controller or listener transport when ready."
  );
})();
