/* Puppet Client Type executor: private full-screen typing task overlay. */
(() => {
  "use strict";

  const ROOT = window;
  const LAYERS = ROOT.PuppetClientLayers || {};
  const TYPE_OVERLAY_Z = Number(LAYERS.TYPE_OVERLAY) || 2147483600;
  if (!ROOT.PuppetClientPuppetFeatures) {
    console.error("[Puppet Client Type] Puppet composer unavailable.");
    return;
  }

  ROOT.PuppetClientPuppetFeatures.registerModule({
    id: "type",

    register(Puppet) {
      let activeTask = null;
      let overlay = null;
      let style = null;
      let sentenceNode = null;
      let progressNode = null;
      let progressFill = null;
      let input = null;
      let feedback = null;
      let keyboardGuardAttached = false;
      let unregisterSet = null;
      let unregisterClear = null;
      let closed = false;

      const make = (tag, className, value) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (value !== undefined) node.textContent = String(value);
        return node;
      };

      function removeOverlay() {
        if (keyboardGuardAttached) {
          window.removeEventListener("keydown", guardKeyboard, true);
          keyboardGuardAttached = false;
        }
        overlay?.remove();
        style?.remove();
        overlay = style = sentenceNode = progressNode = progressFill = input = feedback = null;
      }

      function guardKeyboard(event) {
        if (!activeTask || !overlay) return;

        // Preserve browser/OS shortcuts such as closing or refreshing the tab.
        if (event.ctrlKey || event.metaKey || event.altKey ||
            event.key === "F5" || event.key === "F12") return;

        if (event.target === input) {
          if (event.key === "Tab") {
            event.preventDefault();
            event.stopImmediatePropagation();
            input.focus();
            return;
          }
          if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            event.stopImmediatePropagation();
            handleEnter();
            return;
          }

          // Do not let ordinary typing or game hotkeys escape the input.
          // Stopping propagation does not cancel the browser's text-editing default.
          event.stopImmediatePropagation();
          return;
        }

        event.preventDefault();
        event.stopImmediatePropagation();
        input?.focus();
      }

      function finishTask() {
        activeTask = null;
        removeOverlay();
      }

      function updateProgress() {
        if (!activeTask || !progressNode || !progressFill) return;
        progressNode.textContent =
          "Completed " + activeTask.completed + " of " + activeTask.repetitions;
        progressFill.style.width =
          ((activeTask.completed / activeTask.repetitions) * 100) + "%";
      }

      function completeEntry() {
        if (!activeTask || !input) return;

        activeTask.completed += 1;
        if (activeTask.completed >= activeTask.repetitions) {
          finishTask();
          return;
        }

        input.value = "";
        feedback.textContent = "Correct! Keep going with the next repetition.";
        feedback.classList.remove("lt-feedback-error");
        updateProgress();
        input.focus();
      }

      function handleInput() {
        if (!activeTask || !input) return;

        const value = input.value;

        if (activeTask.strict && !activeTask.text.startsWith(value)) {
          input.value = "";
          feedback.textContent = "Incorrect character — your entry was cleared. Start again.";
          feedback.classList.add("lt-feedback-error");
          input.focus();
          return;
        }

        if (value === activeTask.text) {
          completeEntry();
          return;
        }

        feedback.classList.remove("lt-feedback-error");
        if (activeTask.strict) {
          feedback.textContent = "Good — keep matching the sentence exactly.";
        } else {
          feedback.textContent = "Keep typing. Your entry completes automatically when it matches.";
        }
      }

      function handleEnter() {
        if (!activeTask || !input) return;

        // Enter always clears an unfinished entry, regardless of whether it
        // was correct so far. Completed repetitions are handled by input.
        input.value = "";
        feedback.textContent = "Entry cleared. Start again.";
        feedback.classList.remove("lt-feedback-error");
        input.focus();
      }

      function mountOverlay() {
        removeOverlay();

        style = make("style");
        style.textContent = [
          "#pc-type-overlay{position:fixed;inset:0;z-index:" + TYPE_OVERLAY_Z + ";display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:24px;overflow:auto;background:rgba(12,7,15,.82);backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);pointer-events:auto;font-family:Arial,Helvetica,sans-serif;color:#fff1f8}",
          "#pc-type-overlay.lt-blackout{background:#000;backdrop-filter:none;-webkit-backdrop-filter:none}",
          "#pc-type-overlay *{box-sizing:border-box}",
          ".lt-panel{width:min(660px,100%);padding:clamp(22px,4vw,38px);border:1px solid rgba(255,164,211,.62);border-radius:26px;background:linear-gradient(145deg,rgba(49,20,43,.98),rgba(22,12,25,.99));box-shadow:0 24px 90px rgba(0,0,0,.62),0 0 42px rgba(226,91,157,.16);text-align:center}",
          ".lt-bubble{display:inline-flex;align-items:center;gap:8px;margin:0 auto 15px;padding:7px 13px;border:1px solid rgba(255,178,218,.35);border-radius:999px;background:rgba(236,115,177,.13);color:#ffc1df;font-size:11px;font-weight:800;letter-spacing:1.7px;text-transform:uppercase}",
          ".lt-title{margin:0 0 9px;color:#ffb1d5;font-size:clamp(25px,4vw,36px);font-weight:900;letter-spacing:-.7px;text-shadow:0 2px 18px rgba(255,117,185,.24)}",
          ".lt-description{margin:0 auto 23px;color:#d9bdcd;font-size:14px;line-height:1.55}",
          ".lt-prompt{width:100%;margin:0 0 20px;padding:20px 21px;border:1px solid rgba(255,170,213,.42);border-radius:17px;background:linear-gradient(135deg,rgba(255,151,204,.16),rgba(120,49,94,.20));color:#fff3fa;font-size:clamp(18px,2.7vw,25px);font-weight:800;line-height:1.5;overflow-wrap:anywhere;white-space:pre-wrap;box-shadow:inset 0 1px 0 rgba(255,255,255,.07)}",
          ".lt-input{display:block;width:100%;min-height:54px;padding:14px 17px;border:2px solid #c75c96;border-radius:14px;outline:none;background:#fff7fb;color:#341629;font-size:16px;font-weight:600;box-shadow:0 5px 22px rgba(0,0,0,.20);transition:border-color .15s,box-shadow .15s}",
          ".lt-input:focus{border-color:#ffacd3;box-shadow:0 0 0 4px rgba(255,160,207,.18),0 5px 22px rgba(0,0,0,.20)}",
          ".lt-input::placeholder{color:#aa879a;font-weight:400}",
          ".lt-progress-row{display:flex;justify-content:space-between;gap:12px;margin:18px 1px 8px;color:#e7c7d9;font-size:12px;font-weight:700}",
          ".lt-progress-track{height:8px;overflow:hidden;border-radius:99px;background:rgba(255,255,255,.12)}",
          ".lt-progress-fill{height:100%;width:0;border-radius:99px;background:linear-gradient(90deg,#d65b9d,#ffb2d8);box-shadow:0 0 14px rgba(255,132,191,.45);transition:width .18s ease}",
          ".lt-feedback{min-height:20px;margin:13px 0 0;color:#ffcae4;font-size:12px;font-weight:700}",
          ".lt-feedback-error{color:#ff9fbd}",
          "@media(max-width:480px){#pc-type-overlay{padding:12px}.lt-panel{border-radius:19px;padding:22px 16px}.lt-prompt{padding:16px;font-size:18px}}"
        ].join("");

        overlay = make("div", "");
        overlay.id = "pc-type-overlay";
        if (activeTask.blackout) overlay.classList.add("lt-blackout");

        const panel = make("section", "lt-panel");
        const bubble = make("div", "lt-bubble", "Puppet Client · Typing task");
        const title = make("h1", "lt-title", "Type this sentence");
        const description = make("p", "lt-description", activeTask.strict
          ? "Every character must match in order. One incorrect character clears your entry immediately."
          : "Type the sentence as shown. It completes automatically when it matches; press Enter to clear an unfinished entry.");
        sentenceNode = make("div", "lt-prompt", activeTask.text);

        input = make("input", "lt-input");
        input.type = "text";
        input.autocomplete = "off";
        input.autocapitalize = "off";
        input.spellcheck = false;
        input.maxLength = 2000;
        input.placeholder = "Type the sentence here…";
        input.setAttribute("aria-label", "Type the displayed sentence");

        const progressRow = make("div", "lt-progress-row");
        progressNode = make("span", "", "");
        const countNode = make("span", "", activeTask.repetitions + " required");
        progressRow.append(progressNode, countNode);

        const track = make("div", "lt-progress-track");
        progressFill = make("div", "lt-progress-fill");
        track.appendChild(progressFill);
        feedback = make("p", "lt-feedback", "Take your time and type it carefully.");

        panel.append(bubble, title, description, sentenceNode, input, progressRow, track, feedback);
        overlay.appendChild(panel);
        document.documentElement.append(style, overlay);

        window.addEventListener("keydown", guardKeyboard, true);
        keyboardGuardAttached = true;

        input.addEventListener("input", event => {
          // A single input-event check is lightweight and avoids polling.
          if (!event.isComposing) handleInput();
        });
        input.addEventListener("compositionend", handleInput);

        overlay.addEventListener("pointerdown", event => {
          if (event.target !== input) {
            event.preventDefault();
            input.focus();
          }
        });

        updateProgress();
        input.focus();
      }

      function setTask(payload) {
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          throw new TypeError("Type task must be an object.");
        }

        const text = typeof payload.text === "string" ? payload.text.trim() : "";
        if (!text) throw new TypeError("The sentence cannot be empty.");
        if (text.length > 2000) throw new RangeError("The sentence cannot exceed 2000 characters.");

        const repetitions = Number(payload.repetitions);
        if (!Number.isInteger(repetitions) || repetitions < 1 || repetitions > 100) {
          throw new RangeError("Repetitions must be a whole number from 1 to 100.");
        }
        if (typeof payload.blackout !== "boolean") {
          throw new TypeError("Blackout must be a boolean.");
        }
        if (payload.strict !== undefined && typeof payload.strict !== "boolean") {
          throw new TypeError("Strict mode must be a boolean.");
        }

        activeTask = {
          text,
          repetitions,
          blackout: payload.blackout,
          strict: payload.strict === true,
          completed: 0
        };

        mountOverlay();
        return {
          active: true,
          repetitions: activeTask.repetitions,
          blackout: activeTask.blackout,
          strict: activeTask.strict
        };
      }

      function clearTask() {
        finishTask();
        return { cleared: true };
      }

      unregisterSet = Puppet.registerCommand("type.set", setTask, { controlId: "type", action: "set" });
      unregisterClear = Puppet.registerCommand("type.clear", clearTask, { controlId: "type", action: "clear" });

      return () => {
        closed = true;
        activeTask = null;
        removeOverlay();
        unregisterSet?.();
        unregisterClear?.();
      };
    }
  });

  console.info("[Puppet Client Type] Puppet executor registered.");
})();