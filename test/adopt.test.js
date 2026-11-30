// `record.py adopt <core> <terminal>`: record an agent that is already running
// (started before the hooks existed, or while Codex hadn't trusted them yet).
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const RECORD_PY = join(here, "../hook/record.py");
const PYTHON = execFileSync("sh", ["-c", "command -v python3"], { encoding: "utf8" }).trim();
const S1 = "01a22af9-8a7f-7ca0-acbc-891f863afbe7";
const S2 = "01a1e208-51a2-7351-86ed-191e1d732a51";

let home, hcDir, binDir, children;
const stateDir = (...p) => join(home, ".local/state/herdr-agent-restore", ...p);
const recordFile = (t = "t12") => stateDir("C1", `${t}.json`);

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ar-adopt-"));
  hcDir = join(home, "hc");
  binDir = join(home, "bin");
  for (const d of [hcDir, binDir]) mkdirSync(d);
  symlinkSync(join(here, "fake-hc"), join(binDir, "hc"));
  writeFileSync(join(hcDir, "status.json"), JSON.stringify({ core: { id: "C1", name: "main" } }));
  children = [];
});

afterEach(() => {
  for (const c of children) c.kill("SIGKILL");
  rmSync(home, { recursive: true, force: true });
});

function canGet(t, foreground, { pid = 999998 } = {}) {
  const info = { address: t, pid, created_ms: 1700000000000, argv: ["/bin/zsh", "-l"], cwd: "/term", state: "running", foreground };
  writeFileSync(join(hcDir, `get-${t}.json`), JSON.stringify(info));
}

function adopt(core = "C1", terminal = "t12") {
  const env = { HOME: home, PATH: `${binDir}:/usr/bin:/bin:/usr/sbin:/sbin`, FAKE_HC_DIR: hcDir, HC_SOCKET: "/fake/core.sock", HC_TERMINAL_SOCKET: "/fake/core.sock" };
  const r = spawnSync(PYTHON, [RECORD_PY, "adopt", core, terminal], { env, encoding: "utf8", timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
  return r;
}

// A live process holding the given files open, the way Codex keeps its rollout log open.
function holding(...files) {
  const opens = files.map((f, i) => `exec ${i + 3}>>'${f}'`).join("; ");
  const c = spawn("/bin/sh", ["-c", `${opens}; exec sleep 30`], { stdio: "ignore" });
  children.push(c);
  execFileSync("sh", ["-c", "sleep 0.3"]);
  return c.pid;
}

const rollout = (id) => {
  const dir = join(home, ".codex/sessions/2026/11/30");
  mkdirSync(dir, { recursive: true });
  return join(dir, `rollout-2026-11-30T13-42-06-${id}.jsonl`);
};

const claudeSession = (pid, body) => {
  mkdirSync(join(home, ".claude/sessions"), { recursive: true });
  writeFileSync(join(home, ".claude/sessions", `${pid}.json`), JSON.stringify(body));
};

test("adopts a running codex from the session log it holds open", () => {
  const pid = holding(rollout(S1));
  canGet("t12", { pid, argv: ["/x/codex", "--no-daemon", "-m", "gpt-5"], cwd: "/proj", name: "codex" });
  adopt();
  const rec = JSON.parse(readFileSync(recordFile(), "utf8"));
  assert.equal(rec.agent, "codex");
  assert.equal(rec.session, S1);
  assert.equal(rec.cwd, "/proj");
  assert.equal(rec.term_pid, 999998);
  assert.equal(rec.agent_pid, pid);
  assert.deepEqual(rec.argv, ["codex", "--no-daemon", "-m", "gpt-5"]);
  assert.equal(rec.adopted, true);
});

test("adopts a codex whose log is held by a child of the foreground process", () => {
  // The foreground is a launcher (node …/codex.js); its child, the native binary, holds the log.
  const inner = `exec 3>>'${rollout(S1)}'; exec sleep 30`;
  const launcher = spawn("/bin/sh", ["-c", `/bin/sh -c "${inner}" & wait`], { stdio: "ignore", detached: true });
  children.push({ kill: () => { try { process.kill(-launcher.pid, "SIGKILL"); } catch {} } });
  execFileSync("sh", ["-c", "sleep 0.3"]);
  canGet("t12", { pid: launcher.pid, argv: ["node", "/x/bin/codex.js"], cwd: "/proj", name: "node" });
  adopt();
  assert.equal(JSON.parse(readFileSync(recordFile(), "utf8")).session, S1);
});

test("codex with two session logs open is not guessed", () => {
  const pid = holding(rollout(S1), rollout(S2));
  canGet("t12", { pid, argv: ["codex"], cwd: "/proj", name: "codex" });
  adopt();
  assert.equal(existsSync(recordFile()), false);
});

test("adopts a running claude from its sessions/<pid>.json", () => {
  canGet("t12", { pid: 4242, argv: ["/x/.local/bin/claude", "--model", "opus"], cwd: "/proj", name: "2.1.332" });
  claudeSession(4242, { pid: 4242, sessionId: "38901f92-709d-4ea2-8cde-5ad0fde75f3d", cwd: "/proj", kind: "interactive" });
  adopt();
  const rec = JSON.parse(readFileSync(recordFile(), "utf8"));
  assert.equal(rec.agent, "claude");
  assert.equal(rec.session, "38901f92-709d-4ea2-8cde-5ad0fde75f3d");
  assert.equal(rec.agent_pid, 4242);
});

test("claude session file for another pid or a non-interactive kind is ignored", () => {
  canGet("t12", { pid: 4242, argv: ["claude"], cwd: "/proj", name: "claude" });
  claudeSession(4242, { pid: 9999, sessionId: "S", kind: "interactive" });
  adopt();
  assert.equal(existsSync(recordFile()), false);
  claudeSession(4242, { pid: 4242, sessionId: "S", kind: "print" });
  adopt();
  assert.equal(existsSync(recordFile()), false);
});

test("never overwrites an existing record", () => {
  mkdirSync(stateDir("C1"), { recursive: true });
  writeFileSync(recordFile(), JSON.stringify({ agent: "claude", session: "OLD" }));
  canGet("t12", { pid: 4242, argv: ["claude"], cwd: "/proj", name: "claude" });
  claudeSession(4242, { pid: 4242, sessionId: "NEW", kind: "interactive" });
  adopt();
  assert.equal(JSON.parse(readFileSync(recordFile(), "utf8")).session, "OLD");
});

test("skips: no foreground, shell in front, print mode, other core, unsafe ids", () => {
  canGet("t12", null);
  adopt();
  canGet("t12", { pid: 999998, argv: ["/bin/zsh"], cwd: "/proj", name: "zsh" }, { pid: 999998 });
  adopt();
  canGet("t12", { pid: 4242, argv: ["claude", "-p", "hi"], cwd: "/proj", name: "claude" });
  claudeSession(4242, { pid: 4242, sessionId: "S", kind: "interactive" });
  adopt();
  canGet("t12", { pid: 4242, argv: ["claude"], cwd: "/proj", name: "claude" });
  adopt("C2");
  claudeSession(4242, { pid: 4242, sessionId: "bad\nid", kind: "interactive" });
  adopt();
  canGet("t12", { pid: 4242, argv: ["claude"], cwd: "/a\nb", name: "claude" });
  claudeSession(4242, { pid: 4242, sessionId: "S", kind: "interactive" });
  adopt();
  assert.equal(existsSync(recordFile()), false);
  assert.equal(existsSync(stateDir("C2")), false);
});

test("recorded argv starts with the agent's name, not its install path", () => {
  // codex via its node launcher: the session log is found through the launcher's pid.
  const pid = holding(rollout(S1));
  canGet("t12", { pid, argv: ["/Users/u/.nvm/versions/node/v22.22.0/bin/node", "/Users/u/.nvm/x/codex.js", "--model", "o3"], cwd: "/proj", name: "node" });
  adopt();
  assert.deepEqual(JSON.parse(readFileSync(recordFile(), "utf8")).argv, ["codex", "--model", "o3"]);
});
