"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const readSource = file => fs.readFileSync(path.join(root, file), "utf8");

function bootProfile(options = {}) {
  const hooks = [];
  let click = null;
  let mousePosition = null;
  let openedMenu = null;
  const player = { MemberNumber: 12345, Nickname: "Self" };
  const character = options.character || {
    ID: 0,
    MemberNumber: 12345,
    FocusGroup: { Name: "ItemHead" }
  };
  const window = {
    Player: player,
    DialogMenuMode: options.mode || "items",
    DialogMenuButton: [],
    ChatRoomCharacter: [
      { MemberNumber: 12345, Nickname: "Self" },
      { MemberNumber: 54321, Nickname: "Other" }
    ],
    CharacterGetCurrent: () => character,
    MouseIn: (x, y, width, height) => !!mousePosition &&
      mousePosition.x === x && mousePosition.y === y &&
      mousePosition.width === width && mousePosition.height === height,
    PuppetBondDialogs: {
      showMenu(data) { openedMenu = data; return true; },
      close() {}
    },
    PuppetBondSession: options.session || null,
    PuppetClientModSDK: {
      api: {
        hookFunction(name, priority, handler) {
          const entry = { name, priority, handler, removed: false };
          hooks.push(entry);
          return () => { entry.removed = true; };
        }
      }
    },
    addEventListener() {},
    removeEventListener() {}
  };
  vm.runInNewContext(readSource("UI/Profile-Menu.js"), {
    window,
    console
  }, { filename: "UI/Profile-Menu.js" });
  const get = (name, priority) => hooks.find(h => h.name === name && h.priority === priority);
  return {
    window, hooks, get,
    get openedMenu() { return openedMenu; },
    setMousePosition(value) { mousePosition = value; },
    get character() { return character; }
  };
}

test("profile menu registers Mod SDK hooks, not direct global replacements", () => {
  const env = bootProfile();
  assert.equal(env.hooks.length, 4);
  assert.deepEqual(
    env.hooks.map(x => [x.name, x.priority]),
    [
      ["DialogMenuButtonBuild", 1],
      ["DialogMenuButtonClick", 10],
      ["InterfaceTextGet", 11],
      ["DrawGetImage", 11]
    ]
  );
});

test("profile button appends after the current vanilla and BCX buttons", () => {
  const env = bootProfile();
  const build = env.get("DialogMenuButtonBuild", 1);
  build.handler([env.character], () => {
    env.window.DialogMenuButton = ["Exit", "BCX_Remote"];
  });
  assert.deepEqual(Array.from(env.window.DialogMenuButton), ["Exit", "BCX_Remote", "PuppetClient"]);
  const newIndex = env.window.DialogMenuButton.indexOf("PuppetClient");
  const x = 1885 - newIndex * 110;
  const bcxIndex = env.window.DialogMenuButton.indexOf("BCX_Remote");
  const bcxX = 1885 - bcxIndex * 110;
  assert.ok(x < bcxX, "the new button must be to the left of BCX");
  assert.ok(x >= 15, "button remains inside the profile canvas");
});

test("profile button is never added to another player's profile", () => {
  const env = bootProfile({ character: { ID: 7, MemberNumber: 54321, FocusGroup: { Name: "ItemHead" } } });
  const build = env.get("DialogMenuButtonBuild", 1);
  build.handler([env.character], () => { env.window.DialogMenuButton = ["Exit", "Remote"]; });
  assert.deepEqual(Array.from(env.window.DialogMenuButton), ["Exit", "Remote"]);
});

test("profile button is not added to extended or other item submenus", () => {
  for (const mode of ["extended", "tighten", "activities", "locking", "crafted", "struggle", "colorItem"]) {
    const env = bootProfile({ mode });
    env.get("DialogMenuButtonBuild", 1).handler([env.character], () => {
      env.window.DialogMenuButton = ["Exit", "Remote"];
    });
    assert.deepEqual(Array.from(env.window.DialogMenuButton), ["Exit", "Remote"], mode);
  }
});

test("profile button also installs without BCX present", () => {
  const env = bootProfile();
  env.get("DialogMenuButtonBuild", 1).handler([env.character], () => {
    env.window.DialogMenuButton = ["Exit"];
  });
  assert.deepEqual(Array.from(env.window.DialogMenuButton), ["Exit", "PuppetClient"]);
  assert.equal(1885 - 1 * 110, 1775);
});

test("profile button is not added if no inventory group is focused", () => {
  const env = bootProfile({
    character: { ID: 0, MemberNumber: 12345, FocusGroup: null }
  });
  env.get("DialogMenuButtonBuild", 1).handler([env.character], () => {
    env.window.DialogMenuButton = ["Exit"];
  });
  assert.deepEqual(Array.from(env.window.DialogMenuButton), ["Exit"]);
});

test("profile button refuses an off-screen slot rather than overlapping icons", () => {
  const env = bootProfile();
  env.get("DialogMenuButtonBuild", 1).handler([env.character], () => {
    env.window.DialogMenuButton = Array.from({ length: 18 }, (_, i) => "Existing" + i);
  });
  assert.equal(env.window.DialogMenuButton.includes("PuppetClient"), false);
});

test("profile click uses its current button-array index and opens the relationship menu", () => {
  const env = bootProfile();
  env.window.DialogMenuButton = ["Exit", "BCX_Remote", "PuppetClient"];
  env.setMousePosition({ x: 1665, y: 15, width: 90, height: 90 });
  const result = env.get("DialogMenuButtonClick", 10).handler([], () => false);
  assert.equal(result, true);
  assert.equal(env.openedMenu.memberNumber, 12345);
  assert.deepEqual(env.openedMenu.roomPlayers.map(x => x.memberNumber), [12345, 54321]);
});

test("non-profile clicks pass through to BCX and the game", () => {
  const env = bootProfile();
  env.window.DialogMenuButton = ["Exit", "PuppetClient"];
  env.setMousePosition({ x: 1885, y: 15, width: 90, height: 90 });
  let passed = false;
  const result = env.get("DialogMenuButtonClick", 10).handler([], () => { passed = true; return "vanilla"; });
  assert.equal(result, "vanilla");
  assert.equal(passed, true);
  assert.equal(env.openedMenu, null);
});

test("profile button has a translated label and redirects to a built-in icon", () => {
  const env = bootProfile();
  const text = env.get("InterfaceTextGet", 11).handler(["DialogMenuPuppetClient"], () => "missing");
  assert.equal(text, "Puppeteer");
  const args = ["Icons/PuppetClient.png"];
  const image = env.get("DrawGetImage", 11).handler(args, values => values[0]);
  assert.equal(image, "Icons/Heart.png");
});

test("profile hooks can all be removed cleanly", () => {
  const env = bootProfile();
  env.window.PuppetProfileMenu.stop();
  assert.ok(env.hooks.every(h => h.removed));
  assert.equal(env.window.PuppetProfileMenu, undefined);
});

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.className = "";
    this.id = "";
    this.textContent = "";
    this.hidden = false;
    this.disabled = false;
    this.attributes = {};
    this.listeners = {};
    this.classTokens = new Set();
    this.classList = {
      toggle: (name, value) => {
        if (value) this.classTokens.add(name);
        else this.classTokens.delete(name);
      }
    };
  }
  set innerHTML(_) { throw new Error("innerHTML must never be used for player-controlled content"); }
  get innerHTML() { return undefined; }
  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...children) { for (const child of children) this.appendChild(child); }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter(child => child !== this);
    this.parentNode = null;
  }
  addEventListener(name, callback) {
    (this.listeners[name] ||= []).push(callback);
  }
  focus() {}
  setAttribute(name, value) { this.attributes[name] = String(value); }
  click() {
    if (this.disabled) return;
    for (const callback of this.listeners.click || []) callback({ target: this });
  }
}

function findAll(node, predicate, result = []) {
  if (predicate(node)) result.push(node);
  for (const child of node.children || []) findAll(child, predicate, result);
  return result;
}

function bootDialogs() {
  let now = 10000;
  let nextTimer = 1;
  const timers = new Map();
  class FakeDate extends Date {
    static now() { return now; }
  }
  const document = {
    head: new FakeElement("head"),
    body: new FakeElement("body"),
    createElement(tag) { return new FakeElement(tag); },
    getElementById(id) {
      return findAll(this.head, node => node.id === id)[0] ||
        findAll(this.body, node => node.id === id)[0] || null;
    }
  };
  const window = {
    addEventListener() {},
    removeEventListener() {}
  };
  const sandbox = {
    window,
    document,
    console,
    Date: FakeDate,
    setInterval(callback) {
      const id = nextTimer++;
      timers.set(id, callback);
      return id;
    },
    clearInterval(id) { timers.delete(id); }
  };
  vm.runInNewContext(readSource("UI/Bond-Dialogs.js"), sandbox, {
    filename: "UI/Bond-Dialogs.js"
  });
  return {
    api: window.PuppetBondDialogs,
    document,
    timers,
    setNow(value) { now = value; },
    tick() { for (const callback of [...timers.values()]) callback(); },
    findButtons() {
      return findAll(document.body, node => node.tagName === "BUTTON");
    },
    findText(text) {
      return findAll(document.body, node => node.textContent === text);
    },
    allText() {
      return findAll(document.body, node => typeof node.textContent === "string")
        .map(node => node.textContent).join("\n");
    }
  };
}

test("Confirm starts disabled and only enables after a full five-second countdown", () => {
  const env = bootDialogs();
  const actions = [];
  env.api.setActionHandler(action => { actions.push(action); return { ok: true }; });
  env.api.showConfirm({
    transactionId: "confirm-1",
    kind: "bond",
    readyAt: 15000,
    otherName: "Other",
    otherMemberNumber: 54321
  });
  let confirm = env.findButtons().find(button => button.textContent.startsWith("Confirm"));
  assert.ok(confirm);
  assert.equal(confirm.disabled, true);
  confirm.click();
  // Simulate a direct/programmatic handler invocation that bypasses the
  // browser's normal disabled-button suppression.
  confirm.listeners.click[0]({ target: confirm });
  assert.equal(actions.length, 0);

  env.setNow(14999);
  env.tick();
  assert.equal(confirm.disabled, true);
  env.setNow(15000);
  env.tick();
  confirm = env.findButtons().find(button => button.textContent === "Confirm");
  assert.ok(confirm);
  assert.equal(confirm.disabled, false);
  confirm.click();
  assert.deepEqual(actions.map(action => action.type), ["confirm"]);
});

test("player names are inserted as plain text in incoming request dialogs", () => {
  const env = bootDialogs();
  env.api.setActionHandler(() => ({ ok: true }));
  const hostileName = '<img src=x onerror="alert(1)">';
  env.api.showIncomingRequest({
    requesterName: hostileName,
    requesterMemberNumber: 54321,
    transactionId: "plain-text"
  });
  assert.ok(env.allText().includes(hostileName));
});

test("profile menu actions remain disabled until a relationship service is attached", () => {
  const env = bootDialogs();
  env.api.showMenu({
    memberNumber: 12345,
    playerName: "Self",
    roomPlayers: [{ memberNumber: 54321, name: "Other" }],
    record: null
  });
  const request = env.findButtons().find(button => button.textContent === "Request Puppeteer");
  assert.ok(request);
  assert.equal(request.disabled, true);
});

test("swap request dialog offers explicit Accept and Decline", () => {
  const env = bootDialogs();
  env.api.setActionHandler(() => ({ ok: true }));
  env.api.showIncomingSwapRequest({
    requesterName: "Other",
    requesterMemberNumber: 54321,
    transactionId: "swap"
  });
  const labels = env.findButtons().map(button => button.textContent);
  assert.ok(labels.includes("Accept trade"));
  assert.ok(labels.includes("Decline"));
});


test("profile menu reads only the Session's verified relationship snapshot", () => {
  let localRecordRead = false;
  let verifiedRead = false;
  const session = {
    getLocalRecord() {
      localRecordRead = true;
      throw new Error("The unfiltered local record must not be used by the profile menu.");
    },
    getVerifiedRecord() {
      verifiedRead = true;
      return {
        memberNumber: "12345",
        parent: null,
        children: [{ memberNumber: "54321", name: "Verified Puppet" }],
        blockedMembers: []
      };
    }
  };
  const env = bootProfile({ session });
  env.window.DialogMenuButton = ["Exit", "PuppetClient"];
  env.setMousePosition({ x: 1775, y: 15, width: 90, height: 90 });
  assert.equal(env.get("DialogMenuButtonClick", 10).handler([], () => false), true);
  assert.equal(verifiedRead, true);
  assert.equal(localRecordRead, false);
  assert.deepEqual(
    Array.from(env.openedMenu.record.children, child => child.memberNumber),
    ["54321"]
  );
});
