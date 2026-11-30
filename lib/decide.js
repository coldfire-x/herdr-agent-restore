// Pure restore decisions: which recorded sessions to resume in which terminal,
// and which records to forget. The caller never passes an empty `terms`.
// `sent` holds `<terminal>:<shell pid>` for shells already typed into: never
// type twice into the same shell, but do resume again after a later revival.
import { resumeCommand } from "./agents.js";
import { commandLine, quote } from "./shell.js";

export function decide(records, terms, paned, sent) {
  const resume = [];
  const drop = [];
  for (const rec of records) {
    const term = terms.get(rec.terminal);
    if (!term) { drop.push(rec.terminal); continue; }
    const argv = resumeCommand(rec);
    if (!argv || typeof rec.cwd !== "string" || rec.cwd === "" || /[\x00-\x1f\x7f]/.test(rec.cwd)) { drop.push(rec.terminal); continue; }
    const fg = term.foreground;
    if (term.pid === rec.term_pid) {
      // Same shell as when recorded: the agent is gone once it is no longer in front.
      if (fg?.pid !== rec.agent_pid) drop.push(rec.terminal);
      continue;
    }
    // Revived (new pid; created_ms is kept by Herdr, so it is not compared).
    if (term.state !== "live" || !paned.has(rec.terminal)) continue;
    if (fg && fg.pid !== term.pid) continue;
    if (sent.has(`${rec.terminal}:${term.pid}`)) continue;
    try {
      const cd = rec.cwd !== term.cwd ? `cd ${quote(rec.cwd)} && ` : "";
      resume.push({ terminal: rec.terminal, line: cd + commandLine(argv) });
    } catch {
      drop.push(rec.terminal); // unsafe word (e.g. control characters in the folder)
    }
  }
  return { resume, drop };
}
