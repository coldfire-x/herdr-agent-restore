import { test } from "node:test";
import assert from "node:assert/strict";
import { decide } from "../lib/decide.js";

const rec = (o = {}) => ({
  agent: "claude", session: "S", cwd: "/w", terminal: "t12", core: "c", term_pid: 100,
  term_created_ms: 1, agent_pid: 200, argv: ["claude"], updated_ms: 1, ...o,
});
const term = (o = {}) => ({ state: "live", pid: 101, created_ms: 1, cwd: "/w", foreground: null, ...o });
const run = (r, t, paned = new Set(["t12"]), sent = new Set()) =>
  decide([r], new Map(t ? [["t12", t]] : [["other", term()]]), paned, sent);

test("resume revived shell", () => {
  const out = run(rec(), term({ foreground: { pid: 101, argv: ["zsh"] } }));
  assert.deepEqual(out, { resume: [{ terminal: "t12", line: "claude --resume S" }], drop: [] });
});
test("no resume when pid matches", () => {
  assert.deepEqual(run(rec(), term({ pid: 100, foreground: { pid: 200, argv: [] } })), { resume: [], drop: [] });
});
test("resume although created_ms is unchanged", () => {
  assert.equal(run(rec(), term({ created_ms: 1 })).resume.length, 1);
});
test("drop when agent left a living shell", () => {
  assert.deepEqual(run(rec(), term({ pid: 100, foreground: { pid: 100, argv: [] } })), { resume: [], drop: ["t12"] });
});
test("keep while agent still running", () => {
  assert.deepEqual(run(rec(), term({ pid: 100, foreground: { pid: 200, argv: [] } })), { resume: [], drop: [] });
});
test("drop when terminal is gone", () => {
  assert.deepEqual(run(rec(), null), { resume: [], drop: ["t12"] });
});
test("skip terminal without pane", () => {
  assert.deepEqual(run(rec(), term(), new Set()), { resume: [], drop: [] });
});
test("no resume when this shell was already sent", () => {
  assert.deepEqual(run(rec(), term(), new Set(["t12"]), new Set(["t12:101"])), { resume: [], drop: [] });
});
test("resume again after a second revival", () => {
  // First revival (shell 101) was resumed and touched; the core restarted again: shell 102.
  const out = run(rec({ term_pid: 101, agent_pid: 201 }), term({ pid: 102 }), new Set(["t12"]), new Set(["t12:101"]));
  assert.deepEqual(out, { resume: [{ terminal: "t12", line: "claude --resume S" }], drop: [] });
});
test("wait while something else is in front", () => {
  assert.deepEqual(run(rec(), term({ foreground: { pid: 555, argv: ["vim"] } })), { resume: [], drop: [] });
});
test("cd prefix when folder differs", () => {
  const out = run(rec({ cwd: "/a b" }), term());
  assert.ok(out.resume[0].line.startsWith("cd '/a b' && "));
});
test("drop unsafe record", () => {
  assert.deepEqual(run(rec({ session: "x; rm -rf ~" }), term()), { resume: [], drop: ["t12"] });
});
test("drop record with control char in cwd", () => {
  assert.deepEqual(run(rec({ cwd: "/a\nb" }), term()), { resume: [], drop: ["t12"] });
});
test("drop record with null cwd", () => {
  assert.deepEqual(run(rec({ cwd: null }), term()), { resume: [], drop: ["t12"] });
});
test("no cd prefix when folder is the same", () => {
  assert.equal(run(rec(), term()).resume[0].line, "claude --resume S");
});
test("quote rejects control chars", async () => {
  const { quote, commandLine } = await import("../lib/shell.js");
  for (const w of ["a\nb", "a\x1bb", "a\x00", "a\x7f", null, 5]) {
    assert.throws(() => quote(w), /unsafe word/);
    assert.throws(() => commandLine(["ok", w]), /unsafe word/);
  }
});
