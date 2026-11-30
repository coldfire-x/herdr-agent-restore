"""Record which terminal an agent session runs in, for herdr-agent-restore.

Hook use (stdin = the agent's hook JSON):
    record.py <agent> start   write ~/.local/state/herdr-agent-restore/<core>/<terminal>.json
    record.py <agent> end     delete it if it holds this session
Mod use:
    record.py list <core>                                  print a JSON array of records
    record.py drop <core> <terminal>                       delete a record
    record.py touch <core> <terminal> <term_pid> <agent_pid>  update a record's pids
    record.py adopt <core> <terminal>                      record an agent already running there

Always exits 0. Prints `{}` for agy (its hooks need a JSON object), nothing
otherwise. Errors go to errors.log in the state folder (last 200 lines).
Standard library only.
"""

import json
import os
import re
import subprocess
import sys
import tempfile
import time

AGENTS = ("claude", "codex", "agy")
HC_BUDGET_S = 5.0
MAX_PARENT_LEVELS = 8
LOG_LINES = 200
SAFE_NAME = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.-]*$")
SESSION_ID = re.compile(r"^[A-Za-z0-9._-]+$")

STATE_DIR = os.path.join(os.path.expanduser("~"), ".local", "state", "herdr-agent-restore")
DEADLINE = time.monotonic() + HC_BUDGET_S


def log_error(message):
    try:
        os.makedirs(STATE_DIR, exist_ok=True)
        path = os.path.join(STATE_DIR, "errors.log")
        try:
            with open(path, encoding="utf-8", errors="replace") as f:
                lines = f.read().splitlines()
        except FileNotFoundError:
            lines = []
        stamp = time.strftime("%Y-%m-%dT%H:%M:%S")
        lines.append(f"{stamp} {' '.join(sys.argv[1:3])}: {message}".replace("\n", " "))
        write_atomic(path, "\n".join(lines[-LOG_LINES:]) + "\n")
    except Exception:
        pass


def write_atomic(path, text):
    folder = os.path.dirname(path)
    os.makedirs(folder, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=folder, prefix=".tmp-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def record_path(core, terminal):
    for name in (core, terminal):
        if not isinstance(name, str) or not SAFE_NAME.fullmatch(name):
            raise ValueError(f"unsafe name: {name!r}")
    return os.path.join(STATE_DIR, core, terminal + ".json")


def hc_json(*args):
    remaining = DEADLINE - time.monotonic()
    if remaining <= 0:
        raise TimeoutError("hc time budget spent")
    env = dict(os.environ)
    # hc reads its socket from HC_SOCKET; an agent's terminal provides HC_TERMINAL_SOCKET.
    # Called by the mod (adopt) there is none: hc then uses the app's own core.
    if os.environ.get("HC_TERMINAL_SOCKET"):
        env["HC_SOCKET"] = os.environ["HC_TERMINAL_SOCKET"]
    out = subprocess.run(
        ["hc", *args, "--json"], env=env, stdin=subprocess.DEVNULL,
        capture_output=True, text=True, timeout=remaining, check=True,
    )
    return json.loads(out.stdout)


def ps_line(pid):
    """Return (ppid, words of `ps -o args=`) for pid, or (0, []) if it is gone.

    The words are only used to recognise agent processes and print mode: ps
    text loses argument boundaries, so it never becomes a recorded argv.
    """
    out = subprocess.run(
        ["ps", "-o", "ppid=,args=", "-p", str(pid)], stdin=subprocess.DEVNULL,
        capture_output=True, text=True, timeout=HC_BUDGET_S,
    ).stdout.strip()
    ppid, _, args = out.partition(" ")
    try:
        return int(ppid), args.split()
    except ValueError:
        return 0, []


def program(word):
    name = os.path.basename(word)
    for ext in (".js", ".mjs", ".cjs"):
        if name.endswith(ext):
            return name[: -len(ext)]
    return name


def agent_of(words):
    """The agent a process runs: `claude …`, `codex …`, `agy …`, or `node …/codex …`; else None."""
    if not words:
        return None
    if program(words[0]) in AGENTS:
        return program(words[0])
    if program(words[0]) == "node" and len(words) > 1 and program(words[1]) in AGENTS:
        return program(words[1])
    return None


def is_agent_process(words):
    return agent_of(words) is not None


def agent_run():
    """The nearest agent process above this hook, then the agent processes
    directly above it (launchers such as `node …/codex`), innermost first.
    A non-agent process (e.g. an agent's tool shell) ends the run."""
    run = []
    pid = os.getppid()
    for _ in range(MAX_PARENT_LEVELS):
        if pid <= 1:
            break
        ppid, words = ps_line(pid)
        if is_agent_process(words):
            run.append((pid, words))
        elif run:
            break
        pid = ppid
    return run


def find_agent(agent, info):
    """Match the hook's agent run against the terminal: its foreground process,
    or the terminal's own process when nothing else is in front. Every process
    from the hook up to the matched one must be the hook's own agent (an agent
    started directly by another agent is not the pane's agent).

    Returns (agent_pid, argv from hc, innermost agent's ps words) or None.
    """
    run = agent_run()
    pids = [pid for pid, _ in run]
    foreground = info.get("foreground")
    term_pid = info.get("pid")
    if foreground and foreground.get("pid") in pids:
        pid, argv = foreground["pid"], foreground.get("argv")
    elif (not foreground or foreground.get("pid") == term_pid) and term_pid in pids:
        pid, argv = term_pid, info.get("argv")
    else:
        return None
    if any(agent_of(words) != agent for _, words in run[: pids.index(pid) + 1]):
        return None
    return pid, list(argv or []), run[0][1]


def canonical_argv(agent, argv):
    """argv with the agent's own name in front: `/…/node /…/codex.js -m x` -> `codex -m x`.

    Install paths change (node upgrades, reinstalls); the resume command uses
    the name anyway, so the record shouldn't hold the path.
    """
    words = [w for w in argv if isinstance(w, str)] if isinstance(argv, list) else []
    for i, w in enumerate(words):
        if program(w) == agent:
            return [agent, *words[i + 1:]]
    return [agent]


def is_interactive(agent, argv):
    if agent == "codex":
        return "exec" not in argv
    print_flags = {"-p", "--print"} | ({"--prompt"} if agent == "agy" else set())
    return not any(a in print_flags for a in argv)


def read_hook_input():
    try:
        data = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def session_of(agent, hook):
    return hook.get("conversationId" if agent == "agy" else "session_id")


def where_am_i():
    core = hc_json("server", "status")["core"]["id"]
    terminal = os.environ.get("HC_TERMINAL_ID", "")
    return core, terminal


def start(agent, hook):
    session = session_of(agent, hook)
    if not isinstance(session, str) or not SESSION_ID.fullmatch(session):
        raise ValueError(f"refusing session id {session!r}")
    core, terminal = where_am_i()
    path = record_path(core, terminal)
    info = hc_json("get", terminal)
    found = find_agent(agent, info)
    if not found:
        return
    agent_pid, argv, innermost = found
    if not (is_interactive(agent, innermost) and is_interactive(agent, argv)):
        return
    record = {
        "agent": agent,
        "session": session,
        "cwd": hook.get("cwd") or info.get("cwd"),
        "terminal": terminal,
        "core": core,
        "term_pid": info.get("pid"),
        "term_created_ms": info.get("created_ms"),
        "agent_pid": agent_pid,
        "argv": canonical_argv(agent, argv),
        "updated_ms": int(time.time() * 1000),
    }
    write_atomic(path, json.dumps(record))


def end(agent, hook):
    # Claude says "other" when it is killed (the core stopping, a shutdown): keep the record.
    if agent == "claude" and hook.get("reason") == "other":
        return
    session = session_of(agent, hook)
    core, terminal = where_am_i()
    path = record_path(core, terminal)
    try:
        with open(path, encoding="utf-8") as f:
            current = json.load(f)
    except FileNotFoundError:
        return
    if session and current.get("session") == session:
        os.unlink(path)


def list_records(core):
    folder = os.path.dirname(record_path(core, "x"))
    records = []
    try:
        names = sorted(os.listdir(folder))
    except FileNotFoundError:
        names = []
    for name in names:
        if name.startswith(".") or not name.endswith(".json"):
            continue
        try:
            with open(os.path.join(folder, name), encoding="utf-8") as f:
                records.append(json.load(f))
        except (OSError, ValueError) as e:
            log_error(f"skipping {name}: {e}")
    print(json.dumps(records))


def drop(core, terminal):
    try:
        os.unlink(record_path(core, terminal))
    except FileNotFoundError:
        pass


def touch(core, terminal, term_pid, agent_pid):
    path = record_path(core, terminal)
    with open(path, encoding="utf-8") as f:
        record = json.load(f)
    record["term_pid"] = int(term_pid)
    record["agent_pid"] = int(agent_pid)
    write_atomic(path, json.dumps(record))


CONTROL = re.compile(r"[\x00-\x1f\x7f]")
ROLLOUT = re.compile(r"/rollout-[0-9T-]+-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$")


def child_pids(pid):
    out = subprocess.run(["pgrep", "-P", str(pid)], stdin=subprocess.DEVNULL,
                         capture_output=True, text=True, timeout=HC_BUDGET_S).stdout
    return [int(p) for p in out.split() if p.isdigit()]


def codex_session(pid):
    """The one Codex session log the process (or its direct children) holds open, else None."""
    pids = [pid, *child_pids(pid)]
    out = subprocess.run(["lsof", "-Fn", "-p", ",".join(map(str, pids))], stdin=subprocess.DEVNULL,
                         capture_output=True, text=True, timeout=HC_BUDGET_S).stdout
    found = {m.group(1) for line in out.splitlines() if line.startswith("n") for m in [ROLLOUT.search(line)] if m}
    return found.pop() if len(found) == 1 else None


def claude_session(pid):
    """Claude Code writes ~/.claude/sessions/<pid>.json with the running session's id."""
    config = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".claude")
    try:
        with open(os.path.join(config, "sessions", f"{pid}.json"), encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or data.get("pid") != pid or data.get("kind", "interactive") != "interactive":
        return None
    return data.get("sessionId")


def adopt(core, terminal):
    """Record the agent already running in a terminal that has no record (mod use).

    Covers agents started before the hooks were installed, or while Codex hadn't
    trusted them yet. Never replaces a record: those belong to the hooks and to a
    pending restore.
    """
    path = record_path(core, terminal)
    if os.path.exists(path):
        return
    if hc_json("server", "status")["core"]["id"] != core:
        return
    info = hc_json("get", terminal)
    fg = info.get("foreground") or {}
    pid, argv = fg.get("pid"), fg.get("argv")
    if not isinstance(pid, int) or pid == info.get("pid") or not isinstance(argv, list):
        return
    agent = agent_of(argv)
    if agent not in ("claude", "codex") or not is_interactive(agent, argv):
        return
    session = claude_session(pid) if agent == "claude" else codex_session(pid)
    cwd = fg.get("cwd") or info.get("cwd")
    if not isinstance(session, str) or not SESSION_ID.fullmatch(session):
        return
    if not isinstance(cwd, str) or CONTROL.search(cwd):
        return
    record = {
        "agent": agent,
        "session": session,
        "cwd": cwd,
        "terminal": terminal,
        "core": core,
        "term_pid": info.get("pid"),
        "term_created_ms": info.get("created_ms"),
        "agent_pid": pid,
        "argv": canonical_argv(agent, argv),
        "updated_ms": int(time.time() * 1000),
        "adopted": True,
    }
    if not os.path.exists(path):
        write_atomic(path, json.dumps(record))


def main(args):
    if args[:1] == ["list"] and len(args) == 2:
        list_records(args[1])
    elif args[:1] == ["drop"] and len(args) == 3:
        drop(*args[1:])
    elif args[:1] == ["touch"] and len(args) == 5:
        touch(*args[1:])
    elif args[:1] == ["adopt"] and len(args) == 3:
        adopt(*args[1:])
    elif len(args) == 2 and args[0] in AGENTS and args[1] in ("start", "end"):
        # The hooks are global: agents running outside Herdr have nothing to record.
        if not (os.environ.get("HC_TERMINAL_ID") and os.environ.get("HC_TERMINAL_SOCKET")):
            return
        (start if args[1] == "start" else end)(args[0], read_hook_input())
    else:
        raise ValueError(f"bad arguments: {args}")


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except subprocess.CalledProcessError as e:
        log_error(f"{' '.join(e.cmd)} failed ({e.returncode}): {(e.stderr or '').strip()}")
    except Exception as e:
        log_error(f"{type(e).__name__}: {e}")
    finally:
        if sys.argv[1:2] == ["agy"]:
            print("{}")
        sys.stdout.flush()
    sys.exit(0)
