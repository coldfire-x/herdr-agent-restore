import { test } from "node:test";
import assert from "node:assert/strict";
import { newState, notReady, plan, sendResult, onConfirm, takeBatch, outcome, MAX_SENDS, MAX_REARMS, ABSENT_MS } from "../lib/pass.js";

const rec = (o = {}) => ({
  agent: "claude", session: "S", cwd: "/w", terminal: "t12", core: "c", term_pid: 100,
  term_created_ms: 1, agent_pid: 200, argv: ["claude"], updated_ms: 1, ...o,
});
const term = (o = {}) => ({ state: "live", pid: 101, created_ms: 1, cwd: "/w", foreground: null, ...o });
const terms = (t = term()) => new Map([["t12", t], ["t99", term({ pid: 900 })]]);
const paned = new Set(["t12"]);

test("plan keys a resume by the revived shell", () => {
  const s = newState();
  const { resume } = plan(s, [rec()], terms(), paned, 0);
  assert.deepEqual(resume, [{ terminal: "t12", line: "claude --resume S", agent: "claude", key: "t12:101", pid: 101 }]);
});

test("a sent shell is not typed into again, a later revival is", () => {
  const s = newState();
  const [item] = plan(s, [rec()], terms(), paned, 0).resume;
  assert.equal(sendResult(s, item, true), "sent");
  assert.deepEqual(plan(s, [rec()], terms(), paned, 1).resume, []);
  // Touched to shell 101, then the core restarts again: shell 102.
  const touched = rec({ term_pid: 101, agent_pid: 201 });
  assert.equal(plan(s, [touched], terms(term({ pid: 102 })), paned, 2).resume[0].key, "t12:102");
});

test("send failures retry, then give up on that shell after the cap", () => {
  const s = newState();
  for (let i = 1; i <= MAX_SENDS; i++) {
    const [item] = plan(s, [rec()], terms(), paned, i).resume;
    assert.ok(item, `attempt ${i} planned`);
    assert.equal(sendResult(s, item, false), i < MAX_SENDS ? "retry" : "failed");
  }
  assert.deepEqual(plan(s, [rec()], terms(), paned, 9).resume, []);
  assert.deepEqual(takeBatch(s), { batch: [], failed: [{ terminal: "t12", agent: "claude" }] });
  // A new shell (another revival) gets its own attempts.
  assert.equal(plan(s, [rec()], terms(term({ pid: 102 })), paned, 10).resume.length, 1);
});

test("a missing terminal goes only after two ready passes 10 s apart", () => {
  const s = newState();
  const gone = rec({ terminal: "t5" });
  assert.deepEqual(plan(s, [gone], terms(), paned, 0).drop, []);
  assert.deepEqual(plan(s, [gone], terms(), paned, ABSENT_MS - 1).drop, []);
  assert.deepEqual(plan(s, [gone], terms(), paned, ABSENT_MS).drop, ["t5"]);
});

test("a not-ready period forgets absent stamps", () => {
  const s = newState();
  const gone = rec({ terminal: "t5" });
  plan(s, [gone], terms(), paned, 0); // stamped while the core shuts down
  notReady(s);
  // First ready pass after the restart, with a partial list: keep it.
  assert.deepEqual(plan(s, [gone], terms(), paned, 60000).drop, []);
  assert.deepEqual(plan(s, [gone], terms(), paned, 60000 + ABSENT_MS).drop, ["t5"]);
});

test("a terminal seen again forgets its stamp", () => {
  const s = newState();
  const r = rec({ terminal: "t5" });
  plan(s, [r], terms(), paned, 0);
  const back = new Map([...terms(), ["t5", term({ pid: 100, foreground: { pid: 200 } })]]);
  plan(s, [r], back, paned, 1);
  assert.deepEqual(plan(s, [r], terms(), paned, ABSENT_MS + 5).drop, []);
});

test("a record for a present terminal drops at once", () => {
  const s = newState();
  const quit = rec({ term_pid: 101 }); // same shell, agent no longer in front
  assert.deepEqual(plan(s, [quit], terms(), paned, 0).drop, ["t12"]);
});

test("confirm waits while the machine isn't ready, at most 3 times", () => {
  const s = newState();
  for (let i = 0; i < MAX_REARMS; i++) assert.equal(onConfirm(s, false), "wait");
  assert.equal(onConfirm(s, false), "skip");
  assert.equal(onConfirm(s, false), "wait", "counter starts over");
  assert.equal(onConfirm(s, true), "report");
  assert.equal(onConfirm(s, false), "wait");
});

test("takeBatch hands over and empties", () => {
  const s = newState();
  const [item] = plan(s, [rec()], terms(), paned, 0).resume;
  sendResult(s, item, true);
  assert.deepEqual(takeBatch(s), { batch: [{ terminal: "t12", agent: "claude", pid: 101 }], failed: [] });
  assert.deepEqual(takeBatch(s), { batch: [], failed: [] });
});

test("outcome: started, didn't start, shell changed, gone, couldn't type", () => {
  const batch = [
    { terminal: "t1", agent: "claude", pid: 11 },
    { terminal: "t2", agent: "codex", pid: 22 },
    { terminal: "t3", agent: "claude", pid: 33 },
    { terminal: "t4", agent: "claude", pid: 44 },
  ];
  const list = [
    { address: "t1", pid: 11, foreground: { pid: 111 } },
    { address: "t2", pid: 22, foreground: { pid: 22 } },
    { address: "t3", pid: 34, foreground: null },
  ];
  assert.deepEqual(outcome(batch, [{ terminal: "t5", agent: "codex" }], list), {
    restored: 1,
    touch: [{ terminal: "t1", term_pid: 11, agent_pid: 111 }],
    drop: ["t2"],
    failures: [
      { terminal: "t2", agent: "codex", why: "didn't start, won't retry" },
      { terminal: "t5", agent: "codex", why: "couldn't type the resume command" },
    ],
  });
});
