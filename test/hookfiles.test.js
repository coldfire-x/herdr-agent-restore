import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MARKER, hookCommand, installNested, installAgy, uninstallNested, uninstallAgy, AGENT_HOOKS,
} from "../lib/hookfiles.js";

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const cmd = hookCommand("/x/record.sh", "claude", "start");
const endCmd = hookCommand("/x/record.sh", "claude", "end");
const events = { SessionStart: cmd, SessionEnd: endCmd };
const marked = (c) => c.includes(MARKER);

test("install adds one group to empty file", () => {
  assert.deepEqual(installNested(null, { SessionStart: cmd }), {
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: cmd, timeout: 10 }] }] },
  });
});

test("install is idempotent", () => {
  const once = installNested(fixture("codex-hooks.json"), events);
  assert.deepEqual(installNested(once, events), once);
});

test("install updates moved path in place", () => {
  const base = fixture("codex-hooks.json");
  const a = installNested(base, { SessionStart: hookCommand("/a/r.sh", "codex", "start") });
  const b = installNested(a, { SessionStart: hookCommand("/b/r.sh", "codex", "start") });
  const groups = b.hooks.SessionStart;
  const idx = groups.flatMap((g, i) => g.hooks.some((h) => marked(h.command)) ? [i] : []);
  assert.deepEqual(idx, [base.hooks.SessionStart.length]);
  assert.equal(groups[idx[0]].hooks[0].command, hookCommand("/b/r.sh", "codex", "start"));
});

for (const name of ["claude-settings.json", "codex-hooks.json"]) {
  test(`round trip keeps other entries (${name})`, () => {
    const f = fixture(name);
    const copy = structuredClone(f);
    const installed = installNested(f, events);
    assert.deepEqual(f, copy, "input not mutated");
    assert.deepEqual(uninstallNested(installed), f);
    for (const [ev, groups] of Object.entries(installed.hooks)) {
      const others = groups.filter((g) => !g.hooks.some((h) => marked(h.command)));
      assert.deepEqual(others, f.hooks[ev] ?? []);
    }
  });
}

test("uninstall drops empty events and keeps shared groups", () => {
  const j = { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "a" }, { type: "command", command: cmd }] }] } };
  assert.deepEqual(uninstallNested(j), { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "a" }] }] } });
  assert.deepEqual(uninstallNested(installNested(null, events)), {});
});

test("agy install shape", () => {
  assert.equal(installAgy({}, { SessionStart: cmd })["agent-restore"].SessionStart[0].command, cmd);
});

test("agy round trip", () => {
  const f = fixture("agy-hooks.json");
  const installed = installAgy(f, { SessionStart: cmd });
  assert.deepEqual(installed.lint, f.lint);
  assert.deepEqual(installAgy(installed, { SessionStart: cmd }), installed);
  assert.deepEqual(uninstallAgy(installed), f);
});

test("command quotes path", () => {
  assert.equal(hookCommand("/a b/record.sh", "claude", "start"), "sh '/a b/record.sh' claude start # herdr-agent-restore");
});

test("AGENT_HOOKS paths", () => {
  assert.equal(AGENT_HOOKS.claude.path("/h"), "/h/.claude/settings.json");
  assert.equal(AGENT_HOOKS.agy.path("/h"), "/h/.gemini/config/hooks.json");
});

test("install keeps another handler sharing our group and its matcher", () => {
  const theirs = { type: "command", command: "theirs.sh" };
  const j = { hooks: { SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: hookCommand("/a/r.sh", "claude", "start"), timeout: 10 }, theirs] }] } };
  const out = installNested(j, { SessionStart: cmd });
  assert.deepEqual(out.hooks.SessionStart, [{ matcher: "startup", hooks: [{ type: "command", command: cmd, timeout: 10 }, theirs] }]);
});

test("install leaves exactly one of ours when several exist", () => {
  const ours = (p) => ({ type: "command", command: hookCommand(p, "claude", "start"), timeout: 10 });
  const theirs = { type: "command", command: "theirs.sh" };
  const j = { hooks: { SessionStart: [{ hooks: [ours("/a")] }, { hooks: [theirs, ours("/b")] }, { hooks: [ours("/c")] }] } };
  const out = installNested(j, { SessionStart: cmd });
  assert.deepEqual(out.hooks.SessionStart, [
    { hooks: [{ type: "command", command: cmd, timeout: 10 }] },
    { hooks: [theirs] },
  ]);
});

test("install rejects shapes it cannot safely edit", () => {
  const bad = {
    "top-level array": [],
    "hooks array": { hooks: [] },
    "hooks string": { hooks: "x" },
    "event not array": { hooks: { SessionStart: {} } },
    "group not object": { hooks: { SessionStart: ["x"] } },
    "group.hooks not array": { hooks: { SessionStart: [{ hooks: {} }] } },
  };
  for (const [name, j] of Object.entries(bad)) {
    assert.throws(() => installNested(j, { SessionStart: cmd }), /unexpected shape in hooks file: /, name);
  }
  assert.throws(() => installAgy([], { SessionStart: cmd }), /unexpected shape in hooks file: /);
  assert.throws(() => installAgy({ "agent-restore": [] }, { SessionStart: cmd }), /unexpected shape in hooks file: /);
});

test("works without structuredClone (Herdr runs mods on QuickJS)", async () => {
  const saved = globalThis.structuredClone;
  delete globalThis.structuredClone;
  try {
    const mod = await import(`../lib/hookfiles.js?noclone=${Date.now()}`);
    const f = fixture("claude-settings.json");
    const installed = mod.installNested(f, events);
    assert.deepEqual(mod.uninstallNested(installed), f);
    assert.equal(mod.installAgy({}, { SessionStart: cmd })["agent-restore"].SessionStart[0].command, cmd);
  } finally {
    globalThis.structuredClone = saved;
  }
});
