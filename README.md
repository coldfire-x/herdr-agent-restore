# agent-restore

A [Herdr](https://herdr.dev) mod that puts your Claude Code, Codex and agy
sessions back in their panes after herdr-core, the app or the computer
restarts.

## What it does

- On start it adds a small hook to each installed agent's global settings
  (`~/.claude/settings.json`, `~/.codex/hooks.json`,
  `~/.gemini/config/hooks.json`). The hook records which Herdr terminal each
  interactive session runs in. Your other hook entries are left alone, and the
  first change to each file is backed up as `<file>.agent-restore.bak`.
- When a terminal comes back with a new shell (the core restarted), the mod
  types the agent's resume command into it, e.g. `claude --resume <id>`,
  `codex resume --no-daemon <id>`, `agy --conversation <id>`, keeping the
  flags you started it with (model, permission mode, ...) and `cd`-ing back to
  its folder first if needed.
- Before typing it clears the shell's input line (Ctrl-U), so a half-typed
  command is never run together with the resume command.
- Claude and Codex sessions the hooks never saw (running since before you
  installed the mod, or started while Codex hadn't trusted the hook yet) are
  picked up from the agents' own files: Claude's `~/.claude/sessions/<pid>.json`,
  and the session log a running Codex keeps open. A terminal is only picked up
  when exactly one session matches, and an existing record is never replaced.
- An agent you quit yourself in a still-running shell is never resumed.
- About 20 seconds later it shows one notification: how many sessions came
  back, and which didn't start or couldn't be typed (after 3 tries).

It only works while a layout containing its floating block (step 2 below) is
shown. With another layout nothing is restored, and records of sessions you
quit meanwhile are not cleaned up.

## Install

1. Link the mod into Herdr's mods folder:

   ```sh
   git clone https://github.com/coldfire-x/herdr-agent-restore.git ~/src/herdr-agent-restore
   ln -s ~/src/herdr-agent-restore ~/.config/herdr-app/mods/agent-restore
   ```

2. The mod has no view; it runs while its hidden block is in the layout you
   use. The repo ships one: `layouts/agent-restore.json` is Herdr's `main`
   layout plus that block. Copy it (don't link it: Herdr writes to layout
   files) and switch to it:

   ```sh
   cp ~/src/herdr-agent-restore/layouts/agent-restore.json ~/.config/herdr-app/layouts/
   herdr-app do layout.switch '{"name":"agent-restore"}'
   ```

   Herdr shows the last layout you picked on every start, so this sticks.

   To keep a layout of your own instead, add the block to the root of that
   **personal** layout file `~/.config/herdr-app/layouts/<name>.json`:

   ```json
   "floating": [{"id":"agent-restore","content":{"mod":"agent-restore"},"edge":"bottom","align":"end"}]
   ```

   Herdr's own layouts (`main`, `terminals`, `win98`) can't be changed: clone
   one first with `herdr-app do layout.clone '{"name":"main","as":"my-main"}'`
   and edit the clone. Editing the file directly keeps your layout's clicks.

   Which panes come back is decided by each terminal's `hc` id, never by the
   layout: any layout with the block restores every pane.

3. Codex: only sessions started with `--no-daemon` can be restored (plain
   `codex` runs its sessions in a shared background server, outside the pane).
   Add this to your shell config:

   ```sh
   alias codex='codex --no-daemon'
   ```

   Codex hooks need `features.hooks` (on by default). The first time Codex
   runs after the hook is added it asks once to trust it, and again whenever
   the hook's path changes (e.g. from a repo path to the mod link).

Requires `python3` and Herdr's `hc` on the `PATH` your panes' shells see.

## Uninstall

In this order:

1. Command palette: **Agent restore: remove hooks** (the mod must be running).
2. Remove the `floating` entry from your layout.
3. Delete the link: `rm ~/.config/herdr-app/mods/agent-restore`.

The hooks point at the mod link. If you delete the link, or move the repo it
points to, without step 1, every Claude, Codex and agy session keeps running
a hook that fails (silently, harmlessly) until you remove our entries (marked
`# herdr-agent-restore`) from the agents' hook files by hand.

Uninstalling leaves the backups and the records; delete them with:

```sh
rm -f ~/.claude/settings.json.agent-restore.bak ~/.codex/hooks.json.agent-restore.bak \
  ~/.gemini/config/hooks.json.agent-restore.bak
rm -rf ~/.local/state/herdr-agent-restore
```

## Known gaps

- agy was never tested end to end (not signed in on the test machine). Its
  hooks file `~/.gemini/config/hooks.json` comes from agy's docs: expected to
  work, unverified.
- agy has no session-end hook: an agy session you quit while Herdr was closed
  may come back once.
- A Claude session ended by a signal (killed, or its terminal closed) reports
  the same end reason as a core stop, so its record is kept. If the mod isn't
  running at that time (the app is closed and you use `hc attach`, or a layout
  without the floating block is shown), it may be resumed once. Quitting
  Claude with Ctrl-C or Ctrl-D was not checked live.
- agy sessions are only recorded by agy's hook: an agy started before the mod
  was installed isn't picked up.
- The mod is usually installed as a symlink, and Herdr doesn't reload a mod
  edited through one: after updating it, switch layouts and back, or restart
  Herdr.

## State and errors

Records live in `~/.local/state/herdr-agent-restore/<core id>/<terminal>.json`.
Errors from the hook and the mod go to
`~/.local/state/herdr-agent-restore/errors.log`.

## Development

`npm test` runs the tests for `lib/` and `hook/`.

The mod restores only in the default app home (`~/.config/herdr-app`). A test
app home (`HERDR_APP_HOME`) opts in with an empty file
`$HERDR_APP_HOME/agent-restore.test`: without it a scratch app sharing your
core would type into your panes. Hooks are only installed from the default
home.

## Credits

`layouts/agent-restore.json` is derived from the `main` layout of
[Herdr](https://github.com/herdrdev/herdr-app), licensed under the Apache
License 2.0.
