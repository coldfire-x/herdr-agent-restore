import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { commandLine } from "../lib/shell.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const RECORD_PY = join(here, "../hook/record.py");
const RECORD_SH = join(here, "../hook/record.sh");
const PYTHON = execFileSync("sh", ["-c", "command -v python3"], { encoding: "utf8" }).trim();
const SYSTEM_PATH = "/usr/bin:/bin";

let home, hcDir, binDir, emptyBin;
const stateDir = (...p) => join(home, ".local/state/herdr-agent-restore", ...p);

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ar-record-"));
  hcDir = join(home, "hc");
  binDir = join(home, "bin");
  emptyBin = join(home, "empty-bin");
  for (const d of [hcDir, binDir, emptyBin]) mkdirSync(d);
  symlinkSync(join(here, "fake-hc"), join(binDir, "hc"));
  // Fake agent processes: /bin/sh started under an agent's name, so `ps` shows them as agents.
  for (const name of ["claude", "codex", "agy", "node"]) symlinkSync("/bin/sh", join(binDir, name));
  writeFileSync(join(hcDir, "status.json"), JSON.stringify({ core: { id: "C1", name: "main" } }));
  canGet("t12", { foreground: { pid: "__WRAPPER_PID__", argv: ["claude", "--model", "opus"], cwd: "/w", name: "claude" } });
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

// Canned `hc get <t> --json`. Unrelated pids are ones that cannot be ancestors.
function canGet(t, { foreground = null, pid = 999998, argv = ["/bin/zsh", "-l"] } = {}) {
  const info = { address: t, pid, created_ms: 1700000000000, argv, cwd: "/term", state: "running", foreground };
  writeFileSync(join(hcDir, `get-${t}.json`), JSON.stringify(info).replace(/"__WRAPPER_PID__"/g, "__WRAPPER_PID__"));
}

const REPORT_PID = 'echo $$ > "$FAKE_HC_DIR/wrapper.pid"';
const sh = (...lines) => [...lines, "exit $?"].join("; ");
// A fake agent process `<bin>/<name> -c <script> <name> <extra...>`, as a command line.
const agentCmd = (name, script, extra = []) => commandLine([join(binDir, name), "-c", script, name, ...extra]);
const recordCmd = (args, script = [PYTHON, RECORD_PY]) => commandLine([...script, ...args]);

// Runs the hook under a real process chain. By default: a fake agent process
// (named after the hook's agent) that reports its pid, then record.py as its child,
// so the parent walk of record.py meets it one level up.
function run(args, { stdin = {}, terminal = "t12", path = `${binDir}:${SYSTEM_PATH}`, script, chain, env: extraEnv = {} } = {}) {
  const name = ["claude", "codex", "agy"].includes(args[0]) ? args[0] : "claude";
  const command = chain ?? agentCmd(name, sh(REPORT_PID, recordCmd(args, script)));
  const env = { HOME: home, PATH: path, FAKE_HC_DIR: hcDir, HC_TERMINAL_ID: terminal, HC_TERMINAL_SOCKET: "/fake/core.sock", ...extraEnv };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  const r = spawnSync("/bin/sh", ["-c", sh(command)], {
    env, input: typeof stdin === "string" ? stdin : JSON.stringify(stdin), encoding: "utf8", timeout: 20000,
  });
  assert.equal(r.status, 0, r.stderr);
  return r;
}

const noErrors = () => assert.equal(existsSync(stateDir("errors.log")), false, "errors.log written");
const readRecord = (t = "t12") => JSON.parse(readFileSync(stateDir("C1", `${t}.json`), "utf8"));

test("writes record for foreground agent", () => {
  run(["claude", "start"], { stdin: { session_id: "S", cwd: "/proj" } });
  const rec = readRecord();
  const wrapperPid = Number(readFileSync(join(hcDir, "wrapper.pid"), "utf8"));
  assert.equal(rec.agent, "claude");
  assert.equal(rec.session, "S");
  assert.equal(rec.cwd, "/proj");
  assert.equal(rec.terminal, "t12");
  assert.equal(rec.core, "C1");
  assert.equal(rec.term_pid, 999998);
  assert.equal(rec.term_created_ms, 1700000000000);
  assert.equal(rec.agent_pid, wrapperPid);
  assert.deepEqual(rec.argv, ["claude", "--model", "opus"]);
  assert.equal(typeof rec.updated_ms, "number");
  assert.deepEqual(readdirSync(stateDir("C1")), ["t12.json"], "no temp files left");
  noErrors();
});

test("cwd falls back to the terminal's", () => {
  run(["claude", "start"], { stdin: { session_id: "S" } });
  assert.equal(readRecord().cwd, "/term");
});

test("terminal process match takes argv from hc", () => {
  canGet("t12", { foreground: null, pid: "__WRAPPER_PID__", argv: ["claude", "--model", "x"] });
  run(["claude", "start"], { stdin: { session_id: "S" } });
  const rec = readRecord();
  assert.equal(rec.agent_pid, rec.term_pid);
  assert.deepEqual(rec.argv, ["claude", "--model", "x"]);
});

test("terminal process match needs no other foreground", () => {
  canGet("t12", { foreground: { pid: 999999, argv: ["vim"], cwd: "/w", name: "vim" }, pid: "__WRAPPER_PID__", argv: ["claude"] });
  run(["claude", "start"], { stdin: { session_id: "S" } });
  assert.equal(existsSync(stateDir("C1", "t12.json")), false);
  noErrors();
});

test("nested print agent under a tool shell leaves the pane's record", () => {
  run(["claude", "start"], { stdin: { session_id: "OUTER" } });
  const before = readRecord();
  // outer claude (foreground) -> tool sh -> inner `claude -p hi` -> record.py
  const inner = agentCmd("claude", sh(recordCmd(["claude", "start"])), ["-p", "hi"]);
  const tool = commandLine(["/bin/sh", "-c", sh(inner)]);
  run(["claude", "start"], { stdin: { session_id: "INNER" }, chain: agentCmd("claude", sh(REPORT_PID, tool)) });
  assert.deepEqual(readRecord(), before);
  noErrors();
});

test("nested interactive agent under a tool shell is not the pane's agent", () => {
  const inner = agentCmd("claude", sh(recordCmd(["claude", "start"])));
  const tool = commandLine(["/bin/sh", "-c", sh(inner)]);
  run(["claude", "start"], { stdin: { session_id: "INNER" }, chain: agentCmd("claude", sh(REPORT_PID, tool)) });
  assert.equal(existsSync(stateDir("C1", "t12.json")), false);
});

test("agent exec'd directly by another foreground agent leaves the pane's record", () => {
  run(["claude", "start"], { stdin: { session_id: "OUTER" } });
  const before = readRecord();
  // claude (foreground) -> interactive codex, no tool shell between -> record.py codex start
  const inner = agentCmd("codex", sh(recordCmd(["codex", "start"])));
  run(["codex", "start"], { stdin: { session_id: "INNER" }, chain: agentCmd("claude", sh(REPORT_PID, inner)) });
  assert.deepEqual(readRecord(), before);
  noErrors();
});

test("hook whose agent isn't the process above it records nothing", () => {
  run(["codex", "start"], { stdin: { session_id: "X" }, chain: agentCmd("claude", sh(REPORT_PID, recordCmd(["codex", "start"]))) });
  assert.equal(existsSync(stateDir("C1", "t12.json")), false);
  noErrors();
});

test("native codex under its node launcher is recorded", () => {
  // `node <dir>/codex` (foreground, reports its pid) -> native `codex` -> record.py
  mkdirSync(join(home, "npm"));
  const launcher = join(home, "npm", "codex");
  writeFileSync(launcher, [REPORT_PID, agentCmd("codex", sh(recordCmd(["codex", "start"]))), "exit $?", ""].join("\n"));
  canGet("t12", { foreground: { pid: "__WRAPPER_PID__", argv: ["node", launcher, "--no-daemon"], cwd: "/w", name: "node" } });
  run(["codex", "start"], { stdin: { session_id: "X" }, chain: commandLine([join(binDir, "node"), launcher]) });
  const rec = readRecord();
  assert.equal(rec.session, "X");
  assert.equal(rec.agent_pid, Number(readFileSync(join(hcDir, "wrapper.pid"), "utf8")));
  assert.deepEqual(rec.argv, ["node", launcher, "--no-daemon"]);
});

test("print mode seen by ps is skipped", () => {
  run(["claude", "start"], { stdin: { session_id: "S" }, chain: agentCmd("claude", sh(REPORT_PID, recordCmd(["claude", "start"])), ["-p", "hi"]) });
  assert.equal(existsSync(stateDir("C1", "t12.json")), false);
  noErrors();
});

test("refuses unsafe session ids", () => {
  for (const id of ["a b", "x\u001b[2J", "$(id)", "a;b", "abc\n"]) {
    run(["claude", "start"], { stdin: { session_id: id } });
    assert.equal(existsSync(stateDir("C1", "t12.json")), false, JSON.stringify(id));
  }
  assert.match(readFileSync(stateDir("errors.log"), "utf8"), /session/);
});

test("outside Herdr exits quietly", () => {
  for (const unset of ["HC_TERMINAL_ID", "HC_TERMINAL_SOCKET"]) {
    assert.equal(run(["claude", "start"], { stdin: { session_id: "S" }, env: { [unset]: undefined } }).stdout, "");
    assert.equal(run(["claude", "end"], { stdin: { session_id: "S" }, env: { [unset]: undefined } }).stdout, "");
    assert.equal(run(["agy", "start"], { stdin: { conversationId: "S" }, env: { [unset]: undefined } }).stdout.trim(), "{}");
  }
  assert.equal(existsSync(stateDir()), false, "nothing written, no errors.log");
});

test("skips process that is not the foreground", () => {
  canGet("t12", { foreground: { pid: 999999, argv: ["claude"], cwd: "/w", name: "claude" } });
  run(["claude", "start"], { stdin: { session_id: "S" } });
  assert.equal(existsSync(stateDir("C1", "t12.json")), false);
  noErrors();
});

test("skips print mode", () => {
  canGet("t12", { foreground: { pid: "__WRAPPER_PID__", argv: ["claude", "-p", "hi"], cwd: "/w", name: "claude" } });
  run(["claude", "start"], { stdin: { session_id: "S" } });
  assert.equal(existsSync(stateDir("C1", "t12.json")), false);
  noErrors();
});

test("skips codex exec", () => {
  canGet("t12", { foreground: { pid: "__WRAPPER_PID__", argv: ["node", "/x/codex", "exec", "hi"], cwd: "/w", name: "codex" } });
  run(["codex", "start"], { stdin: { session_id: "S" } });
  assert.equal(existsSync(stateDir("C1", "t12.json")), false);
  noErrors();
});

test("each terminal keeps its own record", () => {
  canGet("t13", { foreground: { pid: "__WRAPPER_PID__", argv: ["claude"], cwd: "/w", name: "claude" } });
  run(["claude", "start"], { stdin: { session_id: "S12", cwd: "/same" }, terminal: "t12" });
  run(["claude", "start"], { stdin: { session_id: "S13", cwd: "/same" }, terminal: "t13" });
  assert.equal(readRecord("t12").session, "S12");
  assert.equal(readRecord("t13").session, "S13");
});

test("agy uses conversationId", () => {
  canGet("t12", { foreground: { pid: "__WRAPPER_PID__", argv: ["agy"], cwd: "/w", name: "agy" } });
  run(["agy", "start"], { stdin: { conversationId: "A1", cwd: "/p" } });
  assert.equal(readRecord().session, "A1");
  assert.equal(readRecord().agent, "agy");
});

test("claude logout deletes its record", () => {
  run(["claude", "start"], { stdin: { session_id: "S" } });
  run(["claude", "end"], { stdin: { session_id: "S", reason: "logout" } });
  assert.equal(existsSync(stateDir("C1", "t12.json")), false);
  noErrors();
});

test("claude killed (reason other) keeps its record", () => {
  run(["claude", "start"], { stdin: { session_id: "S" } });
  run(["claude", "end"], { stdin: { session_id: "S", reason: "other" } });
  assert.equal(readRecord().session, "S");
  run(["claude", "end"], { stdin: { session_id: "S", reason: "prompt_input_exit" } });
  assert.equal(existsSync(stateDir("C1", "t12.json")), false);
  noErrors();
});

test("end deletes only same session", () => {
  run(["claude", "start"], { stdin: { session_id: "S" } });
  run(["claude", "end"], { stdin: { session_id: "S2" } });
  assert.equal(readRecord().session, "S");
  run(["claude", "end"], { stdin: { session_id: "S" } });
  assert.equal(existsSync(stateDir("C1", "t12.json")), false);
  noErrors();
});

test("stdout rules", () => {
  assert.equal(run(["claude", "start"], { stdin: { session_id: "S" } }).stdout, "");
  assert.equal(run(["codex", "start"], { stdin: { session_id: "S" } }).stdout, "");
  assert.equal(run(["agy", "start"], { stdin: { conversationId: "S" } }).stdout.trim(), "{}");
  const noHc = `${emptyBin}:${SYSTEM_PATH}`;
  assert.equal(run(["claude", "start"], { stdin: { session_id: "S" }, path: noHc }).stdout, "");
  assert.equal(run(["codex", "end"], { stdin: { session_id: "S" }, path: noHc }).stdout, "");
  assert.equal(run(["agy", "start"], { stdin: { conversationId: "S" }, path: noHc }).stdout.trim(), "{}");
  assert.equal(run(["claude", "start"], { stdin: "not json", path: noHc }).stdout, "");
  assert.match(readFileSync(stateDir("errors.log"), "utf8"), /hc/);
});

test("errors log keeps the last 200 lines", () => {
  mkdirSync(stateDir(), { recursive: true });
  writeFileSync(stateDir("errors.log"), Array.from({ length: 250 }, (_, i) => `old ${i}\n`).join(""));
  run(["claude", "start"], { stdin: { session_id: "S" }, path: `${emptyBin}:${SYSTEM_PATH}` });
  const lines = readFileSync(stateDir("errors.log"), "utf8").trimEnd().split("\n");
  assert.equal(lines.length, 200);
  assert.equal(lines[0], "old 51");
  assert.match(lines[199], /claude start: .*hc/);
});

test("record.sh runs record.py", () => {
  canGet("t12", { foreground: { pid: "__WRAPPER_PID__", argv: ["agy"], cwd: "/w", name: "agy" } });
  const r = run(["agy", "start"], { stdin: { conversationId: "A1" }, script: ["/bin/sh", RECORD_SH] });
  assert.equal(r.stdout.trim(), "{}");
  assert.equal(readRecord().session, "A1");
});

test("record.sh without python3 still answers agy", () => {
  // /bin/sh resolves `python3` through PATH; an empty PATH dir hides it.
  const r = run(["agy", "start"], { script: ["/bin/sh", RECORD_SH], path: emptyBin });
  assert.equal(r.stdout.trim(), "{}");
  assert.equal(run(["claude", "start"], { script: ["/bin/sh", RECORD_SH], path: emptyBin }).stdout, "");
});

test("list, touch and drop", () => {
  run(["claude", "start"], { stdin: { session_id: "S" } });
  const list = () => JSON.parse(run(["list", "C1"]).stdout);
  assert.deepEqual(list().map((r) => r.session), ["S"]);
  run(["touch", "C1", "t12", "4242", "4343"]);
  assert.equal(readRecord().term_pid, 4242);
  assert.equal(readRecord().agent_pid, 4343);
  assert.equal(readRecord().session, "S");
  run(["drop", "C1", "t12"]);
  assert.deepEqual(list(), []);
  assert.deepEqual(JSON.parse(run(["list", "nope"]).stdout), []);
});

test("names with a trailing newline are refused", () => {
  const r = spawnSync(PYTHON, [RECORD_PY, "list", "C1\n"], { env: { HOME: home, PATH: SYSTEM_PATH }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
  assert.match(readFileSync(stateDir("errors.log"), "utf8"), /unsafe name/);
});
