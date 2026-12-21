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
  const POSITION_NAMES = Object.freeze({
    "top-left": "Top left", "top-center": "Top centre", "top-right": "Top right",
    "middle-left": "Middle left", "center": "Centre", "middle-right": "Middle right",
    "bottom-left": "Bottom left", "bottom-center": "Bottom centre", "bottom-right": "Bottom right"
  });

  function derivedName(text) {
    const line = String(text || "").split(/\r?\n/).map(part => part.trim()).find(Boolean) || "Overlay";
    const chars = Array.from(line);
    return chars.length > 28 ? chars.slice(0, 28).join("") + "…" : line;
  }

  ROOT.PuppetClientControlPanel.registerControl({
    id: "text-overlay",
    title: "Text Overlay",
    description: "Show text messages and a repeating watermark on the Puppet's screen.",
    keywords: ["text", "overlay", "screen", "message", "font", "colour", "color", "position", "saved", "preset", "template"],

    mount(context, workspace) {
      let selectedId = null;
      let selectedBonded = false;
      let confirmed = SHARED.buildOverlayState([]);
      let draft = defaults();
      let dirty = false;
      let editingInstanceId = null;
      let instanceCounter = 0;
      let activeRows = [];
      const activePreviewNodes = new Map();
      let activePreviewWarned = false;
      let pending = null;
      const pendingBlocked = () => !!pending && !pending.timedOut && !pending.queued;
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
      let watermarkDraftDirty = false;
      let watermarkPendingDraft = null;
      let previewObserver = null;
      const make = (tag, className, value) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (value !== undefined) node.textContent = String(value);
        return node;
      };

      const style = make("style");
      style.textContent = `
      .pc-text-overlay-control{display:grid;gap:13px;color:var(--pc-text);min-width:0}
      .lto-modebar{display:flex;align-items:center;justify-content:flex-start;gap:6px 12px;flex-wrap:wrap}
      .lto-segment{display:inline-flex;padding:3px;gap:3px;background:var(--pc-well-bg);border:1px solid var(--pc-border);border-radius:var(--pc-radius-sm);box-shadow:var(--pc-shadow-inset)}
      .lto-segment-btn{appearance:none;border:1px solid transparent;background:transparent;color:var(--pc-text-2);font:600 12px/1 var(--pc-font);padding:0 14px;min-height:30px;border-radius:5px;cursor:pointer;transition:background var(--pc-ease),color var(--pc-ease),border-color var(--pc-ease),box-shadow var(--pc-ease),transform var(--pc-ease)}
      .lto-segment-btn:hover{color:var(--pc-text);background:var(--pc-surface-2)}
      .lto-segment-btn:active{transform:translateY(1px)}
      .lto-segment-btn[aria-selected="true"]{background:var(--pc-selected-bg);border-color:var(--pc-border-accent);color:var(--pc-accent-soft);font-weight:700;box-shadow:inset 0 1px 0 var(--pc-highlight-strong),0 2px 6px rgba(var(--pc-ink-rgb),.3)}
      .lto-segment-btn[aria-selected="true"]:hover{background:linear-gradient(180deg,var(--pc-selected-hover-from),var(--pc-selected-to));color:var(--pc-accent-soft);box-shadow:inset 0 1px 0 var(--pc-highlight-strong),0 2px 6px rgba(var(--pc-ink-rgb),.3)}
      .lto-segment-btn[aria-selected="true"]:active{transform:translateY(1px)}
      .lto-segment-btn:focus-visible{outline:none;box-shadow:var(--pc-ring)}
      .lto-mode-panel{display:grid;gap:12px;min-width:0}
      .lto-mode-panel[hidden]{display:none}
      .lto-card{display:grid;gap:11px;padding:15px 16px;background:var(--pc-sheen),var(--pc-card-bg);border:1px solid var(--pc-border);border-radius:var(--pc-radius-md);box-shadow:var(--pc-shadow-card);min-width:0}
      .lto-card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
      .lto-heading{font-size:14px;font-weight:700;letter-spacing:-.01em;color:var(--pc-text);line-height:1.3;margin:0}
      .lto-heading-row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
      .lto-heading-row .lto-heading{flex:1 1 auto;min-width:0}
      .lto-caption{font-size:11.5px;line-height:1.5;color:var(--pc-text-3);margin:0}
      .lto-card > .lto-caption{margin-top:-4px}
      .lto-group{display:grid;gap:8px;min-width:0;padding-top:11px;border-top:1px solid var(--pc-border-soft)}
      .lto-group:first-child{padding-top:0;border-top:0}
      .lto-group-title{font-size:10.5px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:var(--pc-accent-muted)}
      .lto-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;min-width:0}
      .lto-field{display:grid;gap:6px;min-width:0}
      .lto-field-full{grid-column:1/-1}
      .lto-label{font-size:12px;font-weight:600;color:var(--pc-text);letter-spacing:.005em;line-height:1.3}
      #pc-puppeteer .pc-text-overlay-control .lto-text{min-height:88px;line-height:1.55;resize:vertical;white-space:pre-wrap;box-shadow:var(--pc-shadow-inset)}
      #pc-puppeteer .pc-text-overlay-control .lto-input[type=color]{width:44px;max-width:100%;height:32px;min-height:32px;padding:3px;cursor:pointer;background:linear-gradient(180deg,var(--pc-surface-2),var(--pc-surface-1));border:1px solid var(--pc-border-strong);border-radius:var(--pc-radius-sm);box-shadow:inset 0 1px 0 var(--pc-highlight),0 1px 2px rgba(var(--pc-ink-rgb),.3);transition:border-color var(--pc-ease),background var(--pc-ease),box-shadow var(--pc-ease)}
      #pc-puppeteer .pc-text-overlay-control .lto-input[type=color]:hover{border-color:var(--pc-border-accent);background:var(--pc-surface-3);box-shadow:inset 0 1px 0 var(--pc-highlight-strong),0 2px 8px rgba(var(--pc-ink-rgb),.35)}
      #pc-puppeteer .pc-text-overlay-control .lto-input[type=color]:focus-visible{outline:none;border-color:var(--pc-accent);box-shadow:var(--pc-ring)}
      #pc-puppeteer .pc-text-overlay-control .lto-input[type=color]::-webkit-color-swatch-wrapper{padding:0;border-radius:5px}
      #pc-puppeteer .pc-text-overlay-control .lto-input[type=color]::-webkit-color-swatch{border:1px solid rgba(var(--pc-soft-rgb),.36);border-radius:5px;box-shadow:inset 0 0 0 1px rgba(var(--pc-ink-rgb),.22)}
      #pc-puppeteer .pc-text-overlay-control .lto-input[type=color]::-moz-color-swatch{border:1px solid rgba(var(--pc-soft-rgb),.36);border-radius:5px;box-shadow:inset 0 0 0 1px rgba(var(--pc-ink-rgb),.22)}
      .lto-value-row{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
      .lto-value{font-size:11px;line-height:1.55;color:var(--pc-accent-text);font-variant-numeric:tabular-nums;font-weight:700;padding:1px 7px;border:1px solid var(--pc-border-soft);border-radius:var(--pc-radius-pill);background:var(--pc-well)}
      .lto-preview{position:relative;width:100%;max-width:440px;aspect-ratio:16/9;margin-inline:auto;overflow:hidden;background:linear-gradient(180deg,var(--pc-preview-top),var(--pc-preview-bottom));border:1px solid var(--pc-border-strong);border-radius:var(--pc-radius-md);box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.08),inset 0 2px 14px rgba(var(--pc-ink-rgb),.42),0 12px 26px -14px rgba(var(--pc-ink-rgb),.7)}
      .lto-preview-text{position:absolute;max-width:90%;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.2;font-weight:600;pointer-events:none;user-select:none}
      .lto-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;background:var(--pc-sheen),var(--pc-card-bg-quiet);border:1px solid var(--pc-border);border-radius:var(--pc-radius-sm);box-shadow:inset 0 1px 0 var(--pc-highlight);cursor:pointer;transition:background var(--pc-ease),border-color var(--pc-ease),box-shadow var(--pc-ease)}
      .lto-toggle-row:hover{border-color:var(--pc-border-strong);background:var(--pc-surface-2);box-shadow:inset 0 1px 0 var(--pc-highlight-strong)}
      .lto-toggle-row:has(input:focus-visible){border-color:var(--pc-accent);box-shadow:var(--pc-ring)}
      .lto-toggle-row:has(input:disabled){cursor:not-allowed}
      .lto-toggle-row:has(input:disabled):hover{border-color:var(--pc-border);background:var(--pc-card-bg-quiet);box-shadow:none}
      .lto-toggle-row:has(input:disabled) .lto-toggle-title,.lto-toggle-row:has(input:disabled) .lto-caption{color:var(--pc-text-disabled)} .lto-toggle-row:has(input:checked){border-color:var(--pc-border-accent);background:radial-gradient(120% 150% at 0% 0%,rgba(var(--pc-accent-rgb),.12),transparent 58%),var(--pc-card-bg);box-shadow:inset 3px 0 0 var(--pc-accent),inset 0 1px 0 var(--pc-highlight)} .lto-toggle-row:has(input:checked):hover{background:radial-gradient(120% 150% at 0% 0%,rgba(var(--pc-accent-rgb),.16),transparent 58%),var(--pc-card-bg);box-shadow:inset 3px 0 0 var(--pc-accent),inset 0 1px 0 var(--pc-highlight-strong)}
      .lto-toggle-copy{display:grid;gap:2px;min-width:0}
      .lto-toggle-title{font-size:12.5px;font-weight:600;color:var(--pc-text)}
      .lto-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
      #pc-puppeteer .pc-text-overlay-control .lto-actions .pc-button{min-height:34px;width:100%}
      .lto-status{min-height:18px;margin:0;color:var(--pc-text-2);font-size:12px;line-height:1.5}
      .lto-statusbar{padding:0 2px}
      .lto-confirmed{padding:9px 2px 0;background:transparent;border:0;border-top:1px solid var(--pc-border-soft);border-radius:0;color:var(--pc-text-2);font-size:11.5px;line-height:1.5;overflow-wrap:anywhere}
      .lto-edit-hint{font-size:11.5px;line-height:1.45;color:var(--pc-accent-text);margin:0;padding:6px 9px;border:1px solid var(--pc-accent-tint-strong);border-radius:var(--pc-radius-sm);background:var(--pc-accent-tint);box-shadow:inset 3px 0 0 var(--pc-accent)}
      .lto-saved-list{display:grid;gap:5px;max-height:216px;overflow:auto;padding:6px;border:1px solid var(--pc-border);border-radius:var(--pc-radius-sm);background:var(--pc-well-bg);box-shadow:var(--pc-shadow-inset)}
      .lto-saved-row{display:flex;align-items:center;gap:6px;min-width:0;padding:4px 5px;border:1px solid var(--pc-border-soft);border-radius:6px;background:linear-gradient(180deg,var(--pc-surface-1),var(--pc-bg-panel-top));box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.03);transition:background var(--pc-ease),border-color var(--pc-ease),box-shadow var(--pc-ease)}
      .lto-saved-row:first-child{border-top:1px solid var(--pc-border-soft)}
      .lto-saved-row:hover{border-color:var(--pc-border-strong);background:var(--pc-surface-2);box-shadow:inset 0 1px 0 var(--pc-highlight)}
      .lto-saved-row.editing{border-color:var(--pc-border-accent);background:linear-gradient(90deg,var(--pc-selected-from),var(--pc-selected-to));box-shadow:inset 3px 0 0 var(--pc-accent),inset 0 1px 0 var(--pc-highlight)} .lto-saved-row.editing .lto-saved-name{color:var(--pc-accent-soft)}
      .lto-saved-name{flex:1 1 auto;min-width:0;display:flex;align-items:center;min-height:28px;text-align:left;background:transparent;border:0;padding:6px 4px;color:var(--pc-text);font:600 12px/1.35 var(--pc-font);cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-radius:var(--pc-radius-sm);transition:background var(--pc-ease),color var(--pc-ease)}
      .lto-saved-name:hover{background:var(--pc-surface-3);color:var(--pc-accent-soft);box-shadow:inset 0 1px 0 var(--pc-highlight)}
      .lto-saved-name:active{background:var(--pc-surface-3)}
      .lto-saved-name:focus-visible{outline:none;box-shadow:var(--pc-ring)}
      .lto-saved-actions{display:flex;gap:5px;flex:0 0 auto;align-items:center}
      #pc-puppeteer .pc-text-overlay-control .pc-button.lto-mini{min-height:28px;padding:0 10px;font-size:11px}
      #pc-puppeteer .pc-text-overlay-control .lto-saved-actions .pc-button--ghost.lto-mini{border:1px solid var(--pc-border-strong);background:transparent;color:var(--pc-text-2);box-shadow:none}
      #pc-puppeteer .pc-text-overlay-control .lto-saved-actions .pc-button--ghost.lto-mini:hover:not(:disabled){border-color:var(--pc-border-accent);background:var(--pc-surface-3);color:var(--pc-text)}
      #pc-puppeteer .pc-text-overlay-control .lto-saved-actions .pc-button--ghost.lto-mini:disabled{border-color:var(--pc-border);background:transparent;color:var(--pc-text-disabled);opacity:1}
      .lto-saved-empty{font-size:12px;color:var(--pc-text-3);padding:12px 8px;margin:0;border:1px solid var(--pc-border-soft);border-radius:6px;background:var(--pc-well);text-align:center}
      .lto-advanced{border:1px solid var(--pc-border);border-radius:var(--pc-radius-sm);padding:0 12px 12px;background:var(--pc-well-bg);box-shadow:var(--pc-shadow-inset);display:grid;gap:9px} .lto-advanced[open]{border-color:var(--pc-border-strong);box-shadow:var(--pc-shadow-inset),inset 0 1px 0 var(--pc-highlight)}
      .lto-advanced-title{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:34px;font-size:12px;font-weight:600;color:var(--pc-text);cursor:pointer;user-select:none;list-style:none;border-radius:var(--pc-radius-sm)}
      .lto-advanced-title:hover{color:var(--pc-accent-soft)}
      .lto-advanced-title:focus-visible{outline:none;box-shadow:var(--pc-ring);border-color:var(--pc-accent)}
      .lto-advanced-title::-webkit-details-marker{display:none}
      .lto-advanced-title::after{content:"+";color:var(--pc-accent-text);font-size:14px;font-weight:600;line-height:1}
      .lto-advanced[open] .lto-advanced-title::after{content:"−"}
      .lto-advanced .lto-group-title{display:none}
      .lto-advanced-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
      .lto-wm-actions{grid-template-columns:repeat(3,minmax(0,1fr))}
      .lto-watermark-groups{display:grid;gap:12px;min-width:0}
      .lto-watermark-sub{display:grid;gap:8px;min-width:0;padding-top:12px;border-top:1px solid var(--pc-border-soft)}
      .lto-watermark-sub:first-child{padding-top:0;border-top:0}
      .lto-watermark-preview{position:relative;width:100%;max-width:440px;aspect-ratio:16/9;margin-inline:auto;overflow:hidden;background:linear-gradient(180deg,var(--pc-preview-top),var(--pc-preview-bottom));border:1px solid var(--pc-border-strong);border-radius:var(--pc-radius-md);box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.08),inset 0 2px 14px rgba(var(--pc-ink-rgb),.42),0 12px 26px -14px rgba(var(--pc-ink-rgb),.7)}
      .lto-watermark-preview[hidden]{display:none}
      .lto-active-list{display:grid;gap:6px;min-width:0}
      .lto-active-row{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap;padding:9px 10px;border:1px solid var(--pc-border);border-radius:var(--pc-radius-sm);background:var(--pc-well-bg);box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.03);transition:border-color var(--pc-ease),background var(--pc-ease),box-shadow var(--pc-ease)} .lto-active-row:hover{border-color:var(--pc-border-strong);background:linear-gradient(180deg,var(--pc-surface-1),var(--pc-well))}
      .lto-active-row[data-editing="true"]{border-color:var(--pc-border-accent);background:linear-gradient(90deg,var(--pc-selected-from),var(--pc-selected-to));box-shadow:inset 3px 0 0 var(--pc-accent),inset 0 1px 0 var(--pc-highlight)}
      .lto-active-copy{flex:1 1 160px;min-width:0;display:grid;gap:2px}
      .lto-active-text{font-size:12.5px;font-weight:700;letter-spacing:-.005em;color:var(--pc-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .lto-active-meta{font-size:11px;color:var(--pc-text-3);overflow-wrap:anywhere}
      .lto-active-row-actions{display:flex;align-items:center;gap:6px;flex:0 0 auto}
      .lto-active-preview{position:relative;width:100%;max-width:440px;aspect-ratio:16/9;margin-inline:auto;overflow:hidden;background:linear-gradient(180deg,var(--pc-preview-top),var(--pc-preview-bottom));border:1px solid var(--pc-border-strong);border-radius:var(--pc-radius-md);box-shadow:inset 0 1px 0 rgba(var(--pc-soft-rgb),.08),inset 0 2px 14px rgba(var(--pc-ink-rgb),.42),0 12px 26px -14px rgba(var(--pc-ink-rgb),.7)}
      .lto-active-preview:empty{display:none}
      .lto-active-preview-item{position:absolute;white-space:pre-wrap;overflow-wrap:anywhere;pointer-events:none;user-select:none}
      .lto-overlap-warning{margin:0;padding:8px 10px;border:1px solid var(--pc-warning-border);border-left:3px solid var(--pc-warning);border-radius:var(--pc-radius-sm);background:var(--pc-warning-bg);color:var(--pc-warning);font-size:11.5px;line-height:1.45;box-shadow:inset 0 1px 0 rgba(var(--pc-warning-rgb),.12)}
      .lto-overlap-warning[hidden]{display:none}
      @media(max-width:480px){.lto-wm-actions{grid-template-columns:1fr 1fr}.lto-wm-actions .pc-button:last-child{grid-column:1/-1}}
      @media(max-width:420px){.lto-fields,.lto-advanced-grid{grid-template-columns:1fr}.lto-actions{grid-template-columns:1fr 1fr}.lto-card{padding:13px}.lto-saved-row{flex-wrap:wrap;padding:5px 6px}.lto-saved-actions{margin-left:0}}
      `;

      const shell = make("div", "pc-text-overlay-control");
      const target = make("div", "pc-control-target", "No Puppet selected.");

      // Two-mode workspace: Messages and Watermark keep independent state.
      const modeBar = make("div", "lto-modebar");
      const segment = make("div", "lto-segment");
      segment.setAttribute("role", "tablist");
      segment.setAttribute("aria-label", "Text Overlay mode");
      const messagesTab = make("button", "lto-segment-btn", "Messages");
      messagesTab.type = "button";
      messagesTab.id = "lto-tab-messages";
      messagesTab.setAttribute("role", "tab");
      messagesTab.setAttribute("aria-selected", "true");
      messagesTab.setAttribute("aria-controls", "lto-panel-messages");
      messagesTab.tabIndex = 0;
      const watermarkTab = make("button", "lto-segment-btn", "Watermark");
      watermarkTab.type = "button";
      watermarkTab.id = "lto-tab-watermark";
      watermarkTab.setAttribute("role", "tab");
      watermarkTab.setAttribute("aria-selected", "false");
      watermarkTab.setAttribute("aria-controls", "lto-panel-watermark");
      watermarkTab.tabIndex = -1;
      segment.append(messagesTab, watermarkTab);
      modeBar.append(segment, make("span", "lto-caption", "Messages and watermarks are separate."));
      const messagesPanel = make("div", "lto-mode-panel");
      messagesPanel.id = "lto-panel-messages";
      messagesPanel.setAttribute("role", "tabpanel");
      messagesPanel.setAttribute("aria-labelledby", "lto-tab-messages");
      const watermarkPanel = make("div", "lto-mode-panel");
      watermarkPanel.id = "lto-panel-watermark";
      watermarkPanel.setAttribute("role", "tabpanel");
      watermarkPanel.setAttribute("aria-labelledby", "lto-tab-watermark");
      watermarkPanel.hidden = true;
      function setMode(mode) {
        const showWatermark = mode === "watermark";
        messagesPanel.hidden = showWatermark;
        watermarkPanel.hidden = !showWatermark;
        messagesTab.setAttribute("aria-selected", String(!showWatermark));
        watermarkTab.setAttribute("aria-selected", String(showWatermark));
        messagesTab.tabIndex = showWatermark ? -1 : 0;
        watermarkTab.tabIndex = showWatermark ? 0 : -1;
        if (showWatermark) renderWatermarkPreview();
      }
      messagesTab.addEventListener("click", () => setMode("messages"));
      watermarkTab.addEventListener("click", () => setMode("watermark"));
      segment.addEventListener("keydown", event => {
        if (!event) return;
        const key = event.key;
        let next = null;
        if (key === "ArrowRight") next = watermarkTab.getAttribute("aria-selected") === "true" ? "messages" : "watermark";
        else if (key === "ArrowLeft") next = messagesTab.getAttribute("aria-selected") === "true" ? "watermark" : "messages";
        else if (key === "Home") next = "messages";
        else if (key === "End") next = "watermark";
        if (!next) return;
        if (typeof event.preventDefault === "function") event.preventDefault();
        setMode(next);
        (next === "watermark" ? watermarkTab : messagesTab).focus?.();
      });

      const compose = make("section", "lto-card lto-editor");
      const composeHead = make("div", "lto-card-head");
      composeHead.appendChild(make("h2", "lto-heading", "Message editor"));
      compose.appendChild(composeHead);
      compose.appendChild(make("p", "lto-caption", "Preview only. Nothing is sent until you apply or turn it on."));

      const nameField = make("label", "lto-field");
      nameField.appendChild(make("span", "lto-label", "Name (optional)"));
      const nameInput = make("input", "pc-input lto-input");
      nameInput.type = "text";
      nameInput.maxLength = MAX_NAME_CHARS;
      nameInput.placeholder = "Optional name";
      nameInput.setAttribute("aria-label", "Saved overlay name");
      nameField.appendChild(nameInput);

      const textField = make("label", "lto-field");
      textField.appendChild(make("span", "lto-label", "Message"));
      const textInput = make("textarea", "pc-textarea lto-text");
      textInput.rows = 3;
      textInput.maxLength = MAX_TEXT_CHARS;
      textInput.placeholder = "Type a message…";
      textInput.setAttribute("aria-label", "Text Overlay message");
      textField.appendChild(textInput);
      const counter = make("span", "lto-caption", "0 / " + MAX_TEXT_CHARS);
      textField.appendChild(counter);

      const fields = make("div", "lto-fields");
      const colorField = make("label", "lto-field");
      colorField.appendChild(make("span", "lto-label", "Text colour"));
      const colorInput = make("input", "pc-input lto-input");
      colorInput.type = "color";
      colorInput.value = draft.color;
      colorInput.setAttribute("aria-label", "Text colour");
      colorField.appendChild(colorInput);

      const fontField = make("label", "lto-field");
      fontField.appendChild(make("span", "lto-label", "Font"));
      const fontInput = make("select", "pc-select lto-select");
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
      sizeHead.append(make("span", "lto-label", "Font size"));
      const sizeValue = make("span", "lto-value", "4.0%");
      sizeHead.appendChild(sizeValue);
      const sizeInput = make("input", "pc-range lto-range");
      sizeInput.type = "range";
      sizeInput.min = "1";
      sizeInput.max = "10";
      sizeInput.step = "0.1";
      sizeInput.setAttribute("aria-label", "Font size");
      sizeField.append(sizeHead, sizeInput);

      const positionField = make("label", "lto-field");
      positionField.appendChild(make("span", "lto-label", "Placement"));
      const positionInput = make("select", "pc-select lto-select");
      positionInput.setAttribute("aria-label", "Placement");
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
      horizontalHead.append(make("span", "lto-label", "Horizontal offset"), make("span", "lto-value", "0%"));
      const horizontalValue = horizontalHead.lastChild;
      const horizontalInput = make("input", "pc-range lto-range");
      horizontalInput.type = "range";
      horizontalInput.min = "-20";
      horizontalInput.max = "20";
      horizontalInput.step = "1";
      horizontalInput.setAttribute("aria-label", "Horizontal offset");
      horizontalField.append(horizontalHead, horizontalInput);

      const verticalField = make("label", "lto-field");
      const verticalHead = make("div", "lto-value-row");
      verticalHead.append(make("span", "lto-label", "Vertical offset"), make("span", "lto-value", "0%"));
      const verticalValue = verticalHead.lastChild;
      const verticalInput = make("input", "pc-range lto-range");
      verticalInput.type = "range";
      verticalInput.min = "-20";
      verticalInput.max = "20";
      verticalInput.step = "1";
      verticalInput.setAttribute("aria-label", "Vertical offset");
      verticalField.append(verticalHead, verticalInput);

      // Advanced appearance settings stay collapsed so the main form stays compact.
      const advanced = make("details", "lto-advanced");
      advanced.appendChild(make("summary", "lto-advanced-title", "Advanced appearance"));
      const advancedGrid = make("div", "lto-advanced-grid");

      function rangeControl(labelText, min, max, step, ariaLabel, initialText) {
        const field = make("label", "lto-field");
        const head = make("div", "lto-value-row");
        head.appendChild(make("span", "lto-label", labelText));
        const value = make("span", "lto-value", initialText);
        head.appendChild(value);
        const input = make("input", "pc-range lto-range");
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
        const input = make("select", "pc-select lto-select");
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

      const contentGroup = make("div", "lto-group");
      contentGroup.append(make("div", "lto-group-title", "Content"), nameField, textField);
      const appearanceGroup = make("div", "lto-group");
      appearanceGroup.append(make("div", "lto-group-title", "Appearance"), fields, sizeField);
      const layoutGroup = make("div", "lto-group");
      layoutGroup.append(make("div", "lto-group-title", "Position & layout"), positionField, horizontalField, verticalField);
      compose.append(contentGroup, appearanceGroup, layoutGroup, advanced);

      // Active messages: independent overlay instances on the Puppet's screen.
      const activeCard = make("section", "lto-card lto-active-card");
      const activeHead = make("div", "lto-heading-row");
      activeHead.appendChild(make("h2", "lto-heading", "Active messages"));
      const activeCount = make("span", "lto-caption", "0 messages");
      activeHead.appendChild(activeCount);
      const activeHint = make("p", "lto-caption", "Each message is independent.");
      const activeListEl = make("div", "lto-active-list");
      const overlapWarning = make("p", "lto-overlap-warning", "");
      overlapWarning.hidden = true;
      const activePreview = make("div", "lto-active-preview");
      activePreview.setAttribute("aria-label", "Combined preview of active text messages");
      const activeActions = make("div", "lto-actions");
      const addMessageButton = make("button", "pc-button pc-button--primary pc-button--compact", "Add message");
      addMessageButton.type = "button";
      addMessageButton.title = "Add the editor text as a new active message without replacing other messages";
      const updateMessageButton = make("button", "pc-button pc-button--primary pc-button--compact", "Update message");
      updateMessageButton.type = "button";
      updateMessageButton.title = "Update the active message that is being edited";
      updateMessageButton.hidden = true;
      const cancelEditButton = make("button", "pc-button pc-button--ghost pc-button--compact", "Cancel edit");
      cancelEditButton.type = "button";
      cancelEditButton.hidden = true;
      activeActions.append(addMessageButton, updateMessageButton, cancelEditButton);
      activeCard.append(activeHead, activeHint, activeListEl, overlapWarning, activePreview, activeActions);

      // Compact saved overlay list.
      const savedCard = make("section", "lto-card lto-saved");
      const savedHead = make("div", "lto-heading-row");
      savedHead.appendChild(make("h2", "lto-heading", "Saved overlays"));
      const savedHeadActions = make("span", "lto-saved-actions");
      const newOverlayButton = make("button", "pc-button pc-button--compact", "New");
      newOverlayButton.type = "button";
      newOverlayButton.title = "Start a new saved overlay";
      const saveOverlayButton = make("button", "pc-button pc-button--primary pc-button--compact", "Save new");
      saveOverlayButton.type = "button";
      saveOverlayButton.title = "Save the current text and settings as a reusable overlay";
      savedHeadActions.append(newOverlayButton, saveOverlayButton);
      savedHead.appendChild(savedHeadActions);
      const editHint = make("p", "lto-edit-hint", "");
      editHint.hidden = true;
      const savedList = make("div", "lto-saved-list");
      savedCard.append(savedHead, editHint, savedList,
        make("p", "lto-caption", "Apply adds another active message."));

      const previewCard = make("section", "lto-card");
      const previewHead = make("div", "lto-card-head");
      previewHead.appendChild(make("h2", "lto-heading", "Preview & activation"));
      previewCard.appendChild(previewHead);
      const preview = make("div", "lto-preview");
      const previewText = make("div", "lto-preview-text");
      preview.appendChild(previewText);
      previewCard.append(preview, make("p", "lto-caption", "16:9 preview at Puppet scale."));

      const liveRow = make("label", "lto-toggle-row");
      const liveCopy = make("span", "lto-toggle-copy");
      liveCopy.append(make("span", "lto-toggle-title", "Overlay on Puppet"));
      liveCopy.append(make("span", "lto-caption", "Applies after Puppet confirmation."));
      const liveToggle = make("input", "pc-toggle lto-toggle");
      liveToggle.type = "checkbox";
      liveToggle.title = "Turn the overlay on with the current text, or turn it off";
      liveToggle.setAttribute("aria-label", "Turn Text Overlay on or off");
      liveRow.append(liveCopy, liveToggle);

      const actions = make("div", "lto-actions");
      const applyButton = make("button", "pc-button pc-button--primary", "Apply");
      applyButton.type = "button";
      applyButton.title = "Send the edited text and settings to the switched-on overlay";
      const clearButton = make("button", "pc-button", "Clear");
      clearButton.type = "button";
      clearButton.title = "Turn the overlay off and clear the Puppet's overlay text";
      actions.append(applyButton, clearButton);

      const confirmedLabel = make("div", "lto-confirmed", "Waiting for Puppet state…");
      confirmedLabel.setAttribute("aria-live", "polite");
      previewCard.append(liveRow, actions, confirmedLabel);

      // Full-screen repeating watermark: independent from the normal Text Overlay.
      const watermarkCard = make("section", "lto-card lto-watermark");
      const watermarkHead = make("div", "lto-card-head");
      watermarkHead.appendChild(make("h2", "lto-heading", "Screen watermark"));
      watermarkCard.append(
        watermarkHead,
        make("p", "lto-caption", "Repeats below the client menu and never blocks clicks.")
      );
      const wmGrid = make("div", "lto-watermark-groups");
      const wmTextField = make("label", "lto-field lto-field-full");
      wmTextField.appendChild(make("span", "lto-label", "Watermark text"));
      const wmTextInput = make("input", "pc-input lto-input");
      wmTextInput.type = "text";
      wmTextInput.maxLength = SHARED.MAX_WATERMARK_TEXT_CHARS;
      wmTextInput.placeholder = "PUPPET CLIENT TEST";
      wmTextInput.setAttribute("aria-label", "Watermark text");
      const wmCounter = make("span", "lto-caption", "0 / " + SHARED.MAX_WATERMARK_TEXT_CHARS);
      wmTextField.append(wmTextInput, wmCounter);
      const wmColorField = make("label", "lto-field");
      wmColorField.appendChild(make("span", "lto-label", "Watermark colour"));
      const wmColorInput = make("input", "pc-input lto-input");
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
      wmAngle.field.className = "lto-field lto-field-full";
      function watermarkGroup(title, fields) {
        const group = make("div", "lto-watermark-sub");
        const grid = make("div", "lto-fields");
        grid.append(...fields);
        group.append(make("div", "lto-group-title", title), grid);
        return group;
      }
      wmGrid.append(
        watermarkGroup("Text", [wmTextField, wmColorField]),
        watermarkGroup("Appearance", [wmFontSize.field, wmOpacity.field, wmWeight.field, wmEffect.field]),
        watermarkGroup("Spacing & angle", [wmSpacingX.field, wmSpacingY.field, wmAngle.field]),
        watermarkGroup("Position", [wmOffsetX.field, wmOffsetY.field])
      );

      const wmPreview = make("div", "lto-watermark-preview");
      wmPreview.hidden = true;
      const wmPreviewLayer = make("div", "lto-watermark-preview-layer");
      wmPreview.appendChild(wmPreviewLayer);

      const wmState = make("div", "lto-confirmed", "Puppet watermark state has not been received yet.");
      wmState.setAttribute("aria-live", "polite");
      const wmActions = make("div", "lto-actions lto-wm-actions");
      const wmPreviewButton = make("button", "pc-button pc-button--compact", "Preview");
      wmPreviewButton.type = "button";
      wmPreviewButton.title = "Show or hide a local preview of the watermark pattern";
      const wmToggleButton = make("button", "pc-button pc-button--primary pc-button--compact", "Activate on Puppet");
      wmToggleButton.type = "button";
      const wmRestoreButton = make("button", "pc-button pc-button--compact", "Restore defaults");
      wmRestoreButton.type = "button";
      wmRestoreButton.title = "Reset the local watermark settings to their defaults";
      wmActions.append(wmToggleButton, wmPreviewButton, wmRestoreButton);
      watermarkCard.append(wmGrid, wmPreview, wmState, wmActions);

      const status = make("p", "lto-status", "Choose an online Puppet to synchronise Text Overlay.");
      status.setAttribute("aria-live", "polite");
      messagesPanel.append(compose, previewCard, activeCard, savedCard);
      watermarkPanel.appendChild(watermarkCard);
      const statusBar = make("div", "lto-statusbar");
      statusBar.appendChild(status);
      shell.append(target, modeBar, messagesPanel, watermarkPanel, statusBar);
      workspace.append(style, shell);
      setMode("messages");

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

      function newInstanceId() {
        const used = new Set((confirmed.overlays || []).map(item => item.id));
        let id = "";
        do {
          instanceCounter += 1;
          id = "msg-" + Date.now().toString(36) + "-" + instanceCounter.toString(36);
        } while (used.has(id));
        return id;
      }

      const OVERLAY_FIELDS = Object.keys(defaults());
      function configFromState(state) {
        const config = {};
        for (const key of OVERLAY_FIELDS) config[key] = state && state[key] !== undefined ? state[key] : defaults()[key];
        config.enabled = !!(state && state.enabled === true);
        return config;
      }

      function stateFromResult(result) {
        if (!result || typeof result !== "object" || Array.isArray(result)) return null;
        if (Array.isArray(result.overlays)) {
          const state = SHARED.sanitiseOverlayState(result);
          return state && Array.isArray(state.overlays) ? state : null;
        }
        const single = normalise(result);
        if (!single) return null;
        if (!single.enabled && !single.text.trim()) return SHARED.buildOverlayState([]);
        const id = SHARED.validInstanceId(result.id) ? result.id : "primary";
        return SHARED.buildOverlayState([{ id, ...single }]);
      }

      function collectionPayload(list) {
        const clean = [];
        const seen = new Set();
        for (const item of list || []) {
          if (!item || !SHARED.validInstanceId(item.id) || seen.has(item.id)) return null;
          const config = normalise({ ...item, enabled: item.enabled === true });
          if (!config || !config.text.trim()) return null;
          seen.add(item.id);
          clean.push({ id: item.id, ...config });
        }
        return SHARED.buildOverlayState(clean);
      }

      function overlapsExisting(overlays, candidate) {
        return overlays.some(item => item && item.enabled === true && SHARED.overlaysOverlap(item, candidate));
      }

      function placeWithoutOverlap(overlays, config) {
        const active = overlays.filter(item => item && item.enabled === true);
        if (!overlapsExisting(active, config)) return { config, moved: false };
        const positions = Object.keys(SHARED.POSITIONS);
        const used = new Set(active.map(item => item.position));
        for (const position of positions) {
          if (used.has(position)) continue;
          const candidate = normalise({ ...config, position, offsetX: 0, offsetY: 0, enabled: true });
          if (candidate && !overlapsExisting(active, candidate)) {
            return { config: candidate, moved: true, position };
          }
        }
        for (const position of positions) {
          for (const offsetX of [0, -18, 18]) {
            for (const offsetY of [0, -18, 18]) {
              if (offsetX === 0 && offsetY === 0) continue;
              const candidate = normalise({ ...config, position, offsetX, offsetY, enabled: true });
              if (candidate && !overlapsExisting(active, candidate)) {
                return { config: candidate, moved: true, position };
              }
            }
          }
        }
        return { config, moved: false };
      }

      function shortText(value) {
        const line = String(value || "").split(/\r?\n/).map(part => part.trim()).find(Boolean) || "message";
        const chars = Array.from(line);
        return chars.length > 20 ? chars.slice(0, 20).join("") + "…" : line;
      }

      function renderActivePreview() {
        const active = (confirmed.overlays || []).filter(item => item.enabled === true && String(item.text || "").trim());
        const display = active.map(item =>
          editingInstanceId === item.id ? { ...configFromState(item), ...draft, enabled: true, id: item.id } : item);
        const ids = new Set(display.map(item => item.id));
        for (const [id, node] of [...activePreviewNodes]) {
          if (!ids.has(id)) {
            try { node.remove?.(); } catch {}
            activePreviewNodes.delete(id);
          }
        }
        const height = activePreview.clientHeight || 180;
        const scale = Math.max(0.3, height / 720);
        for (const item of display) {
          let node = activePreviewNodes.get(item.id);
          if (!node) {
            node = make("div", "lto-active-preview-item");
            node.setAttribute("data-overlay-id", item.id);
            activePreview.appendChild(node);
            activePreviewNodes.set(item.id, node);
          }
          const config = SHARED.sanitiseOverlay(item);
          const { styles, coords } = SHARED.textStyles(config, height, scale);
          Object.assign(node.style, styles);
          node.textContent = item.text;
          node.style.left = coords.x + "%";
          node.style.top = coords.y + "%";
          node.style.transform = "translate(" + coords.tx + "," + coords.ty + ")";
        }
      }

      function renderActiveEditorButtons() {
        const editing = !!editingInstanceId && (confirmed.overlays || []).some(item => item.id === editingInstanceId);
        if (!editing && editingInstanceId) editingInstanceId = null;
        updateMessageButton.hidden = !editing;
        cancelEditButton.hidden = !editing;
        addMessageButton.disabled = pendingBlocked() || !selectedBonded || !draft.text.trim();
        updateMessageButton.disabled = pendingBlocked() || !selectedBonded || !draft.text.trim();
        cancelEditButton.disabled = pendingBlocked();
      }

      function renderActiveList() {
        const overlays = Array.isArray(confirmed.overlays) ? confirmed.overlays : [];
        activeRows = [];
        activeListEl.replaceChildren();
        if (!overlays.length) {
          activeListEl.appendChild(make("p", "lto-saved-empty", "No active messages yet. Add a message from the editor."));
        } else {
          for (const item of overlays) {
            const row = make("div", "lto-active-row");
            row.setAttribute("data-overlay-id", item.id);
            if (editingInstanceId === item.id) row.setAttribute("data-editing", "true");
            const copy = make("div", "lto-active-copy");
            copy.append(
              make("div", "lto-active-text", shortText(item.text)),
              make("div", "lto-active-meta", (POSITION_NAMES[item.position] || item.position) + " · " + item.fontSize + "% · " + item.opacity + "% opacity · " + (item.enabled ? "On" : "Off"))
            );
            const rowActions = make("span", "lto-active-row-actions");
            const toggle = make("input", "pc-toggle");
            toggle.type = "checkbox";
            toggle.checked = item.enabled === true;
            toggle.setAttribute("aria-label", "Turn message on or off");
            toggle.title = item.enabled ? "Turn this message off without removing it" : "Turn this message on";
            toggle.addEventListener("change", () => toggleActiveInstance(item.id, toggle.checked === true));
            const edit = make("button", "pc-button pc-button--ghost pc-button--compact lto-mini", "Edit");
            edit.type = "button";
            edit.title = "Edit this active message without changing the others";
            edit.addEventListener("click", () => editActiveInstance(item));
            const remove = make("button", "pc-button pc-button--danger pc-button--compact lto-mini", "Remove");
            remove.type = "button";
            remove.title = "Remove this message without changing the others";
            remove.addEventListener("click", () => removeActiveInstance(item.id));
            rowActions.append(toggle, edit, remove);
            row.append(copy, rowActions);
            activeListEl.appendChild(row);
            activeRows.push({ id: item.id, toggle, edit, remove });
          }
        }
        activeCount.textContent = overlays.length + (overlays.length === 1 ? " message" : " messages");
        const active = overlays.filter(item => item.enabled === true && String(item.text || "").trim());
        const pairs = [];
        for (let left = 0; left < active.length; left += 1) {
          for (let right = left + 1; right < active.length; right += 1) {
            if (SHARED.overlaysOverlap(active[left], active[right])) pairs.push([active[left], active[right]]);
          }
        }
        if (pairs.length) {
          overlapWarning.hidden = false;
          overlapWarning.textContent = "Some messages overlap: " + pairs.map(([a, b]) =>
            "\"" + shortText(a.text) + "\" and \"" + shortText(b.text) + "\"").join(", ") +
            ". Change their placement or offsets if this is not intended.";
        } else {
          overlapWarning.hidden = true;
          overlapWarning.textContent = "";
        }
        renderActivePreview();
        renderActiveEditorButtons();
      }

      function refreshActiveButtons() {
        for (const item of activeRows) {
          item.toggle.disabled = pendingBlocked() || !selectedBonded;
          item.edit.disabled = pendingBlocked() || !selectedBonded;
          item.remove.disabled = pendingBlocked() || !selectedBonded;
        }
        renderActiveEditorButtons();
      }

      function sendCollection(list, action, note) {
        const payload = collectionPayload(list);
        if (!payload) {
          status.textContent = "Check the message text and settings before sending.";
          return;
        }
        send("textOverlay.set", payload, action, note);
      }

      function addActiveFromConfig(config, action, note) {
        const peer = context.getSelectedParticipant();
        if (!peer?.bonded) {
          status.textContent = "The Puppet tether is not verified. No change was sent.";
          return;
        }
        if (pendingBlocked()) {
          status.textContent = "A Text Overlay change is already awaiting confirmation.";
          return;
        }
        const single = normalise({ ...config, enabled: true });
        if (!single || !String(single.text || "").trim()) {
          status.textContent = "Write some text before adding a message.";
          return;
        }
        const existing = (confirmed.overlays || []).slice();
        const placed = placeWithoutOverlap(existing, single);
        const instance = { id: newInstanceId(), ...placed.config, enabled: true };
        if (placed.moved) {
          draft = { ...placed.config, enabled: confirmed.enabled };
          syncForm();
          renderPreview();
        }
        const suffix = placed.moved ? " Placed at " + placed.position + " to avoid overlap." : (note || "");
        sendCollection([...existing, instance], action || "add", suffix);
      }

      function toggleActiveInstance(id, enabled) {
        const next = (confirmed.overlays || []).map(item =>
          item.id === id ? { ...item, enabled: enabled === true } : { ...item });
        sendCollection(next, enabled ? "enable-message" : "disable-message");
      }

      function removeActiveInstance(id) {
        const existing = confirmed.overlays || [];
        const next = existing.filter(item => item.id !== id);
        if (next.length === existing.length) return;
        if (editingInstanceId === id) editingInstanceId = null;
        sendCollection(next, "remove-message");
      }

      function editActiveInstance(instance) {
        if (pendingBlocked()) {
          status.textContent = "Wait for the current Text Overlay change to finish before editing a message.";
          return;
        }
        const config = normalise({ ...instance, enabled: true });
        if (!config) return;
        editingInstanceId = instance.id;
        draft = { ...config, enabled: confirmed.enabled };
        dirty = true;
        syncForm();
        renderPreview();
        renderActiveList();
        status.textContent = "Editing active message. Change the text or settings, then press Update message.";
      }

      function updateEditingInstance() {
        const peer = context.getSelectedParticipant();
        if (!peer?.bonded) {
          status.textContent = "The Puppet tether is not verified. No change was sent.";
          return;
        }
        if (pendingBlocked()) {
          status.textContent = "A Text Overlay change is already awaiting confirmation.";
          return;
        }
        const targetId = editingInstanceId;
        if (!targetId) return;
        const config = normalise({ ...readDraft(), enabled: true });
        if (!config || !config.text.trim()) {
          status.textContent = "Write some text before updating a message.";
          return;
        }
        const existing = confirmed.overlays || [];
        if (!existing.some(item => item.id === targetId)) {
          editingInstanceId = null;
          renderActiveList();
          status.textContent = "That message was removed. Add a new message instead.";
          return;
        }
        const next = existing.map(item => item.id === targetId ? { id: targetId, ...config } : item);
        sendCollection(next, "update-message");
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

      function syncWatermarkLabels() {
        wmFontSize.value.textContent = watermarkDraft.fontSize + "%";
        wmOpacity.value.textContent = watermarkDraft.opacity + "%";
        wmAngle.value.textContent = watermarkDraft.angle + "°";
        wmSpacingX.value.textContent = watermarkDraft.spacingX + "%";
        wmSpacingY.value.textContent = watermarkDraft.spacingY + "%";
        wmOffsetX.value.textContent = watermarkDraft.offsetX + "%";
        wmOffsetY.value.textContent = watermarkDraft.offsetY + "%";
      }

      function syncWatermarkForm() {
        wmTextInput.value = watermarkDraft.text;
        wmCounter.textContent = Array.from(watermarkDraft.text).length + " / " + SHARED.MAX_WATERMARK_TEXT_CHARS;
        wmColorInput.value = watermarkDraft.color;
        wmFontSize.input.value = String(watermarkDraft.fontSize);
        wmOpacity.input.value = String(watermarkDraft.opacity);
        wmAngle.input.value = String(watermarkDraft.angle);
        wmSpacingX.input.value = String(watermarkDraft.spacingX);
        wmSpacingY.input.value = String(watermarkDraft.spacingY);
        wmWeight.input.value = watermarkDraft.weight;
        wmEffect.input.value = watermarkDraft.effect;
        wmOffsetX.input.value = String(watermarkDraft.offsetX);
        wmOffsetY.input.value = String(watermarkDraft.offsetY);
        syncWatermarkLabels();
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
        wmRestoreButton.disabled = pendingBlocked();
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
        watermarkDraftDirty = true;
        syncWatermarkLabels();
        renderWatermarkPreview();
        renderWatermarkButtons();
      }

      function sendWatermark(next, action) {
        const peer = context.getSelectedParticipant();
        if (!peer?.bonded) {
          status.textContent = "The Puppet tether is not verified. No watermark change was sent.";
          return;
        }
        if (pendingBlocked()) {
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
        watermarkPendingDraft = SHARED.normaliseWatermark(payload);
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
        if (!peer?.bonded || pendingBlocked() || watermarkSyncRequestedFor === String(peer.id)) return;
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
        watermarkDraft = readWatermarkDraft();
        watermarkDraftDirty = true;
        syncWatermarkLabels();
        renderWatermarkPreview();
        if (enable && !String(watermarkDraft.text || "").trim()) {
          status.textContent = "Enter watermark text first.";
          return;
        }
        const base = enable ? watermarkDraft : { ...confirmedWatermark, enabled: false };
        sendWatermark({ ...base, enabled: enable }, enable ? "on" : "off");
      }

      function restoreWatermarkDefaults() {
        watermarkDraft = SHARED.watermarkDefaults();
        watermarkDraftDirty = false;
        watermarkPendingDraft = null;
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

          const edit = make("button", "pc-button pc-button--ghost pc-button--compact lto-mini", editingId === entry.id ? "Editing" : "Edit");
          edit.type = "button";
          edit.disabled = pendingBlocked();
          edit.title = "Load this saved overlay into the editor";
          edit.addEventListener("click", () => editSaved(entry));
          actionsHost.appendChild(edit);

          const apply = make("button", "pc-button pc-button--compact lto-mini", "Apply");
          apply.type = "button";
          apply.disabled = pendingBlocked() || !selectedBonded;
          apply.title = selectedBonded
            ? "Add this saved overlay as a new active message on the selected Puppet"
            : "Select a verified Puppet before applying a saved overlay.";
          apply.addEventListener("click", () => applySaved(entry));
          actionsHost.appendChild(apply);

          const remove = make("button", "pc-button pc-button--danger pc-button--compact lto-mini", deleteArmedId === entry.id ? "Confirm delete" : "Delete");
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
        if (pendingBlocked()) {
          status.textContent = "Wait for the current Text Overlay change to finish before editing a saved overlay.";
          return;
        }
        editingId = entry.id;
        editingInstanceId = null;
        nameInput.value = entry.name;
        draft = { ...entry.config, enabled: confirmed.enabled };
        dirty = true;
        syncForm();
        renderPreview();
        renderSavedList();
        renderActiveList();
        status.textContent = "Editing saved overlay \"" + entry.name + "\". Press Update to save the changes.";
      }

      function startNewOverlay() {
        editingId = null;
        editingInstanceId = null;
        nameInput.value = "";
        draft = defaults();
        dirty = false;
        syncForm();
        renderPreview();
        renderSavedList();
        renderActiveList();
        status.textContent = "New overlay. Write text and press Save new to keep it in the list.";
      }

      function saveCurrentOverlay() {
        if (pendingBlocked()) {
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
        editingInstanceId = null;
        draft = { ...entry.config, enabled: confirmed.enabled };
        syncForm();
        renderPreview();
        if (!context.getSelectedParticipant()?.bonded) {
          status.textContent = "The Puppet tether is not verified. No change was sent.";
          renderButtons();
          return;
        }
        addActiveFromConfig(next, "apply-saved");
      }

      function renderConfirmed() {
        const active = (confirmed.overlays || []).filter(item => item.enabled === true && String(item.text || "").trim());
        if (!remoteKnown) {
          confirmedLabel.textContent = "Waiting for Puppet state…";
        } else if (confirmed.enabled) {
          confirmedLabel.textContent = active.length > 1
            ? "Puppet confirmed: " + active.length + " overlays ON."
            : "Puppet confirmed: overlay ON · " + Array.from((active[0] || confirmed).text || "").length + " characters.";
        } else {
          confirmedLabel.textContent = "Puppet confirmed: overlay OFF.";
        }
        liveToggle.checked = confirmed.enabled;
        renderActiveList();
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
        saveOverlayButton.disabled = pendingBlocked() || !draft.text.trim();
        newOverlayButton.disabled = pendingBlocked();
        for (const input of formInputs()) {
          input.disabled = pendingBlocked();
        }
        refreshSavedButtons();
        refreshActiveButtons();
        renderWatermarkButtons();
      }

      // Only toggle the existing saved-row buttons; the list DOM is not rebuilt
      // for participant status or pending-request changes.
      function refreshSavedButtons() {
        for (const item of savedActionButtons) {
          item.edit.disabled = pendingBlocked();
          item.apply.disabled = pendingBlocked() || !selectedBonded;
          item.remove.disabled = pendingBlocked();
        }
      }

      function updateAvailability(peer) {
        selectedBonded = !!peer?.bonded;
        const disabled = !selectedBonded || pendingBlocked();
        liveToggle.disabled = disabled || (!confirmed.enabled && !draft.text.trim());
        applyButton.disabled = disabled || !confirmed.enabled || !draft.text.trim();
        clearButton.disabled = disabled;
        for (const input of formInputs()) {
          input.disabled = pendingBlocked();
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
        if (editingInstanceId) renderActivePreview();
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
          editingInstanceId = null;
          deleteArmedId = null;
          clearDeleteTimer();
          confirmed = SHARED.buildOverlayState([]);
          draft = defaults();
          nameInput.value = "";
          syncForm();
          renderPreview();
          renderConfirmed();
          renderSavedList();
          watermarkKnown = false;
          watermarkUnsupported = false;
          watermarkSyncRequestedFor = null;
          watermarkDraftDirty = false;
          watermarkPendingDraft = null;
          confirmedWatermark = SHARED.watermarkDefaults();
          watermarkDraft = SHARED.watermarkDefaults();
          syncWatermarkForm();
          renderWatermarkPreview();
          renderWatermarkRemote();
        }
        target.textContent = peer
          ? "Target Puppet: " + (peer.label || peer.id) + " · ID " + peer.id
          : "No Puppet selected.";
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
          status.textContent = "Waiting for the Puppet's saved overlays…";
        }
      }

      function send(command, payload, action, note) {
        const peer = context.getSelectedParticipant();
        if (!peer?.bonded) {
          status.textContent = "The Puppet tether is not verified. No change was sent.";
          return;
        }
        if (pendingBlocked()) {
          status.textContent = "A Text Overlay change is already awaiting confirmation.";
          return;
        }

        const nextPayload = command === "textOverlay.clear"
          ? {}
          : (payload && Array.isArray(payload.overlays)
            ? SHARED.normaliseOverlayPayload(payload)
            : normalise(payload));
        if (command !== "textOverlay.clear" && !nextPayload) {
          status.textContent = "Check the text and settings before sending.";
          return;
        }

        try {
          const requestId = context.sendCommand(command, nextPayload, peer.id);
          pending = { requestId: String(requestId), action, peerId: String(peer.id) };
          status.textContent = "Waiting for Puppet confirmation…" + (note || "");
          renderButtons();
        } catch (error) {
          status.textContent = "The Puppet did not confirm the change: " +
            (error && error.message ? error.message : "send failed");
          renderButtons();
        }
      }

      function requestState(peer) {
        if (!peer?.bonded || syncRequestedFor === String(peer.id) || pendingBlocked()) return;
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
        const existing = (confirmed.overlays || []).slice();
        if (enabled) {
          if (!existing.length) {
            const next = normalise({ ...readDraft(), enabled: true });
            if (!next || !String(next.text || "").trim()) {
              liveToggle.checked = confirmed.enabled;
              status.textContent = "Write your text first, then turn the overlay on.";
              return;
            }
            draft = { ...next, enabled: confirmed.enabled };
            syncForm();
            renderPreview();
            addActiveFromConfig(next, "on");
            liveToggle.checked = confirmed.enabled;
            return;
          }
          const next = existing.map(item => ({ ...item, enabled: true }));
          sendCollection(next, "on");
        } else {
          if (existing.length) {
            sendCollection(existing.map(item => ({ ...item, enabled: false })), "off");
          } else {
            send("textOverlay.set", { ...confirmed, enabled: false }, "off");
          }
        }
        liveToggle.checked = confirmed.enabled;
      }

      function applyChanges() {
        if (editingInstanceId) {
          updateEditingInstance();
          return;
        }
        const existing = confirmed.overlays || [];
        if (existing.length === 1) {
          const config = normalise({ ...readDraft(), enabled: true });
          if (!config || !config.text.trim()) {
            status.textContent = "Write some text before applying a message.";
            return;
          }
          sendCollection([{ id: existing[0].id, ...config }], "apply");
          return;
        }
        if (!existing.length) {
          liveToggle.checked = confirmed.enabled;
        }
        addActiveFromConfig(readDraft(), "apply");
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
        if (["queued", "pending"].includes(message.status)) {
          pending.queued = true;
          status.textContent = "Saved and pending delivery — waiting for the Puppet to confirm. Delivery retries automatically.";
          if (kind === "watermark") renderWatermarkRemote();
          else renderConfirmed();
          updateAvailability(context.getSelectedParticipant());
          return;
        }
        if (message.status === "timeout") {
          // Keep the request identity so a late journal retry can still
          // confirm and update the UI. New edits are allowed because the
          // request is marked timed out.
          pending.timedOut = true;
          status.textContent = action === "sync"
            ? "No confirmation from the Puppet (request timed out). The last confirmed state is unchanged."
            : "Saved and queued — no confirmation yet. Delivery retries automatically; the last confirmed state is unchanged.";
          if (kind === "watermark") renderWatermarkRemote();
          else renderConfirmed();
          updateAvailability(context.getSelectedParticipant());
          return;
        }
        pending = null;

        if (message.status !== "ok") {
          if (kind === "watermark") {
            watermarkUnsupported = message.status === "unsupported";
            watermarkPendingDraft = null;
            const errorText = message.error?.message || message.status || "unknown error";
            status.textContent = message.status === "unsupported"
              ? "This Puppet's client does not support the screen watermark. Update Puppet Client on the Puppet's account."
              : "The Puppet could not update the watermark: " + errorText;
            renderWatermarkRemote();
            renderConfirmed();
            updateAvailability(context.getSelectedParticipant());
            return;
          }
          status.textContent = "The Puppet could not update Text Overlay: " +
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
          const sentKey = watermarkPendingDraft ? JSON.stringify(SHARED.sanitiseWatermark(watermarkPendingDraft)) : null;
          const currentKey = JSON.stringify(SHARED.sanitiseWatermark(watermarkDraft));
          const keepEdits = watermarkDraftDirty && (action === "sync" || (sentKey !== null && currentKey !== sentKey));
          confirmedWatermark = SHARED.sanitiseWatermark(message.result);
          watermarkKnown = true;
          watermarkUnsupported = false;
          watermarkPendingDraft = null;
          if (!keepEdits) {
            watermarkDraft = { ...confirmedWatermark };
            watermarkDraftDirty = false;
            syncWatermarkForm();
          }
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

        const next = stateFromResult(message.result);
        if (!next) {
          status.textContent = "The Puppet replied, but its Text Overlay state was invalid. The last confirmed state is unchanged.";
          renderConfirmed();
          updateAvailability(context.getSelectedParticipant());
          return;
        }

        confirmed = next;
        remoteKnown = true;
        dirty = false;
        editingInstanceId = null;
        draft = configFromState(confirmed);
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
      addMessageButton.addEventListener("click", () => addActiveFromConfig(readDraft(), "add"));
      updateMessageButton.addEventListener("click", updateEditingInstance);
      cancelEditButton.addEventListener("click", () => {
        editingInstanceId = null;
        draft = configFromState(confirmed);
        syncForm();
        renderPreview();
        renderActiveList();
        status.textContent = "Stopped editing the active message.";
      });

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
      if (typeof ROOT.ResizeObserver === "function") {
        try {
          previewObserver = new ROOT.ResizeObserver(() => schedulePreview());
          previewObserver.observe(preview);
          previewObserver.observe(activePreview);
          previewObserver.observe(wmPreview);
        } catch { previewObserver = null; }
      }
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
        try { previewObserver?.disconnect?.(); } catch {}
        previewObserver = null;
        window.removeEventListener("resize", schedulePreview);
        activePreviewNodes.clear();
        style.remove();
      };
    }
  });

  console.info("[Puppet Client Text Overlay] browser interface control registered.");
})();
