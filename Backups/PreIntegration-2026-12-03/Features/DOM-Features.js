/* Lucy DOM Features: feature-specific workspaces and participant settings.
 * Load after Core/DOM-Core.js. This module registers a self-contained demo.
 */
(() => {
  "use strict";
  const ROOT = typeof window !== "undefined" ? window : globalThis;

  function startLocalDemo(controller = ROOT.LucyDOM) {
    if (!controller || !ROOT.LucyDOMCore || !ROOT.LucySUBExecutors) throw new Error("Load DOM-Core.js, SUB-Core.js and SUB-Executors.js before starting the demo.");
    if (ROOT.__LucyLocalDemo) return ROOT.__LucyLocalDemo;
    const pair = ROOT.LucyDOMCore.createMemoryTransportPair();
    const listener = ROOT.LucySUBExecutors.createDemoListener({ id: "demo-listener", transport: pair.listener, label: "Local Demo Listener" });
    controller.attachTransport(pair.controller);
    ROOT.__LucyLocalDemo = {
      listener,
      stop() {
        listener.stop();
        pair.controller.close();
        pair.listener.close();
        delete ROOT.__LucyLocalDemo;
      }
    };
    return ROOT.__LucyLocalDemo;
  }

  function register(controller = ROOT.LucyDOM) {
    if (!controller) throw new Error("A Lucy DOM controller is required.");
    if (controller.getFeatureIds().includes("demo")) return false;
    controller.registerFeature({
      id: "demo",
      title: "Demo Feature",
      description: "A small example of settings, commands and responses.",
      mount(api, workspace) {
        const make = (tag, value, className) => {
          const node = document.createElement(tag);
          if (value !== undefined) node.textContent = String(value);
          if (className) node.className = className;
          return node;
        };
        const card = make("div", undefined, "lucy-card");
        card.appendChild(make("h1", "Demo Feature", "lucy-title"));
        card.appendChild(make("p", "This example sends a command to a local listener and shows the returned result.", "lucy-muted"));

        const start = make("button", "Start local demo listener", "lucy-button");
        start.type = "button";
        start.addEventListener("click", () => {
          try {
            startLocalDemo(controller);
            api.setStatus("Local demo listener started. Select it on the Dashboard.");
            result.textContent = "Demo listener started; select Local Demo Listener on the Dashboard.";
          } catch (error) { result.textContent = error.message; }
        });
        card.appendChild(start);

        const label = make("label", "Increment amount", "lucy-field");
        const range = document.createElement("input");
        range.type = "range"; range.min = "1"; range.max = "10"; range.step = "1";
        const rangeValue = make("span", "1", "lucy-muted");
        range.value = api.getSetting("increment", 1);
        rangeValue.textContent = range.value;
        range.addEventListener("input", () => {
          rangeValue.textContent = range.value;
          const selected = api.getSelectedParticipant();
          if (selected) api.setSetting("increment", Number(range.value), selected.id);
        });
        label.append(range, rangeValue); card.appendChild(label);

        const increment = make("button", "Send increment command", "lucy-button");
        increment.type = "button";
        increment.addEventListener("click", () => {
          try {
            const selected = api.getSelectedParticipant();
            if (!selected) throw new Error("Select a participant on the Dashboard first.");
            const amount = Number(api.getSetting("increment", Number(range.value), selected.id));
            const requestId = api.sendCommand("demo.increment", { by: amount });
            result.textContent = `Command sent (${requestId}). Waiting for response…`;
          } catch (error) { result.textContent = error.message; }
        });
        card.appendChild(increment);

        const echoLabel = make("label", "Message", "lucy-field");
        const message = document.createElement("input"); message.type = "text"; message.maxLength = 120; message.value = "Hello from the controller";
        echoLabel.appendChild(message); card.appendChild(echoLabel);
        const echo = make("button", "Send echo command", "lucy-button"); echo.type = "button";
        echo.addEventListener("click", () => {
          try {
            if (!api.getSelectedParticipant()) throw new Error("Select a participant on the Dashboard first.");
            const requestId = api.sendCommand("demo.echo", { text: message.value });
            result.textContent = `Command sent (${requestId}). Waiting for response…`;
          } catch (error) { result.textContent = error.message; }
        });
        card.appendChild(echo);
        card.appendChild(make("h2", "Latest result", "lucy-title"));
        const result = make("output", "No command sent yet.", "lucy-result");
        card.appendChild(result);
        workspace.appendChild(card);

        const removeResponseListener = api.onResponse(response => {
          if (response.status === "ok") result.textContent = JSON.stringify(response.result, null, 2);
          else result.textContent = `${response.status || "error"}: ${response.error?.message || "The command did not complete."}`;
        });
        const removeSelectionListener = api.onSelectionChange(participant => {
          if (participant) {
            const saved = api.getSetting("increment", 1, participant.id);
            range.value = String(Math.max(1, Math.min(10, Number(saved) || 1)));
            rangeValue.textContent = range.value;
          }
        });
        return () => { removeResponseListener(); removeSelectionListener(); };
      }
    });
    return true;
  }

  const moduleApi = Object.freeze({ register, startLocalDemo });
  ROOT.LucyDOMFeatures = moduleApi;
  if (ROOT.LucyDOM) register(ROOT.LucyDOM);
})();
