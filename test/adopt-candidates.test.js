import { test } from "node:test";
import assert from "node:assert/strict";
import { agentOf, adoptCandidates, ADOPT_RETRY_MS } from "../lib/adopt.js";

const term = (pid, fg) => ({ state: "live", pid, created_ms: 1, cwd: "/p", foreground: fg });
const fg = (pid, argv) => ({ pid, argv });

test("agentOf names claude and codex, including the node launcher", () => {
  assert.equal(agentOf(["/x/.local/bin/claude", "--resume", "S"]), "claude");
  assert.equal(agentOf(["/x/vendor/bin/codex", "--no-daemon"]), "codex");
  assert.equal(agentOf(["node", "/x/bin/codex.js"]), "codex");
  assert.equal(agentOf(["/bin/zsh", "-l"]), null);
  assert.equal(agentOf(["agy"]), null);
  assert.equal(agentOf(null), null);
});

test("picks paned live terminals running an unrecorded agent", () => {
  const terms = new Map([
    ["t1", term(10, fg(11, ["claude"]))],        // candidate
    ["t2", term(20, fg(21, ["codex"]))],         // already recorded
    ["t3", term(30, fg(30, ["/bin/zsh"]))],      // shell in front
    ["t4", term(40, null)],                      // nothing in front
    ["t5", term(50, fg(51, ["claude"]))],        // no pane
    ["t6", { ...term(60, fg(61, ["codex"])), state: "finished" }],
    ["t7", term(70, fg(71, ["nvim"]))],          // not an agent
  ]);
  const paned = new Set(["t1", "t2", "t3", "t4", "t6", "t7"]);
  const tried = new Map();
  assert.deepEqual(adoptCandidates(terms, paned, new Set(["t2"]), tried, 1000), ["t1"]);
});

test("tries each agent process at most once a minute", () => {
  const terms = new Map([["t1", term(10, fg(11, ["claude"]))]]);
  const paned = new Set(["t1"]);
  const tried = new Map();
  assert.deepEqual(adoptCandidates(terms, paned, new Set(), tried, 1000), ["t1"]);
  assert.deepEqual(adoptCandidates(terms, paned, new Set(), tried, 1000 + ADOPT_RETRY_MS - 1), []);
  assert.deepEqual(adoptCandidates(terms, paned, new Set(), tried, 1000 + ADOPT_RETRY_MS), ["t1"]);
  // A new agent process in the same terminal is tried at once.
  terms.set("t1", term(10, fg(12, ["codex"])));
  assert.deepEqual(adoptCandidates(terms, paned, new Set(), tried, 1000 + ADOPT_RETRY_MS + 1), ["t1"]);
});
