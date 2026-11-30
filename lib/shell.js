// POSIX shell quoting for a command line typed into a terminal.

// Bare words must not start with a character a shell expands (`=`, `~`, `%`, ...).
const SAFE = /^[A-Za-z0-9_./-][A-Za-z0-9_@%+=:,./-]*$/;

const CONTROL = /[\x00-\x1f\x7f]/;

export function quote(arg) {
  // Typed into a terminal: control characters would be keystrokes, not text.
  if (typeof arg !== "string" || CONTROL.test(arg)) throw new Error("unsafe word");
  const s = arg;
  return SAFE.test(s) ? s : "'" + s.replaceAll("'", "'\\''") + "'";
}

export function commandLine(argv) {
  return argv.map(quote).join(" ");
}
