"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const source = fs.readFileSync(path.join(root, "Features/Speech-Rules.js"), "utf8");
const context = vm.createContext({ window: { console }, console, Intl });
vm.runInContext(source, context, { filename: "Features/Speech-Rules.js" });
const RULES = context.window.PuppetClientSpeechRules;

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function configWith(overrides = {}) {
  return { ...RULES.defaultConfig(), ...overrides };
}

test("config validation rejects malformed input and keeps contradictory limits out", () => {
  assert.equal(RULES.validateConfig(null).ok, false);
  assert.equal(RULES.validateConfig({ blockedWords: [""] }).ok, false);
  assert.equal(RULES.validateConfig({ blockedWords: ["a".repeat(41)] }).ok, false);
  assert.equal(RULES.validateConfig({ blockedWords: ["Bad", "bad"] }).ok, false);
  assert.equal(RULES.validateConfig({ blockedWords: ["one", "two", "three"], replacements: [{ from: "", to: "x" }] }).ok, false);
  assert.equal(RULES.validateConfig({ replacements: [{ from: "a:b", to: "x" }] }).ok, false);
  assert.equal(RULES.validateConfig({ replacements: [{ from: "bad", to: "" }] }).ok, false);
  assert.equal(RULES.validateConfig({ replacements: [{ from: "hate", to: "like" }, { from: "HATE", to: "love" }] }).ok, false);
  assert.equal(RULES.validateConfig({ maxWords: { enabled: true, value: 0 } }).ok, false);
  assert.equal(RULES.validateConfig({ maxWords: { enabled: true, value: 2.5 } }).ok, false);
  assert.equal(RULES.validateConfig({ maxCharsPerWord: { enabled: true, value: 201 } }).ok, false);
  assert.equal(RULES.validateConfig({ shouting: { enabled: true, threshold: 49 } }).ok, false);
  const contradictory = RULES.validateConfig({
    minWords: { enabled: true, value: 5 }, maxWords: { enabled: true, value: 3 }
  });
  assert.equal(contradictory.ok, false);
  assert.match(contradictory.errors.join(" "), /Minimum words cannot be greater/);
  const ok = RULES.validateConfig({
    blockedWords: ["forbidden"],
    replacements: ["hate:like"],
    maxWords: { enabled: true, value: 10 },
    minWords: { enabled: true, value: 1 },
    maxCharsPerWord: { enabled: true, value: 12 },
    shouting: { enabled: true, threshold: 60 }
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.config.replacements[0].from, "hate");
  assert.equal(ok.config.replacements[0].to, "like");
  const tooMany = RULES.validateConfig({ blockedWords: Array.from({ length: 101 }, (_, i) => "word" + i) });
  assert.equal(tooMany.ok, false);
  // Lenient sanitise clamps instead of throwing for saved data.
  const sanitised = RULES.sanitiseConfig({ maxWords: { enabled: true, value: 999999 }, blockedWords: ["", "ok"] });
  assert.equal(sanitised.maxWords.value, 10000);
  assert.deepEqual(plain(sanitised.blockedWords), ["ok"]);
});

test("blocked word matching handles case, separators, obfuscation, typos and false positives", () => {
  const engine = RULES.createEngine(configWith({ blockedWords: ["forbidden"] }));
  for (const text of [
    "forbidden", "FORBIDDEN", "ForBiDdEn", "f o r b i d d e n",
    "f-o-r-b-i-d-d-e-n", "for-bidden", "forbidden!", "This is forbidden.",
    "I said FORBIDDEN earlier.", "forbbidden", "forbbidden", "foorrbidden",
    "forbiden", "forbiddn", "f0rbidden", "for\u2003bidden"
  ]) {
    assert.equal(engine.findBlocked(text)?.rule?.raw, "forbidden", "should block: " + text);
  }
  assert.equal(engine.findBlocked("This is allowed."), null);
  assert.equal(engine.findBlocked("f o r g o t t e n"), null);
  assert.equal(engine.findBlocked("forbid"), null, "short partial words are not fuzzy matched");

  const shortRule = RULES.createEngine(configWith({ blockedWords: ["ass"] }));
  assert.equal(shortRule.findBlocked("ass")?.rule?.raw, "ass");
  assert.equal(shortRule.findBlocked("ass!")?.rule?.raw, "ass");
  assert.equal(shortRule.findBlocked("class"), null, "no accidental substring match");
  assert.equal(shortRule.findBlocked("as"), null, "short words never use collapse/fuzzy matching");
  assert.equal(shortRule.findBlocked("grass"), null);
  assert.equal(shortRule.findBlocked("pass"), null);

  const phrase = RULES.createEngine(configWith({ blockedWords: ["bad word"] }));
  assert.equal(phrase.findBlocked("That is a bad, word!")?.rule?.raw, "bad word");
  assert.equal(phrase.findBlocked("BAD WORD")?.rule?.raw, "bad word");
  assert.equal(phrase.findBlocked("a bad world"), null);

  const hate = RULES.createEngine(configWith({ blockedWords: ["hate"] }));
  assert.equal(hate.findBlocked("I hate this")?.rule?.raw, "hate");
  assert.equal(hate.findBlocked("whatever"), null);
});

test("word replacement is deterministic, case-aware and never recursive", () => {
  const engine = RULES.createEngine(configWith({
    replacements: [{ from: "hate", to: "like" }]
  }));
  assert.equal(engine.applyReplacements("I HATE this.").text, "I LIKE this.");
  assert.equal(engine.applyReplacements("I hate this.").text, "I like this.");
  assert.equal(engine.applyReplacements("Hate is strong!").text, "Like is strong!");
  assert.equal(engine.applyReplacements("hate, hate and HATE!").text, "like, like and LIKE!");
  assert.equal(engine.applyReplacements("whatever").text, "whatever");
  assert.equal(engine.applyReplacements("h a t e").text, "like");
  assert.equal(engine.applyReplacements("h-a-t-e").text, "like");

  // Replacement never runs recursively: a -> b and b -> c yields b.
  const chain = RULES.createEngine(configWith({
    replacements: [{ from: "a", to: "b" }, { from: "b", to: "c" }]
  }));
  assert.equal(chain.applyReplacements("a b").text, "b c");

  // Longer entries win over shorter overlapping matches.
  const overlap = RULES.createEngine(configWith({
    replacements: [{ from: "bad", to: "good" }, { from: "bad word", to: "nice" }]
  }));
  assert.equal(overlap.applyReplacements("that bad word").text, "that nice");

  // Replacements run before blocked-word checks.
  const precedence = RULES.createEngine(configWith({
    blockedWords: ["bad"],
    replacements: [{ from: "hate", to: "bad" }]
  }));
  const outcome = precedence.evaluate("I hate this");
  assert.equal(outcome.output, "I bad this");
  assert.equal(outcome.ok, false);
  assert.equal(outcome.reason, "blocked-word");

  // Replaced text is checked against limits.
  const limit = RULES.createEngine(configWith({
    maxCharsPerWord: { enabled: true, value: 5 },
    replacements: [{ from: "bad", to: "terrible" }]
  }));
  const limited = limit.evaluate("bad");
  assert.equal(limited.ok, false);
  assert.equal(limited.reason, "maxCharsPerWord");
});

test("shouting detection allows ordinary sentences and acronyms but blocks shouting", () => {
  for (const text of ["Hello!", "I am happy.", "I live in the UK.", "What is your ID?", "OK then."]) {
    assert.equal(RULES.isShouting(text, 60), false, text);
  }
  for (const text of ["HELLO EVERYONE", "WHY ARE YOU DOING THIS", "STOP THAT NOW", "I AM NOT HAPPY"]) {
    assert.equal(RULES.isShouting(text, 60), true, text);
  }
  // "HELLO world" is 50% uppercase; threshold decides.
  assert.equal(RULES.isShouting("HELLO world", 50), true);
  assert.equal(RULES.isShouting("HELLO world", 60), false);
  const engine = RULES.createEngine(configWith({
    shouting: { enabled: true, threshold: 60 }
  }));
  const blocked = engine.evaluate("STOP THAT NOW");
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "shouting");
  assert.equal(RULES.feedbackFor("shouting", "Sub"), "Sub's Puppeteer forbids shouting.");
});

test("word counting and character limits follow the documented rules", () => {
  assert.equal(RULES.countWords(""), 0);
  assert.equal(RULES.countWords("   "), 0);
  assert.equal(RULES.countWords("hello"), 1);
  assert.equal(RULES.countWords("one two three"), 3);
  assert.equal(RULES.countWords("  one   two  "), 2);
  assert.equal(RULES.countWords("Hello, world!"), 2);
  assert.equal(RULES.countWords("don't stop"), 2);
  assert.equal(RULES.countWords("well-known fact"), 2);
  assert.equal(RULES.countWords("😀 😀"), 0);
  assert.equal(RULES.countWords("hi 😀"), 1);

  assert.equal(RULES.maxWordLength("hello, world!"), 5);
  assert.equal(RULES.maxWordLength("supercalifragilistic-word"), 20);
  assert.equal(RULES.maxWordLength("a😀b"), 3, "emoji counts as one grapheme");
  assert.equal(RULES.maxWordLength("cafe\u0301"), 4, "combining mark counts as one grapheme");
  assert.equal(RULES.maxWordLength("  hello   world  "), 5);

  const engine = RULES.createEngine(configWith({
    maxWords: { enabled: true, value: 3 },
    minWords: { enabled: true, value: 2 },
    maxCharsPerWord: { enabled: true, value: 5 }
  }));
  assert.equal(engine.evaluate("one two three").ok, true);
  assert.equal(engine.evaluate("one two three four").reason, "maxWords");
  assert.equal(engine.evaluate("one").reason, "minWords");
  assert.equal(engine.evaluate("hello world").ok, true);
  assert.equal(engine.evaluate("hello   world").ok, true);
  assert.equal(engine.evaluate("hello wonderful").reason, "maxCharsPerWord");
  assert.equal(engine.evaluate("hello, world!").ok, true, "punctuation is ignored");
  const maxChars = engine.evaluate("wonderful word");
  assert.equal(maxChars.reason, "maxCharsPerWord");
  assert.equal(RULES.feedbackFor(maxChars.reason, "Sub", maxChars.value),
    "Sub's Puppeteer forbids words longer than 5 characters.");
  assert.equal(RULES.feedbackFor("maxWords", "Sub", 3),
    "Sub's Puppeteer forbids messages longer than 3 words.");
  assert.equal(RULES.feedbackFor("minWords", "Sub", 3),
    "Sub's Puppeteer requires messages to contain at least 3 words.");
  assert.equal(RULES.feedbackFor("blocked-word", "Sub"),
    "Sub tried to use a word forbidden by their Puppeteer.");
});

test("indexed matching handles large similar rule sets, fuzzy prefixes, replacements and bounded per-engine cache", () => {
  const blockedWords = ["ass", "forbidden", "bad word"];
  const replacements = [{ from: "hate", to: "like" }, { from: "bad", to: "good" }, { from: "bad word", to: "nice" }];
  for (let index = 0; index < 80; index += 1) {
    blockedWords.push("blockedword" + String.fromCharCode(97 + (index % 26)) + "x" + index);
    replacements.push({ from: "sourceword" + index, to: "replacement" + index });
  }
  const engine = RULES.createEngine(configWith({ blockedWords, replacements }));
  const blockedMatches = RULES.findMatches("Blockedwordax0 is present", RULES.compileRules(blockedWords));
  assert.ok(blockedMatches.some(match => match.rule.raw === "blockedwordax0"),
    "indexed exact/normalised match includes the exact blocked entry");
  assert.ok(blockedMatches.some(match => match.rule.raw === "blockedwordax0" && match.start === 0));
  const bestBlocked = engine.findBlocked("Blockedwordax0 is present");
  assert.ok(bestBlocked && bestBlocked.rule.raw.startsWith("blockedword"), "fuzzy family match is still blocked");
  assert.equal(engine.findBlocked("class and grass and pass"), null, "short ass rule never matches substrings");
  assert.equal(engine.findBlocked("That is a bad, word!")?.rule?.raw, "bad word");
  assert.equal(engine.findBlocked("ForBiDdEn")?.rule?.raw, "forbidden");
  assert.equal(engine.findBlocked("f o r b i d d e n")?.rule?.raw, "forbidden");
  const replaceEngine = RULES.createEngine(configWith({
    replacements: [
      { from: "hate", to: "like" }, { from: "bad", to: "good" },
      { from: "bad word", to: "nice" }, { from: "sourceword42", to: "replacement42" }
    ]
  }));
  assert.equal(replaceEngine.applyReplacements("I HATE this bad word").text, "I LIKE this nice");
  assert.equal(replaceEngine.applyReplacements("sourceword42 and SOURCEWORD42").text,
    "replacement42 and REPLACEMENT42");
  assert.equal(replaceEngine.applyReplacements("bad word").text, "nice", "longer replacement wins");
  assert.equal(engine.applyReplacements("I HATE this bad word").text, "I LIKE this nice");

  const tricky = [
    "A normal message with class and ass.",
    "Blockedwordax0 should be blocked.",
    "Please replace sourceword42 with replacement42.",
    "F-o-r-b-i-d-d-e-n and f o r b i d d e n.",
    "Unicode café and emoji 😀 stay readable."
  ];
  // Exercise more messages than the bounded cache and repeated lookups.
  for (let index = 0; index < 24; index += 1) {
    const message = tricky[index % tricky.length] + " unique" + index;
    const first = engine.evaluate(message);
    const second = engine.evaluate(message);
    assert.deepEqual(plain(first), plain(second), "repeated text is deterministic");
    assert.equal(typeof first.output, "string");
    assert.equal(typeof first.ok, "boolean");
  }
  const changed = RULES.createEngine(configWith({ blockedWords: ["beta"] }));
  assert.equal(changed.findBlocked("alpha"), null);
  assert.equal(changed.findBlocked("beta")?.rule?.raw, "beta");
  assert.equal(engine.findBlocked("alpha"), null);
  assert.equal(engine.findBlocked("beta"), null, "different engine configs do not share cached matching state");
});

test("forced speech validation accepts plain chat and rejects commands, syntax and oversized text", () => {
  assert.deepEqual(plain(RULES.validateForcedMessage("  Hello   room  ", 2500)),
    { ok: true, text: "Hello room" });
  assert.deepEqual(plain(RULES.validateForcedMessage("Line one\nline two", 2500)),
    { ok: true, text: "Line one line two" });
  for (const bad of ["", "   ", "/me waves", ".help", "!command", "*waves*", "((ooc))", "[item]", "x".repeat(21)]) {
    const result = RULES.validateForcedMessage(bad, 20);
    assert.equal(result.ok, false, "should reject: " + JSON.stringify(bad));
  }
  assert.equal(RULES.validateForcedMessage("ok", 20).ok, true);
  assert.equal(RULES.validateForcedMessage(123, 20).ok, false);
});

test("replacement rules validate and sanitise chance and every-N fields with backward compatibility", () => {
  const legacyString = RULES.validateConfig({ replacements: ["hate:like"] });
  assert.equal(legacyString.ok, true);
  assert.deepEqual(plain(legacyString.config.replacements[0]), {
    from: "hate", to: "like", mode: "chance", chance: 100, everyN: 2
  });
  const legacyObject = RULES.validateConfig({ replacements: [{ from: "hate", to: "like" }] });
  assert.equal(legacyObject.ok, true);
  assert.equal(legacyObject.config.replacements[0].mode, "chance");
  assert.equal(legacyObject.config.replacements[0].chance, 100);

  const custom = RULES.validateConfig({ replacements: [
    { from: "I", to: "this slut", mode: "chance", chance: 50 },
    { from: "bad", to: "good", mode: "every", everyN: 3 }
  ] });
  assert.equal(custom.ok, true, custom.errors?.join(" "));
  assert.equal(custom.config.replacements[0].chance, 50);
  assert.equal(custom.config.replacements[1].mode, "every");
  assert.equal(custom.config.replacements[1].everyN, 3);

  for (const bad of [
    { from: "a", to: "b", mode: "sometimes" },
    { from: "a", to: "b", chance: -1 },
    { from: "a", to: "b", chance: 101 },
    { from: "a", to: "b", chance: 50.5 },
    { from: "a", to: "b", chance: "50" },
    { from: "a", to: "b", everyN: 0 },
    { from: "a", to: "b", everyN: 101 },
    { from: "a", to: "b", everyN: 2.5 }
  ]) {
    assert.equal(RULES.validateConfig({ replacements: [bad] }).ok, false, JSON.stringify(bad));
  }

  const sanitised = RULES.sanitiseConfig({ replacements: [
    { from: "hate", to: "like", mode: "every", chance: 999, everyN: 999 },
    { from: "bad", to: "good", mode: "invalid", chance: -5 }
  ] });
  assert.equal(sanitised.replacements[0].mode, "every");
  assert.equal(sanitised.replacements[0].chance, 100);
  assert.equal(sanitised.replacements[0].everyN, 100);
  assert.equal(sanitised.replacements[1].mode, "chance");
  assert.equal(sanitised.replacements[1].chance, 0);
});

test("chance replacement is bounded, deterministic with a seed and roughly follows the configured percentage", () => {
  const always = RULES.createEngine(configWith({ replacements: [
    { from: "I", to: "this slut", mode: "chance", chance: 100 }
  ] }));
  assert.equal(always.applyReplacements("I like this", "seed-1").text, "This slut like this",
    "existing case-preserving replacement behaviour is unchanged");
  assert.equal(always.evaluate("I like this", "seed-1").output, "This slut like this");

  const never = RULES.createEngine(configWith({ replacements: [
    { from: "I", to: "this slut", mode: "chance", chance: 0 }
  ] }));
  assert.equal(never.applyReplacements("I like this", "seed-1").text, "I like this");
  assert.equal(never.evaluate("I like this", "seed-1").ok, true);

  const half = () => RULES.createEngine(configWith({ replacements: [
    { from: "I", to: "this slut", mode: "chance", chance: 50 }
  ] }));
  const first = half().evaluate("I said I am here", { seed: "retry-op-1" });
  const retry = half().evaluate("I said I am here", { seed: "retry-op-1" });
  assert.equal(first.output, retry.output, "same operation seed returns the same transformation");
  assert.deepEqual(plain(first.changes), plain(retry.changes));

  let replacedOccurrences = 0;
  let totalOccurrences = 0;
  for (let index = 0; index < 600; index += 1) {
    const outcome = half().evaluate("I said I am here", { seed: "seed-" + index });
    totalOccurrences += 2;
    replacedOccurrences += outcome.changes.length;
  }
  const ratio = replacedOccurrences / totalOccurrences;
  assert.ok(ratio > 0.4 && ratio < 0.6, "expected about 50% replacements, got " + ratio);

  // Overlapping rules resolve before chance selection; the longer phrase wins.
  const overlap = RULES.createEngine(configWith({ replacements: [
    { from: "bad", to: "good", mode: "chance", chance: 100 },
    { from: "bad word", to: "nice", mode: "chance", chance: 0 }
  ] }));
  assert.equal(overlap.evaluate("that bad word", { seed: "overlap" }).output, "that bad word",
    "the longer phrase keeps priority even when its chance is zero");
});

test("every-N replacement counts per rule, advances only accepted evaluations and resets with a new config", () => {
  const make = () => RULES.createEngine(configWith({ replacements: [
    { from: "hate", to: "like", mode: "every", everyN: 2 },
    { from: "bad", to: "good", mode: "every", everyN: 3 }
  ] }));
  const engine = make();
  assert.equal(engine.evaluate("I hate this").output, "I hate this", "1st hate is not replaced");
  assert.equal(engine.evaluate("I hate this").output, "I like this", "2nd hate is replaced");
  assert.equal(engine.evaluate("I hate this").output, "I hate this", "3rd hate is not replaced");
  assert.equal(engine.evaluate("I hate this").output, "I like this", "4th hate is replaced");
  // One message with two eligible occurrences advances the shared counter twice.
  assert.equal(engine.evaluate("hate and hate").output, "hate and like", "5th is kept, 6th is replaced");
  // A different rule has its own independent counter.
  assert.equal(engine.evaluate("bad").output, "bad", "1st bad is kept");
  assert.equal(engine.evaluate("bad").output, "bad", "2nd bad is kept");
  assert.equal(engine.evaluate("bad").output, "good", "3rd bad is replaced");

  // Rejected messages must not advance the counter.
  const blockedEngine = RULES.createEngine(configWith({
    blockedWords: ["blocked"],
    replacements: [{ from: "hate", to: "like", mode: "every", everyN: 2 }]
  }));
  const rejected = blockedEngine.evaluate("hate blocked");
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, "blocked-word");
  assert.equal(blockedEngine.evaluate("hate").output, "hate",
    "the rejected message did not consume the 1st occurrence");
  assert.equal(blockedEngine.evaluate("hate").output, "like", "the 2nd accepted occurrence is replaced");

  // A limited message that gets rejected after transformation also rolls back.
  const limitedEngine = RULES.createEngine(configWith({
    maxWords: { enabled: true, value: 1 },
    replacements: [{ from: "hate", to: "like", mode: "every", everyN: 2 }]
  }));
  assert.equal(limitedEngine.evaluate("hate and hate").ok, false);
  assert.equal(limitedEngine.evaluate("hate").output, "hate",
    "rejected transformation did not consume the 1st occurrence");
  assert.equal(limitedEngine.evaluate("hate").output, "like",
    "the 2nd accepted occurrence is replaced");

  // A fresh engine (new config, clear, reload or tether reset) starts at 1.
  const reset = make();
  assert.equal(reset.evaluate("hate").output, "hate");
});
