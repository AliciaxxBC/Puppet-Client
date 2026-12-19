/* Puppet Client hidden room and account-beep transport.
 * Incoming identity always comes from the BC server envelope, never the packet body.
 */
(() => {
  "use strict";
  const ROOT = window;
  const PROTOCOL = "PUPPET/1";
  const MESSAGE_VERSION = 1;
  const SUPPORTED_PROTOCOLS = Object.freeze([PROTOCOL]);
  const SUPPORTED_VERSIONS = Object.freeze([MESSAGE_VERSION]);
  const stats = { received: 0, accepted: 0, rejectedProtocol: 0, rejectedVersion: 0, malformed: 0 };
  const ROOM_CONTENT = "PuppetClient";
  const BEEP_NAMESPACE = "PuppetClient";
  const listeners = new Set();
  const removers = [];
  let installed = false;
  let roomHookReady = false;
  let beepHookReady = false;
  let messageCounter = 0;

  function nextMessageId() {
    messageCounter += 1;
    return "t-" + Date.now().toString(36) + "-" +
      messageCounter.toString(36) + "-" + Math.random().toString(36).slice(2, 7);
  }

  function memberNumber(value) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
  }

  function isCompatible(protocol, version) {
    return SUPPORTED_PROTOCOLS.includes(protocol) && SUPPORTED_VERSIONS.includes(version);
  }

  function dispatch(senderRaw, packet, channel) {
    stats.received += 1;
    const sender = memberNumber(senderRaw);
    if (!sender || !packet || typeof packet !== "object" || Array.isArray(packet)) {
      stats.malformed += 1;
      return;
    }
    if (!SUPPORTED_PROTOCOLS.includes(packet.protocol)) {
      stats.rejectedProtocol += 1;
      return;
    }
    if (!SUPPORTED_VERSIONS.includes(packet.version)) {
      stats.rejectedVersion += 1;
      return;
    }
    stats.accepted += 1;
    const receivedPacket = { ...packet };
    // These packet-body fields are never identity authorities. The transport
    // removes any claims and injects only the sender supplied by the game.
    delete receivedPacket.sender;
    receivedPacket.from = sender;
    const message = {
      sender,
      channel,
      packet: receivedPacket
    };
    for (const handler of [...listeners]) {
      try { handler(message); }
      catch (error) {
        console.error("[Puppet Client Transport] A message subscriber failed.", error);
      }
    }
  }

  function installOwnedHook(owner, functionName, handler) {
    const compat = ROOT.PuppetClientCompat;
    if (compat && typeof compat.registerHook === "function") {
      const handle = compat.registerHook(owner, functionName, 100, handler);
      if (handle && handle.installed) {
        removers.push(() => handle.dispose());
        return true;
      }
      return false;
    }
    const api = ROOT.PuppetClientModSDK && ROOT.PuppetClientModSDK.api;
    if (!api || typeof api.hookFunction !== "function") return false;
    try {
      const remove = api.hookFunction(functionName, 100, handler);
      if (typeof remove === "function") removers.push(remove);
      return true;
    } catch (error) {
      console.warn("[Puppet Client Transport] Could not install owned hook " + functionName + ".", error);
      return false;
    }
  }

  function installHooks() {
    if (installed) return;
    const api = ROOT.PuppetClientModSDK && ROOT.PuppetClientModSDK.api;
    if (!api || typeof api.hookFunction !== "function") {
      console.error("[Puppet Client Transport] Mod SDK hook API is unavailable.");
      return;
    }
    installed = true;
    roomHookReady = installOwnedHook("transport", "ChatRoomMessage", (args, next) => {
      const data = args && args[0];
      if (data && data.Type === "Hidden" && data.Content === ROOM_CONTENT) {
        // Owned hidden transport content is consumed. The compatibility
        // dispatcher validates the envelope and counts malformed/unsupported
        // protocol packets instead of passing them to the chat UI.
        dispatch(data.Sender, data.Dictionary, "room");
        return;
      }
      return next(args);
    });
    if (!roomHookReady) {
      console.error("[Puppet Client Transport] Could not hook ChatRoomMessage.");
    }

    beepHookReady = installOwnedHook("transport", "ServerAccountBeep", (args, next) => {
      const data = args && args[0];
      if (data && data.BeepType === "BCX" && data.Message &&
          Object.prototype.hasOwnProperty.call(data.Message, BEEP_NAMESPACE)) {
        dispatch(data.MemberNumber, data.Message[BEEP_NAMESPACE], "beep");
        return;
      }
      return next(args);
    });
    if (!beepHookReady) {
      console.warn("[Puppet Client Transport] Account-beep hook is unavailable; cross-room reconciliation cannot run.");
    }
  }

  function subscribe(handler, localId = null, rawEnvelope = false) {
    if (typeof handler !== "function") throw new TypeError("Transport subscriber must be a function.");
    const id = memberNumber(localId);
    const wrapped = message => {
      if (id && message.sender === id) return;
      if (id && message.packet.to != null && String(message.packet.to) !== id) return;
      handler(rawEnvelope ? message : message.packet);
    };
    listeners.add(wrapped);
    return () => listeners.delete(wrapped);
  }

  function packetBody(packet) {
    if (!packet || typeof packet !== "object" || Array.isArray(packet)) return null;
    const body = { ...packet };
    // Outbound packets do not claim a sender. Bondage Club supplies that on
    // delivery, and dispatch derives the receive-side identity from its envelope.
    delete body.from;
    delete body.sender;
    body.protocol = PROTOCOL;
    body.version = MESSAGE_VERSION;
    // Stable logical identity independent of the delivery route. A retry
    // through the other mechanism keeps the same message id when supplied.
    if (typeof body.messageId !== "string" || !body.messageId) {
      body.messageId = nextMessageId();
    }
    if (!Number.isFinite(body.sentAt)) body.sentAt = Date.now();
    return body;
  }

  function sendRoom(packet, targetRaw = null) {
    if (typeof ROOT.ServerSend !== "function") return false;
    const body = packetBody(packet);
    if (!body) return false;
    const target = targetRaw == null ? null : Number(targetRaw);
    if (targetRaw != null && (!Number.isSafeInteger(target) || target <= 0)) return false;
    try {
      const outgoing = {
        Content: ROOM_CONTENT,
        Type: "Hidden",
        Dictionary: body
      };
      if (target !== null) outgoing.Target = target;
      ROOT.ServerSend("ChatRoomChat", outgoing);
      return true;
    } catch (error) {
      console.warn("[Puppet Client Transport] Hidden room send failed.", error);
      return false;
    }
  }

  function sendBeep(packet, targetRaw) {
    if (typeof ROOT.ServerSend !== "function") return false;
    const target = Number(targetRaw);
    if (!Number.isSafeInteger(target) || target <= 0) return false;
    const body = packetBody(packet);
    if (!body) return false;
    if (JSON.stringify(body).length > 900) {
      console.warn("[Puppet Client Transport] Account-beep packet is too large; send refused.");
      return false;
    }
    try {
      ROOT.ServerSend("AccountBeep", {
        MemberNumber: target,
        BeepType: "BCX",
        Message: { [BEEP_NAMESPACE]: body }
      });
      return true;
    } catch (error) {
      console.warn("[Puppet Client Transport] Account-beep send failed.", error);
      return false;
    }
  }

  function targetIsInRoom(targetId) {
    return Array.isArray(ROOT.ChatRoomCharacter) && ROOT.ChatRoomCharacter.some(character =>
      memberNumber(character && character.MemberNumber) === targetId
    );
  }

  function sendTargeted(packet, targetRaw) {
    const target = memberNumber(targetRaw);
    if (!target) return false;
    if (targetIsInRoom(target)) {
      if (sendRoom(packet, target)) return true;
      // Room route refused or unavailable: fall back to the account beep.
      return sendBeep(packet, target);
    }
    return sendBeep(packet, target);
  }

  function create(options = {}) {
    installHooks();
    const localId = memberNumber(options.localId);
    const role = options.role === "puppeteer" || options.role === "puppet"
      ? options.role : null;
    let active = true;
    const subscriptions = new Set();
    return Object.freeze({
      protocol: PROTOCOL,
      version: MESSAGE_VERSION,
      role,
      send(packet) {
        if (!active || !packet || typeof packet !== "object") return false;
        return packet.to == null
          ? sendRoom(packet)
          : sendTargeted(packet, packet.to);
      },
      subscribe(handler) {
        if (!active) throw new Error("Transport is closed.");
        const unsubscribe = subscribe(handler, localId, false);
        subscriptions.add(unsubscribe);
        return () => {
          subscriptions.delete(unsubscribe);
          unsubscribe();
        };
      },
      close() {
        if (!active) return;
        active = false;
        for (const unsubscribe of subscriptions) unsubscribe();
        subscriptions.clear();
      }
    });
  }

  function createSession() {
    installHooks();
    let active = true;
    const subscriptions = new Set();
    return Object.freeze({
      protocol: PROTOCOL,
      version: MESSAGE_VERSION,
      sendRoom(packet, target) {
        return active && sendRoom(packet, target);
      },
      sendBeep(packet, target) {
        return active && sendBeep(packet, target);
      },
      subscribe(handler) {
        if (!active) throw new Error("Relationship transport is closed.");
        const unsubscribe = subscribe(handler, null, true);
        subscriptions.add(unsubscribe);
        return () => {
          subscriptions.delete(unsubscribe);
          unsubscribe();
        };
      },
      close() {
        if (!active) return;
        active = false;
        for (const unsubscribe of subscriptions) unsubscribe();
        subscriptions.clear();
      }
    });
  }

  const api = Object.freeze({
    protocol: PROTOCOL,
    version: MESSAGE_VERSION,
    supportedProtocols: SUPPORTED_PROTOCOLS,
    supportedVersions: SUPPORTED_VERSIONS,
    isCompatible,
    create,
    createSession,
    sendRoom,
    sendBeep,
    sendTargeted,
    nextMessageId,
    status: () => ({
      roomHookReady,
      beepHookReady,
      subscribers: listeners.size,
      protocol: PROTOCOL,
      version: MESSAGE_VERSION,
      stats: { ...stats }
    }),
    stop() {
      for (const remove of removers.splice(0)) {
        try { remove(); } catch {}
      }
      listeners.clear();
      installed = false;
      roomHookReady = false;
      beepHookReady = false;
    }
    ,
    reinstall() {
      installHooks();
      return { roomHookReady, beepHookReady };
    }
  });
  ROOT.PuppetClientTransport = api;
  installHooks();
  console.info("[Puppet Client Transport] PUPPET/1 room and account message hooks installed.");
})();
