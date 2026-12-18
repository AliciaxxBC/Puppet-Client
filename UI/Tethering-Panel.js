/* Puppet Client Tethering tab: the complete tethering interface inside the
 * existing Puppet Client panel. No Bondage Club profile hooks or popups are
 * used. All player text is rendered with textContent.
 */
(() => {
  "use strict";
  const ROOT = window;
  const STYLE_ID = "pc-tethering-style";
  const puppeteer = ROOT.PuppetClientPuppeteer;

  function memberNumber(value) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
  }

  function make(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined && value !== null) node.textContent = String(value);
    return node;
  }

  function playerLabel(name, id) {
    return String(name || "Unknown player") + " · " + String(id || "Unknown ID");
  }

  if (!puppeteer || typeof puppeteer.registerFeature !== "function") {
    console.error("[Puppet Client Tethering] Puppeteer panel is unavailable.");
    return;
  }

  const mountedControllers = new Set();

  function mount(api, workspace) {
    let stopped = false;
    let snapshot = null;
    let feedback = null;
    let selectedTarget = "";
    let confirmTxId = null;
    let gates = [];
    let countdownTimer = null;
    let roomTimer = null;
    let roomSignature = "";
    let changeOff = null;
    let boundSession = null;

    function bindSession() {
      const current = session();
      if (current === boundSession) return;
      try { changeOff?.(); } catch {}
      changeOff = null;
      boundSession = current;
      if (current && typeof current.subscribeChanges === "function") {
        try {
          changeOff = current.subscribeChanges(() => { if (!stopped) render(); });
        } catch {}
      }
    }

    const style = make("style");
    style.id = STYLE_ID;
    style.textContent = `
      .pc-tether{display:grid;gap:12px}
      .pc-tether-heading{font-size:20px;font-weight:800;color:#ff9bcc;margin:0}
      .pc-tether-intro{color:#bba5b3;font-size:12px;margin:2px 0 0;line-height:1.5}
      .pc-tether-notice{background:#211421;border:1px solid #70415b;border-radius:9px;padding:10px 12px;font-size:12px;color:#ffd2e8}
      .pc-tether-notice.error{border-color:#a9506f;color:#ffd9e2}
      .pc-tether-notice[hidden]{display:none}
      .pc-tether-section{background:#151017;border:1px solid #48273b;border-radius:11px;padding:13px}
      .pc-tether-section h3{font-size:13px;color:#ff9bcc;letter-spacing:.4px;margin:0 0 8px}
      .pc-tether-row{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;padding:9px 0;border-top:1px solid #33202d}
      .pc-tether-row:first-of-type{border-top:0;padding-top:0}
      .pc-tether-name{font-weight:700;overflow-wrap:anywhere}
      .pc-tether-meta{font-size:11px;color:#bba5b3;line-height:1.5;margin:3px 0 0}
      .pc-tether-actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
      .pc-tether-status{font-size:11px;font-weight:800;color:#ff8fc6}
      .pc-tether-status.offline{color:#9e8998}
      .pc-tether-status.pending{color:#ffd08a}
      .pc-tether-empty{font-size:12px;color:#bba5b3;margin:2px 0}
      .pc-tether-countdown{font-size:13px;font-weight:800;color:#ffd2e8;margin:8px 0}
      .pc-tether-select{width:100%;box-sizing:border-box;background:#100c11;color:#ffe4f1;border:1px solid #68415a;border-radius:8px;padding:9px 10px;font:inherit;margin:4px 0 8px}
      .pc-tether-safety{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
      .pc-tether-safety .pc-button{background:#492b42;border-color:#9c638d}
      .pc-tether-confirm{background:#1b121b;border:1px solid #824365;border-radius:11px;padding:14px}
      .pc-tether-confirm h3{font-size:15px;color:#ff9bcc;margin:0 0 8px}
      @media(max-width:460px){.pc-tether-row{flex-direction:column}}
    `;

    const root = make("div", "pc-tether");
    const header = make("div");
    header.append(
      make("h1", "pc-tether-heading", "Tethering"),
      make("p", "pc-tether-intro",
        "Your tether status, Puppets, Puppeteer, consent requests and safety controls. All actions are checked by the relationship engine.")
    );
    const notice = make("div", "pc-tether-notice");
    notice.hidden = true;
    const mainView = make("div", "pc-tether-main");
    const confirmView = make("div", "pc-tether-confirm");
    confirmView.hidden = true;
    root.append(header, notice, mainView, confirmView);
    workspace.append(style, root);

    function session() {
      return ROOT.PuppetBondSession || null;
    }

    function ownId() {
      return memberNumber(session()?.memberNumber || ROOT.Player?.MemberNumber);
    }

    function readSnapshot() {
      const current = session();
      if (!current) {
        return {
          record: null, verifiedRecord: null, verifiedPeers: [], notice: null,
          domBlocked: false, requestsAllowed: true, pendingOutgoing: [], journal: []
        };
      }
      if (typeof current.getUiSnapshot === "function") return current.getUiSnapshot();
      return {
        record: typeof current.getLocalRecord === "function" ? current.getLocalRecord() : null,
        verifiedRecord: typeof current.getVerifiedRecord === "function" ? current.getVerifiedRecord() : null,
        verifiedPeers: typeof current.getVerifiedPeers === "function" ? current.getVerifiedPeers() : [],
        notice: null,
        domBlocked: typeof current.isDomBlocked === "function" ? current.isDomBlocked() : false,
        requestsAllowed: typeof current.isRequestsAllowed === "function" ? current.isRequestsAllowed() : true,
        pendingOutgoing: [], journal: []
      };
    }

    function roomPlayers() {
      const own = ownId();
      const seen = new Set();
      const list = [];
      const characters = Array.isArray(ROOT.ChatRoomCharacter) ? ROOT.ChatRoomCharacter : [];
      for (const character of characters) {
        const id = memberNumber(character && character.MemberNumber);
        if (!id || id === own || seen.has(id)) continue;
        seen.add(id);
        list.push({
          memberNumber: Number(id),
          name: String(character.Nickname || character.Name || "Unknown player").trim() || "Unknown player"
        });
      }
      list.sort((a, b) => a.name.localeCompare(b.name) || a.memberNumber - b.memberNumber);
      return list;
    }

    function currentRoomSignature() {
      return roomPlayers().map(p => p.memberNumber + ":" + p.name).join("|");
    }

    function setFeedback(title, message, isError = false) {
      feedback = { title: String(title || "Tethering"), message: String(message || ""), isError: !!isError };
      render();
    }

    function act(action, successFeedback) {
      const current = session();
      if (!current || typeof current.handleAction !== "function") {
        setFeedback("Not connected", "The account relationship service is not ready. Reconnect and try again.", true);
        return null;
      }
      let result;
      try {
        result = current.handleAction(action);
      } catch (error) {
        setFeedback("Action failed", error instanceof Error ? error.message : String(error), true);
        return null;
      }
      if (result === false || (result && result.ok === false)) {
        setFeedback("Action rejected", (result && result.message) || "The relationship engine rejected this action.", true);
        return null;
      }
      if (successFeedback) feedback = successFeedback;
      api.setStatus && api.setStatus(typeof result === "object" && result && result.message ? result.message : "Tethering action completed.");
      render();
      return result || true;
    }

    function stopCountdown() {
      if (countdownTimer !== null) {
        clearTimeout(countdownTimer);
        countdownTimer = null;
      }
      gates = [];
    }

    function tickCountdown() {
      if (stopped) return;
      let pending = false;
      let changed = false;
      for (const gate of gates) {
        if (!gate.button || !gate.label) continue;
        const remaining = Math.max(0, gate.readyAt - Date.now());
        if (remaining > 0) {
          pending = true;
          const seconds = Math.ceil(remaining / 1000);
          const text = gate.label + " (" + seconds + ")";
          if (gate.button.textContent !== text) gate.button.textContent = text;
          if (gate.countdown && gate.countdown.textContent !== gate.waitingText + " " + seconds + " seconds") {
            gate.countdown.textContent = gate.waitingText + " " + seconds + " seconds";
          }
          gate.button.disabled = true;
        } else {
          const text = gate.label;
          if (gate.button.textContent !== text) gate.button.textContent = text;
          if (gate.countdown && gate.countdown.textContent !== gate.readyText) {
            gate.countdown.textContent = gate.readyText;
          }
          if (gate.button.disabled) {
            gate.button.disabled = false;
            changed = true;
          }
        }
      }
      if (pending) {
        countdownTimer = setTimeout(tickCountdown, 250);
      } else {
        countdownTimer = null;
        if (changed) render();
      }
    }

    function registerGate(gate) {
      gates.push(gate);
    }

    function startCountdown() {
      if (countdownTimer !== null) clearTimeout(countdownTimer);
      countdownTimer = null;
      tickCountdown();
    }

    function section(title) {
      const node = make("section", "pc-tether-section");
      if (title) node.appendChild(make("h3", "", title));
      return node;
    }

    function statusBadge(text, kind = "") {
      return make("span", "pc-tether-status" + (kind ? " " + kind : ""), text);
    }

    function connectionFor(id) {
      const peer = memberNumber(id);
      const verified = (snapshot?.verifiedPeers || []).map(String).includes(peer);
      if (verified) return { text: "Connected", kind: "" };
      const inRoom = roomPlayers().some(player => String(player.memberNumber) === peer);
      if (inRoom) return { text: "Awaiting reconciliation", kind: "pending" };
      return { text: "Offline", kind: "offline" };
    }

    function findPending(record, own) {
      const tx = record?.pendingTransaction;
      if (!tx || !tx.id || record.pendingTransactionId !== tx.id) return null;
      if (String(tx.requester) !== own && String(tx.target) !== own) return null;
      if (tx.phase === "completed" || tx.phase === "cancelled") return null;
      return tx;
    }

    function needsConfirmView(tx, own) {
      if (!tx) return false;
      if (tx.phase === "requested") return false;
      const accepted = Array.isArray(tx.acceptedBy) && tx.acceptedBy.map(String).includes(own);
      const confirmed = Array.isArray(tx.confirmedBy) && tx.confirmedBy.map(String).includes(own);
      if (tx.phase === "accepting") return !accepted;
      if (tx.phase === "accepted" || tx.phase === "confirming") {
        return !confirmed;
      }
      if (tx.phase === "confirmed" || tx.phase === "preparing" ||
          tx.phase === "prepared" || tx.phase === "finalizing") return true;
      return false;
    }

    function renderConfirm(tx, own) {
      const record = snapshot?.record || {};
      const players = roomPlayers();
      const otherId = String(tx.requester) === own ? String(tx.target) : String(tx.requester);
      const otherRecord = record?.children?.find(c => String(c.memberNumber) === otherId) ||
        (record?.parent && String(record.parent.memberNumber) === otherId ? record.parent : null);
      const otherName = players.find(p => String(p.memberNumber) === otherId)?.name ||
        otherRecord?.name || ("Player " + otherId);
      const kind = tx.kind === "swap" ? "swap" : "bond";
      const confirmed = Array.isArray(tx.confirmedBy) && tx.confirmedBy.map(String).includes(own);
      const accepted = Array.isArray(tx.acceptedBy) && tx.acceptedBy.map(String).includes(own);

      confirmView.replaceChildren();
      if (kind === "swap" && tx.phase === "accepting" && !accepted) {
        confirmView.appendChild(make("h3", "", "Swap Control Requested"));
        confirmView.appendChild(make("p", "pc-tether-meta",
          otherName + " (" + otherId + ") wants to swap control with you. Your current tether stays active unless both players Accept and Confirm."));
        confirmView.appendChild(make("p", "pc-tether-meta",
          "If both confirm, " + otherName + " becomes your Puppet and you become their Puppeteer. Unrelated relationships are kept."));
        const actions = make("div", "pc-tether-actions");
        const decline = make("button", "pc-button", "Decline");
        decline.type = "button";
        decline.addEventListener("click", () => {
          act({ type: "decline", transactionId: tx.id }, {
            title: "Swap declined", message: "Your original tether is unchanged.", isError: false
          });
        });
        const accept = make("button", "pc-button", "Accept");
        accept.type = "button";
        accept.addEventListener("click", () => {
          act({ type: "accept", transactionId: tx.id });
        });
        actions.append(decline, accept);
        confirmView.appendChild(actions);
        return true;
      }

      if (confirmed || tx.phase === "confirmed" || tx.phase === "preparing" ||
          tx.phase === "prepared" || tx.phase === "finalizing") {
        confirmView.appendChild(make("h3", "", kind === "swap" ? "Finalizing Swap Control" : "Finalizing Tether"));
        confirmView.appendChild(make("p", "pc-tether-meta", confirmed
          ? "Your Confirm is recorded. The two-account commit is being completed."
          : "Both players have confirmed. The two-account commit is being completed."));
        const actions = make("div", "pc-tether-actions");
        const cancel = make("button", "pc-button", "Cancel Transaction");
        cancel.type = "button";
        cancel.disabled = !!confirmed;
        cancel.addEventListener("click", () => {
          act({ type: "cancel", transactionId: tx.id, reason: "USER_CANCELLED" },
            { title: "Cancelled", message: "The pending transaction was cancelled. No new tether or swap is active.", isError: false });
        });
        actions.appendChild(cancel);
        confirmView.appendChild(actions);
        return true;
      }

      if (tx.phase !== "accepted" && tx.phase !== "confirming") return false;

      confirmView.appendChild(make("h3", "", kind === "swap" ? "Confirm Control Swap" : "Confirm Tether"));
      confirmView.appendChild(make("p", "pc-tether-meta",
        kind === "swap"
          ? otherName + " (" + otherId + ") wants to swap control with you. If you confirm, " + otherName + " becomes your Puppet and you become their Puppeteer."
          : otherName + " (" + otherId + ") will become your sole Puppeteer."));
      confirmView.appendChild(make("p", "pc-tether-meta",
        "This is a separate confirmation screen. Confirm stays disabled for five seconds and needs a deliberate click. No automatic confirmation is possible."));
      const countdown = make("div", "pc-tether-countdown", "");
      confirmView.appendChild(countdown);
      const actions = make("div", "pc-tether-actions");
      const confirm = make("button", "pc-button", "Confirm");
      confirm.type = "button";
      confirm.addEventListener("click", () => {
        if (confirm.disabled) return;
        act({ type: "confirm", transactionId: tx.id });
      });
      const cancel = make("button", "pc-button", "Cancel");
      cancel.type = "button";
      cancel.addEventListener("click", () => {
        act({ type: "cancel", transactionId: tx.id, reason: "USER_CANCELLED" },
          { title: "Cancelled", message: "The pending transaction was cancelled. No tether or swap is active.", isError: false });
      });
      actions.append(confirm, cancel);
      confirmView.appendChild(actions);
      const readyAt = Number.isFinite(tx.confirmReadyAt) ? tx.confirmReadyAt : Date.now() + 5000;
      registerGate({
        button: confirm,
        label: "Confirm",
        readyAt,
        countdown,
        waitingText: "Confirm available in",
        readyText: "You may now confirm. A separate click is required."
      });
      return true;
    }

    function renderMain() {
      const current = session();
      const own = ownId();
      const record = snapshot?.record || null;
      const pending = findPending(record, own);
      const players = roomPlayers();
      const inRoom = new Set(players.map(player => String(player.memberNumber)));
      mainView.replaceChildren();

      // Incoming bond request with the two consent gates.
      if (pending && pending.kind === "bond" && pending.phase === "requested" &&
          String(pending.target) === own) {
        const requesterId = String(pending.requester);
        const requester = players.find(player => String(player.memberNumber) === requesterId);
        const requesterName = requester?.name || ("Player " + requesterId);
        const card = section("Incoming Tether Request");
        card.appendChild(make("div", "pc-tether-name", playerLabel(requesterName, requesterId)));
        card.appendChild(make("p", "pc-tether-meta",
          requesterName + " (" + requesterId + ") wants to become your sole Puppeteer."));
        card.appendChild(make("p", "pc-tether-meta",
          "No is available immediately. Yes stays disabled for five seconds. Yes opens a separate confirmation screen with its own five-second countdown."));
        const countdown = make("div", "pc-tether-countdown", "");
        card.appendChild(countdown);
        const actions = make("div", "pc-tether-actions");
        const no = make("button", "pc-button", "No");
        no.type = "button";
        no.addEventListener("click", () => {
          act({ type: "decline", transactionId: pending.id },
            { title: "Request declined", message: "No tether was created.", isError: false });
        });
        const yes = make("button", "pc-button", "Yes");
        yes.type = "button";
        yes.addEventListener("click", () => {
          if (yes.disabled) return;
          const result = act({ type: "accept", transactionId: pending.id });
          if (result) confirmTxId = pending.id;
        });
        actions.append(no, yes);
        card.appendChild(actions);
        mainView.appendChild(card);
        const readyAt = Number.isFinite(pending.acceptReadyAt) ? pending.acceptReadyAt : Date.now() + 5000;
        registerGate({
          button: yes, label: "Yes", readyAt, countdown,
          waitingText: "Yes available in",
          readyText: "You may now choose Yes or No. Yes opens the separate confirmation screen."
        });
      }

      // Incoming swap request.
      if (pending && pending.kind === "swap" && pending.phase === "requested" &&
          String(pending.target) === own) {
        const requesterId = String(pending.requester);
        const requester = players.find(player => String(player.memberNumber) === requesterId);
        const requesterName = requester?.name || ("Player " + requesterId);
        const card = section("Swap Control Request");
        card.appendChild(make("div", "pc-tether-name", playerLabel(requesterName, requesterId)));
        card.appendChild(make("p", "pc-tether-meta",
          requesterName + " proposes a control swap. Your current tether stays active unless both players Accept and Confirm."));
        const actions = make("div", "pc-tether-actions");
        const decline = make("button", "pc-button", "Decline");
        decline.type = "button";
        decline.addEventListener("click", () => {
          act({ type: "decline", transactionId: pending.id },
            { title: "Swap declined", message: "Your original tether is unchanged.", isError: false });
        });
        const accept = make("button", "pc-button", "Accept");
        accept.type = "button";
        accept.addEventListener("click", () => { act({ type: "accept", transactionId: pending.id }); });
        actions.append(decline, accept);
        card.appendChild(actions);
        mainView.appendChild(card);
      }

      // Pending outgoing or waiting transaction.
      if (pending && !(pending.kind === "bond" && pending.phase === "requested" && String(pending.target) === own) &&
          !(pending.kind === "swap" && pending.phase === "requested" && String(pending.target) === own)) {
        const otherId = String(pending.requester) === own ? String(pending.target) : String(pending.requester);
        const other = players.find(player => String(player.memberNumber) === otherId);
        const card = section("Pending Transaction");
        card.appendChild(make("div", "pc-tether-name",
          (pending.kind === "swap" ? "Swap Control" : "Tether Request") + " with " + playerLabel(other?.name || ("Player " + otherId), otherId)));
        card.appendChild(make("p", "pc-tether-meta", "Phase: " + String(pending.phase || "pending")));
        card.appendChild(make("p", "pc-tether-meta",
          "No relationship change is active until both accounts complete the two-sided commit. You can cancel this transaction at any time."));
        const actions = make("div", "pc-tether-actions");
        const cancel = make("button", "pc-button", "Cancel Transaction");
        cancel.type = "button";
        cancel.addEventListener("click", () => {
          act({ type: "cancel", transactionId: pending.id, reason: "USER_CANCELLED" },
            { title: "Transaction cancelled", message: "No new tether or swap is active.", isError: false });
        });
        actions.appendChild(cancel);
        card.appendChild(actions);
        mainView.appendChild(card);
      }

      // Your status.
      const ownName = String(ROOT.Player?.Nickname || ROOT.Player?.Name || "Player");
      const status = section("Your Status");
      const roleBits = [];
      if (record?.parent) roleBits.push("Puppet");
      if ((record?.children || []).length) roleBits.push("Puppeteer");
      status.appendChild(make("div", "pc-tether-name", playerLabel(ownName, own)));
      status.appendChild(make("p", "pc-tether-meta",
        "Role: " + (roleBits.length ? roleBits.join(" and ") : "Not tethered") +
        " · Tether requests: " + (snapshot?.requestsAllowed === false ? "Disabled" : "Enabled")));
      if (snapshot?.domBlocked) {
        status.appendChild(make("p", "pc-tether-meta",
          "Your Puppeteer has blocked your Dom Client. You keep your Puppet-side controls and safety actions. You cannot manage outgoing Puppets until the block is removed."));
      }
      if (record?.seal) {
        status.appendChild(make("p", "pc-tether-meta",
          "Puppeteer access is currently blocked for this tether by your Puppeteer."));
      }
      if (!record?.parent && !pending) {
        status.appendChild(make("p", "pc-tether-empty", "You are not tethered to a Puppeteer."));
      }
      const safety = make("div", "pc-tether-safety");
      if (record?.parent) {
        const parentId = String(record.parent.memberNumber);
        const parent = players.find(player => String(player.memberNumber) === parentId);
        const parentName = parent?.name || record.parent.name || ("Player " + parentId);
        const parentCard = section("Tethered By");
        const conn = connectionFor(parentId);
        const row = make("div", "pc-tether-row");
        const info = make("div");
        info.append(
          make("div", "pc-tether-name", playerLabel(parentName, parentId)),
          make("p", "pc-tether-meta", "This player controls your Puppet Client. Only your Puppeteer can normally Release this tether. Safeword stays available for emergencies.")
        );
        row.append(info, statusBadge(conn.text, conn.kind));
        parentCard.appendChild(row);
        mainView.appendChild(parentCard);
      }
      const safeword = make("button", "pc-button", "Safeword");
      safeword.type = "button";
      safeword.disabled = !record?.parent;
      safeword.title = "Emergency release from your current Puppeteer tether";
      safeword.addEventListener("click", () => {
        act({ type: "safeword" }, {
          title: "Safeword used",
          message: "Your tether was cleared locally. The other client will reconcile the release when it is online.",
          isError: false
        });
      });
      safety.appendChild(safeword);
      const allow = make("button", "pc-button",
        snapshot?.requestsAllowed === false ? "Enable Tether Requests" : "Disable Tether Requests");
      allow.type = "button";
      allow.addEventListener("click", () => {
        const next = snapshot?.requestsAllowed === false;
        act({ type: "allowRequests", enabled: next }, {
          title: "Allow Tether Requests",
          message: next ? "Tether requests are now enabled." : "Tether requests are now disabled. Pending incoming requests were cancelled.",
          isError: false
        });
      });
      safety.appendChild(allow);
      const reconcile = make("button", "pc-button", "Reconcile Now");
      reconcile.type = "button";
      reconcile.addEventListener("click", () => {
        try { session()?.reconcile?.(); } catch (error) {
          setFeedback("Reconcile failed", error instanceof Error ? error.message : String(error), true);
          return;
        }
        setFeedback("Reconciliation requested", "Saved relationships are checked with online accounts. Unverified entries stay marked until the other client answers.", false);
      });
      safety.appendChild(reconcile);
      status.appendChild(safety);
      mainView.appendChild(status);

      // Your Puppets.
      const puppetsSection = section("Your Puppets");
      const puppets = Array.isArray(record?.children) ? record.children : [];
      const world = typeof current?.getWorld === "function" ? current.getWorld() : null;
      if (!puppets.length) {
        puppetsSection.appendChild(make("p", "pc-tether-empty",
          "You do not currently have any Puppets. Saved Puppets appear here immediately after Puppet Client is re-enabled."));
      }
      for (const puppet of puppets) {
        const puppetId = String(puppet.memberNumber);
        const roomPlayer = players.find(player => String(player.memberNumber) === puppetId);
        const name = roomPlayer?.name || puppet.name || ("Player " + puppetId);
        const conn = connectionFor(puppetId);
        const row = make("div", "pc-tether-row");
        const info = make("div");
        info.append(
          make("div", "pc-tether-name", playerLabel(name, puppetId)),
          make("p", "pc-tether-meta", "Verified tether · Puppet")
        );
        const peerRecord = world?.accounts?.[puppetId] || null;
        const blockedBy = peerRecord?.domBlocked?.by ? String(peerRecord.domBlocked.by) : null;
        const ownPuppets = Array.isArray(peerRecord?.children) ? peerRecord.children.length : 0;
        const blockCheck = typeof current?.canBlockDom === "function"
          ? current.canBlockDom(puppetId)
          : { ok: false, message: "Block eligibility is unavailable." };
        if (blockedBy === own) {
          info.appendChild(make("p", "pc-tether-meta", "Dom Client blocked by you. The Puppet keeps their Puppet-side controls and Safeword."));
        } else if (blockedBy) {
          info.appendChild(make("p", "pc-tether-meta", "Dom Client blocked by another relation."));
        } else if (ownPuppets > 0) {
          info.appendChild(make("p", "pc-tether-meta",
            "Dom Client cannot be blocked: this Puppet controls " + ownPuppets + " of their own. Their Dom Client stays enabled."));
        }
        const actions = make("div", "pc-tether-actions");
        const view = make("button", "pc-button", "View Controls");
        view.type = "button";
        const selectable = (ROOT.PuppetClientPuppeteer?.getParticipants?.() || [])
          .some(item => String(item.id) === puppetId && item.bonded);
        view.disabled = !!snapshot?.domBlocked || conn.text !== "Connected" || !selectable;
        view.addEventListener("click", () => {
          ROOT.PuppetClientPuppeteer?.selectParticipant?.(puppetId);
          api.setStatus && api.setStatus("Selected " + playerLabel(name, puppetId) + " in the Control tab.");
          setFeedback("Puppet selected", "Use the Control tab to manage " + playerLabel(name, puppetId) + ".", false);
        });
        actions.appendChild(view);

        const swap = make("button", "pc-button", "Swap Control");
        swap.type = "button";
        swap.disabled = !!snapshot?.domBlocked || conn.text !== "Connected" || !!pending;
        swap.addEventListener("click", () => {
          const result = act({ type: "swap", puppetMemberNumber: Number(puppetId) });
          if (result) {
            setFeedback("Swap Control requested",
              "Your current tether stays active until both players Accept, wait five seconds, Confirm and complete the two-sided commit.", false);
          }
        });
        actions.appendChild(swap);

        const release = make("button", "pc-button", "Release");
        release.type = "button";
        release.disabled = !!snapshot?.domBlocked || conn.text !== "Connected" || !!pending;
        release.addEventListener("click", () => {
          act({ type: "release", puppetMemberNumber: Number(puppetId) },
            { title: "Tether released", message: "Released " + playerLabel(name, puppetId) + ". Unrelated relationships and settings are kept.", isError: false });
        });
        actions.appendChild(release);

        const block = make("button", "pc-button", blockedBy === own ? "Unblock Dom Client" : "Block Dom Client");
        block.type = "button";
        if (blockedBy === own) {
          block.addEventListener("click", () => {
            act({ type: "dom-unblock", puppetMemberNumber: Number(puppetId) },
              { title: "Dom Client unblocked", message: "Dom Client access is restored for " + playerLabel(name, puppetId) + ". Saved settings and relationships are kept.", isError: false });
          });
        } else {
          block.disabled = !!blockedBy || !blockCheck.ok || conn.text !== "Connected";
          block.title = blockedBy ? "Already blocked by another relation." :
            (!blockCheck.ok ? blockCheck.message : "Block this Puppet's Dom Client. Allowed only while they have no Puppets of their own.");
          block.addEventListener("click", () => {
            act({ type: "dom-block", puppetMemberNumber: Number(puppetId) },
              { title: "Dom Client blocked", message: "Dom Client controls are disabled for " + playerLabel(name, puppetId) + ". Their Puppet-side controls and Safeword stay available.", isError: false });
          });
        }
        actions.appendChild(block);

        row.append(info, actions);
        row.appendChild(statusBadge(conn.text, conn.kind));
        puppetsSection.appendChild(row);
      }
      mainView.appendChild(puppetsSection);

      // Request Tether from room players.
      const requestSection = section("Request Tether");
      requestSection.appendChild(make("p", "pc-tether-meta",
        "Choose a player in your current room. You ask to become their sole Puppeteer. Both players must stay in the same room to send and answer."));
      if (snapshot?.domBlocked) {
        requestSection.appendChild(make("p", "pc-tether-meta",
          "Your Dom Client is blocked, so outgoing tether requests are disabled. Release or unblock first."));
      }
      if (!players.length) {
        requestSection.appendChild(make("p", "pc-tether-empty",
          "No other players are in this room right now."));
      } else {
        const select = make("select", "pc-tether-select");
        select.setAttribute("aria-label", "Select a player in this room");
        const placeholder = make("option", "", "Select a player…");
        placeholder.value = "";
        select.appendChild(placeholder);
        for (const player of players) {
          const option = make("option", "", playerLabel(player.name, player.memberNumber));
          option.value = String(player.memberNumber);
          select.appendChild(option);
        }
        if (selectedTarget && !players.some(player => String(player.memberNumber) === selectedTarget)) {
          selectedTarget = "";
        }
        select.value = selectedTarget;
        select.addEventListener("change", () => {
          selectedTarget = String(select.value || "");
          render();
        });
        requestSection.appendChild(select);
        const actions = make("div", "pc-tether-actions");
        const request = make("button", "pc-button", "Request Tether");
        request.type = "button";
        request.disabled = !selectedTarget || !!snapshot?.domBlocked || !!pending;
        request.addEventListener("click", () => {
          const player = players.find(item => String(item.memberNumber) === selectedTarget);
          if (!player) return;
          const result = act({
            type: "request",
            targetMemberNumber: player.memberNumber,
            targetName: player.name
          });
          if (result) {
            setFeedback("Tether request sent",
              "Request sent to " + playerLabel(player.name, player.memberNumber) +
              ". No tether exists until they decline or wait five seconds, click Yes, then Confirm on the separate screen.", false);
          }
        });
        actions.appendChild(request);
        if (selectedTarget) {
          const blockedMembers = (record?.blockedMembers || []).map(String);
          const isBlocked = blockedMembers.includes(selectedTarget);
          const toggle = make("button", "pc-button", isBlocked ? "Unblock Requests" : "Block Requests");
          toggle.type = "button";
          toggle.addEventListener("click", () => {
            act({ type: isBlocked ? "unblock" : "block", memberNumber: Number(selectedTarget) },
              { title: isBlocked ? "Requests unblocked" : "Requests blocked",
                message: isBlocked ? "This player can request a tether again." : "Requests from this player are blocked on your account.",
                isError: false });
          });
          actions.appendChild(toggle);
        }
        requestSection.appendChild(actions);
      }
      mainView.appendChild(requestSection);

      // Durable outbox / recovery information.
      const journal = Array.isArray(snapshot?.journal) ? snapshot.journal : [];
      if (journal.length) {
        const recovery = section("Pending Synchronisation");
        recovery.appendChild(make("p", "pc-tether-meta",
          journal.length + " relationship event" + (journal.length === 1 ? "" : "s") +
          " waiting for confirmation from the other account. They are saved and retried automatically when the player is available."));
        mainView.appendChild(recovery);
      }
    }

    function render() {
      if (stopped) return;
      stopCountdown();
      snapshot = readSnapshot();
      const own = ownId();
      const record = snapshot?.record || null;
      const pending = findPending(record, own);

      if (feedback) {
        notice.hidden = false;
        notice.className = "pc-tether-notice" + (feedback.isError ? " error" : "");
        notice.textContent = feedback.title + ": " + feedback.message;
      } else if (snapshot?.notice && snapshot.notice.message) {
        notice.hidden = false;
        notice.className = "pc-tether-notice" + (snapshot.notice.isError ? " error" : "");
        notice.textContent = snapshot.notice.title + ": " + snapshot.notice.message;
      } else {
        notice.hidden = true;
        notice.textContent = "";
      }

      let showingConfirm = false;
      if (pending && needsConfirmView(pending, own)) {
        confirmView.replaceChildren();
        showingConfirm = renderConfirm(pending, own);
      }
      if (!pending) confirmTxId = null;

      if (showingConfirm) {
        mainView.hidden = true;
        confirmView.hidden = false;
      } else {
        confirmView.hidden = true;
        mainView.hidden = false;
        renderMain();
      }
      startCountdown();
    }

    bindSession();
    roomSignature = currentRoomSignature();
    roomTimer = setInterval(() => {
      if (stopped) return;
      bindSession();
      const next = currentRoomSignature();
      if (next !== roomSignature) {
        roomSignature = next;
        render();
      }
    }, 2000);

    render();
    const apiState = {
      featureId: "tethering",
      hasActionHandler: () => typeof session()?.handleAction === "function",
      getSnapshot: () => readSnapshot(),
      refresh() {
        bindSession();
        render();
      },
      stop() {
        if (stopped) return;
        stopped = true;
        stopCountdown();
        if (roomTimer !== null) {
          clearInterval(roomTimer);
          roomTimer = null;
        }
        try { changeOff?.(); } catch {}
        changeOff = null;
        boundSession = null;
        style.remove();
        root.remove();
      }
    };
    mountedControllers.add(apiState);
    return () => { mountedControllers.delete(apiState); apiState.stop(); };
  }

  const registered = puppeteer.registerFeature({
    id: "tethering",
    title: "Tethering",
    mount
  });

  ROOT.PuppetClientTethering = Object.freeze({
    featureId: "tethering",
    refresh() {
      for (const controller of [...mountedControllers]) controller.refresh();
    },
    stop() {
      try { registered(); } catch {}
      if (ROOT.PuppetClientTethering) {
        try { delete ROOT.PuppetClientTethering; } catch {}
      }
    }
  });
  console.info("[Puppet Client Tethering] Tethering tab registered in the Puppet Client panel.");
})();
