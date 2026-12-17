/* Lucy DOM Demo feature.
 * Load after DOM/Core/DOM-Core.js and DOM/Features/DOM-Features.js.
 * Local demo is deliberately refused when a real transport is attached,
 * so it cannot silently replace the production SUB connection.
 */
(() => {
  "use strict";

  const ROOT = window;
  const FEATURE_ID = "demo";

  function startLocalDemo(controller = ROOT.LucyDOM) {
    if (!controller || !ROOT.LucyDOMCore || !ROOT.LucySUBCore ||
        !ROOT.LucySUBFeatures || !ROOT.LucyDOMFeatures) {
      throw new Error(
        "Load DOM Core, SUB Core, and both feature composers before starting the local demo."
      );
    }

    if (ROOT.__LucyLocalDemo) return ROOT.__LucyLocalDemo;

    if (controller.getTransport()) {
      throw new Error(
        "A transport is already attached. Disconnect the real transport before starting the local demo."
      );
    }

    const pair = ROOT.LucyDOMCore.createMemoryTransportPair();
    let listener = null;

    try {
      listener = ROOT.LucySUBCore.create({
        id: "demo-listener",
        label: "Local Demo Listener",
        transport: pair.listener
      });

      ROOT.LucySUBFeatures.compose(listener);
      controller.attachTransport(pair.controller);

      const demo = {
        listener,
        controller,
        transport: pair.controller,
        stop() {
          if (ROOT.__LucyLocalDemo !== demo) return;

          try {
            listener.stop();
          } finally {
            // DOM-Core.stop() detaches its transport before unmounting features.
            // In that case attachTransport(null) is unnecessary and may be rejected
            // because the controller is already stopped.
            try {
              if (controller.getTransport() === pair.controller) {
                controller.attachTransport(null);
              }
            } catch (_) {
              // The controller may already be stopping; still close both demo ends.
            } finally {
              pair.controller.close();
              pair.listener.close();
              delete ROOT.__LucyLocalDemo;
            }
          }
        }
      };

      ROOT.__LucyLocalDemo = demo;
      return demo;
    } catch (error) {
      try { listener?.stop(); } catch (_) {}
      try { pair.controller.close(); } catch (_) {}
      try { pair.listener.close(); } catch (_) {}
      throw error;
    }
  }

  function register(controller = ROOT.LucyDOM) {
    if (!controller) throw new Error("A Lucy DOM controller is required.");
    if (controller.getFeatureIds().includes(FEATURE_ID)) return false;

    return controller.registerFeature({
      id: FEATURE_ID,
      title: "Demo Feature",
      description: "A local example of settings, commands and responses.",

      mount(api, workspace) {
        const make = (tag, value, className) => {
          const node = document.createElement(tag);
          if (value !== undefined) node.textContent = String(value);
          if (className) node.className = className;
          return node;
        };

        const card = make("div", undefined, "lucy-card");
        card.appendChild(make("h1", "Demo Feature", "lucy-title"));
        card.appendChild(make(
          "p",
          "This example sends commands to a local listener and displays the returned results.",
          "lucy-muted"
        ));

        const result = make("output", "No command sent yet.", "lucy-result");

        const start = make("button", "Start local demo listener", "lucy-button");
        start.type = "button";
        start.addEventListener("click", () => {
          try {
            startLocalDemo(controller);
            api.setStatus("Local demo listener started.");
            result.textContent =
              "Demo listener started. Select Local Demo Listener on the Dashboard.";
          } catch (error) {
            result.textContent = error?.message || "Could not start the local demo.";
          }
        });
        card.appendChild(start);

        const label = make("label", "Increment amount", "lucy-field");
        const range = document.createElement("input");
        range.type = "range";
        range.min = "1";
        range.max = "10";
        range.step = "1";
        range.value = String(Math.max(
          1,
          Math.min(10, Number(api.getSetting("increment", 1)) || 1)
        ));

        const rangeValue = make("span", range.value, "lucy-muted");
        range.addEventListener("input", () => {
          rangeValue.textContent = range.value;
          const selected = api.getSelectedParticipant();
          if (selected) {
            api.setSetting("increment", Number(range.value), selected.id);
          }
        });
        label.append(range, rangeValue);
        card.appendChild(label);

        const increment = make("button", "Send increment command", "lucy-button");
        increment.type = "button";
        increment.addEventListener("click", () => {
          try {
            const selected = api.getSelectedParticipant();
            if (!selected) {
              throw new Error("Select a participant on the Dashboard first.");
            }

            const amount = Number(
              api.getSetting("increment", Number(range.value), selected.id)
            );
            const requestId = api.sendCommand("demo.increment", { by: amount });
            result.textContent = `Command sent (${requestId}). Waiting for response…`;
          } catch (error) {
            result.textContent = error?.message || "Could not send the command.";
          }
        });
        card.appendChild(increment);

        const echoLabel = make("label", "Message", "lucy-field");
        const message = document.createElement("input");
        message.type = "text";
        message.maxLength = 120;
        message.value = "Hello from the controller";
        echoLabel.appendChild(message);
        card.appendChild(echoLabel);

        const echo = make("button", "Send echo command", "lucy-button");
        echo.type = "button";
        echo.addEventListener("click", () => {
          try {
            if (!api.getSelectedParticipant()) {
              throw new Error("Select a participant on the Dashboard first.");
            }
            const requestId = api.sendCommand("demo.echo", { text: message.value });
            result.textContent = `Command sent (${requestId}). Waiting for response…`;
          } catch (error) {
            result.textContent = error?.message || "Could not send the command.";
          }
        });
        card.appendChild(echo);

        card.appendChild(make("h2", "Latest result", "lucy-title"));
        card.appendChild(result);
        workspace.appendChild(card);

        const removeResponseListener = api.onResponse(response => {
          if (response.status === "ok") {
            result.textContent = JSON.stringify(response.result, null, 2);
          } else {
            result.textContent =
              `${response.status || "error"}: ` +
              `${response.error?.message || "The command did not complete."}`;
          }
        });

        const removeSelectionListener = api.onSelectionChange(participant => {
          if (!participant) return;
          const saved = api.getSetting("increment", 1, participant.id);
          range.value = String(Math.max(1, Math.min(10, Number(saved) || 1)));
          rangeValue.textContent = range.value;
        });

        return () => {
          removeResponseListener();
          removeSelectionListener();
          if (ROOT.__LucyLocalDemo?.controller === controller) {
            ROOT.__LucyLocalDemo.stop();
          }
        };
      }
    });
  }

  ROOT.LucyDOMFeatures.registerModule({
    id: FEATURE_ID,
    register
  });

  ROOT.LucyDOMDemo = Object.freeze({ register, startLocalDemo });
})();
