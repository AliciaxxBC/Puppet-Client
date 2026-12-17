# Lucy generic client framework

This folder is a generic JavaScript controller/listener framework. It does not call any game, browser extension, room, device, or platform API. Commands are plain data handled by explicitly registered functions. A transport adapter is supplied by the host application.

The framework includes a black-and-pink controller window, dashboard and participant selector, dedicated feature workspaces, dragging, a minimized `L` bubble, per-participant settings, request IDs, response callbacks, listener command registration, and an in-memory demo.

## Project layout

```text
Lucy-Project/
├── Core/
│   ├── DOM-Core.js
│   └── SUB-Core.js
├── Features/
│   ├── DOM-Features.js
│   └── SUB-Executors.js
├── Documentation/
│   └── PROJECT_SPEC.md
├── Tests/
└── Backups/
    ├── DomClient.original.js
    └── SubClient.original.js
```

`DomClient.js` and `SubClient.js` in the workspace root were present and non-empty when this framework was created (19,176 and 6,143 bytes, respectively). They were not changed. Copies of those files are preserved under `Backups/`; no old implementation was used as the source for this generic framework. The previously created root `Backups/` contains empty copies from an earlier inspection and was left untouched.

## Responsibilities

### `Core/DOM-Core.js`

Defines `window.LucyDOMCore` and creates the default `window.LucyDOM` controller when loaded in a browser document. The core owns the GUI, drag/minimize behavior, feature navigation and workspace lifecycle, participant records and selection, settings storage, transport attachment, request IDs and timeouts, and response/status subscriptions.

### `Core/SUB-Core.js`

Defines `window.LucySUBCore`. A listener instance owns a command registry, controller discovery, request execution, response caching, and heartbeat announcements. It has no GUI or platform actions.

### `Features/DOM-Features.js`

Defines `window.LucyDOMFeatures`, registers the `demo` workspace with the default controller, and provides a helper for starting a local in-memory listener. The demo has its own slider, text input, command buttons, and response display.

### `Features/SUB-Executors.js`

Defines `window.LucySUBExecutors`, with demo command handlers `demo.increment` and `demo.echo`. It can register them on a listener or create a demo listener instance. Future feature handlers should live in separate executor modules and register through the SUB Core API.

## Loading order

These are independent classic scripts, not ES modules. They expose namespaced APIs on `window` and do not require a bundler.

1. `Core/DOM-Core.js` on a controller page. It creates the default GUI and `window.LucyDOM`.
2. `Core/SUB-Core.js` on a listener page (load on the controller page too only when using the local demo).
3. `Features/DOM-Features.js` after DOM Core. It registers the demo workspace when `window.LucyDOM` exists.
4. `Features/SUB-Executors.js` after SUB Core. It provides demo executors.

All four can be loaded on one development page in that order. On separate pages, load the DOM files on the controller page and the SUB files on the listener page. An actual host application must provide a transport adapter on each side that delivers messages between those pages.

The local demo needs no external transport: open the **Demo Feature** workspace, click **Start local demo listener**, then select **Local Demo Listener** on the Dashboard. Use **Send increment command** or **Send echo command** and read the returned JSON in the workspace. The demo exercises discovery, selection, per-participant setting lookup, request/response correlation, command execution and result rendering.

## Controller API

The default controller is `window.LucyDOM`. `LucyDOMCore.create(options)` creates another instance when a host needs a custom controller outside the default browser bootstrap. Feature modules receive a scoped API from `registerFeature`:

```js
const remove = LucyDOM.registerFeature({
  id: "sample",
  title: "Sample",
  description: "Feature description",
  mount(api, workspace) {
    // Build any layout with DOM methods and append it to workspace.
    // Return a cleanup function, or { unmount() {} }.
    return () => {};
  }
});
// remove() or LucyDOM.unregisterFeature("sample") removes the feature.
```

Scoped feature API:

- `featureId`
- `getSelectedParticipant()` and `getParticipants()`
- `sendCommand(command, payload, participantId?)` — returns the request ID; participant defaults to the current selection.
- `onResponse(callback)` — receives responses for this feature; returns an unsubscribe function.
- `onSelectionChange(callback)` — receives the selected participant or `null`; returns an unsubscribe function.
- `updateParticipant(id, patch)` and `setParticipantStatus(id, online, patch?)`
- `createWorkspace(featureId)`
- `getSetting(key, fallback, participantId?)` and `setSetting(key, value, participantId?)`
- `setStatus(message)`

Controller-wide API additionally exposes `id`, `protocol`, `registerFeature`, `unregisterFeature`, `getSelectedParticipant`, `getParticipants`, `selectParticipant(id)`, `sendCommand(command, payload, participantId?)`, `onResponse(callback)`, `onParticipantStatus(callback)`, `onSelectionChange(callback)`, `updateParticipant`, `setParticipantStatus`, `createWorkspace(featureId)`, `attachTransport(transport)`, `getTransport()`, `minimize()`, `restore()`, `getFeatureIds()`, and `stop()`.

Feature settings are stored under a namespaced `localStorage` key per feature and participant. Storage errors are tolerated; callers can still use the feature during the current session. Avoid storing secrets in feature settings.

## Listener command API

```js
const listener = LucySUBCore.create({ id: "listener-1", transport });
const unregister = listener.registerCommand("sample.echo", async (payload, context) => {
  return { received: payload.value, controller: context.controllerId };
});
// unregister() or listener.unregisterCommand("sample.echo") removes it.
```

The handler may return a value or a promise. It receives `(payload, context)`. The context contains `controllerId`, `listenerId`, `feature`, `command`, `requestId`, a shallow metadata copy, and a `respond(status, result, error)` helper for advanced use. A handler return value becomes the response `result`; thrown errors become an `EXECUTION_ERROR` response. Do not execute arbitrary source text or treat payload values as trusted code.

`LucySUBExecutors.registerDemo(listener)` registers the demo handlers and returns a cleanup function. `LucySUBExecutors.createDemoListener(options)` creates a SUB Core instance with both demo commands installed.

## Transport contract

Both sides receive an object with:

```js
{
  send(packet) { /* deliver a plain object to the other side; return true on accepted send */ },
  subscribe(handler) { /* deliver incoming packet objects; return an unsubscribe function */ },
  close?() { /* optional transport cleanup */ }
}
```

The framework does not prescribe a network protocol implementation. A host should authenticate/authorize participants and enforce payload size, rate, privacy, and platform-specific rules in its adapter. Do not trust participant IDs or metadata merely because the framework includes them in a packet.

### Protocol envelope

All packets have `protocol: "LUCY/1"`, `from`, and `kind`; addressed packets also include `to`. Timestamps are diagnostic and are not used as authentication.

- `hello` / `presence`: role metadata and display label. A listener learns controllers from `hello`; a controller adds listeners on `hello` or `presence`.
- `command`: `requestId`, optional `feature`, `command`, and JSON-compatible `payload`.
- `response`: matching `requestId`, optional `feature`, `command`, `status`, `result`, and `error`.
- `goodbye`: announces disconnect.

The controller rejects responses that do not match its protocol or address, correlates valid responses to pending request IDs, and emits a timeout response after the configured request timeout. The listener only executes commands from controllers it has discovered. It caches recent completed replies to avoid re-running a repeated request ID.

## Extending the framework

Add controller UI by registering a new feature with its own `mount` function. Create its controls directly in its workspace; no generic layout is imposed. Use feature-scoped `sendCommand` and `onResponse`, and keep desired values per participant with the settings API. Add listener behavior by registering named handlers on the SUB Core. Keep commands data-oriented and bounded, and keep platform-specific integration behind a separately reviewed transport or adapter.

The `Tests/` directory is reserved for future automated tests; no test suite is included yet.
