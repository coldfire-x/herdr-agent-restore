// Appends a line to <dir>/errors.log and keeps its last LOG_LINES lines (like
// hook/record.py). Run as `sh -c APPEND_LOG sh <dir> <line>`.
export const LOG_LINES = 200;

export const APPEND_LOG = [
  'mkdir -p "$1"',
  'printf "%s\\n" "$2" >> "$1/errors.log"',
  `tail -n ${LOG_LINES} "$1/errors.log" > "$1/.errors.log.tmp"`,
  'mv "$1/.errors.log.tmp" "$1/errors.log"',
].join(" && ");
