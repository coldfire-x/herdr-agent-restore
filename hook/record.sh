#!/bin/sh
# herdr-agent-restore: agent SessionStart/SessionEnd hook. See record.py.
if command -v python3 >/dev/null 2>&1; then
  exec python3 "$(dirname "$0")/record.py" "$@"
fi
# agy wants a JSON object on stdout; the others want nothing.
[ "$1" = agy ] && printf '{}\n'
exit 0
