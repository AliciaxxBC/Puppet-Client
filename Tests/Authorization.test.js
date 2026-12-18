"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(require.resolve("../Core/Listener-Core.js"), "utf8");

function makeListener(allowed) {
  const window = {};
  vm.runInNewContext(source, {
    window, console, setInterval: () => 1, clearInterval: () => {}, setTimeout, clearTimeout,
    Promise, Map, Set, Object, String, Number, Math, Date, JSON, TypeError, Error
  });
  let receive;
  const outbound = [];
  const transport = {
    send(packet) { outbound.push(packet); return true; },
    subscribe(handler) { receive = handler; return () => { receive = null; }; },
    close() {}
  };
  const listener = window.LucySUBCore.create({
    id: "200",
    heartbeatMs: 60000,
    authorizeController: id => allowed(id) === true
  });
  listener.registerCommand("luck.set", payload => payload.value);
  listener.attachTransport(transport);
  return { listener, receive: packet => receive(packet), outbound };
}

const packet = (kind, from, extra = {}) => ({
  protocol: "PUPPET/1", kind, from, to: "200", ...extra
});

test("unbonded and wrong-role senders cannot register as Puppeteers", () => {
  const env = makeListener(id => id === "100");
  env.receive(packet("hello", "999", { metadata: { role: "puppeteer" } }));
  env.receive(packet("hello", "100", { metadata: { role: "puppet" } }));
  assert.equal(env.listener.getControllers().length, 0);
  env.listener.stop();
});

test("a verified Puppeteer can send commands, but losing authorization blocks later commands", async () => {
  let allowed = true;
  const env = makeListener(id => id === "100" && allowed);
  let executions = 0;
  env.listener.unregisterCommand("luck.set");
  env.listener.registerCommand("luck.set", () => { executions += 1; return true; });
  env.receive(packet("hello", "100", { metadata: { role: "puppeteer" } }));
  assert.equal(env.listener.getControllers().length, 1);
  env.receive(packet("command", "100", {
    requestId: "one", command: "luck.set", feature: "luck", payload: {}
  }));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(executions, 1);
  allowed = false;
  env.receive(packet("command", "100", {
    requestId: "two", command: "luck.set", feature: "luck", payload: {}
  }));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(executions, 1);
  assert.equal(env.listener.getControllers().length, 0);
  env.listener.stop();
});
