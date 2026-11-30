// agent-restore: puts Claude/Codex/agy sessions back in their panes after the
// core, the app or the computer restarts. Invisible: kept alive by a floating
// block in a personal layout (see README.md); the view draws nothing.

import { View, div } from "gpui-kit";
import { exec, hc, home, appHome, checking, readTextFile, writeTextFile, terminals, panes, spaces, machines, notify, nextCommand } from "herdr";
import { AGENT_HOOKS, hookCommand, installNested, installAgy, uninstallNested, uninstallAgy } from "./lib/hookfiles.js";
import { newState, notReady, plan, sendResult, onConfirm, takeBatch, outcome } from "./lib/pass.js";
import { adoptCandidates } from "./lib/adopt.js";
import { APPEND_LOG } from "./lib/log.js";

const TICK_MS = 3000;
const CONFIRM_MS = 20000;
const SEND_TIMEOUT_MS = 10000;
const TITLE = "Agent restore";

const realAppHome = () => home() + "/.config/herdr-app";
// The hook command always names the real install path, so it stays stable.
const recordSh = () => realAppHome() + "/mods/agent-restore/hook/record.sh";
const recordPy = () => appHome() + "/mods/agent-restore/hook/record.py";
const stateDir = () => home() + "/.local/state/herdr-agent-restore";
const dirname = (p) => p.slice(0, p.lastIndexOf("/"));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function logError(message) {
  try {
    const line = `${new Date().toISOString().slice(0, 19)} mod: ${message}`.replace(/\n/g, " ");
    await exec("sh", ["-c", APPEND_LOG, "sh", stateDir(), line]);
  } catch {
    console.log(`agent-restore: ${message}`);
  }
}

async function fileExists(path) {
  try {
    return (await exec("test", ["-f", path])).code === 0;
  } catch {
    return false;
  }
}

async function folderExists(path) {
  try {
    return (await exec("test", ["-d", path])).code === 0;
  } catch {
    return false;
  }
}

// Reads and parses an agent's hooks file. Returns {path, text, json} or null
// (agent not installed, or a file we must leave alone: the user is told).
async function readHooks(agent) {
  const path = AGENT_HOOKS[agent].path(home());
  if (!(await folderExists(dirname(path)))) return null;
  const text = await readTextFile(path);
  if (text === null) return { path, text, json: null };
  try {
    return { path, text, json: JSON.parse(text) };
  } catch {
    notify({ title: TITLE, body: `Couldn't read ${path} (not valid JSON): left it alone.`, level: "warning" });
    return null;
  }
}

async function writeHooks({ path, text }, next) {
  if (text !== null) {
    const bak = path + ".agent-restore.bak";
    try {
      await writeTextFile(bak, text, null);
    } catch (e) {
      // Already backed up on an earlier run: keep the first backup.
      if ((await readTextFile(bak)) === null) throw e;
    }
  }
  await writeTextFile(path, JSON.stringify(next, null, 2) + "\n", text);
}

// Makes each installed agent's settings run our hook. Returns the agents changed.
async function installHooks() {
  const changed = [];
  for (const [agent, spec] of Object.entries(AGENT_HOOKS)) {
    try {
      const file = await readHooks(agent);
      if (!file) continue;
      const events = {};
      for (const [event, phase] of Object.entries(spec.events)) events[event] = hookCommand(recordSh(), agent, phase);
      let next;
      try {
        next = spec.shape === "agy" ? installAgy(file.json, events) : installNested(file.json, events);
      } catch (e) {
        notify({ title: TITLE, body: `Left ${file.path} alone: ${e.message}`, level: "warning" });
        await logError(`install ${agent}: left ${file.path} alone: ${e?.message ?? e}`);
        continue;
      }
      if (file.json !== null && same(next, file.json)) continue;
      await writeHooks(file, next);
      changed.push(agent);
    } catch (e) {
      notify({ title: TITLE, body: `Couldn't set up the ${agent} hook: ${e?.message ?? e}`, level: "warning" });
      await logError(`install ${agent}: ${e?.message ?? e}`);
    }
  }
  return changed;
}

async function uninstallHooks() {
  const failed = [];
  for (const [agent, spec] of Object.entries(AGENT_HOOKS)) {
    try {
      const file = await readHooks(agent);
      if (!file || file.json === null) continue;
      const next = spec.shape === "agy" ? uninstallAgy(file.json) : uninstallNested(file.json);
      if (same(next, file.json)) continue;
      await writeTextFile(file.path, JSON.stringify(next, null, 2) + "\n", file.text);
    } catch (e) {
      failed.push(agent);
      await logError(`uninstall ${agent}: ${e?.message ?? e}`);
    }
  }
  return failed;
}

function tabName(terminal) {
  const tab = panes().find((p) => p.terminal === terminal)?.tab;
  for (const s of spaces()) {
    const t = s.tabs.find((t) => t.id === tab);
    if (t) return t.name;
  }
  return terminal;
}

export default class AgentRestore extends View {
  init(_props, cx) {
    if (checking()) return;
    this.real = appHome() === realAppHome();
    this.enabled = this.real; // a test home opts in with agent-restore.test (see README)
    this.core = null;
    this.busy = false;
    this.state = newState();
    this.adoptTried = new Map();
    this.confirm = null;

    if (this.real) {
      cx.spawn(async () => {
        const changed = await installHooks();
        if (changed.includes("codex")) notify({ title: TITLE, body: "Codex will ask once to trust the new hook.", level: "info" });
      });
    } else {
      cx.spawn(async () => {
        this.enabled = await fileExists(appHome() + "/agent-restore.test");
      });
    }
    cx.timer.every(TICK_MS, (cx) => this.tick(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "uninstall") await this.uninstall();
        cx.notify(); // ends this loop once a newer build of the mod has replaced it
      }
    });
  }

  async uninstall() {
    if (!this.real) {
      notify({ title: TITLE, body: "Not the real app home: hooks left alone.", level: "info" });
      return;
    }
    const failed = await uninstallHooks();
    if (failed.length) notify({ title: TITLE, body: `Couldn't remove the hook for ${failed.join(", ")}.`, level: "warning" });
    else notify({ title: TITLE, body: "Hooks removed. Delete the mod link to finish.", level: "success" });
  }

  tick(cx) {
    if (this.busy || !this.enabled) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        await this.pass(cx);
      } catch (e) {
        await logError(`pass: ${e?.message ?? e}`);
      } finally {
        this.busy = false;
      }
    });
  }

  async coreId() {
    if (!this.core) {
      const r = await hc(["server", "status", "--json"]);
      if (r.code !== 0) throw new Error(`hc server status failed: ${r.stderr.trim()}`);
      this.core = JSON.parse(r.stdout).core.id;
    }
    return this.core;
  }

  // Clears the input line, then types a resume line. False when it didn't go out (logged).
  async send(terminal, line) {
    for (const args of [["keys", terminal, "ctrl+u"], ["send", terminal, line]]) {
      try {
        const r = await exec("hc", args, { timeout: SEND_TIMEOUT_MS });
        if (r.code === 0) continue;
        await logError(`hc ${args[0]} ${terminal} failed (${r.code}): ${r.stderr.trim()}`);
      } catch (e) {
        await logError(`hc ${args[0]} ${terminal} failed: ${e?.message ?? e}`);
      }
      return false;
    }
    return true;
  }

  // Only decide once this computer's core has been read: terminals() spans every
  // machine, and right after a start it is empty or holds only remote ones.
  localTerminals() {
    if (machines().find((m) => m.name === null)?.layout !== "ready") return [];
    return terminals().filter((t) => !String(t.address).includes("/"));
  }

  async pass(cx) {
    if (!this.localTerminals().length) {
      notReady(this.state);
      return;
    }
    const core = await this.coreId();
    const r = await exec("python3", [recordPy(), "list", core]);
    if (r.code !== 0) {
      await logError(`record.py list failed (${r.code}): ${r.stderr.trim()}`);
      return;
    }
    const records = JSON.parse(r.stdout || "[]");

    const all = this.localTerminals();
    if (!all.length) {
      notReady(this.state);
      return;
    }
    const terms = new Map(all.map((t) => [t.address, { state: t.state, pid: t.pid, created_ms: t.created_ms, cwd: t.cwd, foreground: t.foreground ?? null }]));
    const paned = new Set(panes().map((p) => p.terminal).filter(Boolean));

    // Agents the hooks never recorded (running since before install, or Codex
    // before it trusted the hook): record them from their own session files.
    const recorded = new Set(records.map((rec) => rec.terminal));
    for (const terminal of adoptCandidates(terms, paned, recorded, this.adoptTried, Date.now())) {
      const a = await exec("python3", [recordPy(), "adopt", core, terminal]);
      if (a.code !== 0) await logError(`record.py adopt ${terminal} failed (${a.code}): ${a.stderr.trim()}`);
    }
    if (!records.length) return;
    const { resume, drop } = plan(this.state, records, terms, paned, Date.now());
    for (const terminal of drop) await exec("python3", [recordPy(), "drop", core, terminal]);

    let settled = false;
    for (const item of resume) {
      if (sendResult(this.state, item, await this.send(item.terminal, item.line)) !== "retry") settled = true;
    }
    if (settled) this.armConfirm(cx, core);
  }

  // Confirms 20 s after the batch's last send.
  armConfirm(cx, core) {
    this.confirm?.cancel();
    this.confirm = cx.timer.after(CONFIRM_MS, (cx) => {
      this.confirm = null;
      const action = onConfirm(this.state, this.localTerminals().length > 0);
      if (action === "wait") return this.armConfirm(cx, core);
      const { batch, failed } = takeBatch(this.state);
      // Not ready after the waits: the list can't tell what started, so judge nothing.
      const result = outcome(action === "report" ? batch : [], failed, terminals());
      cx.spawn(async () => this.report(core, result).catch((e) => logError(`confirm: ${e?.message ?? e}`)));
    });
  }

  async report(core, { restored, touch, drop, failures }) {
    for (const { terminal, term_pid, agent_pid } of touch) await exec("python3", [recordPy(), "touch", core, terminal, String(term_pid), String(agent_pid)]);
    for (const terminal of drop) await exec("python3", [recordPy(), "drop", core, terminal]);
    if (!restored && !failures.length) return;
    const n = { title: `Restored ${restored} agent session${restored === 1 ? "" : "s"}`, level: "success" };
    if (failures.length) Object.assign(n, { body: failures.map((f) => `${f.agent} in ${tabName(f.terminal)}: ${f.why}`).join("\n"), level: "warning" });
    notify(n);
  }

  render() {
    return div();
  }
}
