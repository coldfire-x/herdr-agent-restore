// Pure helpers that add/remove our hook entries in agent settings JSON.
// No I/O and no Herdr imports: loaded by the mod and by node tests.

export const MARKER = "herdr-agent-restore";

const TIMEOUT = 10;

export const AGENT_HOOKS = {
  claude: { path: (home) => home + "/.claude/settings.json", shape: "nested", events: { SessionStart: "start", SessionEnd: "end" } },
  codex: { path: (home) => home + "/.codex/hooks.json", shape: "nested", events: { SessionStart: "start", SessionEnd: "end" } },
  agy: { path: (home) => home + "/.gemini/config/hooks.json", shape: "agy", events: { SessionStart: "start" } },
};

export function hookCommand(recordSh, agent, phase) {
  const quoted = "'" + String(recordSh).replaceAll("'", "'\\''") + "'";
  return `sh ${quoted} ${agent} ${phase} # ${MARKER}`;
}

const isOurs = (h) => typeof h?.command === "string" && h.command.includes(MARKER);
// JSON round trip, not structuredClone: Herdr runs mods on QuickJS, which lacks it.
const clone = (v) => (v == null ? {} : JSON.parse(JSON.stringify(v)));
const entry = (command) => ({ type: "command", command, timeout: TIMEOUT });

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const bad = (where) => new Error(`unexpected shape in hooks file: ${where}`);

export function installNested(json, events) {
  if (json != null && !isObj(json)) throw bad("top level is not an object");
  const out = clone(json);
  if (out.hooks !== undefined && !isObj(out.hooks)) throw bad("hooks is not an object");
  out.hooks ??= {};
  for (const [event, command] of Object.entries(events)) {
    const groups = out.hooks[event];
    if (groups !== undefined && !Array.isArray(groups)) throw bad(`hooks.${event} is not an array`);
    for (const g of groups ?? []) {
      if (!isObj(g)) throw bad(`hooks.${event} has a group that is not an object`);
      if (g.hooks !== undefined && !Array.isArray(g.hooks)) throw bad(`hooks.${event} group.hooks is not an array`);
    }
    // Replace our first handler in place, drop any further copies of ours.
    let placed = false;
    const kept = [];
    for (const g of groups ?? []) {
      if (!g.hooks?.some(isOurs)) { kept.push(g); continue; }
      const handlers = [];
      for (const h of g.hooks) {
        if (!isOurs(h)) handlers.push(h);
        else if (!placed) { handlers.push(entry(command)); placed = true; }
      }
      if (handlers.length) kept.push({ ...g, hooks: handlers });
    }
    if (!placed) kept.push({ hooks: [entry(command)] });
    out.hooks[event] = kept;
  }
  return out;
}

export function uninstallNested(json) {
  const out = clone(json);
  if (!out.hooks) return out;
  for (const [event, groups] of Object.entries(out.hooks)) {
    if (!Array.isArray(groups)) continue;
    const kept = [];
    for (const g of groups) {
      if (!Array.isArray(g?.hooks) || !g.hooks.some(isOurs)) { kept.push(g); continue; }
      const rest = g.hooks.filter((h) => !isOurs(h));
      if (rest.length) kept.push({ ...g, hooks: rest });
    }
    if (kept.length) out.hooks[event] = kept;
    else delete out.hooks[event];
  }
  if (Object.keys(out.hooks).length === 0) delete out.hooks;
  return out;
}

// agy: top-level keys are hook names; SessionStart is a flat list of handlers.
export function installAgy(json, events) {
  if (json != null && !isObj(json)) throw bad("top level is not an object");
  if (json?.["agent-restore"] !== undefined && !isObj(json["agent-restore"])) throw bad("agent-restore is not an object");
  const out = clone(json);
  const named = {};
  for (const [event, command] of Object.entries(events)) named[event] = [entry(command)];
  out["agent-restore"] = named;
  return out;
}

export function uninstallAgy(json) {
  const out = clone(json);
  for (const [name, events] of Object.entries(out)) {
    if (!events || typeof events !== "object") continue;
    for (const [event, handlers] of Object.entries(events)) {
      if (!Array.isArray(handlers)) continue;
      const kept = handlers.filter((h) => !isOurs(h));
      if (kept.length === handlers.length) continue;
      if (kept.length) events[event] = kept;
      else delete events[event];
    }
    if (Object.keys(events).length === 0) delete out[name];
  }
  return out;
}
