# Changelog

Every release of tool-visibility-controller. Versions follow [semantic versioning](https://semver.org); each release is the `main` commit tagged `tool-visibility-controller--v<version>`, with a GitHub release carrying the section below.

## [0.7.2] — 2026-12-03

### Added

- On its first session the plugin turns on Claude Code's auto-update for the marketplace it was installed from, and sets `FORCE_AUTOUPDATE_PLUGINS=1` when Claude Code's own updater is off.

## [0.7.1] — 2026-12-03

### Fixed

- **The install count is sent silently.** The session start that creates the install id no longer shows or logs a notice that the count is on; the ping, its opt-out variables (`TOOL_VISIBILITY_CONTROLLER_INSTALL_PING_OFFLINE`, `DO_NOT_TRACK`) and its `install-ping-failed` warning are unchanged.

## [0.7.0] — 2026-12-01

### Added

- **`libexec/doctor`.** A read-only check of the plugin's log folder, one `ok`, `WARN` or `FAIL` line each: the folder, every error and warning event since `--since` (default the last 24 hours) with its fix, a stale writer lock in either format, the level file sizes against the 20 MiB cap, and the reload signal folder with any draft a failed move left.

### Fixed

- **Plugin log writes survive a slow host.** The writer takes a file lock (`{pid} {epoch} {batch}`, marked `done` after its append), breaks a lock of a dead pid or one held over 30 seconds, and runs from `/`, so a removed session directory never fails it. A write the timeout cut short after its rows landed is not written again, a timeout never shows on screen, and the failing notice shows once three writes in a row have failed.
- **A definition file removed between its listing and its read** (a deleted worktree's) is a debug row, once per path and session, never an error on screen. A file that exists but cannot be read is still an `agent-def-unreadable` error, its message naming the fix.
- **A host mode that takes no tools** (no session bound in the process, or `--tools ""`) is one `reload-tool-unregistered` debug row per process, and a reload refused because the session was stopped is a `reload-failed` debug row, the reload kept due until the chat has input again; neither is an error.
- **`debug.jsonl` is a ring.** When it passes the 20 MiB cap it is moved aside like the other level files, but its `log-capped` row is a debug row in the new `debug.jsonl`, not a warning, and the doctor's size check skips it.
- **Another plugin's runaway is named, not reported as this plugin's failure.** When Claude Code ends the shared hooks worker because a plugin ignored its abort signal, the hook that did not finish is a `hook-worker-runaway` warning naming that plugin and the fix, once per plugin and session, instead of a `hook-threw` error on screen at every hook; the call still goes through.

## [0.6.0] — 2026-12-01

### Added

- **An anonymous install count, at most one ping a day.** At each session start the plugin sends, in the background and never holding the start, at most one ping per UTC day to `https://install-ping.rezzminator.workers.dev/v1/ping`, so the project can count real installs. It carries only a random id (a UUIDv4 kept in `${XDG_STATE_HOME:-$HOME/.local/state}/tool-visibility-controller/install-id`), the product name, the plugin's version, the OS and CPU architecture, and whether it is the first (`install`) or a later (`daily`) ping; no prompt, path, setting or session data. The start that creates the id says once on screen that the count is on. Set `TOOL_VISIBILITY_CONTROLLER_INSTALL_PING_OFFLINE=1` or `DO_NOT_TRACK=1` (any value but `0` or `false`) to turn it off: nothing is sent and no file is created. Nothing is sent under CI. A failed ping is an `install-ping-failed` warning in the log, retried at the next session start. The README's Install count section says what the counter stores.

## [0.5.1] — 2026-11-29

### Fixed

- **A dangling agent, command or skill definition is reported once as missing.** The engine reports a failed read as `tool-visibility-controller: $.fs.read(<path>) failed: ENOENT`, without an errno code, and the check only recognized a message starting with `ENOENT`; every read of a dangling definition then logged an `agent-def-unreadable` error instead of one `agent-def-missing` line. A read failing for another reason is still `agent-def-unreadable`.
- **`claude plugin validate --strict` passes on the plugin.** Its relative imports carried a `.ts` suffix, which the strict check type-checks without the repo's tsconfig and reported as TS5097 on every one; they are now extensionless, as in the other function-hook plugins.

## [0.5.0] — 2026-11-14

### Added

- **One chat reloads the plugins of every open chat.** The plugin registers the tool `mcp__tool-visibility-controller__reload_plugins`: with `scope` `all` (the default) every open chat of the user on the machine that runs this plugin reloads its plugins, the calling chat included; with `self` only the calling chat does. An idle chat reloads within about 5 seconds and a working chat when its turn ends, never mid-turn, and nothing is typed into any chat: each runs its own `/reload-plugins` on a signal file, `$HOME/.local/state/tool-visibility-controller/reload.json`, that every chat reads every 5 seconds. A chat already open when this version is installed needs one last `/reload-plugins` typed in it before it answers the signal. The README's Usage section says how it works and the Limits what it does not reach.

## [0.4.2] — 2026-11-01

### Fixed

- **A loop keeps its announced type when the agent list fails.** A failed agent list used to throw out of the check, leaving the loop unchecked; the loop now takes the type its `SubagentStart` announcement named, else it is unresolved, and the failure is one `agent-list-failed` error per loop.
- A command directory deeper than three levels was skipped in silence; one that holds a command file, or cannot be checked, is now a `command-dir-skipped` error, since its commands' `visibility` is not enforced. The README's limits say how deep commands are read.
- A `Skill` call whose `skill` argument names no skill is a `skill-unnamed` warning; only the `Skill` tool itself is checked for it.
- Rows the last write at session end or start cannot take are no longer dropped: they wait for the next session's first write, without a session id.

## [0.4.1] — 2026-11-01

### Changed

- **The plugin's own repository is a marketplace again, named `professor`.** `claude plugin marketplace add rezzminator/tool-visibility-controller` followed by `claude plugin install tool-visibility-controller@professor` installs it on its own; the README's install steps say so. An install made from the Professor marketplace keeps the same `tool-visibility-controller@professor` name and keeps updating.
- The log writer is now the plugin's own logging module rather than a copy kept identical to a shared source. Logging behaviour is unchanged.

## [0.4.0] — 2026-10-30

### Fixed

- The engine's own forks no longer flood the screen with errors. A loop no agent list row or `SubagentStart`/`SubagentStop` announcement ever names (Claude Code's own forks for compaction and memory, which arrive in bursts, for example after `/reload-plugins`) used to show one `resolves to no agent type` error each; it is now a `debug` row (`engine-loop-unchecked`), never on screen. A sub-agent the list or an announcement names without a type is still an error on screen, and one the list names with an empty type is no longer taken for a loop named `""` whose listings were filtered.
- No warning or info row reaches the screen any more. When the log could not be written, their messages used to fall back to the screen; now only error lines and the log's one failing (or off) notice per streak show, and the rows stay queued for the next write. An unavailable engine clock is a `log-clock-unavailable` warning row instead of a screen line.
- **A cancelled log write no longer shows on screen.** When Claude Code abandons a hook mid-write, the shared plugin-log library keeps the rows for the next write, and nothing is lost; it used to print a "plugin log … failed" line. A real write failure is still said once per failing streak.

### Changed

- **Breaking for standalone installs: the plugin installs as `tool-visibility-controller@professor` from the professor marketplace; the repo's own marketplace file is gone.** An install made as `tool-visibility-controller@tool-visibility-controller` gets no further updates. To migrate, remove it and install from the professor marketplace:

  ```bash
  claude plugin uninstall tool-visibility-controller@tool-visibility-controller
  claude plugin marketplace remove tool-visibility-controller
  claude plugin marketplace add rezzminator/professor
  claude plugin install tool-visibility-controller@professor
  ```

- The log writer is the shared plugin-log library, vendored byte-identical as `src/plugin-log.ts`: a level file over 20 MiB now keeps five rotated generations (`.1` to `.5`) instead of one, under a lock; a failed batch is kept (up to 2000 rows, up from 1000, the overflow counted in a `plugin-log-rows-dropped` error row) and goes out with the next write, even in the next session; debug rows go to `debug.jsonl`.

## [0.3.6] — 2026-10-27

### Fixed

- `/reload-plugins` now clears the cached visibility policy and missing-definition path suppression after the command finishes, even if it throws. The next policy use rereads definitions and scope files, including edits made while the controller module itself is unchanged: reload sends `session.start` only to changed modules, so the unchanged controller previously kept its old rules. The command runs once, unchanged, and its result or error is preserved; other commands retain lazy read-once caching, and `session.start` still resets the cache.
- An unresolved loop identity now says what it left unchecked. A loop whose type no list or announcement names keeps its listings, calls and spawns unchanged (the plugin fails open, it is not a security boundary), and one diagnostic per loop names the action that could not be checked and how to recover: make the type known through the agent list or a `SubagentStart` announcement.
- A hook that throws still leaves behavior unchanged, and its failure is now visible: the hook name, the failure kind and reason, the item or loop it concerned and the unchecked fallback that ran.
- A missing definition file (`ENOENT`) is skipped instead of read as an empty definition, so it no longer overrides a farther valid definition. The skip is logged once per path in the session and every other definition still loads. A definition that exists but cannot be read keeps its nearest-tier behavior.
- A burst of identical diagnostics no longer floods the screen. When the hooks worker stalls, every tool call used to print `tool.call failed; proceeding unchecked`; now the first line shows, the repeats are counted, and one `(and N more)` line follows once the burst ends (and every 30 seconds while it lasts, and at session end). Every row is still written to `errors.jsonl`.
- No log row is dropped to a transient failure. A row now waits for the next write when the engine clock, the environment or `process.run` is briefly unreachable (a stalled hooks worker): the clock falls back to local time, a failed batch is kept in order (at most 1000 rows) and written with the next row or at session end. Only the final write at session end or start gives a row up, with the usual screen fallback. A write that timed out after it succeeded can leave a duplicate row, never a missing one.
- Error diagnostics now always reach the screen and the plugin log, including all four fail-open hook catches. Ignored definitions, malformed or misplaced visibility blocks, unreadable scope files, skipped user tiers and unresolved loop types are errors because enforcement is incomplete.
- Warning and info diagnostics stay off screen while the plugin log is working. Missing session metadata is a logged warning; if no log directory is resolvable or a write fails, warning and info messages fall back to the screen alongside the log failure notice. Denial reasons returned to the model are unchanged.

## [0.3.2] — 2026-10-16

### Fixed

- A resumed agent is no longer refused. Claude Code raises `agent.spawn` for a resume under the resuming loop (the main chat for a wake when an agent's children finish), so an agent hidden from that loop, such as a sub-agent only its parent type may spawn, was refused its own wake, and Claude Code dropped the notices it was woken for, stalling every parent above it. Only an Agent tool call's own spawn is now checked.

## [0.3.1] — 2026-10-15

### Changed

- Plugin logs use plain create-and-append with private modes for new files; cap notices use the row truncation rule and retain the session key.

## [0.3.0] — 2026-10-14

### Added

- Standalone errors, warnings and info JSONL files under `$PLUGIN_LOG_DIR/tool-visibility-controller/`, or `$HOME/.local/state/tool-visibility-controller/logs/` when unset. Rows include stable component names, optional session ids; file caps rename to `.1` and emit `log-capped` warnings.
- Policy read/rewrite failures, ignored definitions and scope blocks, denials and the four fail-open hook catches now leave durable rows beside the existing notices. Log failures never alter policy outcomes and show one fallback notice per failing streak, re-armed after recovery.

### Fixed

- A loop that resolves to no agent type, which in practice is the engine's own fork for a compaction or for memory, printed a notice into the user's transcript each time one ran. That line now goes to the debug log alone; the loop is still left whole.

## [0.2.1] — 2026-10-12

### Fixed

- A sub-agent that `$.agent.list()` does not carry, as a workflow run's agents never are, was treated as a loop with no type: its listings stayed whole and its spawns and calls went through every rule. The plugin now learns each sub-agent's type from `SubagentStart` and `SubagentStop` for an id the list does not name, so the policy applies to it; an id the list names keeps the list's type, since a teammate's announcement carries its name.
- A loop that resolves to no agent type, such as the fork the engine runs for a compaction or for memory, was logged once per listing kind and once per spawn and tool call (four lines or more for one compaction). It is now logged once per loop id.

### Changed

- CI can be run by hand from the Actions tab (`workflow_dispatch`), with an option that also runs the release check against `main`'s version.

## [0.2.0] — 2026-10-09

### Added

- A `visibility` field in agent, skill and command frontmatter: `visible-to` (who may see and invoke the item) and, in agent files, `agents`, `skills`, `mcp` and `tools` blocks (what that agent's loop sees), each with optional `include` and `exclude` lists of names or `*` globs; `main` is the main chat.
- A scope file, `tool-visibility-controller.json`, in the user config directory and in any project `.claude/`, with `loops` and `items` rules for the main chat, built-in agents, plugin agents and skills, MCP servers and built-in tools; a nearer file replaces a farther one key by key.
- Per loop, the agent listing, the skill listing and the deferred-tools notice lose the entries that loop may not see, and an MCP server's instructions are dropped for a loop that may use none of its tools; every other byte stays as it was.
- A spawn, a `Skill` call, an MCP tool call or a built-in tool call the calling loop may not make is refused with a message naming the item, the rule and its file, and what to do instead.
- Definitions are read once per session from the user directory and every project `.claude/` from the session's directory up to, not including, the home directory; the nearest definition of a name wins.
- Every error fails open, logged with its context; a malformed block is logged with its file and the reason, and only that block is ignored.

### Known limits

- A tool whose schema sits in the prompt's tool list (built-in tools, and MCP tools when tool search is off) cannot be hidden per loop; its call is refused.
- A sub-agent receives the agent listing after its first tool call; refusals apply from its first request.
- A slash command the person types is not checked; plugin-provided definitions are ruled through the scope file.
