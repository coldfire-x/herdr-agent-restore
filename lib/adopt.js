// Which terminals run an agent the hooks never recorded (started before the
// hooks were installed, or while Codex hadn't trusted them): `record.py adopt`
// then reads that agent's session id from the agent's own files.

export const ADOPT_RETRY_MS = 60_000;
const ADOPTABLE = new Set(["claude", "codex"]);

const program = (word) => String(word).split("/").pop().replace(/\.(m|c)?js$/, "");

/** "claude" | "codex" for an agent's argv (also `node …/codex.js`), else null. */
export function agentOf(argv) {
  if (!Array.isArray(argv) || !argv.length) return null;
  let name = program(argv[0]);
  if (name === "node" && argv.length > 1) name = program(argv[1]);
  return ADOPTABLE.has(name) ? name : null;
}

/**
 * terms: Map<address, {state, pid, foreground: {pid, argv} | null}>; paned: Set<address>;
 * recorded: Set<address> with a record; tried: Map<"t:agentPid", ms>, updated here.
 * Returns the terminals to try now.
 */
export function adoptCandidates(terms, paned, recorded, tried, now) {
  const out = [];
  for (const [terminal, t] of terms) {
    const fg = t.foreground;
    if (t.state !== "live" || !paned.has(terminal) || recorded.has(terminal)) continue;
    if (!fg || fg.pid === t.pid || !agentOf(fg.argv)) continue;
    const key = `${terminal}:${fg.pid}`;
    const last = tried.get(key);
    if (last !== undefined && now - last < ADOPT_RETRY_MS) continue;
    tried.set(key, now);
    out.push(terminal);
  }
  return out;
}
