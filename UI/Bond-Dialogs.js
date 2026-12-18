/* Puppet Client relationship dialogs.
 * All player-controlled values are written with textContent, never parsed as HTML.
 * The account/network service is connected later by the runtime and registers one action handler.
 */
(() => {
  "use strict";
  const ROOT = window;
  const KEY = "__PUPPET_BOND_DIALOGS__";
  const STYLE_ID = "puppet-bond-dialogs-style";
  const old = ROOT[KEY];
  if (old && typeof old.stop === "function") {
    try { old.stop(); } catch {}
  }

  let overlay = null;
  let panel = null;
  let body = null;
  let status = null;
  let countdownTimer = null;
  let keyHandler = null;
  let actionHandler = null;
  let safetyDock = null;
  let safewordButton = null;
  let unblockButton = null;
  let safetyState = { hasPuppetBond: false, locallyBlocked: false };

  const make = (tag, className, value) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined && value !== null) node.textContent = String(value);
    return node;
  };

  function stopCountdown() {
    if (countdownTimer !== null) {
      clearTimeout(countdownTimer);
      countdownTimer = null;
    }
  }

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = make("style");
    style.id = STYLE_ID;
    style.textContent = [
      "#puppet-bond-overlay{position:fixed;inset:0;z-index:2147483646;display:flex;align-items:center;justify-content:center;padding:18px;background:rgba(4,5,12,.78);font:15px/1.5 system-ui,Segoe UI,sans-serif;color:#f5f2ff}",
      "#puppet-bond-overlay[hidden]{display:none}",
      "#puppet-safety-dock{position:fixed;right:14px;bottom:14px;z-index:2147483645;display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}",
      "#puppet-safety-dock[hidden]{display:none}",
      "#puppet-bond-panel{width:min(820px,96vw);max-height:min(850px,92vh);overflow:auto;background:#111522;border:1px solid #6876a9;border-radius:16px;box-shadow:0 20px 70px #000b;padding:22px}",
      "#puppet-bond-panel *{box-sizing:border-box}",
      ".pbd-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;border-bottom:1px solid #343d5a;padding-bottom:14px;margin-bottom:16px}",
      ".pbd-title{font-size:23px;font-weight:800;letter-spacing:.3px;color:#e3ddff}",
      ".pbd-subtitle{color:#aab2cb;font-size:13px;margin-top:3px}",
      ".pbd-close{border:1px solid #59627c;background:#20283d;color:#eef0ff;border-radius:8px;padding:7px 12px;cursor:pointer}",
      ".pbd-section{border:1px solid #303a54;background:#171e30;border-radius:11px;padding:14px;margin:12px 0}",
      ".pbd-section h3{margin:0 0 9px;font-size:15px;color:#c9d4ff}",
      ".pbd-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0;border-top:1px solid #29334b}",
      ".pbd-row:first-of-type{border-top:0}",
      ".pbd-name{font-weight:650;overflow-wrap:anywhere}",
      ".pbd-meta{font-size:12px;color:#9da8c5}",
      ".pbd-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}",
      ".pbd-button{border:1px solid #6978a7;background:#27334f;color:#f6f4ff;border-radius:8px;padding:9px 13px;font:inherit;font-weight:700;cursor:pointer}",
      ".pbd-button:hover:not(:disabled){background:#35466b;border-color:#a6b6ee}",
      ".pbd-button.primary{background:#4b4d83;border-color:#a2a3e6}",
      ".pbd-button.danger{background:#492b42;border-color:#9c638d}",
      ".pbd-button:disabled{opacity:.42;cursor:not-allowed}",
      ".pbd-empty{color:#aab2cb;font-size:13px;padding:8px 0}",
      ".pbd-note{margin-top:12px;border-left:3px solid #7f8fca;padding:8px 11px;background:#1a2237;color:#c5cce4;font-size:13px;white-space:pre-wrap}",
      ".pbd-error{border-left-color:#d58d9f;color:#ffd9e2}",
      ".pbd-countdown{font-size:17px;font-weight:800;color:#d9d3ff;margin:12px 0}",
      ".pbd-footer{display:flex;justify-content:flex-end;gap:9px;margin-top:16px}",
      "@media(max-width:560px){#puppet-bond-panel{padding:14px}.pbd-row{align-items:flex-start;flex-direction:column}.pbd-title{font-size:19px}}"
    ].join("\n");
    (document.head || document.documentElement).appendChild(style);
  }

  function close() {
    stopCountdown();
    if (keyHandler) {
      ROOT.removeEventListener("keydown", keyHandler, true);
      keyHandler = null;
    }
    overlay?.remove();
    overlay = panel = body = status = null;
  }

  function openFrame(title, subtitle = "") {
    close();
    if (!document.body) return false;
    ensureStyle();
    overlay = make("div");
    overlay.id = "puppet-bond-overlay";
    panel = make("section");
    panel.id = "puppet-bond-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", title);
    const head = make("header", "pbd-head");
    const titleWrap = make("div");
    titleWrap.append(make("div", "pbd-title", title), make("div", "pbd-subtitle", subtitle));
    const closeButton = make("button", "pbd-close", "Close");
    closeButton.type = "button";
    closeButton.addEventListener("click", close);
    head.append(titleWrap, closeButton);
    body = make("div");
    status = make("div", "pbd-note");
    status.hidden = true;
    panel.append(head, body, status);
    overlay.appendChild(panel);
    overlay.addEventListener("click", event => {
      if (event.target === overlay) close();
    });
    document.body.appendChild(overlay);
    keyHandler = event => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    };
    ROOT.addEventListener("keydown", keyHandler, true);
    closeButton.focus({ preventScroll: true });
    return true;
  }

  function setStatus(message, isError = false) {
    if (!status) return;
    status.textContent = String(message || "");
    status.hidden = !message;
    status.classList.toggle("pbd-error", !!isError);
  }

  function sendAction(action) {
    if (typeof actionHandler !== "function") {
      setStatus("The relationship service is not connected. This action was not sent.", true);
      return false;
    }
    try {
      const result = actionHandler(Object.freeze({ ...action }));
      if (result && typeof result.then === "function") {
        result.then(value => {
          if (value && value.ok === false) setStatus(value.message || "The action was rejected.", true);
        }).catch(error => setStatus(error instanceof Error ? error.message : String(error), true));
        return true;
      }
      if (result === false || (result && result.ok === false)) {
        setStatus(result && result.message ? result.message : "The action was rejected.", true);
        return false;
      }
      return result === undefined ? true : result;
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), true);
      return false;
    }
  }

  function button(label, action, style = "", disabled = false) {
    const control = make("button", "pbd-button " + style, label);
    control.type = "button";
    control.disabled = !!disabled;
    if (action) control.addEventListener("click", action);
    return control;
  }

  function section(title) {
    const node = make("section", "pbd-section");
    node.appendChild(make("h3", "", title));
    body.appendChild(node);
    return node;
  }

  function memberLabel(name, number) {
    return String(name || "Unknown player") + " · " + String(number || "Unknown ID");
  }

  function normaliseRoomPlayers(values, ownMemberNumber) {
    if (!Array.isArray(values)) return [];
    const seen = new Set();
    return values.map(value => ({
      memberNumber: Number(value && value.memberNumber),
      name: String(value && (value.name || value.nickname) || "Unknown player")
    })).filter(value => {
      if (!Number.isSafeInteger(value.memberNumber) || value.memberNumber <= 0 ||
          value.memberNumber === Number(ownMemberNumber) || seen.has(value.memberNumber)) return false;
      seen.add(value.memberNumber);
      return true;
    }).sort((a, b) => a.name.localeCompare(b.name) || a.memberNumber - b.memberNumber);
  }

  function findPendingTransaction(record, ownId) {
    const tx = record?.pendingTransaction;
    if (!tx || !tx.id || record.pendingTransactionId !== tx.id ||
        String(tx.requester) !== String(ownId) && String(tx.target) !== String(ownId) ||
        tx.phase === "completed" || tx.phase === "cancelled") return null;
    return tx;
  }

  function reviewPendingTransaction(tx, ownId, players) {
    const requesterId = String(tx.requester);
    const targetId = String(tx.target);
    const otherId = requesterId === String(ownId) ? targetId : requesterId;
    const other = players.find(player => String(player.memberNumber) === otherId);
    const otherName = other?.name || "Player " + otherId;
    const kind = tx.kind === "swap" ? "swap" : "bond";
    const phase = String(tx.phase || "");
    const accepted = Array.isArray(tx.acceptedBy) &&
      tx.acceptedBy.map(String).includes(String(ownId));
    const confirmed = Array.isArray(tx.confirmedBy) &&
      tx.confirmedBy.map(String).includes(String(ownId));

    if (kind === "bond" && phase === "requested" && targetId === String(ownId)) {
      return showIncomingRequest({
        requesterName: otherName,
        requesterMemberNumber: Number(otherId),
        transactionId: tx.id
      });
    }
    if (kind === "bond" && phase === "requested") {
      return showWaiting("Puppeteer request pending",
        "Your request is waiting for the other player to Accept. No bond exists yet.", tx.id);
    }
    if (kind === "swap" && phase === "requested" && targetId === String(ownId)) {
      return showIncomingSwapRequest({
        requesterName: otherName,
        requesterMemberNumber: Number(otherId),
        transactionId: tx.id
      });
    }
    if (kind === "swap" && phase === "requested") {
      return showWaiting("Swap Control pending",
        "Your current bond remains active while the other player decides whether to Accept.", tx.id);
    }
    if (kind === "swap" && phase === "accepting" && !accepted) {
      return showSwapAcceptance({
        otherName, otherMemberNumber: Number(otherId), transactionId: tx.id
      });
    }
    if (kind === "bond" && (phase === "accepted" || phase === "confirming")) {
      if (requesterId === String(ownId)) {
        return showWaiting("Request accepted",
          "The target has accepted. They must wait five seconds and click Confirm; the two-account commit will then complete on both sides.",
          tx.id);
      }
      return confirmed
        ? showWaiting("Confirmation sent",
          "Your Confirm is recorded. The two-account commit is being completed.", tx.id)
        : showConfirm({
          transactionId: tx.id, kind, readyAt: tx.confirmReadyAt,
          otherName, otherMemberNumber: Number(otherId)
        });
    }
    if (kind === "swap" && (phase === "accepted" || phase === "confirming")) {
      if (confirmed) {
        return showWaiting("Swap Control confirmation sent",
          "Your Confirm has been recorded. Waiting for the other account.", tx.id);
      }
      return showConfirm({
        transactionId: tx.id, kind, readyAt: tx.confirmReadyAt,
        otherName, otherMemberNumber: Number(otherId)
      });
    }
    if (phase === "confirmed" || phase === "preparing" ||
        phase === "prepared" || phase === "finalizing") {
      const message = kind === "bond"
        ? (targetId === String(ownId)
          ? "Your Confirm is recorded. The two accounts are completing the bond commit."
          : "The target's Confirm is recorded. The two accounts are completing the bond commit.")
        : "Both players have confirmed. The two-sided account commit is being completed.";
      return showWaiting("Finalizing " + (kind === "swap" ? "Swap Control" : "Puppet Bond"), message, tx.id);
    }
    return showWaiting("Relationship transaction pending",
      "This transaction has not reached a completed state yet.", tx.id);
  }

  function showMenu(options = {}) {
    const ownId = Number(options.memberNumber);
    if (!openFrame("Puppet Client", "Manage your Puppeteer bonds, requests and safety controls")) return false;
    const identity = section("Your profile");
    identity.appendChild(make("div", "pbd-name", String(options.playerName || "Player")));
    identity.appendChild(make("div", "pbd-meta", "User ID " + (Number.isSafeInteger(ownId) ? ownId : "unavailable")));

    const record = options.record && typeof options.record === "object" ? options.record : null;
    const players = normaliseRoomPlayers(options.roomPlayers, ownId);
    const pending = findPendingTransaction(record, ownId);
    const puppets = record && Array.isArray(record.children) ? record.children : [];
    const hasPuppeteer = !!(record && record.parent);
    const connected = hasPuppeteer || puppets.length > 0 || !!pending;
    const blocked = record?.blocked === true;

    if (pending) {
      const pendingSection = section("Pending transaction");
      const isSwap = pending.kind === "swap";
      const otherId = String(pending.requester) === String(ownId)
        ? pending.target : pending.requester;
      const other = players.find(player => String(player.memberNumber) === String(otherId));
      pendingSection.appendChild(make("div", "pbd-row",
        (isSwap ? "Swap Control" : "Puppet Bond Request") + " with " +
        memberLabel(other?.name || ("Player " + otherId), otherId) +
        " · " + String(pending.phase || "pending")));
      const pendingActions = make("div", "pbd-actions");
      pendingActions.append(
        button("Review / Continue", () => reviewPendingTransaction(pending, ownId, players),
          "primary", false),
        button("Cancel Transaction", () => {
          if (sendAction({ type: "cancel", transactionId: pending.id, reason: "USER_CANCELLED" }) !== false) {
            showMessage("Transaction cancelled",
              "The pending relationship transaction was cancelled. No new bond or swap is active.");
          }
        }, "danger", !actionHandler)
      );
      pendingSection.appendChild(pendingActions);
    }

    const roles = section("Your bonds");
    if (record?.seal) {
      roles.appendChild(make("div", "pbd-note",
        "Puppeteer access is currently blocked for this bond by your Puppeteer."));
    }
    if (record && record.parent) {
      const parentRow = make("div", "pbd-row");
      parentRow.appendChild(make("div", "", "Puppet · Puppeteer " + memberLabel(record.parent.name, record.parent.memberNumber)));
      const parentActions = make("div", "pbd-actions");
      parentActions.append(button("Safeword", () => {
        if (sendAction({ type: "safeword" }) !== false) {
          showMessage("Safeword used",
            "Your Puppet bond was cleared locally. The other client will reconcile the release when it is online.");
        }
      }, "danger", !actionHandler));
      parentRow.appendChild(parentActions);
      roles.appendChild(parentRow);
    } else {
      roles.appendChild(make("div", "pbd-empty", "You do not currently have a verified Puppeteer."));
    }
    if (!puppets.length) {
      roles.appendChild(make("div", "pbd-empty", "You do not currently have any verified Puppets."));
    } else {
      for (const puppet of puppets) {
        const row = make("div", "pbd-row");
        row.appendChild(make("div", "", memberLabel(puppet.name, puppet.memberNumber)));
        const actions = make("div", "pbd-actions");
        actions.append(
          button("Swap Control", () => sendAction({
            type: "swap", puppetMemberNumber: Number(puppet.memberNumber)
          }), "", !actionHandler),
          button("Release", () => sendAction({
            type: "release", puppetMemberNumber: Number(puppet.memberNumber)
          }), "danger", !actionHandler)
        );
        row.appendChild(actions);
        roles.appendChild(row);
      }
    }

    const requests = section("Request to Become Puppeteer");
    requests.appendChild(make("p", "pbd-meta",
      "Open another player's profile to request to become their Puppeteer. Both players must be in the same room."));
    if (!players.length) {
      requests.appendChild(make("div", "pbd-empty", "Join a chat room with other players to request a Puppet bond."));
    } else {
      for (const player of players) {
        const row = make("div", "pbd-row");
        row.appendChild(make("div", "", memberLabel(player.name, player.memberNumber)));
        const playerBlocked = (record?.blockedMembers || []).map(String).includes(String(player.memberNumber));
        const actions = make("div", "pbd-actions");
        actions.append(
          button(playerBlocked ? "Unblock Requests" : "Block Requests", () => {
            const result = sendAction({
              type: playerBlocked ? "unblock" : "block",
              memberNumber: player.memberNumber
            });
            if (result !== false) setStatus(playerBlocked
              ? "This player can request a Puppet bond again."
              : "Requests from this player are blocked on your account.");
          }, "", !actionHandler),
          button(record?.seal ? "Puppeteer access blocked" : "Request to Become Puppeteer", () => {
            const result = sendAction({
              type: "request",
              targetMemberNumber: player.memberNumber,
              targetName: player.name
            });
            if (result !== false) setStatus("Request sent. It is not a bond until the target Accepts and clicks Confirm after five seconds.");
          }, "primary", !actionHandler || !!record?.seal)
        );
        row.appendChild(actions);
        requests.appendChild(row);
      }
    }

    const blockSection = section("Block Puppeteer");
    if (connected) {
      blockSection.appendChild(make("p", "pbd-meta",
        "Block Puppeteer can be enabled only when you have no active Puppet bonds or pending transactions."));
    } else if (blocked) {
      blockSection.appendChild(make("p", "pbd-meta", "Block Puppeteer is enabled on this account."));
      blockSection.appendChild(button("Disable Block Puppeteer", () => {
        const result = sendAction({ type: "localBlock", enabled: false });
        if (result !== false) showMessage("Block Puppeteer disabled", "The Puppet Client profile entry and panel are available again.");
      }, "primary", !actionHandler));
    } else {
      blockSection.appendChild(make("p", "pbd-meta",
        "Hide the Puppet Client profile entry, panel and requests on this account. Only you can disable it."));
      blockSection.appendChild(button("Enable Block Puppeteer", () => {
        const result = sendAction({ type: "localBlock", enabled: true });
        if (result !== false) close();
      }, "danger", !actionHandler));
    }

    if (!actionHandler) {
      setStatus("The account relationship session is not active. Reconnect before using relationship actions.", true);
    }
    return true;
  }

  function showPeerMenu(options = {}) {
    const ownId = Number(options.memberNumber);
    const targetId = Number(options.targetMemberNumber);
    const targetName = String(options.targetName || "Unknown player");
    if (!openFrame("Puppet Client", "Request to become this player's Puppeteer")) return false;
    if (!Number.isSafeInteger(targetId) || targetId <= 0 || targetId === ownId) {
      setStatus("This player profile cannot receive a Puppeteer request.", true);
      return true;
    }
    const record = options.record && typeof options.record === "object" ? options.record : null;
    if (record?.blocked) {
      setStatus("Block Puppeteer is enabled on your account. Disable it locally before sending requests.", true);
      return true;
    }

    const details = section("Player");
    details.appendChild(make("div", "pbd-name", memberLabel(targetName, targetId)));
    details.appendChild(make("p", "pbd-meta",
      "A bond request asks to become their sole Puppeteer. They must Accept, wait five seconds, and click Confirm. You cannot create a bond silently."));

    const playerBlocked = (record?.blockedMembers || []).map(String).includes(String(targetId));
    const actions = make("div", "pbd-actions");
    actions.append(
      button("Request to Become Puppeteer", () => {
        const result = sendAction({
          type: "request",
          targetMemberNumber: targetId,
          targetName
        });
        if (result !== false) {
          setStatus("Request sent. The target must Accept and then Confirm after five seconds. No bond exists yet.");
        }
      }, "primary", !actionHandler),
      button(playerBlocked ? "Unblock Requests" : "Block Requests", () => {
        const result = sendAction({
          type: playerBlocked ? "unblock" : "block",
          memberNumber: targetId
        });
        if (result !== false) {
          showMessage(
            playerBlocked ? "Requests unblocked" : "Requests blocked",
            playerBlocked
              ? "This player can request a Puppet bond again."
              : "Requests from this player are blocked on your account."
          );
        }
      }, "", !actionHandler)
    );
    details.appendChild(actions);

    const note = section("Requirements");
    note.appendChild(make("p", "pbd-meta",
      "Both players must be in the same room. A player cannot become their own Puppeteer, steal an existing bond, or create a circular chain. Your Safeword remains available after a bond is active."));
    if (!actionHandler) {
      setStatus("The account relationship session is not active. Reconnect before using relationship actions.", true);
    }
    return true;
  }

  function showIncomingRequest(data = {}) {
    const requesterId = Number(data.requesterMemberNumber);
    const requesterName = String(data.requesterName || "Unknown player");
    const txId = String(data.transactionId || "");
    if (!openFrame("Puppeteer Request", "A player wants to become your sole Puppeteer.")) return false;
    const details = section("Request details");
    details.appendChild(make("h3", "pbd-name", memberLabel(requesterName, requesterId)));
    details.appendChild(make("p", "", requesterName + " (" + requesterId + ") wants to become your sole Puppeteer."));
    details.appendChild(make("p", "", "They will have exclusive control of your Puppet Client while this bond is active."));
    details.appendChild(make("p", "pbd-meta",
      "Do you want to proceed? If you Accept, you must wait five seconds and click Confirm. Your Safeword remains available."));
    const actions = make("div", "pbd-footer");
    actions.append(
      button("Decline", () => {
        if (sendAction({ type: "decline", transactionId: txId }) !== false) {
          showMessage("Request declined", "No Puppet bond has been created.");
        }
      }, "danger", !actionHandler),
      button("Accept", () => {
        const result = sendAction({ type: "accept", transactionId: txId });
        if (result === false) return;
        if (result && Number.isFinite(result.confirmReadyAt)) {
          showConfirm({
            transactionId: txId, kind: "bond", readyAt: result.confirmReadyAt,
            otherName: requesterName, otherMemberNumber: requesterId
          });
        } else {
          showWaiting("Acceptance sent", "Your Accept was received. Wait five seconds, then click Confirm when the button becomes available.", txId);
        }
      }, "primary", !actionHandler)
    );
    details.appendChild(actions);
    if (!actionHandler) setStatus("The relationship service is not connected. No action can be sent yet.", true);
    return true;
  }

  function showIncomingSwapRequest(data = {}) {
    const requesterId = Number(data.requesterMemberNumber);
    const requesterName = String(data.requesterName || "Unknown player");
    const txId = String(data.transactionId || "");
    if (!openFrame("Swap Control Request", "Your current Puppeteer proposes a control swap.")) return false;
    const details = section("Proposed swap");
    details.appendChild(make("p", "", requesterName + " (" + requesterId + ") wants to swap control with you."));
    details.appendChild(make("p", "", "If you confirm, " + requesterName + " will become your Puppet and you will become their Puppeteer."));
    details.appendChild(make("p", "pbd-meta",
      "The current bond remains in place unless both players Accept, wait five seconds, Confirm, and finish the two-sided commit."));
    const actions = make("div", "pbd-footer");
    actions.append(
      button("Decline", () => {
        if (sendAction({ type: "decline", transactionId: txId }) !== false) {
          showMessage("Swap declined", "Your original bond remains unchanged.");
        }
      }, "danger", !actionHandler),
      button("Accept", () => {
        if (sendAction({ type: "accept", transactionId: txId }) !== false) {
          showWaiting("Swap accepted", "Waiting for the other player to Accept. Your original bond remains active.", txId);
        }
      }, "primary", !actionHandler)
    );
    details.appendChild(actions);
    if (!actionHandler) setStatus("The relationship service is not connected. No action can be sent yet.", true);
    return true;
  }

  function showSwapAcceptance(data = {}) {
    const otherName = String(data.otherName || "Unknown player");
    const otherId = Number(data.otherMemberNumber);
    const txId = String(data.transactionId || "");
    if (!openFrame("Swap Control", "The other player has Accepted the proposed swap.")) return false;
    const details = section("Your acceptance is still required");
    details.appendChild(make("p", "", otherName + " (" + otherId + ") has Accepted. You must also Accept before either player can Confirm."));
    const actions = make("div", "pbd-footer");
    actions.append(
      button("Decline Swap", () => {
        if (sendAction({ type: "cancel", transactionId: txId, reason: "DECLINED" }) !== false) {
          showMessage("Swap declined", "Your original bond remains unchanged.");
        }
      }, "danger", !actionHandler),
      button("Accept Swap", () => {
        const result = sendAction({ type: "accept", transactionId: txId });
        if (result === false) return;
        if (result && Number.isFinite(result.confirmReadyAt)) {
          showConfirm({
            transactionId: txId, kind: "swap", readyAt: result.confirmReadyAt,
            otherName, otherMemberNumber: otherId
          });
        } else {
          showWaiting("Acceptance sent", "Waiting for both Accept actions before the five-second Confirm countdown.", txId);
        }
      }, "primary", !actionHandler)
    );
    details.appendChild(actions);
    return true;
  }

  function showConfirm(data = {}) {
    const txId = String(data.transactionId || "");
    const kind = data.kind === "swap" ? "swap" : "bond";
    const readyAt = Number.isFinite(data.readyAt) ? data.readyAt : Date.now() + 5000;
    if (!openFrame(
      kind === "swap" ? "Confirm Control Swap" : "Confirm Puppeteer Connection",
      "This is a separate, required confirmation."
    )) return false;
    const details = section("Final confirmation");
    details.appendChild(make("p", "", kind === "swap"
      ? String(data.otherName || "the other player") + " (" + Number(data.otherMemberNumber) + ") wants to swap control with you. If you confirm, " + String(data.otherName || "the other player") + " will become your Puppet and you will become their Puppeteer."
      : String(data.otherName || "the other player") + " (" + Number(data.otherMemberNumber) + ") will become your sole Puppeteer."));
    if (kind === "bond") {
      details.appendChild(make("p", "", "While this bond is active, only your Puppeteer can release you through the normal bond-management interface. Your Safeword remains available."));
    }
    details.appendChild(make("p", "pbd-meta", "The Confirm button stays disabled for five seconds. It will not activate automatically."));
    const countdown = make("div", "pbd-countdown", "");
    const confirm = button("Confirm (5)", () => {
      if (confirm.disabled) return;
      const result = sendAction({ type: "confirm", transactionId: txId });
      if (result !== false) showWaiting("Confirmation sent", "Waiting for the other account and the two-sided commit. The relationship is not active until that commit completes.", txId);
    }, "primary", true);
    const cancel = button("Cancel", () => {
      if (sendAction({ type: "cancel", transactionId: txId, reason: "USER_CANCELLED" }) !== false) {
        showWaiting("Cancelled", "The pending relationship transaction was cancelled. No new bond or swap is active.");
      }
    }, "danger", !actionHandler);
    details.append(countdown, confirm);
    const footer = make("div", "pbd-footer");
    footer.appendChild(cancel);
    details.appendChild(footer);
    const tick = () => {
      const remaining = Math.max(0, readyAt - Date.now());
      if (remaining > 0) {
        countdown.textContent = "Confirm available in " + Math.ceil(remaining / 1000) + " seconds";
        confirm.disabled = true;
        confirm.textContent = "Confirm (" + Math.ceil(remaining / 1000) + ")";
        countdownTimer = setTimeout(tick, Math.min(1000, remaining));
      } else {
        stopCountdown();
        countdown.textContent = "You may now confirm. A separate click is required.";
        confirm.disabled = !actionHandler;
        confirm.textContent = "Confirm";
      }
    };
    tick();
    return true;
  }

  function showWaiting(title, message, transactionId = null) {
    if (!openFrame(title || "Waiting", "No relationship becomes active until the two-sided protocol completes.")) return false;
    const details = section("Status");
    details.appendChild(make("p", "", message || "Waiting for the other player's response."));
    const footer = make("div", "pbd-footer");
    if (transactionId) {
      footer.appendChild(button("Cancel Transaction", () => {
        if (sendAction({ type: "cancel", transactionId, reason: "USER_CANCELLED" }) !== false) {
          showMessage("Cancelled", "The pending relationship transaction was cancelled. No new bond or swap is active.");
        }
      }, "danger", !actionHandler));
    }
    footer.appendChild(button("Close", close, ""));
    details.appendChild(footer);
    return true;
  }

  function showMessage(title, message, isError = false) {
    if (!openFrame(title || "Puppet Client", "")) return false;
    const details = section(title || "Status");
    details.appendChild(make("p", "", message || ""));
    details.appendChild(button("Close", close, ""));
    if (isError) setStatus(message, true);
    return true;
  }

  function ensureSafetyDock() {
    if (safetyDock || !document.body) return;
    ensureStyle();
    safetyDock = make("div");
    safetyDock.id = "puppet-safety-dock";
    safetyDock.setAttribute("role", "region");
    safetyDock.setAttribute("aria-label", "Puppet Client safety controls");
    safewordButton = button("Safeword", () => {
      const result = sendAction({ type: "safeword" });
      if (result === false) return;
      showMessage("Safeword used",
        "Your Puppet bond was cleared locally. The other client will reconcile the release when it is online.");
    }, "danger", true);
    safewordButton.title = "Emergency release from your current Puppeteer bond";
    unblockButton = button("Disable Block Puppeteer", () => {
      const result = sendAction({ type: "localBlock", enabled: false });
      if (result === false) return;
      syncSafety({ hasPuppetBond: safetyState.hasPuppetBond, locallyBlocked: false });
    }, "primary", true);
    unblockButton.title = "Turn off Block Puppeteer on this account";
    safetyDock.append(safewordButton, unblockButton);
    safetyDock.hidden = true;
    document.body.appendChild(safetyDock);
  }

  function syncSafety(options = {}) {
    safetyState = {
      hasPuppetBond: options.hasPuppetBond === true,
      locallyBlocked: options.locallyBlocked === true
    };
    if (safetyState.hasPuppetBond || safetyState.locallyBlocked) ensureSafetyDock();
    if (!safetyDock) return;
    safewordButton.hidden = !safetyState.hasPuppetBond;
    unblockButton.hidden = !safetyState.locallyBlocked;
    safewordButton.disabled = !actionHandler;
    unblockButton.disabled = !actionHandler;
    safetyDock.hidden = safewordButton.hidden && unblockButton.hidden;
  }

  const api = Object.freeze({
    showMenu,
    showPeerMenu,
    showIncomingRequest,
    showIncomingSwapRequest,
    showSwapAcceptance,
    showConfirm,
    showWaiting,
    showMessage,
    syncSafety,
    close,
    setActionHandler(handler) {
      if (handler !== null && typeof handler !== "function") {
        throw new TypeError("Bond dialog action handler must be a function or null.");
      }
      actionHandler = handler;
      if (safetyDock) syncSafety(safetyState);
    },
    hasActionHandler() {
      return typeof actionHandler === "function";
    },
    stop() {
      close();
      actionHandler = null;
      safetyDock?.remove();
      safetyDock = safewordButton = unblockButton = null;
      safetyState = { hasPuppetBond: false, locallyBlocked: false };
      document.getElementById(STYLE_ID)?.remove();
      if (ROOT[KEY] === api) delete ROOT[KEY];
    }
  });

  ROOT[KEY] = api;
  ROOT.PuppetBondDialogs = api;
  console.info("[Puppet Client] Relationship dialogs ready.");
})();
