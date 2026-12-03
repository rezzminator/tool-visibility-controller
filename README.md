<div align="center">

<img src="plugins/tool-visibility-controller/.claude-plugin/icon.svg" alt="tool-visibility-controller logo" width="96">

# tool-visibility-controller

**Claude Code plugin for per-agent tool visibility — hide and refuse subagents, skills, MCP and built-in tools per loop**

[![CI](https://github.com/rezzminator/tool-visibility-controller/actions/workflows/ci.yml/badge.svg?branch=develop)](https://github.com/rezzminator/tool-visibility-controller/actions/workflows/ci.yml)
[![Version](https://img.shields.io/badge/version-0.7.1-blue)](./CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](./LICENSE)
[![Claude Code plugin](https://img.shields.io/badge/Claude%20Code-plugin-D97757)](https://code.claude.com/docs/en/plugins)
[![Built with Professor](https://img.shields.io/badge/built%20with-Professor-8A2BE2)](https://github.com/rezzminator/professor)

**Contents:** [Why](#-why) · [Quick start](#-quick-start) · [Usage](#-usage) · [How it works](#-how-it-works) · [Logs](#logs) · [Limits](#-limits) · [FAQ](#-faq) · [Help](#-help) · [Contributing](#-contributing) · [Built with Professor](#-built-with-professor) · [License](#license) · [Changelog](./CHANGELOG.md)

</div>

One frontmatter field decides, per loop, what the main chat and each sub-agent type sees in its listings and may call:

```markdown
---
name: researcher
description: Searches the web and summarises sources.
visibility:
  visible-to:
    include: [research-lead]              # only research-lead may see and spawn this agent
  mcp:
    include: [harvester/*]                # this agent's loop sees only these MCP tools
  tools:
    exclude: [Bash]                       # and every built-in tool but Bash
---
```

The main chat's agent listing, before and after:

```diff
 Available agent types for the Agent tool:
 - general-purpose: General-purpose agent for researching complex questions. (Tools: *)
 - research-lead: Plans a research question and delegates it. (Tools: Agent, Read)
-- researcher: Searches the web and summarises sources. (Tools: Read, WebFetch)
```

If the main chat dispatches `researcher` by name anyway, the spawn is refused with:

```text
Agent type researcher is not available to the main chat: visibility.visible-to in ~/.claude/agents/researcher.md admits only research-lead. Delegate the task to research-lead, or choose another agent type.
```

## 🤔 Why

- **Every loop gets the tools its job needs, not all of them.** Claude Code lists every agent, skill, MCP tool and deferred tool to every loop. A helper agent, a dangerous MCP server or a heavy skill now shows up only where you allow it.
- **Hidden and refused, not just hidden.** Each listing is filtered per loop, and a call by name from a loop that may not use the item is refused with a message naming the rule and what to do instead.
- **Parent → child chains keep working.** `permissions.deny` blocks a tool in every loop, the orchestrator included. Here the rule is per caller: `research-lead` spawns `researcher`, the main chat cannot.
- **Things you do not own are covered too.** Built-in agents (`Explore`), plugin agents and skills, MCP servers and built-in tools take their rules from a scope file, `tool-visibility-controller.json`.
- **Every other loop's context gets lighter, and the prompt cache holds.** A hidden entry leaves the listing; every other byte stays identical.
- **It never blocks your work by accident.** Any error is logged and the listing, the call and the spawn go on as they were; a loop or hook failure that leaves an action unchecked says which action went unchecked.

## 🚀 Quick start

Function hooks are experimental; turn them on before Claude Code starts:

```bash
export CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1
```

Install from its own marketplace:

```bash
claude plugin marketplace add rezzminator/tool-visibility-controller
claude plugin install tool-visibility-controller@professor
```

On its first session it turns on Claude Code's auto-update for the marketplace it was installed from (and sets `FORCE_AUTOUPDATE_PLUGINS=1` when Claude Code's own updater is off); turn it off in `/plugin` → Marketplaces.

Optional: to send no anonymous install count, set `TOOL_VISIBILITY_CONTROLLER_INSTALL_PING_OFFLINE=1` (or `DO_NOT_TRACK=1`) in the environment Claude Code starts with: your shell profile, or the `env` block of `~/.claude/settings.json`. See [Install count](#install-count).

<details>
<summary>One step, or from inside a session</summary>

Where `claude plugin install --help` lists `--marketplace`, one command adds the marketplace and installs:

```bash
claude plugin install tool-visibility-controller --marketplace rezzminator/tool-visibility-controller
```

Inside a session:

```text
/plugin marketplace add rezzminator/tool-visibility-controller
/plugin install tool-visibility-controller@professor
```

</details>

Add a `visibility` field to an agent, skill or command you own, or write a scope file, then run `/reload-plugins` or start a new session. The next policy use reads the files again.

## 🧭 Usage

### The `visibility` field

In the frontmatter of an agent (`agents/*.md`), a skill (`skills/*/SKILL.md`) or a command (`commands/**/*.md`):

```yaml
visibility:
  visible-to:            # who may see and invoke THIS item
    include: [researcher, researcher-pro, main] # only these loops; main is the main chat
    exclude: []                          # every loop but these
  agents:                # what THIS agent's own loop sees (agent files only)
    include: [sub-researcher]
  skills:  { exclude: [deploy, ops:*] }  # skills and model-invocable commands
  mcp:     { include: [harvester/*] }    # server, or server/tool
  tools:   { exclude: [WebFetch, Bash] }          # built-in tools by name
```

- Every block and both keys are optional; an absent block restricts nothing. `include` keeps only matches, `exclude` drops matches, both together keep the included minus the excluded.
- A pattern is an exact name or a `*` glob. A loop is `main` or an agent type (`Explore`, `plugin:agent`).
- MCP patterns are `server` or `server/tool`, the server as configured (`claude.ai Docs/*` matches `mcp__claude_ai_Docs__*`), or a full `mcp__server__tool`.
- Skill patterns match the listed name (`plugin:skill`) or the bare name after the plugin.
- `agents`, `skills`, `mcp` and `tools` count only in agent files: a skill or command has no loop of its own. In a skill or command they are logged and ignored.

### The scope file

For what has no frontmatter you own: the main chat, built-in agents, plugin agents and skills, MCP servers, built-in tools. `$CLAUDE_CONFIG_DIR/tool-visibility-controller.json` (else `~/.claude/tool-visibility-controller.json`) and `.claude/tool-visibility-controller.json` in the session's directory and each directory above it, below your home directory:

```json
{
  "loops": {
    "main":    { "mcp": { "exclude": ["harvester/*"] }, "agents": { "exclude": ["Explore"] } },
    "Explore": { "tools": { "exclude": ["WebFetch"] } }
  },
  "items": {
    "agents": { "Explore": { "visible-to": { "exclude": ["main"] } } },
    "skills": { "docs-kit:pdf": { "visible-to": { "include": ["writer"] } } },
    "mcp":    { "harvester/*": { "visible-to": { "exclude": ["main"] } } },
    "tools":  {}
  }
}
```

- `loops.<loop>` holds the same set blocks as an agent's `visibility`; `items.<set>.<pattern>` holds a `visible-to`.
- A nearer file replaces a farther one key by key (`loops.main.mcp`, `items.agents.Explore`), the user file being the farthest.

### Who may use what

A loop may see and invoke an item only when every rule agrees: the item's `visible-to` admits the loop, the loop's own block for that set admits the item, and the scope file admits both. Any one says no, and the item is hidden from that loop and its call refused.

- Plugin definitions are read first: every plugin `settings.json` in `$CLAUDE_CONFIG_DIR` (else `~/.claude`) enables (`plugin@marketplace: true`) contributes its `agents/*.md` as `plugin:{frontmatter name, else file name}`, its `commands/**/*.md` as `plugin:{path with : for /}` and its `skills/{dir}/SKILL.md` as `plugin:{dir}`, the ids Claude Code lists and spawns them by, so `include: [flights:lander]` names the plugin's agent. A plugin's root is its directory marketplace's install location joined with the source `.claude-plugin/marketplace.json` lists (per `plugins/known_marketplaces.json`), any other marketplace's `installPath` in `plugins/installed_plugins.json`, as is a directory marketplace's plugin its listing lacks. A plugin record that exists but cannot be read or parsed is an error row (`plugin-record-unreadable`, with its path) and gives every plugin that depends on it no root, never the cached `installPath` copy; an enabled plugin no record gives a root is a warning row (`plugin-root-unresolved`); a plugin that is not enabled leaves no row.
- Definitions are read from `$CLAUDE_CONFIG_DIR` (else `~/.claude`) and from `.claude/` in the session's directory and each directory above it, below your home directory as Claude Code reads them; the nearest definition of a name wins, so a project copy without `visibility` lifts the user copy's rules there. A definition that is missing (`ENOENT`) is skipped, never read as an empty definition, so it cannot override a farther valid one; the skip is logged once per path until `session.start` or `/reload-plugins` resets that suppression, and every other definition still loads. A definition that exists but cannot be read keeps the nearest-tier behavior and is reported as an error.
- Definitions and scope files are read lazily on the first policy use and cached until `session.start` or `/reload-plugins`. After an edit, run `/reload-plugins` or start a new session; the next policy use reads the files again. Reload invalidates the cache after the command finishes, even if it throws, and preserves the command's result or error without rerunning or rewriting it. Other commands and events keep the cached policy; a failed policy load is retried on the next use.
- A malformed block (a scalar where a list belongs, an unknown key, an unclosed list, a key given twice) is logged with its file and the reason, and only that block is ignored.

### Reload plugins in every open chat

After a plugin's files change, each open chat keeps the copy it loaded until `/reload-plugins` runs in it. The plugin registers one tool, `mcp__tool-visibility-controller__reload_plugins`, so one chat asks for all of them: tell any chat to reload the plugins in every chat, and the model calls it.

| `scope` | Who reloads |
| --- | --- |
| `all` (the default) | every open chat of your user on this machine that runs this plugin, the calling chat included |
| `self` | the calling chat only |

- An idle chat reloads within about 5 seconds. A chat in the middle of a turn finishes the turn and reloads when it ends; a turn is never interrupted. The calling chat reloads when its own turn ends.
- Nothing is typed into a chat: each chat runs its own `/reload-plugins`, shown in its transcript as a command the plugin ran.
- The signal is one file, `$HOME/.local/state/tool-visibility-controller/reload.json`, holding when the reload was asked for and by which session. Each chat reads it every 5 seconds and reloads once when it is newer than the chat's last plugin load, so a chat opened after the signal, or one that reloaded since, does nothing. A `/reload-plugins` you type counts as that load.
- The tool answers one line saying who reloads; a failure answers `Nothing reloaded:` and the reason, and sends nothing.
- It is an MCP tool like any other: a `visibility` block or the scope file keeps it from a loop (`"mcp": { "exclude": ["tool-visibility-controller/reload_plugins"] }`).

Remove it with:

```bash
claude plugin uninstall tool-visibility-controller@professor
```

## 🧠 How it works

```mermaid
flowchart LR
  D["visibility frontmatter<br/>+ scope files"] -->|lazy read after session.start or /reload-plugins| P["cached rules"]
  L["listing for loop X<br/>agents · skills · MCP · deferred tools"] --> F{"X may see<br/>the entry?"}
  P --> F
  F -->|yes| K["entry kept"]
  F -->|no| H["entry removed"]
  C["Agent spawn, Skill call,<br/>MCP or built-in tool call from X"] --> G{"X may use<br/>it?"}
  P --> G
  G -->|yes| R["goes through"]
  G -->|no| N["refused, naming the rule<br/>and what to do instead"]
```

### prompt.attachment

Per loop, removes the entries that loop may not see from the agent listing (`agent_listing_delta`), the skill listing (`skill_listing`) and the deferred-tools notice (`deferred_tools_delta`), and drops an MCP server's block from `mcp_instructions_delta` when the loop may use none of that server's tools. The loop is the main chat, or a sub-agent whose type comes from its id: found in the session's agent list, else announced by `SubagentStart` or `SubagentStop`. Every other byte stays as it was.

### agent.spawn

Refuses the spawn of an agent type the calling loop may not use. Only an Agent tool call's own spawn is checked; a resume (a wake when an agent's children finish, or a message sent to a finished agent) runs under the resuming loop, not the agent's parent, and always goes through.

### tool.call

Refuses a built-in tool, an MCP tool, or a `Skill` call naming a skill or command the calling loop may not use. A call of the plugin's own `reload_plugins` tool that passes that check is answered here: `all` writes the reload signal file, `self` marks the chat's own reload. The reload never runs inside this hook, where Claude Code refuses a command that would wait on the turn the hook is holding.

### classic.SubagentStart / classic.SubagentStop

Learn each sub-agent's type by its id, for an id the session's agent list does not name: a workflow's agents are never in it, so these two announcements are their only source. A teammate's announcement carries its name, so the list's type wins for any id it names.

### session.start

Clears the cached policy and missing-definition path suppression, so the next policy use reads definitions and scope files again and may log a missing path again. Registers the `reload_plugins` tool and starts the chat's reload watch, once: every 5 seconds it reads the signal file and, when the signal is newer than the chat's last plugin load or the chat asked for its own reload, runs `/reload-plugins` through `$.command.run`, which Claude Code queues until the chat is idle. A signal is answered once: a reload Claude Code refuses is logged and not retried until the next signal. A signal file that cannot be read as one is an error once per failing streak. Each start also starts the [install count](#install-count) in the background, never waiting for it.

### command.run

Matches only `reload-plugins`. After `next(e)` finishes or throws, clears `cache.policy` and `cache.missing`, so the next policy use reads definitions and scope files again and may log a missing path again. It preserves the command's result or error, does not rerun or rewrite the command, and leaves other commands alone. This explicit reset is needed because reload sends `session.start` only to changed modules; an unchanged controller would otherwise keep its old policy. Before `next(e)` it also records the moment as the chat's last plugin load, so a reload signal sent earlier is not answered a second time.

### session.end

Drains pending plugin log writes.

It fails open: an unreadable file, a sub-agent the session's agent list or a `SubagentStart`/`SubagentStop` announcement names without an agent type (one diagnostic per loop, however many listings, calls and spawns it makes), a hook that throws or overruns its budget, or any other error is logged with its context and leaves the listing, the call and the spawn as they were.

A loop no agent list row or announcement ever names is the engine's own (a fork for compaction or memory: Claude Code gives those ids no list row and fires no `SubagentStart` for them). No visibility rule governs it: its listings, calls and spawns are left whole, and it is recorded once per loop as a debug row, never on screen. After `/reload-plugins` the controller starts with no announcements, so a workflow agent announced before the reload is taken for an engine loop.

When the loop's identity is unresolved, the diagnostic names the action that could not be checked (a listing, a call or a spawn) and how to recover: make the loop's type known through the session's agent list or a `SubagentStart` announcement. A hook that throws shows on screen the hook name, the kind and reason of the failure, the item or loop it concerned and the unchecked fallback that ran. Fail-open is a deliberate choice, not fail-closed enforcement: an unchecked action runs.

### Logs

Errors, warnings, narrowly scoped info events and debug events append to `errors.jsonl`, `warnings.jsonl`, `info.jsonl` and `debug.jsonl` under `$PLUGIN_LOG_DIR/tool-visibility-controller/`. Without `PLUGIN_LOG_DIR`, they use `$HOME/.local/state/tool-visibility-controller/logs/`. Rows identify the event, component and available session id; they never include prompt, transcript or tool-input bodies.

Rows stay within 4096 UTF-8 bytes; oversized detail is marked as truncated and the message is shortened. New directories and files use private modes (0700 and 0600); writes run off the policy path, with a five-second process timeout; session end drains pending writes. A level file over 20 MiB moves to `.1`, older generations shifting up to `.5`, and a `log-capped` warning follows; a lock in the log directory serializes the move. A failed write leaves policy behavior unchanged and shows one notice naming the directory and error once three writes in a row have failed, re-armed after a successful write; a write the timeout cut short after its rows landed is not a failure, and is never written twice. The failed rows are kept and written with the next write, in this session or the next: at most 2000, past which the oldest go and the next successful write records how many in a `plugin-log-rows-dropped` error row. Rows whose environment or session lookup failed wait the same way; when the last write at session end or start cannot take them either, they wait for the next session's first write, without a session id. Identical screen lines collapse: the first shows, repeats are counted, and one `(and N more)` line follows after 30 seconds, on a timer and at session end. With neither `PLUGIN_LOG_DIR` nor `HOME`, a notice explicitly says logging is off. The screen shows only errors and the log's own failing or off notice: errors always appear on screen as well as in the plugin log; warning, info and debug rows go only to their files, or nowhere when the log cannot be written. An unavailable session id or engine clock is a warning (the row is still written, without the session or with local time); so is a `Skill` call whose `skill` argument names no skill (`skill-unnamed`), for which only the `Skill` tool itself is checked; a file-cap notice is also log-only. Unreadable definitions or scope files, malformed or misplaced visibility blocks, a command directory past the read depth that holds a command file or could not be checked (`command-dir-skipped`), a skipped user tier, a failed agent list (`agent-list-failed`, once per loop: the loop takes the type SubagentStart announced, else it is unresolved), a sub-agent with no resolvable type, failed checks or rewrites, and fail-open hook catches are errors because enforcement is incomplete; an engine-owned loop is a debug row. So are a definition file removed between its listing and its read, as a deleted worktree's (`agent-def-missing`, once per path and session), a host mode that takes no tools (`reload-tool-unregistered`, once per process) and a reload Claude Code refuses because the session was stopped (`reload-failed`), kept due until the chat has input again. A hook that did not finish because Claude Code ended the shared hooks worker over another plugin's runaway is a `hook-worker-runaway` warning naming that plugin and the fix, once per plugin and session. `plugins/tool-visibility-controller/libexec/doctor` reads the log folder read-only and prints one `ok`, `WARN` or `FAIL` line per check: the folder, the error and warning events since a time (`--since`, default the last 24 hours) with their fixes, a stale writer lock, the level file sizes and the reload signal folder. Denial reasons returned to the model are deliberate product output, not diagnostics, and are unchanged.

The log writer is the plugin's own logging module (`src/plugin-log.ts`); it is plain source with no runtime dependency.

## Install count

At each session start, tool-visibility-controller sends at most one anonymous ping per UTC day, in the
background, to `https://install-ping.rezzminator.workers.dev/v1/ping`, so the project can count real installs; the
session start never waits for it. The ping carries exactly: a random id (a UUIDv4 generated once and kept in
`${XDG_STATE_HOME:-$HOME/.local/state}/tool-visibility-controller/install-id`, never derived from the machine or you), the product
`tool-visibility-controller`, the version from the plugin's manifest, the OS and CPU architecture (read with `uname -s -m`), an
empty plugin list, and the event: `install` until a ping is stored, `daily` after that. The day of the last stored
ping is kept beside the id in `install-ping-day`; both files are private (0600, in a 0700 directory). The counter
stores one row per day and id, with the country Cloudflare places the request in (a two-letter code); it never stores your IP address, user name or request headers, and the ping carries
no prompt, path, setting or session data.

Set `TOOL_VISIBILITY_CONTROLLER_INSTALL_PING_OFFLINE=1` or `DO_NOT_TRACK=1` (any value but `0` or `false`) to turn it off: nothing
is sent and no file is created. Nothing is sent under CI (`CI` set to anything but `0` or `false`, or
`GITHUB_ACTIONS=true`) or from tool-visibility-controller's own tests. A failed ping is logged as an `install-ping-failed` warning
and not retried until the next session start.

## ⚠️ Limits

- Requires function hooks (`CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`); tested live on Claude Code 2.1.295, which CI validates against.
- A tool whose schema sits in the prompt's tool list (built-in tools such as `Bash` and `Read`, and every MCP tool when tool search is off) cannot be hidden per loop: Claude Code renders tool schemas once per session for every loop. Such a tool stays listed; its call is refused. Deferred tools, listed by name behind ToolSearch, are hidden per loop. Tool search is on by default against Anthropic's API and off behind a custom `ANTHROPIC_BASE_URL`; `ENABLE_TOOL_SEARCH=true` turns it on.
- ToolSearch can still load a hidden deferred tool's schema when asked for it; the call is refused.
- A sub-agent receives the agent listing with its second request, after its first tool call. Refusals apply from its first request.
- A slash command the person types runs: only the model's `Skill` calls are checked.
- An MCP server's instructions are dropped only when the session knows its tools and the loop may use none of them. A `## ` heading inside a server's instructions reads as the next server's heading, so the text below it stays: the listing does not tell the two apart, and guessing would drop another server's instructions.
- A hidden skill's entry is removed up to the first blank line in its description; a description holding a blank line leaves its rest in the listing, since a skill entry marks no end of its own.
- Plugin-provided agents, skills and commands are not read for `visibility`; rule them in the scope file.
- Commands are read three subdirectories deep (`a:b:c:name`); each deeper directory holding a command file (looked for up to eight levels down) is logged as an error, and one that cannot be checked is logged too; its commands' `visibility` is not enforced.
- The reload signal reaches a chat only once that chat runs a version of this plugin that has the `reload_plugins` tool: after installing or updating to it, each chat already open needs one last `/reload-plugins` typed in it, or a restart.
- The reload signal reaches the chats of one user on one machine, those sharing one `$HOME`, and only chats that have this plugin enabled.
- It is a convenience, not a security boundary: it fails open. Use `permissions.deny` for a tool that must never run.

## ❓ FAQ

**Does it cost anything?** On the first policy use after `session.start` or `/reload-plugins`, one directory listing per definitions directory and one read per definition and scope file; subsequent uses reuse the cached policy. A failed load is retried on the next use. Per listing or call, one lookup in the session's agent list for a sub-agent's type, skipped when no rule speaks about that set. Each chat also reads the reload signal file, a few dozen bytes, every 5 seconds. It makes no model call. One small network request a day at most, the [install count](#install-count). Each nonempty plugin log flush runs one shell process per batch of at most 64 rows and appends to the level files described above.

**Why not `permissions.deny`?** It blocks a tool in every loop, the parent's included, and leaves the listing as it was. This plugin hides and refuses per caller.

**Why not a `tools:` list in the agent?** Use it where it fits: it limits that agent's own tools and takes their schemas out of its prompt. It cannot limit the main chat or a built-in agent, nor which agents and skills a loop is offered, and it cannot keep other loops from calling the agent. The two combine.

## 💬 Help

Questions and bugs go to [issues](https://github.com/rezzminator/tool-visibility-controller/issues/new/choose); [SUPPORT.md](./SUPPORT.md) says what to include. Security problems: [SECURITY.md](./SECURITY.md), never a public issue.

## 🤝 Contributing

[CONTRIBUTING.md](./CONTRIBUTING.md) covers the layout, the gates and where a change goes; open issues labelled [good first issue](https://github.com/rezzminator/tool-visibility-controller/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) are a place to start. Everyone taking part follows the [Code of Conduct](./CODE_OF_CONDUCT.md).

## 🎓 Built with Professor

tool-visibility-controller is built and maintained with [Professor](https://github.com/rezzminator/professor), a fleet controller and discipline layer for Claude Code, Codex and OpenCode: chats that message each other, agents held to the project's rules, and gated releases. This plugin came out of it: Professor's orchestrators ship helper agents, skills and research tools meant only for them, and this plugin keeps each one in the loops that need it.

## License

[MIT](./LICENSE)
