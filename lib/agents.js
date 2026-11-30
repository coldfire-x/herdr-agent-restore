// Builds the resume command for a recorded agent session: the agent's name,
// the flags from its original argv worth keeping, and the session to resume.

export const KEEP = {
  claude: {
    value: ["--model", "--permission-mode", "--settings", "--add-dir", "--mcp-config", "--agent", "--effort", "--fallback-model"],
    bool: ["--dangerously-skip-permissions", "--verbose", "--ide", "--chrome"],
  },
  codex: {
    value: ["-m", "--model", "-p", "--profile", "-c", "--config", "-s", "--sandbox", "-a", "--ask-for-approval",
      "--add-dir", "--enable", "--disable", "--local-provider"],
    bool: ["--dangerously-bypass-approvals-and-sandbox", "--search", "--approve-for-me", "--oss", "--no-alt-screen"],
  },
  agy: {
    value: ["--model", "--mode", "--effort", "--agent", "--add-dir", "--settings", "--project"],
    bool: ["--dangerously-skip-permissions", "--sandbox"],
  },
};

// Flags dropped together with their value (the value could look like a kept flag).
const DROP_WITH_VALUE = { claude: [], codex: [], agy: ["-i", "--prompt-interactive"] };

// The command is typed into a terminal: refuse anything that could do more than resume.
export const SESSION_ID = /^[A-Za-z0-9._-]+$/;
const CONTROL = /[\x00-\x1f\x7f]/;

const basename = (p) => String(p).split("/").pop();

function keptFlags(agent, args) {
  const { value, bool } = KEEP[agent];
  const kept = [];
  for (let i = 0; i < args.length; i++) {
    const arg = String(args[i]);
    const eq = arg.indexOf("=");
    const name = arg.startsWith("--") && eq > 0 ? arg.slice(0, eq) : arg;
    if (DROP_WITH_VALUE[agent].includes(name)) {
      if (name === arg) i++;
    } else if (value.includes(name)) {
      if (name !== arg) kept.push(arg);
      else if (i + 1 < args.length) kept.push(arg, String(args[++i]));
    } else if (bool.includes(arg)) {
      kept.push(arg);
    }
  }
  return kept;
}

// Returns null when the record is unsafe to type (odd session id, control characters).
export function resumeCommand({ agent, session, argv }) {
  if (!KEEP[agent]) throw new Error(`unknown agent: ${agent}`);
  if (typeof session !== "string" || !SESSION_ID.test(session)) return null;
  const words = Array.isArray(argv) ? argv : [];
  const at = words.findIndex((w) => basename(w) === agent);
  const kept = keptFlags(agent, words.slice(at + 1));
  if (kept.some((w) => CONTROL.test(w))) return null;
  if (agent === "claude") return ["claude", ...kept, "--resume", session];
  if (agent === "codex") return ["codex", "resume", "--no-daemon", ...kept, session];
  return ["agy", ...kept, "--conversation", session];
}
