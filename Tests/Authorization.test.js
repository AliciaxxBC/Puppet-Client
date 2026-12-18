"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(require.resolve("../Core/Puppet-Core.js"), "utf8");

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
  const listener = window.PuppetClientPuppetCore.create({
    id: "200",
    heartbeatMs: 60000,
    authorizeController: id => allowed(id) === true
  });
  listener.registerCommand("luck.set", payload => payload.value);
  listener.attachTransport(transport);
  return {
    listener,
    receive: packet => receive(packet),
    receiveFrom: (serverSender, packet) => receive({
      ...packet,
      protocol: "PUPPET/1",
      version: 1,
      from: String(serverSender)
    }),
    outbound
  };
}

const packet = (kind, from, extra = {}) => ({
  protocol: "PUPPET/1", version: 1, kind, from, to: "200", ...extra
});

test("unbonded and wrong-role senders cannot register as Puppeteers", () => {
  const env = makeListener(id => id === "100");
  env.receiveFrom("999", packet("hello", "100", { metadata: { role: "puppeteer" } }));
  env.receiveFrom("100", packet("hello", "999", { metadata: { role: "puppet" } }));
  env.receiveFrom("999", packet("presence", "100", { metadata: { role: "puppeteer" } }));
  env.receiveFrom("999", packet("command", "100", {
    requestId: "forged", command: "luck.set", feature: "luck", payload: {}
  }));
  assert.equal(env.listener.getControllers().length, 0);
  env.listener.stop();
});

test("a verified Puppeteer can send commands, but losing authorization blocks later commands", async () => {
  let allowed = true;
  const env = makeListener(id => id === "100" && allowed);
  let executions = 0;
  env.listener.unregisterCommand("luck.set");
  env.listener.registerCommand("luck.set", () => { executions += 1; return true; });
  assert.equal(env.outbound.length, 0, "transport attach must not announce presence");
  assert.equal(env.listener.getControllers().length, 0);
  const command = { requestId: "one", command: "luck.set", feature: "luck", payload: {} };
  env.receiveFrom("100", packet("command", "999", command));
  assert.equal(env.listener.getControllers().length, 1);
  assert.equal(env.listener.getControllers()[0].id, "100");
  env.receiveFrom("100", packet("command", "999", command));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(executions, 1);
  // A replay after completion is answered from cache, never executed again.
  env.receiveFrom("100", packet("command", "999", command));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(executions, 1);
  allowed = false;
  env.receiveFrom("100", packet("command", "999", {
    requestId: "two", command: "luck.set", feature: "luck", payload: {}
  }));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(executions, 1);
  assert.equal(env.listener.getControllers().length, 0);
  env.listener.stop();
});
