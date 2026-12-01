// Failure classification and diagnostics, pure. Operational failures keep the
// documented fail-open result; the screen must say what was not checked and why.
import type { HookFailure } from 'claude-code';

export function message(error: unknown): string {
  return typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string'
    ? error.message : String(error);
}

/** A definition file that no longer exists (ENOENT), or whose folder became a file (ENOTDIR): removed between its listing and its read, as a deleted worktree's.
 * The worker may preserve an errno code or serialize it into the message; the engine wraps `$.fs.read` failures as `...failed: ENOENT`, so the token is matched after the start, a space or a colon (not inside a path like `/defs/ENOENT.md`). */
export function missingDefinition(error: unknown): boolean {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') return error.code === 'ENOENT' || error.code === 'ENOTDIR';
  return /(?:^|[\s:])(?:ENOENT|ENOTDIR)\b/.test(message(error)); // shortcut: a path with ` ENOENT` after a space still reads as errno; no engine path does
}

/** A host mode that takes no tools: no session bound in this process, or a session run with `--tools ""`. A normal state, not a fault. */
export function registrationRefused(error: unknown): boolean {
  return /no session is bound in this process|has no built-in tools \(--tools ""\)/.test(message(error));
}

/** Claude Code refuses `$.command.run` in a session stopped with no input since: the chat is idle by its owner's choice, not broken. */
export function sessionStopped(error: unknown): boolean {
  return /the session was stopped and nobody has sent input since/.test(message(error));
}

/**
 * The plugin whose runaway made Claude Code end the shared hooks worker, failing every hook in flight there:
 * the engine's reason reads `{plugin} ignored its signal {N} times in a row: a runaway plugin in the hooks worker`.
 * The plugin is its bare name: a `@marketplace` suffix is dropped, so this plugin's own runaway is told apart in either form.
 * Undefined for any other failure.
 */
export function runawayCulprit(failure: Pick<HookFailure, 'message'>): { plugin: string; times: number } | undefined {
  const found = /(?:^|\s)([a-z0-9][a-z0-9._-]*)(?:@[a-z0-9._-]+)? ignored its signal (\d+) times\b/.exec(failure.message ?? '');
  return found ? { plugin: found[1]!, times: Number(found[2]) } : undefined;
}

/** Another plugin's runaway ended the worker this hook ran in: name the culprit and what to do about it. */
export function runawayText(hook: string, culprit: { plugin: string; times: number }, context: string): string {
  return `tool-visibility-controller: ${hook} did not finish: Claude Code ended the shared hooks worker because ${culprit.plugin} ignored its abort signal ${culprit.times} times in a row (${context}); proceeding unchecked; fix: update ${culprit.plugin}, or disable it with /plugin until it is fixed`;
}

export function unresolvedLoopText(agentId: string, action: string): string {
  return `tool-visibility-controller: loop ${agentId} resolves to no agent type while ${action}; proceeding unchecked: its listings, spawns and tool calls are left whole; restore its agent-list entry or SubagentStart type announcement to resume visibility checks`;
}

/** An engine-owned loop (a fork of its own: compaction, memory) carries an id no agent list row or announcement names; no rule governs it. */
export function engineLoopText(agentId: string, action: string): string {
  return `tool-visibility-controller: loop ${agentId} is the engine's own (no agent list row or SubagentStart names it) while ${action}; no visibility rule governs it, its listings, spawns and tool calls are left whole`;
}

export function hookFailureText(hook: string, failure: Pick<HookFailure, 'kind' | 'message'>, context: string): string {
  return `${hook} failed; proceeding unchecked (${context}; ${failure.kind}: ${failure.message ?? 'engine supplied no failure message'})`;
}

/** A Skill call whose skill argument names nothing: only the Skill tool itself is checked. */
export function skillUnnamedText(skill: unknown, loop: string): string {
  const what = skill === undefined || skill === null ? 'absent' : typeof skill === 'string' ? 'blank' : `a ${typeof skill}`;
  return `tool-visibility-controller: a Skill call from loop ${loop} names no skill (its skill argument is ${what}); only the Skill tool itself is checked`;
}

/** The agent list could not be read: the loop takes the type SubagentStart announced, else it is unknown and goes unchecked. */
export function agentListFailedText(agentId: string, action: string, reason: string, type: string | undefined): string {
  return `tool-visibility-controller: listing agents failed: ${reason} while ${action}; loop ${agentId} ${type ? `takes its announced type ${type}` : 'is treated as unknown'}`;
}
