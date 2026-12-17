
(() => {
  "use strict";

  const KEY = "__LUCY_DOM_V3__";
  if (window[KEY]) window[KEY].stop();

  const PROTOCOL = "LUCY3";
  const CONTENT = "LUCY_DOMSUB_V3";
  const VERSION = "3.0.0";
  const SELF = Number(window.Player?.MemberNumber);

  if (!SELF || typeof window.ServerSend !== "function" ||
      typeof window.ChatRoomMessage !== "function") {
    console.error("[LUCY DOM] Join a Bondage Club room first.");
    return;
  }

  const peers = new Map();
  let selectedId = null;
  let active = true;
  let timer = null;
  let panel = null;
  let bubble = null;
  let minimized = false;
  let requestCounter = 0;
  let style = null;

  // Shared local message bus. This also allows DOM and SUB to test
  // together in the same browser session.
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

  const now = () => Date.now();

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

    // Local delivery supports testing both clients on one account.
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

  function announce(request = true) {
    send("hello", {
      role: "dom",
      version: VERSION,
      request
    });
  }

  function getPeer(id) {
    if (!peers.has(id)) {
      peers.set(id, {
        id,
        online: true,
        lastSeen: now(),
        lastResponse: "SUB detected"
      });
    }

    const peer = peers.get(id);
    peer.online = true;
    peer.lastSeen = now();
    return peer;
  }

  function getCharacterName(id) {
    try {
      const character = window.ChatRoomCharacter?.find(
        character => Number(character.MemberNumber) === Number(id)
      );
      return character?.Name || `Member #${id}`;
    } catch {
      return `Member #${id}`;
    }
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

    if (type === "hello" && message.role === "sub") {
      const peer = getPeer(sender);
      peer.version = message.version || "unknown";
      peer.lastResponse = "SUB listener detected";
      render();
      return;
    }

    if (type === "goodbye" && message.role === "sub") {
      const peer = peers.get(sender);
      if (peer) {
        peer.online = false;
        peer.lastResponse = "SUB disconnected";
        if (selectedId === sender) selectedId = null;
        render();
      }
      return;
    }

    if (type === "response") {
      const peer = getPeer(sender);
      peer.lastResponse = message.text || message.status || "Response received";
      peer.lastResponseStatus = message.status || "ok";
      peer.lastResponseTime = now();
      render();
    }
  }

  function makeButton(text, callback, extraClass = "") {
    const button = document.createElement("button");
    button.className = `lucy-button ${extraClass}`;
    button.textContent = text;
    button.addEventListener("click", callback);
    return button;
  }

  function sendCommand(memberNumber, command, payload = {}) {
    const id = Number(memberNumber);
    const peer = peers.get(id);

    if (!peer || !peer.online) {
      console.warn("[LUCY DOM] That SUB is not online.");
      return false;
    }

    return send("command", {
      command: String(command),
      payload,
      requestId: `${SELF}-${now()}-${++requestCounter}`
    }, id);
  }

  function sendToSelected(command, payload = {}) {
    if (selectedId === null) {
      console.warn("[LUCY DOM] Select a SUB first.");
      return false;
    }
    return sendCommand(selectedId, command, payload);
  }

  function render() {
    if (!panel) return;

    const list = panel.querySelector("#lucy-peer-list");
    const selected = panel.querySelector("#lucy-selected");
    const count = panel.querySelector("#lucy-count");

    if (!list || !selected || !count) return;

    list.replaceChildren();

    const entries = [...peers.values()].sort((a, b) =>
      Number(b.online) - Number(a.online) || b.lastSeen - a.lastSeen
    );

    const onlineCount = entries.filter(peer => peer.online).length;
    count.textContent = `${onlineCount} ONLINE · ${entries.length} DETECTED`;

    if (!entries.length) {
      const empty = document.createElement("div");
      empty.className = "lucy-muted";
      empty.textContent =
        "No SUB listeners detected. Scan the room or wait for a listener to announce itself.";
      list.appendChild(empty);
    }

    for (const peer of entries) {
      const card = document.createElement("div");
      card.className = "lucy-peer";
      if (selectedId === peer.id) card.classList.add("selected");

      const top = document.createElement("div");
      top.className = "lucy-peer-top";

      const name = document.createElement("div");
      name.className = "lucy-peer-name";
      name.textContent = getCharacterName(peer.id);

      const status = document.createElement("span");
      status.className = peer.online ? "lucy-online" : "lucy-offline";
      status.textContent = peer.online ? "ONLINE" : "OFFLINE";

      top.append(name, status);

      const details = document.createElement("div");
      details.className = "lucy-peer-details";
      details.textContent =
        `Member #${peer.id} · ${peer.lastResponse}`;

      const actions = document.createElement("div");
      actions.className = "lucy-peer-actions";

      const select = makeButton(
        selectedId === peer.id ? "SELECTED" : "SELECT",
        () => {
          selectedId = peer.id;
          render();
        }
      );

      const ping = makeButton("PING", () => {
        if (sendCommand(peer.id, "ping", { text: "Lucy connection test" })) {
          peer.lastResponse = "Ping sent — waiting for response...";
          render();
        }
      });

      select.disabled = !peer.online;
      ping.disabled = !peer.online;

      actions.append(select, ping);
      card.append(top, details, actions);
      card.addEventListener("click", event => {
        if (event.target.closest("button")) return;
        selectedId = peer.id;
        render();
      });

      list.appendChild(card);
    }

    if (selectedId !== null && peers.has(selectedId) &&
        peers.get(selectedId).online) {
      const peer = peers.get(selectedId);
      selected.textContent =
        `${getCharacterName(peer.id)} · Member #${peer.id}`;
    } else {
      selectedId = null;
      selected.textContent = "No participant selected";
    }
  }

  function setMinimized(value) {
    minimized = value;
    panel.style.display = minimized ? "none" : "flex";
    bubble.style.display = minimized ? "flex" : "none";
  }

  function enableDragging(element, target, stationaryClick = null) {
    let pointerId = null;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;
    let moved = false;

    element.addEventListener("pointerdown", event => {
      if (event.button !== 0 || event.target.closest("button")) return;

      pointerId = event.pointerId;
      const rect = target.getBoundingClientRect();

      startX = event.clientX;
      startY = event.clientY;
      startLeft = rect.left;
      startTop = rect.top;
      moved = false;

      element.setPointerCapture(pointerId);
      event.preventDefault();
    });

    element.addEventListener("pointermove", event => {
      if (pointerId !== event.pointerId) return;

      const dx = event.clientX - startX;
      const dy = event.clientY - startY;

      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
      if (!moved) return;

      target.style.left = `${Math.max(0, Math.min(
        window.innerWidth - target.offsetWidth,
        startLeft + dx
      ))}px`;

      target.style.top = `${Math.max(0, Math.min(
        window.innerHeight - target.offsetHeight,
        startTop + dy
      ))}px`;

      target.style.right = "auto";
      target.style.bottom = "auto";
      target.style.transform = "none";
    });

    element.addEventListener("pointerup", event => {
      if (pointerId !== event.pointerId) return;

      const wasMoved = moved;
      pointerId = null;

      if (!wasMoved && stationaryClick) stationaryClick();
    });

    element.addEventListener("pointercancel", () => {
      pointerId = null;
    });
  }

  function createInterface() {
    style = document.createElement("style");
    style.id = "lucy-dom-style-v3";
    style.textContent = `
      #lucy-dom-panel {
        position:fixed; z-index:999999; left:50%; top:12.5vh;
        transform:translateX(-50%);
        width:clamp(340px,44vw,680px); height:75vh;
        min-height:300px; max-height:90vh;
        display:flex; flex-direction:column; overflow:hidden;
        background:#080608; color:#f8eaf2;
        border:1px solid #ed5ca8; border-radius:14px;
        box-shadow:0 0 24px #ed5ca844,0 8px 35px #000b;
        font:13px Arial,sans-serif;
      }
      #lucy-dom-panel * { box-sizing:border-box; }
      #lucy-dom-header {
        flex:0 0 auto; display:flex; align-items:center;
        justify-content:space-between; padding:14px 16px;
        background:#110a10; border-bottom:1px solid #71304f;
        cursor:move; user-select:none; touch-action:none;
      }
      #lucy-dom-title {
        color:#ff83c2; font-size:16px; font-weight:bold;
        letter-spacing:2px; pointer-events:none;
        text-shadow:0 0 9px #ed5ca877;
      }
      .lucy-subtitle {
        color:#a98799; font-size:10px; margin-top:4px;
        letter-spacing:.6px; pointer-events:none;
      }
      .lucy-button {
        border:1px solid #a84275; background:#21101c;
        color:#ff9bce; border-radius:6px; padding:7px 10px;
        cursor:pointer; font-weight:bold;
      }
      .lucy-button:hover:not(:disabled) {
        background:#40172f; border-color:#ff83c2;
      }
      .lucy-button:disabled { opacity:.35; cursor:not-allowed; }
      #lucy-dom-content {
        flex:1 1 auto; min-height:0; overflow-y:auto;
        overscroll-behavior:contain; padding:14px;
        scrollbar-width:thin; scrollbar-color:#a84275 #130c12;
      }
      #lucy-dom-content::-webkit-scrollbar { width:8px; }
      #lucy-dom-content::-webkit-scrollbar-track { background:#130c12; }
      #lucy-dom-content::-webkit-scrollbar-thumb {
        background:#a84275; border-radius:8px;
      }
      .lucy-card {
        background:#120d12; border:1px solid #48243a;
        border-radius:10px; padding:13px; margin-bottom:13px;
      }
      .lucy-section-title {
        color:#ff83c2; font-weight:bold; letter-spacing:1.2px;
        margin-bottom:9px;
      }
      .lucy-muted { color:#b99aaa; font-size:11px; line-height:1.5; }
      #lucy-count { color:#ff9bce; font-size:10px; margin-bottom:10px; }
      .lucy-peer {
        background:#1b111a; border:1px solid #542b44;
        border-radius:9px; padding:11px; margin:8px 0;
        cursor:pointer; transition:border-color .12s,background .12s;
      }
      .lucy-peer:hover { border-color:#d85b9d; }
      .lucy-peer.selected {
        border-color:#ff83c2; background:#291421;
        box-shadow:inset 0 0 0 1px #ff83c244;
      }
      .lucy-peer-top {
        display:flex; align-items:center; justify-content:space-between; gap:8px;
      }
      .lucy-peer-name { color:#ffd0e8; font-weight:bold; }
      .lucy-online { color:#ff83c2; font-size:10px; font-weight:bold; }
      .lucy-offline { color:#8d7885; font-size:10px; font-weight:bold; }
      .lucy-peer-details {
        color:#bd9caf; font-size:11px; margin:6px 0 9px;
        overflow-wrap:anywhere;
      }
      .lucy-peer-actions { display:flex; gap:7px; }
      .lucy-peer-actions button { flex:1; }
      #lucy-selected {
        color:#ffd0e8; font-size:13px; overflow-wrap:anywhere;
      }
      #lucy-dom-bubble {
        position:fixed; z-index:1000000; right:28px; bottom:28px;
        width:56px; height:56px; border-radius:50%;
        display:none; align-items:center; justify-content:center;
        background:#080608; border:2px solid #ed5ca8;
        color:#ff83c2; font:bold 28px Arial,sans-serif;
        box-shadow:0 0 18px #ed5ca888,0 4px 15px #000b;
        cursor:grab; user-select:none; touch-action:none;
      }
      #lucy-dom-bubble:hover {
        box-shadow:0 0 25px #ff83c2aa,0 4px 15px #000b;
      }
      @media(max-width:600px) {
        #lucy-dom-panel {
          width:94vw; height:78vh; top:11vh; min-width:0;
        }
      }
    `;

    document.head.appendChild(style);

    panel = document.createElement("div");
    panel.id = "lucy-dom-panel";

    const header = document.createElement("div");
    header.id = "lucy-dom-header";

    const heading = document.createElement("div");
    heading.innerHTML =
      '<div id="lucy-dom-title">LUCY CONTROL</div>' +
      '<div class="lucy-subtitle">PRIVATE DOM CONNECTION FRAMEWORK</div>';

    const minimize = makeButton("—", () => setMinimized(true));
    minimize.title = "Minimize";

    header.append(heading, minimize);

    const content = document.createElement("div");
    content.id = "lucy-dom-content";

    const overview = document.createElement("div");
    overview.className = "lucy-card";

    const overviewTitle = document.createElement("div");
    overviewTitle.className = "lucy-section-title";
    overviewTitle.textContent = "ROOM CONNECTION";

    const overviewText = document.createElement("div");
    overviewText.className = "lucy-muted";
    overviewText.textContent =
      `Your Member Number: ${SELF}. ` +
      "Listeners running the Lucy SUB script will appear in the participant list.";

    const scan = makeButton("SCAN / REFRESH ROOM", () => {
      announce(true);
      render();
    });
    scan.style.width = "100%";
    scan.style.marginTop = "12px";

    overview.append(overviewTitle, overviewText, scan);

    const participants = document.createElement("div");
    participants.className = "lucy-card";

    const participantsTitle = document.createElement("div");
    participantsTitle.className = "lucy-section-title";
    participantsTitle.textContent = "SUB PARTICIPANTS";

    const count = document.createElement("div");
    count.id = "lucy-count";

    const list = document.createElement("div");
    list.id = "lucy-peer-list";

    participants.append(participantsTitle, count, list);

    const selectedCard = document.createElement("div");
    selectedCard.className = "lucy-card";

    const selectedTitle = document.createElement("div");
    selectedTitle.className = "lucy-section-title";
    selectedTitle.textContent = "CURRENT SELECTION";

    const selected = document.createElement("div");
    selected.id = "lucy-selected";
    selected.textContent = "No participant selected";

    const selectedHint = document.createElement("div");
    selectedHint.className = "lucy-muted";
    selectedHint.style.marginTop = "7px";
    selectedHint.textContent =
      "Future feature controls will operate on the selected participant.";

    selectedCard.append(selectedTitle, selected, selectedHint);

    const footer = document.createElement("div");
    footer.className = "lucy-muted";
    footer.style.cssText = "text-align:center;padding:8px;";
    footer.textContent = "LUCY FRAMEWORK · v3.0.0";

    content.append(overview, participants, selectedCard, footer);
    panel.append(header, content);

    bubble = document.createElement("div");
    bubble.id = "lucy-dom-bubble";
    bubble.textContent = "L";
    bubble.title = "Open Lucy Control";

    document.body.append(panel, bubble);

    enableDragging(header, panel);
    enableDragging(bubble, bubble, () => setMinimized(false));

    render();
  }

  function stop() {
    if (!active) return;

    send("goodbye", { role: "dom" });
    active = false;

    if (timer) clearInterval(timer);
    removeBusListener();

    panel?.remove();
    bubble?.remove();
    style?.remove();

    delete window[KEY];
    console.log("[LUCY DOM] Stopped.");
  }

  window[KEY] = {
    stop,
    scan: () => announce(true),
    sendCommand,
    sendToSelected,
    peers,
    get selectedId() { return selectedId; },
    select(id) {
      if (peers.has(Number(id))) {
        selectedId = Number(id);
        render();
      }
    }
  };

  createInterface();
  announce(true);

  timer = setInterval(() => {
    for (const peer of peers.values()) {
      if (now() - peer.lastSeen > 35000) {
        peer.online = false;
      }
    }

    announce(true);
    render();
  }, 12000);

  console.log("[LUCY DOM] Installed. Member Number:", SELF);
})();
