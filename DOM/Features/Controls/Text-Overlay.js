/* Lucy Text Overlay control: compose locally and apply only after explicit confirmation. */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.LucyControlPanel) {
    console.error("[Lucy Text Overlay] Control panel is unavailable.");
    return;
  }

  const MAX_TEXT_CHARS = 280;
  const FONTS = {
    system: "system-ui, -apple-system, Segoe UI, sans-serif",
    arial: "Arial, Helvetica, sans-serif",
    serif: 'Georgia, "Times New Roman", serif',
    mono: '"Courier New", monospace',
    rounded: '"Trebuchet MS", Arial, sans-serif'
  };
  const POSITIONS = {
    "top-left": [7, 7],
    "top-center": [50, 7],
    "top-right": [93, 7],
    "middle-left": [7, 50],
    center: [50, 50],
    "middle-right": [93, 50],
    "bottom-left": [7, 93],
    "bottom-center": [50, 93],
    "bottom-right": [93, 93]
  };

  function defaults() {
    return {
      enabled: false,
      text: "",
      color: "#ffffff",
      font: "system",
      fontSize: 4,
      position: "center",
      offsetX: 0,
      offsetY: 0
    };
  }

  function normalise(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    if (typeof value.enabled !== "boolean" ||
        typeof value.text !== "string" ||
        Array.from(value.text).length > MAX_TEXT_CHARS ||
        typeof value.color !== "string" || !/^#[0-9a-f]{6}$/i.test(value.color) ||
        typeof value.font !== "string" || !Object.prototype.hasOwnProperty.call(FONTS, value.font) ||
        typeof value.fontSize !== "number" || !Number.isFinite(value.fontSize) ||
        value.fontSize < 1 || value.fontSize > 10 ||
        typeof value.position !== "string" || !Object.prototype.hasOwnProperty.call(POSITIONS, value.position) ||
        !Number.isInteger(value.offsetX) || value.offsetX < -20 || value.offsetX > 20 ||
        !Number.isInteger(value.offsetY) || value.offsetY < -20 || value.offsetY > 20 ||
        (value.enabled && !value.text.trim())) return null;

    const state = {
      enabled: value.enabled,
      text: value.text,
      color: value.color.toLowerCase(),
      font: value.font,
      fontSize: value.fontSize,
      position: value.position,
      offsetX: value.offsetX,
      offsetY: value.offsetY
    };
    return JSON.stringify(state).length <= 1600 ? state : null;
  }

  function coordinates(state) {
    const base = POSITIONS[state.position];
    const horizontal = state.position.endsWith("left") ? "left"
      : state.position.endsWith("right") ? "right" : "center";
    const vertical = state.position.startsWith("top-") ? "top"
      : state.position.startsWith("bottom-") ? "bottom" : "middle";
    return {
      x: Math.max(2, Math.min(98, base[0] + state.offsetX)),
      y: Math.max(2, Math.min(98, base[1] + state.offsetY)),
      tx: horizontal === "left" ? "0%" : horizontal === "right" ? "-100%" : "-50%",
      ty: vertical === "top" ? "0%" : vertical === "bottom" ? "-100%" : "-50%",
      align: horizontal === "left" ? "left" : horizontal === "right" ? "right" : "center"
    };
  }

  ROOT.LucyControlPanel.registerControl({
    id: "text-overlay",
    title: "Text Overlay",
    description: "Design a message and display it on the selected Sub's screen.",
    keywords: ["text", "overlay", "screen", "message", "font", "colour", "color", "position"],

    mount(context, workspace) {
      let selectedId = null;
      let selectedOnline = false;
      let confirmed = defaults();
      let draft = defaults();
      let dirty = false;
      let pending = null;
      let syncRequestedFor = null;
      let remoteKnown = false;
      let lastPresenceSnapshot = null;

      const make = (tag, className, value) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (value !== undefined) node.textContent = String(value);
        return node;
      };

      const style = make("style");
      style.textContent = [
        ".lucy-text-overlay-control{display:grid;gap:11px;color:#f8eaf2}",
        ".lto-card{display:grid;gap:9px;padding:12px;background:#171019;border:1px solid #63334f;border-radius:10px}",
        ".lto-heading{font-size:13px;font-weight:800;color:#ff9bcc}",
        ".lto-caption{font-size:10px;line-height:1.45;color:#a9909e;margin:0}",
        ".lto-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}",
        ".lto-field{display:grid;gap:5px;min-width:0}",
        ".lto-label{font-size:11px;font-weight:700;color:#eacddd}",
        ".lto-input,.lto-select,.lto-text{width:100%;box-sizing:border-box;padding:8px 9px;background:#100c11;color:#ffe4f1;border:1px solid #68415a;border-radius:7px;font:inherit;font-size:12px;min-width:0}",
        ".lto-text{min-height:64px;resize:vertical;line-height:1.4;white-space:pre-wrap}",
        ".lto-range{width:100%;accent-color:#e879b1}",
        ".lto-value-row{display:flex;align-items:center;justify-content:space-between;gap:8px}",
        ".lto-value{font-size:10px;color:#ffb5d8;font-variant-numeric:tabular-nums}",
        ".lto-preview{position:relative;width:100%;max-width:373px;aspect-ratio:16/9;margin-inline:auto;overflow:hidden;background:#000;border:1px solid #68415a;border-radius:8px}",
        ".lto-preview-text{position:absolute;max-width:90%;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.2;font-weight:600;pointer-events:none;user-select:none}",
        ".lto-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 11px;background:#211421;border:1px solid #63334f;border-radius:8px}",
        ".lto-toggle-copy{display:grid;gap:3px}",
        ".lto-toggle-title{font-size:12px;font-weight:800;color:#ffb5d8}",
        ".lto-toggle{width:18px;height:18px;accent-color:#e879b1;flex:0 0 auto}",
        ".lto-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}",
        ".lto-button{border:1px solid #874568;border-radius:8px;padding:9px 10px;background:#512541;color:#fff0f8;font:inherit;font-size:11px;font-weight:800;cursor:pointer}",
        ".lto-button-secondary{background:#211421;border-color:#63334f;color:#ffc6e1}",
        ".lto-button:disabled,.lto-toggle:disabled,.lto-input:disabled,.lto-select:disabled,.lto-range:disabled,.lto-text:disabled{opacity:.42;cursor:not-allowed}",
        ".lto-status{min-height:18px;margin:0;color:#ffb5d8;font-size:11px;line-height:1.45}",
        ".lto-confirmed{padding:9px 10px;background:#211421;border:1px solid #63334f;border-radius:8px;color:#ffc6e1;font-size:10px;line-height:1.45}",
        "@media(max-width:420px){.lto-fields{grid-template-columns:1fr}.lto-actions{grid-template-columns:1fr 1fr}.lto-card{padding:10px}}"
      ].join("");

      const shell = make("div", "lucy-text-overlay-control");
      const target = make("div", "lucy-control-target", "No listener selected.");
      const compose = make("section", "lto-card");
      compose.append(
        make("div", "lto-heading", "Message"),
        make("p", "lto-caption", "Write and design the text here. The preview is local; nothing is sent to the Sub until you turn the overlay on or press Apply.")
      );

      const textField = make("label", "lto-field");
      textField.appendChild(make("span", "lto-label", "Text (maximum " + MAX_TEXT_CHARS + " characters)"));
      const textInput = make("textarea", "lto-text");
      textInput.rows = 3;
      textInput.maxLength = MAX_TEXT_CHARS;
      textInput.placeholder = "Write the text to display on the Sub's screen…";
      textInput.setAttribute("aria-label", "Text Overlay message");
      textField.appendChild(textInput);
      const counter = make("span", "lto-caption", "0 / " + MAX_TEXT_CHARS);
      textField.appendChild(counter);

      const fields = make("div", "lto-fields");
      const colorField = make("label", "lto-field");
      colorField.appendChild(make("span", "lto-label", "Text colour"));
      const colorInput = make("input", "lto-input");
      colorInput.type = "color";
      colorInput.value = draft.color;
      colorInput.setAttribute("aria-label", "Text colour");
      colorField.appendChild(colorInput);

      const fontField = make("label", "lto-field");
      fontField.appendChild(make("span", "lto-label", "Font"));
      const fontInput = make("select", "lto-select");
      for (const [value, label] of [
        ["system", "System Sans"],
        ["arial", "Arial"],
        ["serif", "Georgia Serif"],
        ["mono", "Monospace"],
        ["rounded", "Trebuchet"]
      ]) {
        const option = make("option", "", label);
        option.value = value;
        fontInput.appendChild(option);
      }
      fontField.appendChild(fontInput);
      fields.append(colorField, fontField);

      const sizeField = make("label", "lto-field");
      const sizeHead = make("div", "lto-value-row");
      sizeHead.append(make("span", "lto-label", "Font size (screen height)"));
      const sizeValue = make("span", "lto-value", "4.0%");
      sizeHead.appendChild(sizeValue);
      const sizeInput = make("input", "lto-range");
      sizeInput.type = "range";
      sizeInput.min = "1";
      sizeInput.max = "10";
      sizeInput.step = "0.1";
      sizeField.append(sizeHead, sizeInput);

      const positionField = make("label", "lto-field");
      positionField.appendChild(make("span", "lto-label", "Placement"));
      const positionInput = make("select", "lto-select");
      for (const [value, label] of [
        ["top-left", "Top left"], ["top-center", "Top centre"], ["top-right", "Top right"],
        ["middle-left", "Middle left"], ["center", "Centre"], ["middle-right", "Middle right"],
        ["bottom-left", "Bottom left"], ["bottom-center", "Bottom centre"], ["bottom-right", "Bottom right"]
      ]) {
        const option = make("option", "", label);
        option.value = value;
        positionInput.appendChild(option);
      }
      positionField.appendChild(positionInput);

      const horizontalField = make("label", "lto-field");
      const horizontalHead = make("div", "lto-value-row");
      horizontalHead.append(make("span", "lto-label", "Fine horizontal adjustment"), make("span", "lto-value", "0%"));
      const horizontalValue = horizontalHead.lastChild;
      const horizontalInput = make("input", "lto-range");
      horizontalInput.type = "range";
      horizontalInput.min = "-20";
      horizontalInput.max = "20";
      horizontalInput.step = "1";
      horizontalField.append(horizontalHead, horizontalInput);

      const verticalField = make("label", "lto-field");
      const verticalHead = make("div", "lto-value-row");
      verticalHead.append(make("span", "lto-label", "Fine vertical adjustment"), make("span", "lto-value", "0%"));
      const verticalValue = verticalHead.lastChild;
      const verticalInput = make("input", "lto-range");
      verticalInput.type = "range";
      verticalInput.min = "-20";
      verticalInput.max = "20";
      verticalInput.step = "1";
      verticalField.append(verticalHead, verticalInput);

      compose.append(textField, fields, sizeField, positionField, horizontalField, verticalField);

      const previewCard = make("section", "lto-card");
      previewCard.append(make("div", "lto-heading", "Live preview"));
      const preview = make("div", "lto-preview");
      const previewText = make("div", "lto-preview-text");
      preview.appendChild(previewText);
      previewCard.append(preview, make("p", "lto-caption", "Black 16:9 screen preview. The text is scaled to the preview and mirrors the Sub's screen-relative size and placement."));
      
      const liveRow = make("label", "lto-toggle-row");
      const liveCopy = make("span", "lto-toggle-copy");
      liveCopy.append(make("span", "lto-toggle-title", "Overlay on Sub"));
      liveCopy.append(make("span", "lto-caption", "The switch changes only after the Sub confirms it."));
      const liveToggle = make("input", "lto-toggle");
      liveToggle.type = "checkbox";
      liveToggle.setAttribute("aria-label", "Turn Text Overlay on or off");
      liveRow.append(liveCopy, liveToggle);

      const actions = make("div", "lto-actions");
      const applyButton = make("button", "lto-button", "Apply");
      applyButton.type = "button";
      const clearButton = make("button", "lto-button lto-button-secondary", "Clear");
      clearButton.type = "button";
      actions.append(applyButton, clearButton);

      const confirmedLabel = make("div", "lto-confirmed", "Sub state has not been received yet.");
      const status = make("p", "lto-status", "Choose an online Sub to synchronise Text Overlay.");
      shell.append(target, compose, previewCard, liveRow, actions, confirmedLabel, status);
      workspace.append(style, shell);

      function syncForm() {
        textInput.value = draft.text;
        counter.textContent = Array.from(draft.text).length + " / " + MAX_TEXT_CHARS;
        colorInput.value = draft.color;
        fontInput.value = draft.font;
        sizeInput.value = String(draft.fontSize);
        sizeValue.textContent = draft.fontSize.toFixed(1) + "%";
        positionInput.value = draft.position;
        horizontalInput.value = String(draft.offsetX);
        horizontalValue.textContent = (draft.offsetX > 0 ? "+" : "") + draft.offsetX + "%";
        verticalInput.value = String(draft.offsetY);
        verticalValue.textContent = (draft.offsetY > 0 ? "+" : "") + draft.offsetY + "%";
      }

      function renderPreview() {
        previewText.textContent = draft.text;
        const coords = coordinates(draft);
        const height = preview.clientHeight || 180;
        previewText.style.color = draft.color;
        previewText.style.fontFamily = FONTS[draft.font];
        previewText.style.fontSize = Math.max(1, height * draft.fontSize / 100) + "px";
        previewText.style.left = coords.x + "%";
        previewText.style.top = coords.y + "%";
        previewText.style.transform = "translate(" + coords.tx + "," + coords.ty + ")";
        previewText.style.textAlign = coords.align;
      }

      function renderConfirmed() {
        if (!remoteKnown) {
          confirmedLabel.textContent = "Sub state has not been received yet.";
        } else {
          confirmedLabel.textContent = confirmed.enabled
            ? "Sub confirmed: overlay ON · " + Array.from(confirmed.text).length + " characters."
            : "Sub confirmed: overlay OFF.";
        }
        liveToggle.checked = confirmed.enabled;
        renderButtons();
      }

      function renderButtons() {
        const available = selectedOnline && !pending;
        liveToggle.disabled = !available || (!confirmed.enabled && !draft.text.trim());
        applyButton.disabled = !available || !confirmed.enabled || !draft.text.trim();
        clearButton.disabled = !available;
        for (const input of [textInput, colorInput, fontInput, sizeInput, positionInput, horizontalInput, verticalInput]) {
          input.disabled = !!pending;
        }
      }

      function updateAvailability(peer) {
        selectedOnline = !!peer?.online;
        const disabled = !selectedOnline || !!pending;
        liveToggle.disabled = disabled || (!confirmed.enabled && !draft.text.trim());
        applyButton.disabled = disabled || !confirmed.enabled || !draft.text.trim();
        clearButton.disabled = disabled;
        for (const input of [textInput, colorInput, fontInput, sizeInput, positionInput, horizontalInput, verticalInput]) {
          input.disabled = !!pending;
        }
      }

      function readDraft() {
        return {
          enabled: confirmed.enabled,
          text: textInput.value,
          color: colorInput.value,
          font: fontInput.value,
          fontSize: Number(sizeInput.value),
          position: positionInput.value,
          offsetX: Number(horizontalInput.value),
          offsetY: Number(verticalInput.value)
        };
      }

      function setDraftFromForm() {
        draft = readDraft();
        dirty = true;
        renderPreview();
        renderButtons();
      }

      function showPeerState(peer, announce) {
        const snapshot = normalise(peer?.metadata?.textOverlay);
        if (snapshot) {
          const rawRevision = peer?.metadata?.textOverlay?.revision;
          const revision = Number.isSafeInteger(rawRevision) && rawRevision >= 0
            ? rawRevision
            : null;
          const presenceSnapshot = JSON.stringify({ revision, state: snapshot });
          // Participant status notifications also happen for unrelated
          // command responses. Only a new hello metadata snapshot is fresh
          // remote state; do not roll back a newer acknowledged command.
          if (!remoteKnown || presenceSnapshot !== lastPresenceSnapshot) {
            lastPresenceSnapshot = presenceSnapshot;
            confirmed = snapshot;
            remoteKnown = true;
            if (!dirty && !pending) {
              draft = { ...snapshot };
              syncForm();
              renderPreview();
            }
            renderConfirmed();
            if (announce && !pending) status.textContent = snapshot.enabled
              ? "Received the Sub's active Text Overlay and settings."
              : "Received the Sub's saved Text Overlay settings; overlay is off.";
          }
        } else if (peer?.online && !remoteKnown) {
          status.textContent = "Requesting the Sub's current Text Overlay state…";
          requestState(peer);
        }
        updateAvailability(peer);
      }

      function setPeer(peer, reselect = false) {
        const nextId = peer?.id || null;
        const changed = nextId !== selectedId;
        if (changed) {
          selectedId = nextId;
          remoteKnown = false;
          syncRequestedFor = null;
          lastPresenceSnapshot = null;
          dirty = false;
          pending = null;
          confirmed = defaults();
          draft = defaults();
          syncForm();
          renderPreview();
          renderConfirmed();
        }
        target.textContent = peer
          ? "Target Sub: " + (peer.label || peer.id) + " · ID " + peer.id
          : "No Sub selected. Select a listener on Dashboard.";
        if (!peer) {
          selectedOnline = false;
          status.textContent = "Choose a Sub to configure Text Overlay.";
          updateAvailability(null);
          return;
        }
        showPeerState(peer, reselect || changed);
        if (!peer.online) {
          status.textContent = "Sub is offline. No changes can be sent until it reconnects.";
        } else if (!remoteKnown) {
          status.textContent = "Waiting for the Sub's saved overlay state…";
        }
      }

      function send(command, payload, action) {
        const peer = context.getSelectedParticipant();
        if (!peer?.online) {
          status.textContent = "Sub is unreachable or offline. No change was sent.";
          return;
        }
        if (pending) {
          status.textContent = "A Text Overlay change is already awaiting confirmation.";
          return;
        }

        const nextPayload = command === "textOverlay.clear" ? {} : normalise(payload);
        if (command !== "textOverlay.clear" && !nextPayload) {
          status.textContent = "Check the text and settings before sending.";
          return;
        }

        try {
          const requestId = context.sendCommand(command, nextPayload, peer.id);
          pending = { requestId: String(requestId), action, peerId: String(peer.id) };
          status.textContent = "Waiting for Sub confirmation…";
          renderButtons();
        } catch (error) {
          status.textContent = "Sub is unreachable. The change was not confirmed: " +
            (error && error.message ? error.message : "send failed");
          renderButtons();
        }
      }

      function requestState(peer) {
        if (!peer?.online || syncRequestedFor === String(peer.id) || pending) return;
        syncRequestedFor = String(peer.id);
        try {
          const requestId = context.sendCommand("textOverlay.get", {}, peer.id);
          pending = { requestId: String(requestId), action: "sync", peerId: String(peer.id) };
          renderButtons();
        } catch (error) {
          status.textContent = "Sub is online but its Text Overlay state could not be requested: " +
            (error && error.message ? error.message : "send failed");
        }
      }

      function sendToggle() {
        const enabled = !confirmed.enabled;
        // Turning on applies the local draft. Turning off changes only the
        // last Sub-confirmed state; un-applied edits require the Apply button.
        const next = enabled
          ? { ...draft, enabled: true }
          : { ...confirmed, enabled: false };
        if (enabled && !next.text.trim()) {
          liveToggle.checked = confirmed.enabled;
          status.textContent = "Write your text first, then turn the overlay on.";
          return;
        }
        send("textOverlay.set", next, enabled ? "on" : "off");
        liveToggle.checked = confirmed.enabled;
      }

      function applyChanges() {
        const next = { ...draft, enabled: true };
        send("textOverlay.set", next, "apply");
      }

      function clearOverlay() {
        send("textOverlay.clear", {}, "clear");
      }

      function applyResponse(message) {
        if (!pending ||
            String(message.requestId) !== pending.requestId ||
            String(message.from) !== pending.peerId) return;

        const action = pending.action;
        pending = null;

        if (message.status !== "ok") {
          status.textContent = message.status === "timeout"
            ? "No confirmation from the Sub (request timed out). The last confirmed state is unchanged."
            : "The Sub could not update Text Overlay: " +
              (message.error?.message || message.status || "unknown error");
          renderConfirmed();
          updateAvailability(context.getSelectedParticipant());
          return;
        }

        const next = normalise(message.result);
        if (!next) {
          status.textContent = "The Sub replied, but its Text Overlay state was invalid. The last confirmed state is unchanged.";
          renderConfirmed();
          updateAvailability(context.getSelectedParticipant());
          return;
        }

        confirmed = next;
        remoteKnown = true;
        dirty = false;
        draft = { ...next };
        const peer = context.getSelectedParticipant();
        if (peer && String(peer.id) === selectedId) {
          try { context.setSetting("confirmedState", next, peer.id); } catch {}
        }
        syncForm();
        renderPreview();
        renderConfirmed();
        status.textContent = action === "clear"
          ? "Sub confirmed: text cleared and overlay turned off."
          : action === "off"
            ? "Sub confirmed: Text Overlay turned off."
            : action === "on"
              ? "Sub confirmed: Text Overlay turned on."
              : action === "sync"
                ? "Received the Sub's current Text Overlay state."
                : "Sub confirmed: Text Overlay changes applied.";
        updateAvailability(peer);
      }

      textInput.addEventListener("input", () => {
        counter.textContent = Array.from(textInput.value).length + " / " + MAX_TEXT_CHARS;
        setDraftFromForm();
      });
      for (const input of [colorInput, fontInput, sizeInput, positionInput, horizontalInput, verticalInput]) {
        input.addEventListener("input", setDraftFromForm);
        input.addEventListener("change", setDraftFromForm);
      }
      liveToggle.addEventListener("change", sendToggle);
      applyButton.addEventListener("click", applyChanges);
      clearButton.addEventListener("click", clearOverlay);

      const offSelection = context.onSelectionChange(peer => setPeer(peer, true));
      const offStatus = context.onParticipantStatus(peer => {
        if (String(peer.id) !== String(selectedId)) return;
        target.textContent = "Target Sub: " + (peer.label || peer.id) + " · ID " + peer.id;
        setPeer(peer, true);
      });
      const offResponse = context.onResponse(applyResponse);

      window.addEventListener("resize", renderPreview);
      syncForm();
      renderPreview();
      setPeer(context.getSelectedParticipant(), true);

      return () => {
        offSelection?.();
        offStatus?.();
        offResponse?.();
        window.removeEventListener("resize", renderPreview);
        style.remove();
      };
    }
  });

  console.info("[Lucy Text Overlay] DOM control registered.");
})();
