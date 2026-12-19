/* Puppet Client Text Overlay control: compose locally, save reusable overlays and apply only after explicit confirmation. */
(() => {
  "use strict";

  const ROOT = window;
  if (!ROOT.PuppetClientControlPanel) {
    console.error("[Puppet Client Text Overlay] Control panel is unavailable.");
    return;
  }
  const SHARED = ROOT.PuppetClientTextOverlayShared;
  if (!SHARED) {
    console.error("[Puppet Client Text Overlay] Shared Text Overlay schema is unavailable.");
    return;
  }

  const MAX_TEXT_CHARS = SHARED.MAX_TEXT_CHARS;
  const MAX_SAVED_OVERLAYS = 20;
  const MAX_NAME_CHARS = 40;
  const defaults = SHARED.defaults;
  const normalise = SHARED.normaliseOverlay;

  function derivedName(text) {
    const line = String(text || "").split(/\r?\n/).map(part => part.trim()).find(Boolean) || "Overlay";
    const chars = Array.from(line);
    return chars.length > 28 ? chars.slice(0, 28).join("") + "…" : line;
  }

  ROOT.PuppetClientControlPanel.registerControl({
    id: "text-overlay",
    title: "Text Overlay",
    description: "Design a message, save reusable overlays and display one on the selected Puppet's screen.",
    keywords: ["text", "overlay", "screen", "message", "font", "colour", "color", "position", "saved", "preset", "template"],

    mount(context, workspace) {
      let selectedId = null;
      let selectedBonded = false;
      let confirmed = defaults();
      let draft = defaults();
      let dirty = false;
      let pending = null;
      let syncRequestedFor = null;
      let remoteKnown = false;
      let editingId = null;
      let deleteArmedId = null;
      let deleteArmedTimer = null;
      let saved = loadLibrary();
      let savedCounter = 0;
      const savedActionButtons = [];
      let watermarkDraft = SHARED.watermarkDefaults();
      let confirmedWatermark = SHARED.watermarkDefaults();
      let watermarkKnown = false;
      let watermarkUnsupported = false;
      let watermarkSyncRequestedFor = null;
      let watermarkPreviewVisible = false;
      const make = (tag, className, value) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (value !== undefined) node.textContent = String(value);
        return node;
      };

      const style = make("style");
      style.textContent = [
        ".pc-text-overlay-control{display:grid;gap:11px;color:#f8eaf2}",
        ".lto-card{display:grid;gap:9px;padding:12px;background:#171019;border:1px solid #63334f;border-radius:10px}",
        ".lto-heading{font-size:13px;font-weight:800;color:#ff9bcc}",
        ".lto-heading-row{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}",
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
        ".lto-button-compact{padding:9px 8px;font-size:10px}",
        ".lto-button:disabled,.lto-toggle:disabled,.lto-input:disabled,.lto-select:disabled,.lto-range:disabled,.lto-text:disabled{opacity:.42;cursor:not-allowed}",
        ".lto-status{min-height:18px;margin:0;color:#ffb5d8;font-size:11px;line-height:1.45}",
        ".lto-confirmed{padding:9px 10px;background:#211421;border:1px solid #63334f;border-radius:8px;color:#ffc6e1;font-size:10px;line-height:1.45}",
        ".lto-saved-list{display:grid;gap:2px;max-height:176px;overflow:auto}",
        ".lto-saved-row{display:flex;align-items:center;gap:6px;min-width:0;padding:4px 2px;border-top:1px solid #2c1a27}",
        ".lto-saved-row:first-child{border-top:0}",
        ".lto-saved-row.editing{background:#241521;border-radius:6px}",
        ".lto-saved-name{flex:1 1 auto;min-width:0;text-align:left;background:transparent;border:0;padding:4px 5px;color:#ffd2e8;font:inherit;font-size:11px;font-weight:700;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-radius:5px}",
        ".lto-saved-name:hover{color:#fff;background:#2f1a29}",
        ".lto-saved-actions{display:flex;gap:4px;flex:0 0 auto}",
        ".lto-mini{border:1px solid #63334f;border-radius:6px;padding:4px 6px;background:#211421;color:#ffc6e1;font:inherit;font-size:10px;font-weight:700;cursor:pointer}",
        ".lto-mini:hover:not(:disabled){border-color:#ff8fc6;color:#fff}",
        ".lto-mini-danger{color:#ffb4c4;border-color:#7a3a4d}",
        ".lto-mini:disabled{opacity:.42;cursor:not-allowed}",
        ".lto-saved-empty{font-size:10px;color:#a9909e;padding:2px 0}",
        ".lto-edit-hint{font-size:10px;color:#ffb5d8;margin:0}",
        ".lto-advanced{border:1px solid #4b2a3e;border-radius:8px;padding:8px 10px;background:#130d15}",
        ".lto-advanced-title{font-size:11px;font-weight:800;color:#eacddd;cursor:pointer;user-select:none}",
        ".lto-advanced[open] .lto-advanced-title{margin-bottom:8px}",
        ".lto-advanced-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}",
        ".lto-wm-actions{grid-template-columns:repeat(3,minmax(0,1fr))}",
        ".lto-watermark-preview{position:relative;width:100%;max-width:373px;aspect-ratio:16/9;margin-inline:auto;overflow:hidden;background:#000;border:1px solid #68415a;border-radius:8px}",
        ".lto-watermark-preview[hidden]{display:none}",
        ".lto-watermark-preview-layer{will-change:transform}",
        "@media(max-width:420px){.lto-fields{grid-template-columns:1fr}.lto-actions,.lto-wm-actions{grid-template-columns:1fr 1fr}.lto-card{padding:10px}.lto-saved-row{flex-wrap:wrap}}"
      ].join("");

      const shell = make("div", "pc-text-overlay-control");
      const target = make("div", "pc-control-target", "No Puppet selected.");

      const compose = make("section", "lto-card");
      compose.append(
        make("div", "lto-heading", "Message"),
        make("p", "lto-caption", "Write and design the text here. The preview is local; nothing is sent to the Puppet until you turn the overlay on or press Apply.")
      );

      const nameField = make("label", "lto-field");
      nameField.appendChild(make("span", "lto-label", "Overlay name (optional)"));
      const nameInput = make("input", "lto-input");
      nameInput.type = "text";
      nameInput.maxLength = MAX_NAME_CHARS;
      nameInput.placeholder = "Example: Short reminder";
      nameInput.setAttribute("aria-label", "Saved overlay name");
      nameField.appendChild(nameInput);

      const textField = make("label", "lto-field");
      textField.appendChild(make("span", "lto-label", "Text (maximum " + MAX_TEXT_CHARS + " characters)"));
      const textInput = make("textarea", "lto-text");
      textInput.rows = 3;
      textInput.maxLength = MAX_TEXT_CHARS;
      textInput.placeholder = "Write the text to display on the Puppet's screen…";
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

      // Advanced appearance settings stay collapsed so the main form stays compact.
      const advanced = make("details", "lto-advanced");
      advanced.appendChild(make("summary", "lto-advanced-title", "Advanced appearance"));
      advanced.appendChild(make("p", "lto-caption", "Opacity, weight, alignment, spacing, wrapping, outline and background. Defaults are applied when a field is missing."));
      const advancedGrid = make("div", "lto-advanced-grid");

      function rangeControl(labelText, min, max, step, ariaLabel, initialText) {
        const field = make("label", "lto-field");
        const head = make("div", "lto-value-row");
        head.appendChild(make("span", "lto-label", labelText));
        const value = make("span", "lto-value", initialText);
        head.appendChild(value);
        const input = make("input", "lto-range");
        input.type = "range";
        input.min = String(min);
        input.max = String(max);
        input.step = String(step);
        input.setAttribute("aria-label", ariaLabel);
        field.append(head, input);
        return { field, input, value };
      }

      function selectControl(labelText, ariaLabel, options) {
        const field = make("label", "lto-field");
        field.appendChild(make("span", "lto-label", labelText));
        const input = make("select", "lto-select");
        input.setAttribute("aria-label", ariaLabel);
        for (const [value, label] of options) {
          const option = make("option", "", label);
          option.value = value;
          input.appendChild(option);
        }
        field.appendChild(input);
        return { field, input };
      }

      const opacity = rangeControl("Opacity", 10, 100, 1, "Text opacity", "100%");
      const weight = selectControl("Font weight", "Font weight", [
        ["normal", "Normal"], ["semibold", "Semi-bold"], ["bold", "Bold"]
      ]);
      const align = selectControl("Text alignment", "Text alignment", [
        ["auto", "Auto (follow placement)"], ["left", "Left"], ["center", "Centre"], ["right", "Right"]
      ]);
      const lineHeight = rangeControl("Line spacing", 1, 2, 0.05, "Line spacing", "1.20");
      const letterSpacing = rangeControl("Letter spacing", 0, 12, 0.5, "Letter spacing", "0px");
      const maxWidth = rangeControl("Maximum width", 30, 100, 1, "Maximum text width", "90%");
      const effect = selectControl("Outline or shadow", "Text outline or shadow", [
        ["none", "None"], ["shadow", "Soft shadow"], ["outline", "Outline"]
      ]);
      const background = rangeControl("Background darkness", 0, 80, 1, "Background darkness", "0%");

      advancedGrid.append(opacity.field, weight.field, align.field, lineHeight.field,
        letterSpacing.field, maxWidth.field, effect.field, background.field);
      advanced.appendChild(advancedGrid);

      compose.append(nameField, textField, fields, sizeField, positionField, horizontalField, verticalField, advanced);

      // Compact saved overlay list.
      const savedCard = make("section", "lto-card");
      const savedHead = make("div", "lto-heading-row");
      savedHead.appendChild(make("div", "lto-heading", "Saved overlays"));
      const newOverlayButton = make("button", "lto-button lto-button-secondary lto-button-compact", "New");
      newOverlayButton.type = "button";
      newOverlayButton.title = "Start a new saved overlay";
      const saveOverlayButton = make("button", "lto-button lto-button-compact", "Save new");
      saveOverlayButton.type = "button";
      saveOverlayButton.title = "Save the current text and settings as a reusable overlay";
      savedHead.append(newOverlayButton, saveOverlayButton);
      const editHint = make("p", "lto-edit-hint", "");
      editHint.hidden = true;
      const savedList = make("div", "lto-saved-list");
      savedCard.append(savedHead, editHint, savedList,
        make("p", "lto-caption", "Click a name to load it, Edit to change it, or Apply to send it to the selected Puppet."));

      const previewCard = make("section", "lto-card");
      previewCard.append(make("div", "lto-heading", "Live preview"));
      const preview = make("div", "lto-preview");
      const previewText = make("div", "lto-preview-text");
      preview.appendChild(previewText);
      previewCard.append(preview, make("p", "lto-caption", "Black 16:9 screen preview. The text is scaled to the preview and mirrors the Puppet's screen-relative size and placement."));

      const liveRow = make("label", "lto-toggle-row");
      const liveCopy = make("span", "lto-toggle-copy");
      liveCopy.append(make("span", "lto-toggle-title", "Overlay on Puppet"));
      liveCopy.append(make("span", "lto-caption", "The switch changes only after the Puppet confirms it."));
      const liveToggle = make("input", "lto-toggle");
      liveToggle.type = "checkbox";
      liveToggle.title = "Turn the overlay on with the current text, or turn it off";
      liveToggle.setAttribute("aria-label", "Turn Text Overlay on or off");
      liveRow.append(liveCopy, liveToggle);

      const actions = make("div", "lto-actions");
      const applyButton = make("button", "lto-button", "Apply");
      applyButton.type = "button";
      applyButton.title = "Send the edited text and settings to the switched-on overlay";
      const clearButton = make("button", "lto-button lto-button-secondary", "Clear");
      clearButton.type = "button";
      clearButton.title = "Turn the overlay off and clear the Puppet's overlay text";
      actions.append(applyButton, clearButton);

      const confirmedLabel = make("div", "lto-confirmed", "Puppet state has not been received yet.");
      confirmedLabel.setAttribute("aria-live", "polite");

      // Full-screen repeating watermark: independent from the normal Text Overlay.
      const watermarkCard = make("section", "lto-card lto-watermark");
      watermarkCard.append(
        make("div", "lto-heading", "Screen watermark"),
        make("p", "lto-caption", "A repeating text pattern across the Puppet's whole game screen. It is separate from the normal Text Overlay, never blocks game clicks and stays below the Puppet Client menu.")
      );
      const wmGrid = make("div", "lto-fields");
      const wmTextField = make("label", "lto-field");
      wmTextField.appendChild(make("span", "lto-label", "Watermark text (maximum " + SHARED.MAX_WATERMARK_TEXT_CHARS + " characters)"));
      const wmTextInput = make("input", "lto-input");
      wmTextInput.type = "text";
      wmTextInput.maxLength = SHARED.MAX_WATERMARK_TEXT_CHARS;
      wmTextInput.placeholder = "PUPPET CLIENT TEST";
      wmTextInput.setAttribute("aria-label", "Watermark text");
      const wmCounter = make("span", "lto-caption", "0 / " + SHARED.MAX_WATERMARK_TEXT_CHARS);
      wmTextField.append(wmTextInput, wmCounter);
      const wmColorField = make("label", "lto-field");
      wmColorField.appendChild(make("span", "lto-label", "Watermark colour"));
      const wmColorInput = make("input", "lto-input");
      wmColorInput.type = "color";
      wmColorInput.setAttribute("aria-label", "Watermark colour");
      wmColorField.appendChild(wmColorInput);

      const wmFontSize = rangeControl("Text size", 1, 15, 0.5, "Watermark text size", "4%");
      const wmOpacity = rangeControl("Opacity", 1, 100, 1, "Watermark opacity", "12%");
      const wmAngle = rangeControl("Rotation angle", -90, 90, 1, "Watermark angle", "-30°");
      const wmSpacingX = rangeControl("Horizontal spacing", 10, 100, 1, "Watermark horizontal spacing", "35%");
      const wmSpacingY = rangeControl("Vertical spacing", 5, 60, 1, "Watermark vertical spacing", "18%");
      const wmWeight = selectControl("Font weight", "Watermark font weight", [
        ["normal", "Normal"], ["semibold", "Semi-bold"], ["bold", "Bold"]
      ]);
      const wmEffect = selectControl("Outline or shadow", "Watermark outline or shadow", [
        ["none", "None"], ["shadow", "Soft shadow"], ["outline", "Outline"]
      ]);
      const wmOffsetX = rangeControl("Horizontal position", -50, 50, 1, "Watermark horizontal position", "0%");
      const wmOffsetY = rangeControl("Vertical position", -50, 50, 1, "Watermark vertical position", "0%");
      wmGrid.append(wmTextField, wmColorField, wmFontSize.field, wmOpacity.field, wmAngle.field,
        wmSpacingX.field, wmSpacingY.field, wmWeight.field, wmEffect.field, wmOffsetX.field, wmOffsetY.field);

      const wmPreview = make("div", "lto-watermark-preview");
      wmPreview.hidden = true;
      const wmPreviewLayer = make("div", "lto-watermark-preview-layer");
      wmPreview.appendChild(wmPreviewLayer);

      const wmState = make("div", "lto-confirmed", "Puppet watermark state has not been received yet.");
      wmState.setAttribute("aria-live", "polite");
      const wmActions = make("div", "lto-actions lto-wm-actions");
      const wmPreviewButton = make("button", "lto-button lto-button-secondary lto-button-compact", "Preview");
      wmPreviewButton.type = "button";
      wmPreviewButton.title = "Show or hide a local preview of the watermark pattern";
      const wmToggleButton = make("button", "lto-button lto-button-compact", "Activate on Puppet");
      wmToggleButton.type = "button";
      const wmRestoreButton = make("button", "lto-button lto-button-secondary lto-button-compact", "Restore defaults");
      wmRestoreButton.type = "button";
      wmRestoreButton.title = "Reset the local watermark settings to their defaults";
      wmActions.append(wmPreviewButton, wmToggleButton, wmRestoreButton);
      watermarkCard.append(wmGrid, wmPreview, wmState, wmActions);

      const status = make("p", "lto-status", "Choose an online Puppet to synchronise Text Overlay.");
      status.setAttribute("aria-live", "polite");
      shell.append(target, compose, savedCard, previewCard, liveRow, actions, confirmedLabel, watermarkCard, status);
      workspace.append(style, shell);

      function loadLibrary() {
        let raw = null;
        try { raw = context.getLibrary?.(); } catch { raw = null; }
        const items = raw && Array.isArray(raw.items) ? raw.items : [];
        const seen = new Set();
        const clean = [];
        for (const item of items) {
          if (!item || typeof item !== "object") continue;
          if (typeof item.id !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(item.id) || seen.has(item.id)) continue;
          const config = normalise({ ...(item.config || {}), enabled: false });
          if (!config || !config.text.trim()) continue;
          const name = typeof item.name === "string" ? item.name.trim().slice(0, MAX_NAME_CHARS) : "";
          seen.add(item.id);
          clean.push({ id: item.id, name: name || derivedName(config.text), config });
          if (clean.length >= MAX_SAVED_OVERLAYS) break;
        }
        return clean;
      }

      function persistLibrary(next) {
        try {
          context.setLibrary?.({ version: 1, items: next.map(item => ({ id: item.id, name: item.name, config: item.config })) });
          saved = next;
          return true;
        } catch (error) {
          status.textContent = "Could not save the overlay list: " + (error && error.message ? error.message : "account storage is unavailable.");
          return false;
        }
      }

      function newOverlayId() {
        savedCounter += 1;
        return "ov-" + Date.now().toString(36) + "-" + savedCounter.toString(36);
      }

      function clearDeleteTimer() {
        if (deleteArmedTimer !== null) {
          clearTimeout(deleteArmedTimer);
          deleteArmedTimer = null;
        }
      }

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
        opacity.input.value = String(draft.opacity);
        opacity.value.textContent = draft.opacity + "%";
        weight.input.value = draft.weight;
        align.input.value = draft.align;
        lineHeight.input.value = String(draft.lineHeight);
        lineHeight.value.textContent = Number(draft.lineHeight).toFixed(2);
        letterSpacing.input.value = String(draft.letterSpacing);
        letterSpacing.value.textContent = draft.letterSpacing + "px";
        maxWidth.input.value = String(draft.maxWidth);
        maxWidth.value.textContent = draft.maxWidth + "%";
        effect.input.value = draft.effect;
        background.input.value = String(draft.bg);
        background.value.textContent = draft.bg + "%";
      }

      function renderPreview() {
        previewText.textContent = draft.text;
        const height = preview.clientHeight || 180;
        const scale = Math.max(0.3, height / 720);
        const { styles, coords } = SHARED.textStyles(draft, height, scale);
        Object.assign(previewText.style, styles);
        previewText.style.left = coords.x + "%";
        previewText.style.top = coords.y + "%";
        previewText.style.transform = "translate(" + coords.tx + "," + coords.ty + ")";
      }

      function syncWatermarkForm() {
        wmTextInput.value = watermarkDraft.text;
        wmCounter.textContent = Array.from(watermarkDraft.text).length + " / " + SHARED.MAX_WATERMARK_TEXT_CHARS;
        wmColorInput.value = watermarkDraft.color;
        wmFontSize.input.value = String(watermarkDraft.fontSize);
        wmFontSize.value.textContent = watermarkDraft.fontSize + "%";
        wmOpacity.input.value = String(watermarkDraft.opacity);
        wmOpacity.value.textContent = watermarkDraft.opacity + "%";
        wmAngle.input.value = String(watermarkDraft.angle);
        wmAngle.value.textContent = watermarkDraft.angle + "°";
        wmSpacingX.input.value = String(watermarkDraft.spacingX);
        wmSpacingX.value.textContent = watermarkDraft.spacingX + "%";
        wmSpacingY.input.value = String(watermarkDraft.spacingY);
        wmSpacingY.value.textContent = watermarkDraft.spacingY + "%";
        wmWeight.input.value = watermarkDraft.weight;
        wmEffect.input.value = watermarkDraft.effect;
        wmOffsetX.input.value = String(watermarkDraft.offsetX);
        wmOffsetX.value.textContent = watermarkDraft.offsetX + "%";
        wmOffsetY.input.value = String(watermarkDraft.offsetY);
        wmOffsetY.value.textContent = watermarkDraft.offsetY + "%";
      }

      function readWatermarkDraft() {
        return {
          enabled: confirmedWatermark.enabled,
          text: wmTextInput.value,
          color: wmColorInput.value,
          fontSize: Number(wmFontSize.input.value),
          opacity: Number(wmOpacity.input.value),
          angle: Number(wmAngle.input.value),
          spacingX: Number(wmSpacingX.input.value),
          spacingY: Number(wmSpacingY.input.value),
          weight: wmWeight.input.value,
          effect: wmEffect.input.value,
          offsetX: Number(wmOffsetX.input.value),
          offsetY: Number(wmOffsetY.input.value)
        };
      }

      function renderWatermarkPreview() {
        if (!watermarkPreviewVisible) return;
        const width = wmPreview.clientWidth || 320;
        const height = wmPreview.clientHeight || 180;
        Object.assign(wmPreviewLayer.style, SHARED.watermarkPreviewStyles(watermarkDraft, width, height));
      }

      function renderWatermarkButtons() {
        const available = selectedBonded && !pending;
        wmToggleButton.disabled = !available;
        wmRestoreButton.disabled = !!pending;
        wmPreviewButton.disabled = false;
        wmPreviewButton.textContent = watermarkPreviewVisible ? "Hide preview" : "Preview";
        wmToggleButton.textContent = confirmedWatermark.enabled ? "Deactivate on Puppet" : "Activate on Puppet";
        wmToggleButton.title = confirmedWatermark.enabled
          ? "Remove the repeating watermark from the selected Puppet's screen"
          : "Show the repeating watermark on the selected Puppet's whole screen";
        wmPreview.hidden = !watermarkPreviewVisible;
      }

      function renderWatermarkRemote() {
        if (watermarkUnsupported) {
          wmState.textContent = "This Puppet's client does not support the screen watermark yet. Update the Puppet's Puppet Client before activating it.";
        } else if (!watermarkKnown) {
          wmState.textContent = selectedId
            ? "Puppet watermark state has not been received yet."
            : "Select a verified Puppet to configure the watermark.";
        } else {
          wmState.textContent = confirmedWatermark.enabled
            ? "Puppet confirmed: watermark ON · " + confirmedWatermark.opacity + "% opacity · " + confirmedWatermark.angle + "° angle."
            : "Puppet confirmed: watermark OFF.";
        }
        renderWatermarkButtons();
      }

      function setWatermarkDraftFromForm() {
        watermarkDraft = readWatermarkDraft();
        renderWatermarkPreview();
        renderWatermarkButtons();
      }

      function sendWatermark(next, action) {
        const peer = context.getSelectedParticipant();
        if (!peer?.bonded) {
          status.textContent = "The Puppet tether is not verified. No watermark change was sent.";
          return;
        }
        if (pending) {
          status.textContent = "A Text Overlay change is already awaiting confirmation.";
          return;
        }
        const payload = SHARED.normaliseWatermark(next);
        if (!payload) {
          status.textContent = next && next.enabled && !String(next.text || "").trim()
            ? "Enter watermark text before activating the watermark."
            : "Check the watermark text and settings before sending.";
          return;
        }
        try {
          const requestId = context.sendCommand("textOverlay.watermark.set", payload, peer.id);
          pending = { requestId: String(requestId), action, peerId: String(peer.id), kind: "watermark" };
          status.textContent = "Waiting for Puppet confirmation…";
          renderButtons();
        } catch (error) {
          status.textContent = "The Puppet did not confirm the watermark: " +
            (error && error.message ? error.message : "send failed");
          renderButtons();
        }
      }

      function requestWatermarkState(peer) {
        if (!peer?.bonded || pending || watermarkSyncRequestedFor === String(peer.id)) return;
        watermarkSyncRequestedFor = String(peer.id);
        try {
          const requestId = context.sendCommand("textOverlay.watermark.get", {}, peer.id);
          pending = { requestId: String(requestId), action: "sync", peerId: String(peer.id), kind: "watermark" };
          renderButtons();
        } catch (error) {
          watermarkUnsupported = true;
          renderWatermarkRemote();
        }
      }

      function watermarkToggle() {
        const enable = !confirmedWatermark.enabled;
        if (enable && !watermarkDraft.text.trim()) {
          status.textContent = "Enter watermark text first.";
          return;
        }
        const base = enable ? watermarkDraft : { ...confirmedWatermark, enabled: false };
        sendWatermark({ ...base, enabled: enable }, enable ? "on" : "off");
      }

      function restoreWatermarkDefaults() {
        watermarkDraft = SHARED.watermarkDefaults();
        syncWatermarkForm();
        renderWatermarkPreview();
        renderWatermarkRemote();
        status.textContent = "Watermark settings restored to defaults locally. Press Activate on Puppet to send them.";
      }

      function renderEditorChrome() {
        const editing = editingId ? saved.find(item => item.id === editingId) : null;
        saveOverlayButton.textContent = editing ? "Update" : "Save new";
        saveOverlayButton.title = editing
          ? "Update the saved overlay that is being edited"
          : "Save the current text and settings as a new reusable overlay";
        newOverlayButton.hidden = !editing;
        if (editing) {
          editHint.hidden = false;
          editHint.textContent = "Editing saved overlay: " + editing.name;
        } else {
          editHint.hidden = true;
          editHint.textContent = "";
        }
      }

      function renderSavedList() {
        savedActionButtons.length = 0;
        savedList.replaceChildren();
        if (!saved.length) {
          savedList.appendChild(make("p", "lto-saved-empty", "No saved overlays yet. Write a message and press Save new."));
          renderEditorChrome();
          return;
        }
        for (const entry of saved) {
          const row = make("div", "lto-saved-row" + (editingId === entry.id ? " editing" : ""));
          const nameButton = make("button", "lto-saved-name", entry.name);
          nameButton.type = "button";
          nameButton.title = "Load \"" + entry.name + "\" into the editor";
          nameButton.addEventListener("click", () => editSaved(entry));
          const actionsHost = make("span", "lto-saved-actions");

          const edit = make("button", "lto-mini", editingId === entry.id ? "Editing" : "Edit");
          edit.type = "button";
          edit.disabled = !!pending;
          edit.title = "Load this saved overlay into the editor";
          edit.addEventListener("click", () => editSaved(entry));
          actionsHost.appendChild(edit);

          const apply = make("button", "lto-mini", "Apply");
          apply.type = "button";
          apply.disabled = !!pending || !selectedBonded;
          apply.title = selectedBonded
            ? "Send this saved overlay to the selected Puppet"
            : "Select a verified Puppet before applying a saved overlay.";
          apply.addEventListener("click", () => applySaved(entry));
          actionsHost.appendChild(apply);

          const remove = make("button", "lto-mini lto-mini-danger", deleteArmedId === entry.id ? "Confirm delete" : "Delete");
          remove.type = "button";
          remove.title = "Delete this saved overlay (it does not clear the Puppet's screen by itself)";
          remove.addEventListener("click", () => requestDelete(entry, remove));
          actionsHost.appendChild(remove);
          savedActionButtons.push({ edit, apply, remove });

          row.append(nameButton, actionsHost);
          savedList.appendChild(row);
        }
        renderEditorChrome();
        renderButtons();
      }

      function requestDelete(entry, button) {
        if (deleteArmedId !== entry.id) {
          deleteArmedId = entry.id;
          button.textContent = "Confirm delete";
          if (deleteArmedTimer !== null) clearTimeout(deleteArmedTimer);
          deleteArmedTimer = setTimeout(() => {
            deleteArmedTimer = null;
            if (deleteArmedId === entry.id) {
              deleteArmedId = null;
              renderSavedList();
            }
          }, 3000);
          return;
        }
        clearDeleteTimer();
        deleteArmedId = null;
        deleteSaved(entry);
      }

      function deleteSaved(entry) {
        const next = saved.filter(item => item.id !== entry.id);
        if (next.length === saved.length) return;
        if (editingId === entry.id) {
          editingId = null;
          nameInput.value = "";
        }
        if (persistLibrary(next)) {
          status.textContent = "Deleted saved overlay \"" + entry.name + "\". The Puppet's current screen was not changed.";
          renderSavedList();
        }
      }

      function editSaved(entry) {
        clearDeleteTimer();
        deleteArmedId = null;
        if (pending) {
          status.textContent = "Wait for the current Text Overlay change to finish before editing a saved overlay.";
          return;
        }
        editingId = entry.id;
        nameInput.value = entry.name;
        draft = { ...entry.config, enabled: confirmed.enabled };
        dirty = true;
        syncForm();
        renderPreview();
        renderSavedList();
        status.textContent = "Editing saved overlay \"" + entry.name + "\". Press Update to save the changes.";
      }

      function startNewOverlay() {
        editingId = null;
        nameInput.value = "";
        draft = defaults();
        dirty = false;
        syncForm();
        renderPreview();
        renderSavedList();
        status.textContent = "New overlay. Write text and press Save new to keep it in the list.";
      }

      function saveCurrentOverlay() {
        if (pending) {
          status.textContent = "Wait for the current Text Overlay change to finish before saving.";
          return;
        }
        const config = normalise({ ...draft, enabled: false });
        if (!config || !config.text.trim()) {
          status.textContent = "Write some text before saving an overlay.";
          return;
        }
        const name = String(nameInput.value || "").trim().slice(0, MAX_NAME_CHARS) || derivedName(config.text);
        nameInput.value = name;
        if (editingId) {
          const index = saved.findIndex(item => item.id === editingId);
          if (index >= 0) {
            const next = saved.slice();
            next[index] = { ...next[index], name, config };
            if (persistLibrary(next)) {
              status.textContent = "Updated saved overlay \"" + name + "\".";
              renderSavedList();
            }
            return;
          }
        }
        if (saved.length >= MAX_SAVED_OVERLAYS) {
          status.textContent = "You can keep up to " + MAX_SAVED_OVERLAYS + " saved overlays. Delete one before saving another.";
          return;
        }
        const entry = { id: newOverlayId(), name, config };
        editingId = entry.id;
        if (persistLibrary([...saved, entry])) {
          status.textContent = "Saved overlay \"" + name + "\".";
          renderSavedList();
        }
      }

      function applySaved(entry) {
        const next = normalise({ ...entry.config, enabled: true });
        if (!next || !next.text.trim()) {
          status.textContent = "This saved overlay has no text to send.";
          return;
        }
        draft = { ...entry.config, enabled: confirmed.enabled };
        syncForm();
        renderPreview();
        if (!context.getSelectedParticipant()?.bonded) {
          status.textContent = "The Puppet tether is not verified. No change was sent.";
          renderButtons();
          return;
        }
        send("textOverlay.set", next, "apply-saved");
      }

      function renderConfirmed() {
        if (!remoteKnown) {
          confirmedLabel.textContent = "Puppet state has not been received yet.";
        } else {
          confirmedLabel.textContent = confirmed.enabled
            ? "Puppet confirmed: overlay ON · " + Array.from(confirmed.text).length + " characters."
            : "Puppet confirmed: overlay OFF.";
        }
        liveToggle.checked = confirmed.enabled;
        renderButtons();
      }

      function formInputs() {
        return [nameInput, textInput, colorInput, fontInput, sizeInput, positionInput, horizontalInput, verticalInput,
          opacity.input, weight.input, align.input, lineHeight.input, letterSpacing.input, maxWidth.input, effect.input, background.input,
          wmTextInput, wmColorInput, wmFontSize.input, wmOpacity.input, wmAngle.input, wmSpacingX.input, wmSpacingY.input,
          wmWeight.input, wmEffect.input, wmOffsetX.input, wmOffsetY.input];
      }

      function renderButtons() {
        const available = selectedBonded && !pending;
        liveToggle.disabled = !available || (!confirmed.enabled && !draft.text.trim());
        applyButton.disabled = !available || !confirmed.enabled || !draft.text.trim();
        clearButton.disabled = !available;
        saveOverlayButton.disabled = !!pending || !draft.text.trim();
        newOverlayButton.disabled = !!pending;
        for (const input of formInputs()) {
          input.disabled = !!pending;
        }
        refreshSavedButtons();
        renderWatermarkButtons();
      }

      // Only toggle the existing saved-row buttons; the list DOM is not rebuilt
      // for participant status or pending-request changes.
      function refreshSavedButtons() {
        for (const item of savedActionButtons) {
          item.edit.disabled = !!pending;
          item.apply.disabled = !!pending || !selectedBonded;
          item.remove.disabled = !!pending;
        }
      }

      function updateAvailability(peer) {
        selectedBonded = !!peer?.bonded;
        const disabled = !selectedBonded || !!pending;
        liveToggle.disabled = disabled || (!confirmed.enabled && !draft.text.trim());
        applyButton.disabled = disabled || !confirmed.enabled || !draft.text.trim();
        clearButton.disabled = disabled;
        for (const input of formInputs()) {
          input.disabled = !!pending;
        }
        renderButtons();
        renderWatermarkRemote();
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
          offsetY: Number(verticalInput.value),
          opacity: Number(opacity.input.value),
          weight: weight.input.value,
          align: align.input.value,
          lineHeight: Number(lineHeight.input.value),
          letterSpacing: Number(letterSpacing.input.value),
          maxWidth: Number(maxWidth.input.value),
          effect: effect.input.value,
          bg: Number(background.input.value)
        };
      }

      function setDraftFromForm() {
        draft = readDraft();
        dirty = true;
        renderPreview();
        renderButtons();
      }

      function showPeerState(peer, announce) {
        if (peer?.bonded && !remoteKnown) {
          status.textContent = "Requesting the Puppet's current Text Overlay state…";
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
          dirty = false;
          pending = null;
          editingId = null;
          deleteArmedId = null;
          clearDeleteTimer();
          confirmed = defaults();
          draft = defaults();
          nameInput.value = "";
          syncForm();
          renderPreview();
          renderConfirmed();
          renderSavedList();
          watermarkKnown = false;
          watermarkUnsupported = false;
          watermarkSyncRequestedFor = null;
          confirmedWatermark = SHARED.watermarkDefaults();
          watermarkDraft = SHARED.watermarkDefaults();
          syncWatermarkForm();
          renderWatermarkPreview();
          renderWatermarkRemote();
        }
        target.textContent = peer
          ? "Target Puppet: " + (peer.label || peer.id) + " · ID " + peer.id
          : "No Puppet selected. Select a verified Puppet tether on Dashboard or Tethering.";
        if (!peer) {
          selectedBonded = false;
          status.textContent = "Choose a Puppet to configure Text Overlay.";
          updateAvailability(null);
          return;
        }
        showPeerState(peer, reselect || changed);
        if (!peer.bonded) {
          status.textContent = "The Puppet tether is not verified. No changes can be sent.";
        } else if (!remoteKnown) {
          status.textContent = "Waiting for the Puppet's saved overlay state…";
        }
      }

      function send(command, payload, action) {
        const peer = context.getSelectedParticipant();
        if (!peer?.bonded) {
          status.textContent = "The Puppet tether is not verified. No change was sent.";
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
          status.textContent = "Waiting for Puppet confirmation…";
          renderButtons();
        } catch (error) {
          status.textContent = "The Puppet did not confirm the change: " +
            (error && error.message ? error.message : "send failed");
          renderButtons();
        }
      }

      function requestState(peer) {
        if (!peer?.bonded || syncRequestedFor === String(peer.id) || pending) return;
        syncRequestedFor = String(peer.id);
        try {
          const requestId = context.sendCommand("textOverlay.get", {}, peer.id);
          pending = { requestId: String(requestId), action: "sync", peerId: String(peer.id) };
          renderButtons();
        } catch (error) {
          status.textContent = "Puppet is online but its Text Overlay state could not be requested: " +
            (error && error.message ? error.message : "send failed");
        }
      }

      function sendToggle() {
        const enabled = !confirmed.enabled;
        // Turning on applies the local draft. Turning off changes only the
        // last Puppet-confirmed state; un-applied edits require the Apply button.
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
        const kind = pending.kind || "overlay";
        pending = null;

        if (message.status !== "ok") {
          if (kind === "watermark") {
            watermarkUnsupported = message.status === "unsupported";
            const errorText = message.error?.message || message.status || "unknown error";
            status.textContent = message.status === "timeout"
              ? "No confirmation from the Puppet (request timed out). The last confirmed watermark state is unchanged."
              : message.status === "unsupported"
                ? "This Puppet's client does not support the screen watermark. Update Puppet Client on the Puppet's account."
                : "The Puppet could not update the watermark: " + errorText;
            renderWatermarkRemote();
            renderConfirmed();
            updateAvailability(context.getSelectedParticipant());
            return;
          }
          status.textContent = message.status === "timeout"
            ? "No confirmation from the Puppet (request timed out). The last confirmed state is unchanged."
            : "The Puppet could not update Text Overlay: " +
              (message.error?.message || message.status || "unknown error");
          renderConfirmed();
          updateAvailability(context.getSelectedParticipant());
          return;
        }

        if (kind === "watermark") {
          if (!message.result || typeof message.result !== "object" ||
              typeof message.result.enabled !== "boolean") {
            status.textContent = "The Puppet replied, but its watermark state was invalid. The last confirmed state is unchanged.";
            renderWatermarkRemote();
            updateAvailability(context.getSelectedParticipant());
            return;
          }
          confirmedWatermark = SHARED.sanitiseWatermark(message.result);
          watermarkKnown = true;
          watermarkUnsupported = false;
          watermarkDraft = { ...confirmedWatermark };
          syncWatermarkForm();
          renderWatermarkPreview();
          renderWatermarkRemote();
          status.textContent = action === "on"
            ? "Puppet confirmed: watermark turned on."
            : action === "off"
              ? "Puppet confirmed: watermark turned off."
              : action === "sync"
                ? "Received the Puppet's current watermark state."
                : "Puppet confirmed: watermark updated.";
          updateAvailability(context.getSelectedParticipant());
          return;
        }

        const next = normalise(message.result);
        if (!next) {
          status.textContent = "The Puppet replied, but its Text Overlay state was invalid. The last confirmed state is unchanged.";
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
          ? "Puppet confirmed: text cleared and overlay turned off."
          : action === "off"
            ? "Puppet confirmed: Text Overlay turned off."
            : action === "on"
              ? "Puppet confirmed: Text Overlay turned on."
              : action === "sync"
                ? "Received the Puppet's current Text Overlay state."
                : "Puppet confirmed: Text Overlay changes applied.";
        updateAvailability(peer);
        if (action === "sync") requestWatermarkState(peer);
      }

      textInput.addEventListener("input", () => {
        counter.textContent = Array.from(textInput.value).length + " / " + MAX_TEXT_CHARS;
        setDraftFromForm();
      });
      for (const input of [colorInput, fontInput, sizeInput, positionInput, horizontalInput, verticalInput,
        opacity.input, weight.input, align.input, lineHeight.input, letterSpacing.input, maxWidth.input, effect.input, background.input]) {
        input.addEventListener("input", setDraftFromForm);
        input.addEventListener("change", setDraftFromForm);
      }
      liveToggle.addEventListener("change", sendToggle);
      applyButton.addEventListener("click", applyChanges);
      clearButton.addEventListener("click", clearOverlay);
      saveOverlayButton.addEventListener("click", saveCurrentOverlay);
      newOverlayButton.addEventListener("click", startNewOverlay);
      wmTextInput.addEventListener("input", () => {
        wmCounter.textContent = Array.from(wmTextInput.value).length + " / " + SHARED.MAX_WATERMARK_TEXT_CHARS;
        setWatermarkDraftFromForm();
      });
      for (const input of [wmColorInput, wmFontSize.input, wmOpacity.input, wmAngle.input,
        wmSpacingX.input, wmSpacingY.input, wmWeight.input, wmEffect.input, wmOffsetX.input, wmOffsetY.input]) {
        input.addEventListener("input", setWatermarkDraftFromForm);
        input.addEventListener("change", setWatermarkDraftFromForm);
      }
      wmPreviewButton.addEventListener("click", () => {
        watermarkPreviewVisible = !watermarkPreviewVisible;
        renderWatermarkButtons();
        if (watermarkPreviewVisible) renderWatermarkPreview();
      });
      wmToggleButton.addEventListener("click", watermarkToggle);
      wmRestoreButton.addEventListener("click", restoreWatermarkDefaults);

      const offSelection = context.onSelectionChange(peer => setPeer(peer, true));
      const offStatus = context.onParticipantStatus(peer => {
        if (String(peer.id) !== String(selectedId)) return;
        target.textContent = "Target Puppet: " + (peer.label || peer.id) + " · ID " + peer.id;
        setPeer(peer, true);
      });
      const offResponse = context.onResponse(applyResponse);

      let previewFrame = null;
      function schedulePreview() {
        if (previewFrame !== null) return;
        previewFrame = requestAnimationFrame(() => {
          previewFrame = null;
          renderPreview();
          renderWatermarkPreview();
        });
      }
      window.addEventListener("resize", schedulePreview);
      syncForm();
      renderPreview();
      syncWatermarkForm();
      renderWatermarkPreview();
      renderWatermarkRemote();
      renderSavedList();
      setPeer(context.getSelectedParticipant(), true);

      return () => {
        offSelection?.();
        offStatus?.();
        offResponse?.();
        clearDeleteTimer();
        if (previewFrame !== null) {
          cancelAnimationFrame(previewFrame);
          previewFrame = null;
        }
        window.removeEventListener("resize", schedulePreview);
        style.remove();
      };
    }
  });

  console.info("[Puppet Client Text Overlay] browser interface control registered.");
})();
