import { afterEach, beforeEach, describe as suite, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { register } from '../plugins/tool-visibility-controller/hooks/tool-visibility-controller.ts';

// A stand-in engine: a file system of definitions and scope files, the
// session's agents and tools, and the hooks the module registers, driven the
// way the engine drives them.
type Hook = (...args: any[]) => any;

const HOME = '/u';
const ROOT = '/work/proj';
const SCOPE = `${ROOT}/.claude/tool-visibility-controller.json`;

const md = (name: string, extra = '') => `---\nname: ${name}\ndescription: ${name} item\n${extra}---\nBody.\n`;

const AGENTS = [
  'Available agent types for the Agent tool:',
  '- Explore: Read-only search agent. (Tools: Read)',
  '- general-purpose: General-purpose agent. (Tools: *)',
  '- scope-child: Child. (Tools: Read)',
  '- scope-parent: Parent. (Tools: Agent, Read)',
  '',
  'When you launch multiple agents for independent work, send them in a single message.',
].join('\n');
const WITHOUT_CHILD = AGENTS.replace('- scope-child: Child. (Tools: Read)\n', '');

const SKILLS = ['The following skills are available for use with the Skill tool:', '', '- greet: Greets.', '- kit:cmd: A nested command.', '- other: Other.'].join('\n');
const MCP = ['# MCP Server Instructions', '', 'The following MCP servers have provided instructions:', '', '## harvester', 'Read a web page → read.', '', '## chat', 'Message a chat → call.', '', '## docs', 'Docs.'].join('\n');
const DEFERRED = ['The following deferred tools are now available via ToolSearch:', 'WebFetch', 'mcp__harvester__search_web', 'mcp__docs__read'].join('\n');
const TOOLS = ['Bash', 'Read', 'WebFetch', 'mcp__harvester__search_web', 'mcp__harvester__read', 'mcp__chat__ls', 'mcp__chat__call', 'mcp__docs__read', 'mcp__my__srv__read'];
const RAN = { result: 'ran', text: 'ran' };

type Options = { env?: Record<string, string>; failRead?: string; missingRead?: string; failList?: boolean; failListAt?: string; failAgentList?: boolean; root?: string; failRoot?: boolean; failSessionId?: boolean; failClock?: boolean; failEnv?: boolean; failEnvName?: string; failRegister?: boolean | string; failCommand?: boolean | string; runProcess?: (argv: readonly string[], init?: { timeoutMs?: number }) => Promise<{ exitCode: number; stdout: string; stderr: string }> };

function engine(files: Record<string, string>, options: Options = {}) {
  const hooks = new Map<string, Hook>();
  const catches = new Map<string, Hook>();
  let spawns = 0;
  const logs: string[] = [];
  const debugs: string[] = [];
  const timers: Array<() => void> = [];
  const agents: Array<{ id: string; type: string; status: string; description: string }> = [];
  let lists = 0;
  const reads: string[] = [];
  const registered: unknown[] = [];
  const commands: unknown[] = [];
  const sleeps: Array<{ ms: number; resolve: () => void; reject: (error: Error) => void }> = [];
  let asleep = () => {};
  const under = (path: string) => Object.keys(files).filter((f) => f.startsWith(`${path}/`));
  const $ = {
    env: { get: async (name: string) => { if (options.failEnv || name === options.failEnvName) throw new Error('env unreadable'); return (options.env ?? { HOME })[name]; } },
    session: { root: async () => { if (options.failRoot) throw new Error('policy root unreadable'); return options.root ?? ROOT; }, id: async () => { if (options.failSessionId) throw new Error('session id unreadable'); return '5f0c2a'; } },
    clock: { now: async () => { if (options.failClock) throw new Error('clock unreadable'); return 1791991231123; }, after: (_ms: number, fn: () => void) => { timers.push(fn); return { cancel: () => {} }; }, sleep: (ms: number) => new Promise<void>((resolve, reject) => { sleeps.push({ ms, resolve, reject }); asleep(); }) },
    // `mv` is the operating system's step: the stand-in file system takes it.
    process: { run: async (argv: readonly string[], init?: { timeoutMs?: number }) => {
      if (options.runProcess) return options.runProcess(argv, init);
      if (argv[0] === 'mv') { files[argv[3]!] = files[argv[2]!]!; delete files[argv[2]!]; }
      return { exitCode: 0, stdout: '', stderr: '' };
    } },
    fs: {
      write: async (path: string, text: string) => { files[path] = text; },
      exists: async (path: string) => path in files || under(path).length > 0,
      list: async (path: string) => {
        lists += 1;
        if (options.failList || path === options.failListAt) throw new Error(`EACCES: permission denied, scandir '${path}'`);
        const names = new Map<string, string>();
        for (const f of under(path)) {
          const rest = f.slice(path.length + 1);
          const [first] = rest.split('/');
          names.set(first!, rest.includes('/') ? 'dir' : 'file');
        }
        return [...names].map(([name, kind]) => ({ name, kind, size: 1, isLink: false }));
      },
      read: async (path: string) => {
        reads.push(path);
        if (path === options.failRead) throw new Error(`EACCES: permission denied, open '${path}'`);
        if (path === options.missingRead) throw new Error(`tool-visibility-controller: $.fs.read(${path}) failed: ENOENT`);
        const text = files[path];
        if (text === undefined) throw new Error(`ENOENT: ${path}`);
        return text;
      },
    },
    agent: { list: async () => { if (options.failAgentList) throw new Error('agent list unavailable'); return agents; } },
    tool: {
      list: async () => TOOLS.map((name) => ({ name, description: '' })),
      register: async (spec: { name: string }) => { if (options.failRegister) throw new Error(typeof options.failRegister === 'string' ? options.failRegister : 'session not bound'); registered.push(spec); return { tool: `mcp__tool-visibility-controller__${spec.name}` }; },
    },
    command: { run: async (input: unknown) => { commands.push(input); if (options.failCommand) throw new Error(typeof options.failCommand === 'string' ? options.failCommand : 'command.run: unknown command'); return { text: 'Reloaded: 3 plugins' }; } },
    ui: { log: (line: string, opts?: { to?: string }) => (opts?.to === 'debug' ? debugs : logs).push(line) },
  };
  (register as Hook)((name: string, matcherOrHook: Record<string, string> | Hook, fn?: Hook) => {
    const hook = typeof matcherOrHook === 'function' ? matcherOrHook : fn!;
    hooks.set(name, ($, e, next) => typeof matcherOrHook === 'function' || Object.entries(matcherOrHook).every(([key, value]) => e[key] === value) ? hook($, e, next) : next(e));
    return { catch: (handler: Hook) => catches.set(name, handler) };
  }, {});
  const call = (name: string, e: unknown, next: Hook) => hooks.get(name)!($, e, next);
  return {
    logs,
    debugs,
    fireTimers: () => timers.splice(0).forEach((fn) => fn()),
    lists: () => lists,
    reads: () => [...reads],
    registered: () => [...registered],
    commands: () => [...commands],
    sleeping: () => sleeps.map((sleep) => sleep.ms),
    // One period of the reload watch: ends its wait, and returns once it waits again.
    tick: async () => {
      const sleep = sleeps.shift();
      if (sleep === undefined) throw new Error('the reload watch is not waiting');
      const again = new Promise<void>((resolve) => { asleep = resolve; });
      sleep.resolve();
      await again;
    },
    cancelWatch: async () => {
      sleeps.shift()!.reject(new Error('wait cancelled'));
      await new Promise((resolve) => setImmediate(resolve));
    },
    command: async (command: string, next: Hook = async () => ({})) => {
      const e = Object.freeze({ command, args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } });
      return hooks.has('command.run') ? call('command.run', e, next) : next(e);
    },
    sub: (id: string, type: string) => agents.push({ id, type, status: 'running', description: '' }),
    attach: (type: string, text: string, agentId?: string) =>
      call('prompt.attachment', { type, text, origin: { kind: 'engine' }, agentId }, async (e: { text: string }) => ({ text: e.text })),
    // A fresh spawn is the Agent tool call's own spawn: its tool.call fires first, under the same tool_use_id.
    spawn: async (subagentType: string, parentAgentId?: string) => {
      const id = `spawn-${++spawns}`;
      await call('tool.call', { tool: 'Agent', tool_use_id: id, subagent_type: subagentType, agentId: parentAgentId }, async () => RAN);
      return call('agent.spawn', { subagentType, parentAgentId, tool_use_id: id, prompt: 'p', description: 'd' }, async () => ({ model: 'm', agentId: 'new' }));
    },
    // A wake resumes an agent outside any Agent tool call, under the waker's loop: absent from main.
    resume: (subagentType: string, tool_use_id = '') =>
      call('agent.spawn', { subagentType, tool_use_id, prompt: 'p', description: 'd' }, async () => ({ model: 'm', agentId: 'old' })),
    tool: (tool: string, input: Record<string, unknown> = {}, agentId?: string) =>
      call('tool.call', { tool, tool_use_id: 't1', ...input, agentId }, async () => RAN),
    startSession: () => call('session.start', {}, async () => ({})),
    endSession: () => hooks.has('session.end') ? call('session.end', {}, async () => ({})) : Promise.resolve({}),
    // The engine fires these whether or not the plugin hooks them.
    announce: async (event: 'classic.SubagentStart' | 'classic.SubagentStop', id: string, type: string) => {
      if (hooks.has(event)) await call(event, { agent_id: id, agent_type: type }, async () => ({}));
    },
    caught: (name: string, e: unknown, next: Hook, failure: { kind: 'throw' | 'timeout'; message?: string } = { kind: 'throw', message: 'forced hook failure' }) => catches.get(name)!($, e, Object.assign(next, { error: { ...failure, budget: 100 }, called: false })),
  };
}

const SCOPED = {
  [`${ROOT}/.claude/agents/scope-child.md`]: md('scope-child', 'visibility:\n  visible-to:\n    include: [scope-parent]\n'),
  [`${ROOT}/.claude/agents/scope-parent.md`]: md('scope-parent'),
};

suite('agents', () => {
  it("hides an agent from the main chat's listing and keeps it in its parent's", async () => {
    const run = engine(SCOPED);
    run.sub('par1', 'scope-parent');
    run.sub('gp1', 'general-purpose');
    expect(await run.attach('agent_listing_delta', AGENTS)).toEqual({ text: WITHOUT_CHILD });
    expect(await run.attach('agent_listing_delta', AGENTS, 'gp1')).toEqual({ text: WITHOUT_CHILD });
    expect(await run.attach('agent_listing_delta', AGENTS, 'par1')).toEqual({ text: AGENTS });
  });

  it('takes the type SubagentStart announced when the agent list fails, and logs the failure once per loop', async () => {
    const run = engine(SCOPED, { failAgentList: true });
    await run.announce('classic.SubagentStart', 'wf1', 'general-purpose');
    expect(await run.attach('agent_listing_delta', AGENTS, 'wf1')).toEqual({ text: WITHOUT_CHILD });
    expect((await run.spawn('scope-child', 'wf1')).deny).toContain('Agent type scope-child is not available to a general-purpose agent');
    expect(await run.attach('agent_listing_delta', AGENTS, 'fork1')).toEqual({ text: AGENTS });
    expect(await run.attach('agent_listing_delta', AGENTS, 'fork1')).toEqual({ text: AGENTS });
    expect(run.logs).toEqual([
      'tool-visibility-controller: listing agents failed: agent list unavailable while rewriting agent_listing_delta; loop wf1 takes its announced type general-purpose',
      'tool-visibility-controller: listing agents failed: agent list unavailable while rewriting agent_listing_delta; loop fork1 is treated as unknown',
    ]);
  });

  it('applies the policy to an agent only SubagentStart or SubagentStop names, as a workflow run or a resumed agent has', async () => {
    const run = engine(SCOPED);
    await run.announce('classic.SubagentStart', 'wf1', 'general-purpose');
    await run.announce('classic.SubagentStop', 'wf2', 'scope-parent');
    expect(await run.attach('agent_listing_delta', AGENTS, 'wf1')).toEqual({ text: WITHOUT_CHILD });
    expect((await run.spawn('scope-child', 'wf1')).deny).toContain('Agent type scope-child is not available to a general-purpose agent');
    expect(await run.spawn('scope-child', 'wf2')).toEqual({ model: 'm', agentId: 'new' });
    expect([...run.logs, ...run.debugs].filter((line) => /no agent type/.test(line))).toEqual([]);
  });

  it('refuses a spawn from a loop it is not visible to, naming the rule, and lets the parent through', async () => {
    const run = engine(SCOPED);
    run.sub('par1', 'scope-parent');
    const result = await run.spawn('scope-child');
    expect(result.deny).toContain('Agent type scope-child is not available to the main chat');
    expect(result.deny).toContain(`visibility.visible-to in ${ROOT}/.claude/agents/scope-child.md`);
    expect(await run.spawn('scope-child', 'par1')).toEqual({ model: 'm', agentId: 'new' });
    expect(await run.spawn('scope-parent')).toEqual({ model: 'm', agentId: 'new' });
  });

  it('lets a wake resume an agent the waking loop may not spawn, and still refuses its fresh spawn', async () => {
    const run = engine(SCOPED);
    run.sub('par1', 'scope-parent');
    expect(await run.spawn('scope-child', 'par1')).toEqual({ model: 'm', agentId: 'new' });
    // Its children finish and the engine wakes it under the main chat's loop, outside any Agent tool call.
    expect(await run.resume('scope-child')).toEqual({ model: 'm', agentId: 'old' });
    expect(await run.resume('scope-child', 'spawn-1')).toEqual({ model: 'm', agentId: 'old' });
    expect((await run.spawn('scope-child')).deny).toContain('Agent type scope-child is not available to the main chat');
  });

  it("applies an agent's own agents block to its listing and its spawns", async () => {
    const run = engine({ [`${ROOT}/.claude/agents/boss.md`]: md('boss', 'visibility:\n  agents:\n    include: [scope-*]\n    exclude: [scope-parent]\n') });
    run.sub('b1', 'boss');
    expect(await run.attach('agent_listing_delta', AGENTS, 'b1')).toEqual({
      text: ['Available agent types for the Agent tool:', '- scope-child: Child. (Tools: Read)', '', 'When you launch multiple agents for independent work, send them in a single message.'].join('\n'),
    });
    expect((await run.spawn('Explore', 'b1')).deny).toContain(`visibility.agents in ${ROOT}/.claude/agents/boss.md admits only scope-*`);
    expect((await run.spawn('scope-parent', 'b1')).deny).toContain('excludes scope-parent');
    expect(await run.spawn('scope-child', 'b1')).toEqual({ model: 'm', agentId: 'new' });
  });

  it('scope-file rules for main and a built-in agent', async () => {
    const run = engine({
      [SCOPE]: JSON.stringify({ loops: { main: { agents: { exclude: ['general-purpose'] } } }, items: { agents: { Explore: { 'visible-to': { exclude: ['main'] } } } } }),
    });
    run.sub('gp1', 'general-purpose');
    expect(await run.attach('agent_listing_delta', AGENTS)).toEqual({
      text: AGENTS.replace('- Explore: Read-only search agent. (Tools: Read)\n', '').replace('- general-purpose: General-purpose agent. (Tools: *)\n', ''),
    });
    expect(await run.attach('agent_listing_delta', AGENTS, 'gp1')).toEqual({ text: AGENTS });
    expect((await run.spawn('Explore')).deny).toContain(`items.agents.Explore.visible-to in ${SCOPE} excludes main`);
    expect(await run.spawn('Explore', 'gp1')).toEqual({ model: 'm', agentId: 'new' });
  });
});

suite('policy reload', () => {
  const path = `${ROOT}/.claude/agents/scope-child.md`;
  const restricted = md('scope-child', 'visibility:\n  visible-to:\n    include: [main]\n');
  const expanded = md('scope-child', 'visibility:\n  visible-to:\n    include: [main, scope-parent]\n');

  it('refreshes child listings and spawns after reload-plugins without session.start, preserving the command result', async () => {
    const files = { [path]: restricted };
    const run = engine(files);
    run.sub('par1', 'scope-parent');
    expect(await run.attach('agent_listing_delta', AGENTS, 'par1')).toEqual({ text: WITHOUT_CHILD });
    expect((await run.spawn('scope-child', 'par1')).deny).toContain('admits only main');
    const result = { text: 'Plugins reloaded', context: ['reload context'], ref: 17, exitCode: 0 };
    let calls = 0;
    expect(await run.command('reload-plugins', async (e: unknown) => {
      calls++;
      expect(e).toEqual({ command: 'reload-plugins', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } });
      files[path] = expanded;
      // The old snapshot remains in use until the built-in command finishes.
      expect(await run.attach('agent_listing_delta', AGENTS, 'par1')).toEqual({ text: WITHOUT_CHILD });
      return result;
    })).toBe(result);
    expect(calls).toBe(1);
    // No module registration or session.start accompanies an unchanged module's reload.
    expect(await run.attach('agent_listing_delta', AGENTS, 'par1')).toEqual({ text: AGENTS });
    expect(await run.spawn('scope-child', 'par1')).toEqual({ model: 'm', agentId: 'new' });
    expect(run.reads()).toEqual([path, path]);
    expect(run.logs).toEqual([]);
  });

  it('also tightens listings and spawns after reload, keeping exclude stronger than include', async () => {
    const files = { [path]: expanded };
    const run = engine(files);
    run.sub('par1', 'scope-parent');
    expect(await run.attach('agent_listing_delta', AGENTS, 'par1')).toEqual({ text: AGENTS });
    expect(await run.spawn('scope-child', 'par1')).toEqual({ model: 'm', agentId: 'new' });
    files[path] = md('scope-child', 'visibility:\n  visible-to:\n    include: [main, scope-parent]\n    exclude: [scope-parent]\n');
    await run.command('reload-plugins');
    expect(await run.attach('agent_listing_delta', AGENTS, 'par1')).toEqual({ text: WITHOUT_CHILD });
    expect((await run.spawn('scope-child', 'par1')).deny).toContain(`visibility.visible-to in ${path} excludes scope-parent`);
    expect(await run.spawn('scope-child')).toEqual({ model: 'm', agentId: 'new' });
    expect(run.reads()).toEqual([path, path]);
  });

  it('keeps the cached rules and avoids redundant reads without reload or after unrelated commands', async () => {
    const files = { [path]: restricted };
    const run = engine(files);
    run.sub('par1', 'scope-parent');
    expect(await run.attach('agent_listing_delta', AGENTS, 'par1')).toEqual({ text: WITHOUT_CHILD });
    const once = run.lists();
    files[path] = expanded;
    for (const command of [undefined, 'status', 'reload-plugins-extra']) {
      if (command !== undefined) {
        const result = { text: command, ref: 23 };
        let calls = 0;
        expect(await run.command(command, async () => { calls++; return result; })).toBe(result);
        expect(calls).toBe(1);
      }
      expect(await run.attach('agent_listing_delta', AGENTS, 'par1')).toEqual({ text: WITHOUT_CHILD });
      expect((await run.spawn('scope-child', 'par1')).deny).toContain('admits only main');
      expect(run.reads()).toEqual([path]);
      expect(run.lists()).toBe(once);
    }
  });

  it.each(['throw', 'reject'] as const)('resets after a failed reload (%s) and preserves the exact error without retrying the command', async (kind) => {
    const files = { [path]: restricted };
    const run = engine(files);
    run.sub('par1', 'scope-parent');
    expect(await run.attach('agent_listing_delta', AGENTS, 'par1')).toEqual({ text: WITHOUT_CHILD });
    const error = new Error('reload failed');
    let calls = 0;
    await expect(run.command('reload-plugins', () => {
      calls++;
      files[path] = expanded;
      if (kind === 'throw') throw error;
      return Promise.reject(error);
    })).rejects.toBe(error);
    expect(calls).toBe(1);
    expect(await run.attach('agent_listing_delta', AGENTS, 'par1')).toEqual({ text: AGENTS });
    expect(await run.spawn('scope-child', 'par1')).toEqual({ model: 'm', agentId: 'new' });
    expect(run.reads()).toEqual([path, path]);
  });

  it.each([false, true])('re-arms missing-definition diagnostics after reload (failed: %s) and reads restored definitions', async (failed) => {
    const dir = await logTemp();
    const opts: Options = { missingRead: path, env: { HOME, PLUGIN_LOG_DIR: dir }, runProcess: realProcess };
    const run = engine({ [path]: restricted }, opts);
    run.sub('par1', 'scope-parent');
    expect(await run.spawn('scope-child', 'par1')).toEqual({ model: 'm', agentId: 'new' });
    const reload = run.command('reload-plugins', async () => { if (failed) throw new Error('reload failed'); return {}; });
    if (failed) await expect(reload).rejects.toThrow('reload failed');
    else await reload;
    expect(await run.spawn('scope-child', 'par1')).toEqual({ model: 'm', agentId: 'new' });
    opts.missingRead = undefined;
    await run.command('reload-plugins');
    expect(await run.attach('agent_listing_delta', AGENTS, 'par1')).toEqual({ text: WITHOUT_CHILD });
    expect((await run.spawn('scope-child', 'par1')).deny).toContain('admits only main');
    expect(run.reads()).toEqual([path, path, path]);
    await run.endSession();
    expect((await logRows(join(dir, 'tool-visibility-controller'), 'debug')).filter((row) => row.event === 'agent-def-missing').map((row) => row.detail.path)).toEqual([path, path]);
    expect(run.logs.filter((line) => line.includes(path))).toEqual([]);
  });

  it('preserves fail-open diagnostics when the refreshed policy cannot be loaded', async () => {
    const opts: Options = {};
    const run = engine({ [path]: restricted }, opts);
    run.sub('par1', 'scope-parent');
    expect((await run.spawn('scope-child', 'par1')).deny).toContain('admits only main');
    await run.command('reload-plugins');
    opts.failRoot = true;
    expect(await run.attach('agent_listing_delta', AGENTS, 'par1')).toEqual({ text: AGENTS });
    expect(await run.spawn('scope-child', 'par1')).toEqual({ model: 'm', agentId: 'new' });
    expect(run.logs.join('\n')).toMatch(/rewriting.*policy root unreadable.*left whole/);
    expect(run.logs.join('\n')).toMatch(/checking.*policy root unreadable.*goes through/);
    opts.failRoot = false;
    expect((await run.spawn('scope-child', 'par1')).deny).toContain('admits only main');
  });
});

suite('skills and commands', () => {
  const FILES = {
    [`${ROOT}/.claude/skills/greet/SKILL.md`]: md('greet', 'visibility:\n  visible-to:\n    include: [helper]\n'),
    [`${HOME}/.claude/commands/kit/cmd.md`]: '---\ndescription: nested\nvisibility:\n  visible-to:\n    exclude: [main]\n---\nBody.\n',
  };

  it('hides a skill and a nested command from loops their visible-to does not admit', async () => {
    const run = engine(FILES);
    run.sub('h1', 'helper');
    expect(await run.attach('skill_listing', SKILLS)).toEqual({ text: SKILLS.replace('- greet: Greets.\n', '').replace('- kit:cmd: A nested command.\n', '') });
    expect(await run.attach('skill_listing', SKILLS, 'h1')).toEqual({ text: SKILLS });
  });

  it('refuses the Skill tool for a skill the loop may not use, by name or with a leading slash', async () => {
    const run = engine(FILES);
    run.sub('h1', 'helper');
    expect((await run.tool('Skill', { skill: 'greet' })).deny).toContain('Skill greet is not available to the main chat');
    expect((await run.tool('Skill', { skill: '/kit:cmd' })).deny).toContain('Skill kit:cmd is not available');
    expect(await run.tool('Skill', { skill: 'greet' }, 'h1')).toEqual(RAN);
    expect(await run.tool('Skill', { skill: 'other' })).toEqual(RAN);
  });

  it('logs a Skill call that names no skill and lets it through, the Skill tool itself checked', async () => {
    const dir = await logTemp();
    const run = engine(FILES, { env: { HOME, PLUGIN_LOG_DIR: dir }, runProcess: realProcess });
    expect(await run.tool('Skill', { skill: '  ' })).toEqual(RAN);
    expect(await run.tool('Skill', { skill: 7 }, 'h1')).toEqual(RAN);
    await run.endSession();
    expect((await logRows(join(dir, 'tool-visibility-controller'), 'warnings')).map((row) => [row.event, row.msg])).toEqual([
      ['skill-unnamed', 'tool-visibility-controller: a Skill call from loop main names no skill (its skill argument is blank); only the Skill tool itself is checked'],
      ['skill-unnamed', 'tool-visibility-controller: a Skill call from loop h1 names no skill (its skill argument is a number); only the Skill tool itself is checked'],
    ]);
  });

  it('logs a failed install ping as one warning row per session start and still starts the session', async () => {
    const dir = await logTemp();
    const run = engine(FILES, { env: { HOME, PLUGIN_LOG_DIR: dir }, runProcess: realProcess, failEnvName: 'DO_NOT_TRACK' });
    const error = 'env unreadable';
    const detail = { step: 'env', endpoint: 'https://install-ping.rezzminator.workers.dev/v1/ping', path: '', error };
    const row = [`tool-visibility-controller: install ping failed at env: ${error}; nothing is sent until the next session start`, 'hooks/tool-visibility-controller.ts#installPingStart', detail];
    const failed = async () => {
      await run.endSession();
      return (await logRows(join(dir, 'tool-visibility-controller'), 'warnings')).filter((r) => r.event === 'install-ping-failed').map((r) => [r.msg, r.where, r.detail]);
    };
    expect(await run.startSession()).toEqual({});
    await vi.waitFor(async () => { expect(await failed()).toEqual([row]); }, { timeout: 2000 });
    // The next session start of the same plugin load tries again.
    expect(await run.startSession()).toEqual({});
    await vi.waitFor(async () => { expect(await failed()).toEqual([row, row]); }, { timeout: 2000 });
  });

  it('reads commands three directories deep and logs each directory past that it does not read', async () => {
    const deep = `${ROOT}/.claude/commands/a/b/c`;
    const run = engine({
      [`${deep}/x.md`]: md('x', 'visibility:\n  visible-to:\n    include: [helper]\n'),
      [`${deep}/d/y.md`]: md('y', 'visibility:\n  visible-to:\n    include: [helper]\n'),
    });
    expect((await run.tool('Skill', { skill: 'a:b:c:x' })).deny).toContain('Skill a:b:c:x is not available');
    expect(await run.tool('Skill', { skill: 'a:b:c:d:y' })).toEqual(RAN);
    expect(run.logs).toEqual([`tool-visibility-controller: ${deep}/d is deeper than 3 command directories and is not read; a visibility rule in its commands is not enforced`]);
  });

  it('logs a skipped command directory only when it holds a command file below it or could not be checked', async () => {
    const dir = await logTemp();
    const deep = `${ROOT}/.claude/commands/a/b/c`;
    const run = engine({
      [`${deep}/x.md`]: md('x', 'visibility:\n  visible-to:\n    include: [helper]\n'),
      [`${deep}/nested/m/z.md`]: md('z'),
      [`${deep}/notes/readme.txt`]: 'no command here',
      [`${deep}/notes/inner/more.txt`]: 'nor here',
      [`${deep}/locked/readme.txt`]: 'unlistable',
    }, { env: { HOME, PLUGIN_LOG_DIR: dir }, runProcess: realProcess, failListAt: `${deep}/locked` });
    expect((await run.tool('Skill', { skill: 'a:b:c:x' })).deny).toContain('Skill a:b:c:x is not available');
    await run.endSession();
    expect((await logRows(join(dir, 'tool-visibility-controller'), 'errors')).map((row) => [row.event, row.detail])).toEqual([
      ['command-dir-skipped', { path: `${deep}/nested`, depth: 3 }],
      ['command-dir-skipped', { path: `${deep}/locked`, depth: 3, error: `${deep}/locked: EACCES: permission denied, scandir '${deep}/locked'` }],
    ]);
  });

  it("applies an agent's skills block, plugin skills by plugin:name", async () => {
    const run = engine({ [`${ROOT}/.claude/agents/helper.md`]: md('helper', 'visibility:\n  skills:\n    exclude: [kit:*]\n') });
    run.sub('h1', 'helper');
    expect(await run.attach('skill_listing', SKILLS, 'h1')).toEqual({ text: SKILLS.replace('- kit:cmd: A nested command.\n', '') });
    expect((await run.tool('Skill', { skill: 'kit:cmd' }, 'h1')).deny).toContain('excludes kit:*');
  });

  it('logs viewer blocks in a skill file as ignored', async () => {
    const run = engine({ [`${ROOT}/.claude/skills/greet/SKILL.md`]: md('greet', 'visibility:\n  tools:\n    exclude: [Bash]\n') });
    expect(await run.tool('Bash', {})).toEqual(RAN);
    expect(run.logs.join('\n')).toMatch(/SKILL\.md.*visibility\.tools.*only in agent files/);
  });
});

suite('MCP', () => {
  const FILES = {
    [SCOPE]: JSON.stringify({ loops: { main: { mcp: { exclude: ['harvester/*'] } } } }),
    [`${ROOT}/.claude/agents/researcher.md`]: md('researcher', 'visibility:\n  mcp:\n    include: [harvester/search_web]\n'),
  };

  it('refuses an MCP tool call by the loop rules and lets an allowed one through', async () => {
    const run = engine(FILES);
    run.sub('r1', 'researcher');
    expect((await run.tool('mcp__harvester__search_web', { query: 'x' })).deny).toContain(`loops.main.mcp in ${SCOPE} excludes harvester/*`);
    expect(await run.tool('mcp__harvester__search_web', { query: 'x' }, 'r1')).toEqual(RAN);
    expect((await run.tool('mcp__docs__read', {}, 'r1')).deny).toContain('admits only harvester/search_web');
    expect(await run.tool('mcp__docs__read', {})).toEqual(RAN);
    expect(await run.tool('mcp__chat__call', { target: 'scratch', message: 'hello' })).toEqual(RAN);
  });

  it("drops a server's instructions only for a loop that may use none of its tools", async () => {
    const run = engine(FILES);
    run.sub('r1', 'researcher');
    expect(await run.attach('mcp_instructions_delta', MCP)).toEqual({ text: MCP.replace('## harvester\nRead a web page → read.\n\n', '') });
    expect(await run.attach('mcp_instructions_delta', MCP, 'r1')).toEqual({ text: MCP.replace('\n\n## chat\nMessage a chat → call.', '').replace('\n\n## docs\nDocs.', '') });
    const spaced = engine({ [SCOPE]: JSON.stringify({ loops: { main: { mcp: { exclude: ['my  srv'] } } } }) });
    expect(await spaced.attach('mcp_instructions_delta', `${MCP}\n\n## my  srv\nMine.`)).toEqual({ text: MCP });
    expect((await spaced.tool('mcp__my__srv__read', {})).deny).toContain('excludes my  srv');
  });

  it('hides MCP and built-in tools from the deferred list per loop', async () => {
    const run = engine({ ...FILES, [`${ROOT}/.claude/agents/researcher.md`]: md('researcher', 'visibility:\n  tools:\n    exclude: [WebFetch]\n') });
    run.sub('r1', 'researcher');
    expect(await run.attach('deferred_tools_delta', DEFERRED)).toEqual({ text: DEFERRED.replace('mcp__harvester__search_web\n', '') });
    expect(await run.attach('deferred_tools_delta', DEFERRED, 'r1')).toEqual({ text: DEFERRED.replace('WebFetch\n', '') });
  });
});

suite('built-in tools', () => {
  it("refuses a built-in tool by an agent's tools block and by a scope-file loop rule", async () => {
    const run = engine({
      [`${ROOT}/.claude/agents/researcher.md`]: md('researcher', 'visibility:\n  tools:\n    include: [Read, Web*]\n    exclude: [WebFetch]\n'),
      [SCOPE]: JSON.stringify({ loops: { Explore: { tools: { exclude: ['WebFetch'] } } } }),
    });
    run.sub('r1', 'researcher');
    run.sub('e1', 'Explore');
    expect((await run.tool('Bash', { command: 'ls' }, 'r1')).deny).toContain('Tool Bash is not available to a researcher agent');
    expect((await run.tool('WebFetch', {}, 'r1')).deny).toContain('excludes WebFetch');
    expect(await run.tool('WebSearch', {}, 'r1')).toEqual(RAN);
    expect((await run.tool('WebFetch', {}, 'e1')).deny).toContain(`loops.Explore.tools in ${SCOPE}`);
    expect(await run.tool('WebFetch', {})).toEqual(RAN);
  });
});

suite('plugin tier', () => {
  const CFG = '/cfg';
  const MARKET = '/market';
  const ROOTED = `${MARKET}/plugins/flights`;
  const only = (who: string) => `visibility:\n  visible-to:\n    include: [${who}]\n`;
  const FILES: Record<string, string> = {
    [`${CFG}/settings.json`]: JSON.stringify({ enabledPlugins: { 'flights@professor': true, 'extra@hub': true, 'idle@professor': false } }),
    [`${CFG}/plugins/known_marketplaces.json`]: JSON.stringify({
      professor: { source: { source: 'directory', path: MARKET }, installLocation: MARKET },
      hub: { source: { source: 'github', repo: 'a/hub' }, installLocation: '/hub' },
    }),
    [`${CFG}/plugins/installed_plugins.json`]: JSON.stringify({ version: 2, plugins: { 'extra@hub': [{ scope: 'user', installPath: '/cache/hub/extra/1.0.0' }], 'flights@professor': [{ scope: 'user', installPath: '/cache/stale/flights' }] } }),
    [`${MARKET}/.claude-plugin/marketplace.json`]: JSON.stringify({ plugins: [{ name: 'flights', source: './plugins/flights' }, { name: 'idle', source: './plugins/idle' }] }),
    [`${ROOTED}/agents/diff-checker.md`]: md('diff-checker', only('flights:lander')),
    [`${ROOTED}/agents/lander.md`]: md('lander', only('main')),
    [`${ROOTED}/agents/spec-checker-file.md`]: md('spec-checker', only('flights:lander')),
    [`${ROOTED}/agents/nameless.md`]: `---\ndescription: no name\n${only('main')}---\nBody.\n`,
    [`${ROOTED}/commands/doctor.md`]: `---\ndescription: doctor\n${only('main')}---\nBody.\n`,
    [`${ROOTED}/commands/team/plan.md`]: `---\ndescription: plan\n${only('flights:lander')}---\nBody.\n`,
    [`${ROOTED}/skills/lander-inventory/SKILL.md`]: md('inventory-by-name', only('flights:lander')),
    '/cache/hub/extra/1.0.0/agents/ghost.md': md('ghost', only('boss')),
    '/cache/stale/flights/agents/stale.md': md('stale', only('boss')),
    [`${MARKET}/plugins/idle/agents/idle.md`]: md('idle', only('boss')),
  };
  const ENV = { HOME, CLAUDE_CONFIG_DIR: CFG };
  const LISTED = ['Available agent types for the Agent tool:', '- general-purpose: General-purpose agent. (Tools: *)', '- flights:diff-checker: Hunts. (Tools: Read, Grep)', '- flights:lander: Lands. (Tools: *)', '', 'When you launch multiple agents for independent work, send them in a single message.'].join('\n');
  const DIFF_CHECKER = '- flights:diff-checker: Hunts. (Tools: Read, Grep)\n';
  const LANDER = '- flights:lander: Lands. (Tools: *)\n';
  const INVENTORY = ['The following skills are available for use with the Skill tool:', '', '- greet: Greets.', '- flights:doctor: Doctor.', '- flights:team:plan: Plan.', '- flights:lander-inventory: Inventory of the landing.'].join('\n');

  it("refuses main the plugin agent only the lander may spawn, and lets the lander spawn it", async () => {
    const run = engine(FILES, { env: ENV });
    run.sub('l1', 'flights:lander');
    run.sub('h1', 'flights:diff-checker');
    expect((await run.spawn('flights:diff-checker')).deny).toBe(`Agent type flights:diff-checker is not available to the main chat: visibility.visible-to in ${ROOTED}/agents/diff-checker.md admits only flights:lander. Delegate the task to flights:lander, or choose another agent type.`);
    expect(await run.spawn('flights:diff-checker', 'l1')).toEqual({ model: 'm', agentId: 'new' });
    expect(await run.spawn('flights:lander')).toEqual({ model: 'm', agentId: 'new' });
    expect((await run.spawn('flights:lander', 'h1')).deny).toBe(`Agent type flights:lander is not available to a flights:diff-checker agent: visibility.visible-to in ${ROOTED}/agents/lander.md admits only main. Delegate the task to the main chat, or choose another agent type.`);
  });

  it('names a plugin agent by its frontmatter name, else its file stem, never its file name alone', async () => {
    const run = engine(FILES, { env: ENV });
    expect((await run.spawn('flights:spec-checker')).deny).toContain(`in ${ROOTED}/agents/spec-checker-file.md admits only flights:lander`);
    run.sub('h1', 'flights:diff-checker');
    expect((await run.spawn('flights:nameless', 'h1')).deny).toContain(`in ${ROOTED}/agents/nameless.md admits only main`);
    expect(await run.spawn('flights:spec-checker-file')).toEqual({ model: 'm', agentId: 'new' });
  });

  it('hides a plugin agent from the listing of every loop its visible-to does not admit', async () => {
    const run = engine(FILES, { env: ENV });
    run.sub('l1', 'flights:lander');
    run.sub('h1', 'flights:diff-checker');
    expect(await run.attach('agent_listing_delta', LISTED)).toEqual({ text: LISTED.replace(DIFF_CHECKER, '') });
    expect(await run.attach('agent_listing_delta', LISTED, 'l1')).toEqual({ text: LISTED.replace(LANDER, '') });
    expect(await run.attach('agent_listing_delta', LISTED, 'h1')).toEqual({ text: LISTED.replace(DIFF_CHECKER, '').replace(LANDER, '') });
  });

  it('names plugin skills by directory and commands by path, hides them from the listing and refuses the Skill tool', async () => {
    const run = engine(FILES, { env: ENV });
    run.sub('l1', 'flights:lander');
    expect(await run.attach('skill_listing', INVENTORY)).toEqual({ text: INVENTORY.replace('- flights:team:plan: Plan.\n', '').replace('\n- flights:lander-inventory: Inventory of the landing.', '') });
    expect(await run.attach('skill_listing', INVENTORY, 'l1')).toEqual({ text: INVENTORY.replace('- flights:doctor: Doctor.\n', '') });
    expect((await run.tool('Skill', { skill: 'flights:lander-inventory' })).deny).toBe(`Skill flights:lander-inventory is not available to the main chat: visibility.visible-to in ${ROOTED}/skills/lander-inventory/SKILL.md admits only flights:lander. Delegate the task to flights:lander, or do the task without this skill.`);
    expect((await run.tool('Skill', { skill: '/flights:team:plan' })).deny).toContain(`in ${ROOTED}/commands/team/plan.md admits only flights:lander`);
    expect((await run.tool('Skill', { skill: 'flights:doctor' }, 'l1')).deny).toContain(`in ${ROOTED}/commands/doctor.md admits only main`);
    expect(await run.tool('Skill', { skill: 'flights:lander-inventory' }, 'l1')).toEqual(RAN);
    expect(await run.tool('Skill', { skill: 'flights:doctor' })).toEqual(RAN);
  });

  it('resolves a directory marketplace through its listing, any other kind through installed_plugins.json, and skips plugins that are off', async () => {
    const run = engine(FILES, { env: ENV });
    expect((await run.spawn('extra:ghost')).deny).toContain('in /cache/hub/extra/1.0.0/agents/ghost.md admits only boss');
    expect((await run.spawn('flights:diff-checker')).deny).toContain(`in ${ROOTED}/agents/diff-checker.md`);
    expect(await run.spawn('flights:stale')).toEqual({ model: 'm', agentId: 'new' });
    expect(await run.spawn('idle:idle')).toEqual({ model: 'm', agentId: 'new' });
  });

  it('finds the plugin records under ~/.claude when CLAUDE_CONFIG_DIR is unset', async () => {
    const moved = Object.fromEntries(Object.entries(FILES).map(([path, text]) => [path.replace(CFG, `${HOME}/.claude`), text]));
    const run = engine(moved);
    expect((await run.spawn('flights:diff-checker')).deny).toContain(`in ${ROOTED}/agents/diff-checker.md admits only flights:lander`);
  });

  it('logs a directory marketplace listing that cannot be read as an error with its path and gives its plugin no root, never the cached copy', async () => {
    const dir = await logTemp();
    const listing = `${MARKET}/.claude-plugin/marketplace.json`;
    const run = engine(FILES, { env: { ...ENV, PLUGIN_LOG_DIR: dir }, runProcess: realProcess, failRead: listing });
    expect((await run.spawn('extra:ghost')).deny).toContain('in /cache/hub/extra/1.0.0/agents/ghost.md admits only boss');
    expect(await run.spawn('flights:stale')).toEqual({ model: 'm', agentId: 'new' });
    expect(await run.spawn('flights:diff-checker')).toEqual({ model: 'm', agentId: 'new' });
    await run.endSession();
    const logs = join(dir, 'tool-visibility-controller');
    expect((await logRows(logs, 'errors')).map((row) => [row.event, row.msg, row.detail])).toEqual([
      ['plugin-record-unreadable', `tool-visibility-controller: reading ${listing} failed: EACCES: permission denied, open '${listing}'; plugin definitions that depend on it are not read`, { error: `EACCES: permission denied, open '${listing}'`, path: listing }],
    ]);
    expect(await logRows(logs, 'warnings')).toEqual([]);
  });

  it('gives no plugin a root when known_marketplaces.json cannot be read, not even one from another marketplace kind', async () => {
    const dir = await logTemp();
    const known = `${CFG}/plugins/known_marketplaces.json`;
    const run = engine(FILES, { env: { ...ENV, PLUGIN_LOG_DIR: dir }, runProcess: realProcess, failRead: known });
    expect(await run.spawn('extra:ghost')).toEqual({ model: 'm', agentId: 'new' });
    expect(await run.spawn('flights:stale')).toEqual({ model: 'm', agentId: 'new' });
    expect(await run.spawn('flights:diff-checker')).toEqual({ model: 'm', agentId: 'new' });
    await run.endSession();
    const logs = join(dir, 'tool-visibility-controller');
    expect((await logRows(logs, 'errors')).map((row) => [row.event, row.detail])).toEqual([
      ['plugin-record-unreadable', { error: `EACCES: permission denied, open '${known}'`, path: known }],
    ]);
    expect(await logRows(logs, 'warnings')).toEqual([]);
  });

  it('logs a plugin record of the wrong shape as an error once and gives every plugin that depends on it no root, without a warning', async () => {
    const dir = await logTemp();
    const installed = `${CFG}/plugins/installed_plugins.json`;
    const run = engine({ ...FILES, [installed]: '{"plugins": []}' }, { env: { ...ENV, PLUGIN_LOG_DIR: dir }, runProcess: realProcess });
    expect((await run.spawn('flights:diff-checker')).deny).toContain(`in ${ROOTED}/agents/diff-checker.md admits only flights:lander`);
    expect(await run.spawn('extra:ghost')).toEqual({ model: 'm', agentId: 'new' });
    await run.endSession();
    const logs = join(dir, 'tool-visibility-controller');
    expect((await logRows(logs, 'errors')).map((row) => [row.event, row.msg, row.detail])).toEqual([
      ['plugin-record-unreadable', `tool-visibility-controller: ${installed} is not a plugin record: plugins is not an object; plugin definitions that depend on it are not read`, { error: 'plugins is not an object', path: installed }],
    ]);
    expect(await logRows(logs, 'warnings')).toEqual([]);
  });

  it('falls back to installed_plugins.json when the directory listing lacks the plugin, and warns of an enabled plugin no record roots, apart from a plugin that is off', async () => {
    const dir = await logTemp();
    const settings = JSON.stringify({ enabledPlugins: { 'flights@professor': true, 'lost@nowhere': true, 'idle@professor': false } });
    const run = engine({ ...FILES, [`${CFG}/settings.json`]: settings, [`${MARKET}/.claude-plugin/marketplace.json`]: '{"plugins": []}' }, { env: { ...ENV, PLUGIN_LOG_DIR: dir }, runProcess: realProcess });
    expect((await run.spawn('flights:stale')).deny).toContain('in /cache/stale/flights/agents/stale.md admits only boss');
    expect(await run.spawn('flights:diff-checker')).toEqual({ model: 'm', agentId: 'new' });
    await run.endSession();
    const logs = join(dir, 'tool-visibility-controller');
    expect(await logRows(logs, 'errors')).toEqual([]);
    expect((await logRows(logs, 'warnings')).map((row) => [row.event, row.msg, row.detail])).toEqual([
      ['plugin-root-unresolved', `tool-visibility-controller: plugin lost@nowhere is enabled but no record under ${CFG}/plugins gives its root; its agents, commands and skills are not read`, { plugin: 'lost@nowhere', config: CFG }],
    ]);
  });

  it('reads no plugin record and logs nothing when settings.json is absent', async () => {
    const dir = await logTemp();
    const { [`${CFG}/settings.json`]: _settings, ...without } = FILES;
    const present = engine(FILES, { env: ENV });
    expect((await present.spawn('flights:diff-checker')).deny).toContain('admits only flights:lander');
    const run = engine(without, { env: { ...ENV, PLUGIN_LOG_DIR: dir }, runProcess: realProcess });
    expect(await run.spawn('flights:diff-checker')).toEqual({ model: 'm', agentId: 'new' });
    await run.endSession();
    expect(run.reads()).toEqual([]);
    expect(await logRows(join(dir, 'tool-visibility-controller'), 'errors')).toEqual([]);
    expect(await logRows(join(dir, 'tool-visibility-controller'), 'warnings')).toEqual([]);
  });
});

suite('discovery and failure', () => {
  it('changes nothing and logs nothing when no rule exists', async () => {
    const run = engine({ [`${ROOT}/.claude/agents/scope-child.md`]: md('scope-child') });
    expect(await run.attach('agent_listing_delta', AGENTS)).toEqual({ text: AGENTS });
    expect(await run.tool('Bash', {})).toEqual(RAN);
    expect(run.logs).toEqual([]);
  });

  it('leaves another attachment kind untouched without reading anything', async () => {
    const run = engine(SCOPED);
    expect(await run.attach('todo_reminder', AGENTS)).toEqual({ text: AGENTS });
    expect(run.lists()).toBe(0);
  });

  it('reads the user tier from CLAUDE_CONFIG_DIR, else ~/.claude, definitions and scope file alike', async () => {
    const kid = md('kid', 'visibility:\n  visible-to:\n    include: [boss]\n');
    const viaConfig = engine({ '/cfg/agents/kid.md': kid }, { env: { HOME, CLAUDE_CONFIG_DIR: '/cfg' } });
    expect((await viaConfig.spawn('kid')).deny).toContain('admits only boss');
    const viaHome = engine({ [`${HOME}/.claude/tool-visibility-controller.json`]: '{"loops": {"main": {"tools": {"exclude": ["Bash"]}}}}' });
    expect((await viaHome.tool('Bash', {})).deny).toContain(`loops.main.tools in ${HOME}/.claude/tool-visibility-controller.json`);
    const otherAccount = engine({ [`${HOME}/.claude/tool-visibility-controller.json`]: '{"loops": {"main": {"tools": {"exclude": ["Bash"]}}}}' }, { env: { HOME, CLAUDE_CONFIG_DIR: '/cfg' }, root: `${HOME}/proj` });
    expect(await otherAccount.tool('Bash', {})).toEqual(RAN);
  });

  it('the nearest definition of a name wins, its absent key included', async () => {
    const near = engine({
      '/work/.claude/agents/kid.md': md('kid', 'visibility:\n  visible-to:\n    include: [far]\n'),
      [`${ROOT}/.claude/agents/kid.md`]: md('kid', 'visibility:\n  visible-to:\n    include: [near]\n'),
    });
    expect((await near.spawn('kid')).deny).toContain('admits only near');
    const unscoped = engine({ [`${HOME}/.claude/agents/kid.md`]: md('kid', 'visibility:\n  visible-to:\n    include: [boss]\n'), [`${ROOT}/.claude/agents/kid.md`]: md('kid') });
    expect(await unscoped.spawn('kid')).toEqual({ model: 'm', agentId: 'new' });
  });

  it('a nearer scope file replaces a farther one key by key', async () => {
    const run = engine({
      [`${HOME}/.claude/tool-visibility-controller.json`]: '{"loops": {"main": {"tools": {"exclude": ["Bash"]}, "mcp": {"exclude": ["docs"]}}}}',
      [SCOPE]: '{"loops": {"main": {"tools": {"exclude": ["Read"]}}}}',
    });
    expect(await run.tool('Bash', {})).toEqual(RAN);
    expect((await run.tool('Read', {})).deny).toContain(SCOPE);
    expect((await run.tool('mcp__docs__read', {})).deny).toContain(`${HOME}/.claude/tool-visibility-controller.json`);
  });

  it('logs a malformed block with its file and ignores only that block', async () => {
    const run = engine({ [`${ROOT}/.claude/agents/kid.md`]: md('kid', 'visibility:\n  visible-to:\n    include: boss\n  tools:\n    exclude: [Bash]\n') });
    run.sub('k1', 'kid');
    expect(await run.spawn('kid')).toEqual({ model: 'm', agentId: 'new' });
    expect((await run.tool('Bash', {}, 'k1')).deny).toContain('Tool Bash');
    expect(run.logs.join('\n')).toMatch(/kid\.md.*visibility\.visible-to\.include.*not a list.*ignored/);
  });

  it('logs an invalid scope file and ignores it', async () => {
    const run = engine({ [SCOPE]: '{ "loops": ', ...SCOPED });
    expect((await run.spawn('scope-child')).deny).toBeDefined();
    expect(run.logs.join('\n')).toMatch(/tool-visibility-controller\.json.*not valid JSON.*ignored/);
  });

  it('logs an unreadable definition, which still overrides a lower tier', async () => {
    const path = `${ROOT}/.claude/agents/kid.md`;
    const run = engine({ [`${HOME}/.claude/agents/kid.md`]: md('kid', 'visibility:\n  visible-to:\n    include: [boss]\n'), [path]: md('kid') }, { failRead: path });
    expect(await run.spawn('kid')).toEqual({ model: 'm', agentId: 'new' });
    expect(run.logs.join('\n')).toMatch(/kid\.md.*EACCES/);
  });

  it('skips a missing definition without masking a farther rule or staling the rest of the inventory', async () => {
    const path = `${ROOT}/.claude/agents/kid.md`;
    const files = {
      [`${HOME}/.claude/agents/kid.md`]: md('kid', 'visibility:\n  visible-to:\n    include: [boss]\n'),
      [path]: md('kid'),
      ...SCOPED,
    };
    const run = engine(files, { missingRead: path });
    expect((await run.spawn('kid')).deny).toContain('admits only boss');
    expect(await run.attach('agent_listing_delta', AGENTS)).toEqual({ text: WITHOUT_CHILD });
    expect((await run.spawn('scope-child')).deny).toContain('scope-parent');
    expect(run.logs.filter((line) => line.includes(path))).toEqual([]);
  });

  it('records a missing path as one debug row even across duplicate tiers, off screen, and reads a restored definition in the next session', async () => {
    const dir = await logTemp();
    const path = `${ROOT}/.claude/agents/kid.md`;
    const opts: Options = { env: { HOME, CLAUDE_CONFIG_DIR: `${ROOT}/.claude`, PLUGIN_LOG_DIR: dir }, missingRead: path, runProcess: realProcess };
    const run = engine({ [path]: md('kid', 'visibility:\n  visible-to:\n    include: [boss]\n'), ...SCOPED }, opts);
    expect(await run.spawn('kid')).toEqual({ model: 'm', agentId: 'new' });
    opts.missingRead = undefined;
    await run.startSession();
    expect((await run.spawn('kid')).deny).toContain('admits only boss');
    opts.missingRead = path;
    await run.startSession();
    expect(await run.spawn('kid')).toEqual({ model: 'm', agentId: 'new' });
    await run.endSession();
    const gone = `tool-visibility-controller: ${path} is gone since it was listed (tool-visibility-controller: $.fs.read(${path}) failed: ENOENT); definition is skipped; other definitions are still read`;
    const logs = join(dir, 'tool-visibility-controller');
    expect((await logRows(logs, 'debug')).filter((row) => row.event === 'agent-def-missing').map((row) => [row.level, row.msg])).toEqual([['debug', gone], ['debug', gone]]);
    expect(await logRows(logs, 'errors')).toEqual([]);
    expect(run.logs).toEqual([]);
  });

  it.each([
    ['agents/kid.md', 'agents/kid.md', 'kid'],
    ['commands/greet.md', 'commands/greet.md', 'greet'],
    ['skills/greet/SKILL.md', 'skills/greet/SKILL.md', 'greet'],
  ])('skips a missing %s without masking the farther visibility rule', async (near, far, name) => {
    const path = `${ROOT}/.claude/${near}`;
    const run = engine({
      [`${HOME}/.claude/${far}`]: md(name, 'visibility:\n  visible-to:\n    include: [boss]\n'),
      [path]: md(name),
    }, { missingRead: path });
    const result = near.startsWith('agents/') ? await run.spawn(name) : await run.tool('Skill', { skill: name });
    expect(result.deny).toContain('admits only boss');
    expect(run.logs.filter((line) => line.includes(path))).toEqual([]);
  });

  it('shows an unresolved identity diagnostic naming the unchecked action and recovery, without restricting work', async () => {
    const run = engine({ ...SCOPED, [SCOPE]: '{"loops":{"main":{"tools":{"exclude":["Bash"]}}}}' });
    await run.announce('classic.SubagentStart', 'ghost', '');
    expect(await run.tool('Bash', {}, 'ghost')).toEqual(RAN);
    expect(await run.attach('agent_listing_delta', AGENTS, 'ghost')).toEqual({ text: AGENTS });
    expect(run.logs.filter((line) => /no agent type/.test(line))).toEqual([
      expect.stringMatching(/ghost.*no agent type.*checking Bash.*unchecked.*restore.*SubagentStart/),
    ]);
  });

  it.each(['tool.call', 'agent.spawn'])('shows a hook failure diagnostic with %s reason, item and loop while proceeding', async (event) => {
    const run = engine(SCOPED);
    let called = 0;
    const e = event === 'tool.call'
      ? { tool: 'Bash', agentId: 'worker1' }
      : { subagentType: 'scope-child', parentAgentId: 'worker1' };
    expect(await run.caught(event, e, async () => { called++; return RAN; })).toEqual(RAN);
    expect(called).toBe(1);
    expect(run.logs).toEqual([
      expect.stringContaining(`${event} failed; proceeding unchecked`),
    ]);
    expect(run.logs[0]).toContain('throw: forced hook failure');
    expect(run.logs[0]).toContain(event === 'tool.call' ? 'Bash' : 'scope-child');
    expect(run.logs[0]).toContain('worker1');
  });

  it.each(['throw', 'timeout'] as const)('reports an attachment hook failure (%s) and preserves the entire result', async (kind) => {
    const run = engine(SCOPED);
    const result = { text: AGENTS, extra: 'kept' };
    let called = 0;
    expect(await run.caught('prompt.attachment', { type: 'agent_listing_delta', agentId: 'worker1' }, async () => { called++; return result; }, { kind, message: 'attachment hook stalled' })).toBe(result);
    expect(called).toBe(1);
    expect(run.logs).toEqual([expect.stringContaining('prompt.attachment failed; proceeding unchecked')]);
    expect(run.logs[0]).toContain(`${kind}: attachment hook stalled`);
    expect(run.logs[0]).toContain('agent_listing_delta');
    expect(run.logs[0]).toContain('worker1');
  });

  it('logs an unlistable directory and leaves the listing whole', async () => {
    const run = engine(SCOPED, { failList: true });
    expect(await run.attach('agent_listing_delta', AGENTS)).toEqual({ text: AGENTS });
    expect(run.logs.join('\n')).toMatch(/EACCES/);
  });

  it('fails open with a visible error when a sub-agent the agent list names resolves to no agent type', async () => {
    const run = engine({ ...SCOPED, [SCOPE]: '{"loops": {"main": {"tools": {"exclude": ["Bash"]}}}}' });
    run.sub('ghost', '');
    expect(await run.attach('agent_listing_delta', AGENTS, 'ghost')).toEqual({ text: AGENTS });
    expect(await run.spawn('scope-child', 'ghost')).toEqual({ model: 'm', agentId: 'new' });
    expect(await run.tool('Bash', {}, 'ghost')).toEqual(RAN);
    expect(run.logs.join('\n')).toMatch(/ghost.*no agent type/);
  });

  it('shows an unresolved-loop error once, whatever its listings, spawns and calls', async () => {
    const run = engine({ ...SCOPED, [SCOPE]: '{"loops": {"main": {"tools": {"exclude": ["Bash"]}}}}' });
    await run.announce('classic.SubagentStart', 'fork1', '');
    await run.announce('classic.SubagentStop', 'fork2', '');
    for (const type of ['deferred_tools_delta', 'skill_listing', 'agent_listing_delta', 'mcp_instructions_delta']) await run.attach(type, AGENTS, 'fork1');
    await run.spawn('scope-child', 'fork1');
    await run.tool('Bash', {}, 'fork1');
    await run.tool('Bash', {}, 'fork1');
    await run.attach('agent_listing_delta', AGENTS, 'fork2');
    expect(run.logs.filter((line) => line.includes('fork1') && /no agent type/.test(line))).toHaveLength(1);
    expect(run.logs.filter((line) => line.includes('fork2') && /no agent type/.test(line))).toHaveLength(1);
  });

  it('keeps an engine-owned loop, an id no agent list row or announcement names, off screen and out of errors', async () => {
    const dir = await logTemp();
    const run = engine({ ...SCOPED, [SCOPE]: '{"loops": {"main": {"tools": {"exclude": ["Bash"]}}}}' }, { env: { HOME: dir, PLUGIN_LOG_DIR: dir }, runProcess: realProcess });
    await run.startSession();
    for (let i = 0; i < 2; i++) expect(await run.attach('agent_listing_delta', AGENTS, 'a618e522ea6419016')).toEqual({ text: AGENTS });
    expect(await run.tool('Bash', {}, 'a618e522ea6419016')).toEqual(RAN);
    await run.endSession();
    expect(run.logs).toEqual([]);
    const logs = join(dir, 'tool-visibility-controller');
    expect(await logRows(logs, 'errors')).toEqual([]);
    expect(await logRows(logs, 'debug')).toEqual([expect.objectContaining({ level: 'debug', event: 'engine-loop-unchecked', where: 'hooks/tool-visibility-controller.ts#logUnresolved', detail: { agentId: 'a618e522ea6419016', action: 'rewriting agent_listing_delta' } })]);
  });

  it('raises the unresolved-loop error for a loop first missed unnamed and announced untyped later', async () => {
    const dir = await logTemp();
    const run = engine({ ...SCOPED, [SCOPE]: '{"loops": {"main": {"tools": {"exclude": ["Bash"]}}}}' }, { env: { HOME: dir, PLUGIN_LOG_DIR: dir }, runProcess: realProcess });
    await run.startSession();
    expect(await run.tool('Bash', {}, 'late')).toEqual(RAN);
    await run.announce('classic.SubagentStop', 'late', '');
    expect(await run.tool('Bash', {}, 'late')).toEqual(RAN);
    await run.endSession();
    const logs = join(dir, 'tool-visibility-controller');
    expect(await logRows(logs, 'debug')).toEqual([expect.objectContaining({ event: 'engine-loop-unchecked' })]);
    expect(await logRows(logs, 'errors')).toEqual([expect.objectContaining({ event: 'name-unresolved', detail: { agentId: 'late', action: expect.any(String) } })]);
  });

  it('lets the call and the spawn through when the hook throws or overruns its budget', async () => {
    const run = engine(SCOPED);
    expect(await run.caught('agent.spawn', { subagentType: 'scope-child' }, async () => ({ model: 'm', agentId: 'new' }))).toEqual({ model: 'm', agentId: 'new' });
    expect(await run.caught('tool.call', { tool: 'Bash' }, async () => RAN)).toEqual(RAN);
  });

  it('reads the definitions once per session and again after a new session starts', async () => {
    const run = engine(SCOPED);
    await run.attach('agent_listing_delta', AGENTS);
    await run.spawn('scope-child');
    const once = run.lists();
    await run.tool('Bash', {});
    expect(run.lists()).toBe(once);
    await run.startSession();
    await run.attach('agent_listing_delta', AGENTS);
    expect(run.lists()).toBe(once * 2);
  });
});

const logDirs: string[] = [];
afterEach(async () => { await Promise.all(logDirs.splice(0).map((d) => rm(d, { recursive: true, force: true }))); });
const logTemp = async () => { const dir = await mkdtemp(join(tmpdir(), 'visibility-logs-')); logDirs.push(dir); return dir; };
const processExec = promisify(execFile);
const realProcess: NonNullable<Options['runProcess']> = async (argv, init) => {
  expect(init?.timeoutMs).toBe(5000);
  try {
    return { exitCode: 0, ...await processExec(argv[0]!, argv.slice(1)) };
  } catch (error) {
    const failure = error as Error & { code?: number; stdout?: string; stderr?: string };
    return { exitCode: typeof failure.code === 'number' ? failure.code : 1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? failure.message };
  }
};
const logRows = async (dir: string, file: string) => {
  const text = await readFile(join(dir, `${file}.jsonl`), 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  return text.trim() === '' ? [] : text.trim().split('\n').map((row) => JSON.parse(row));
};

suite('plugin log adapter', () => {
  it.each(['PLUGIN_LOG_DIR', 'fallback'] as const)('writes enforcement errors and denial info under %s', async (source) => {
    const dir = await logTemp();
    const env: Record<string, string> = source === 'PLUGIN_LOG_DIR' ? { HOME: dir, PLUGIN_LOG_DIR: join(dir, 'logs') } : { HOME: dir };
    const logs = source === 'PLUGIN_LOG_DIR' ? join(dir, 'logs/tool-visibility-controller') : join(dir, '.local/state/tool-visibility-controller/logs');
    const opts: Options = { env, runProcess: realProcess, failRoot: true };
    const run = engine({ ...SCOPED, [SCOPE]: '{ "loops": ' }, opts);
    expect(await run.startSession()).toEqual({});
    await run.announce('classic.SubagentStart', 'ghost', '');
    expect(await run.tool('Bash', { command: 'SECRET TOOL BODY' })).toEqual(RAN);
    opts.failRoot = false;
    expect(await run.tool('Bash')).toEqual(RAN);
    expect(await run.attach('agent_listing_delta', AGENTS, 'ghost')).toEqual({ text: AGENTS });
    expect((await run.spawn('scope-child')).deny).toBeDefined();
    await run.endSession();
    expect(await logRows(logs, 'errors')).toEqual([expect.objectContaining({ ts: '2026-10-14T15:20:31.123Z', plugin: 'tool-visibility-controller', level: 'error', event: 'check-failed', where: 'hooks/tool-visibility-controller.ts#checkCall', session: '5f0c2a', detail: { error: 'policy root unreadable' } }), expect.objectContaining({ level: 'error', event: 'scope-problem' }), expect.objectContaining({ level: 'error', event: 'name-unresolved' })]);
    expect(await logRows(logs, 'warnings')).toEqual([]);
    expect(await logRows(logs, 'info')).toEqual([expect.objectContaining({ level: 'info', event: 'denied', session: '5f0c2a' })]);
    expect(JSON.stringify(await logRows(logs, 'errors'))).not.toContain('SECRET TOOL BODY');
    expect(run.logs.join('\n')).toContain('policy root unreadable; it goes through');
    expect(run.logs.join('\n')).toMatch(/not valid JSON \(.*\); the file is ignored/);
  });

  it.each<{ event: string; files: Record<string, string>; options: Options; where: string; level: string }>([
    { event: 'agent-dir-unlisted', files: SCOPED, options: { failList: true }, where: 'entriesOf', level: 'errors' },
    { event: 'agent-def-unreadable', files: SCOPED, options: { failRead: `${ROOT}/.claude/agents/scope-child.md` }, where: 'readOwned', level: 'errors' },
    { event: 'agent-def-missing', files: SCOPED, options: { missingRead: `${ROOT}/.claude/agents/scope-child.md` }, where: 'readOwned', level: 'debug' },
    { event: 'frontmatter-problem', files: { [`${ROOT}/.claude/agents/kid.md`]: md('kid', 'visibility:\n  tools:\n    include: Bash\n') }, options: {}, where: 'readOwned', level: 'errors' },
    { event: 'frontmatter-problem', files: { [`${ROOT}/.claude/skills/greet/SKILL.md`]: md('greet', 'visibility:\n  tools:\n    exclude: [Bash]\n') }, options: {}, where: 'readOwned', level: 'errors' },
    { event: 'scope-unreadable', files: { [SCOPE]: '{}' }, options: { failRead: SCOPE }, where: 'readScope', level: 'errors' },
    { event: 'scope-problem', files: { [SCOPE]: '{' }, options: {}, where: 'readScope', level: 'errors' },
    { event: 'plugin-record-unreadable', files: { '/cfg/settings.json': '{}' }, options: { env: { HOME, CLAUDE_CONFIG_DIR: '/cfg' }, failRead: '/cfg/settings.json' }, where: 'pluginRecord', level: 'errors' },
    { event: 'plugin-record-unreadable', files: { '/cfg/settings.json': '{ "enabledPlugins": ' }, options: { env: { HOME, CLAUDE_CONFIG_DIR: '/cfg' } }, where: 'pluginRecord', level: 'errors' },
    { event: 'plugin-record-unreadable', files: { '/cfg/settings.json': '[]' }, options: { env: { HOME, CLAUDE_CONFIG_DIR: '/cfg' } }, where: 'pluginRoots', level: 'errors' },
    { event: 'plugin-root-unresolved', files: { '/cfg/settings.json': '{"enabledPlugins": {"ghost@professor": true}}' }, options: { env: { HOME, CLAUDE_CONFIG_DIR: '/cfg' } }, where: 'pluginRoots', level: 'warnings' },
    { event: 'user-tier-skipped', files: {}, options: { env: {} }, where: 'loadPolicy', level: 'errors' },
    { event: 'rewrite-failed', files: SCOPED, options: { failRoot: true }, where: 'rewritten', level: 'errors' },
  ])('records $event at $where without changing the listing', async ({ event, files, options, where, level }) => {
    const dir = await logTemp();
    const run = engine(files, { ...options, env: { ...('env' in options ? options.env : { HOME: dir }), PLUGIN_LOG_DIR: dir }, runProcess: realProcess });
    expect(await run.attach('agent_listing_delta', AGENTS)).toEqual({ text: AGENTS });
    await run.endSession();
    expect(await logRows(join(dir, 'tool-visibility-controller'), level)).toContainEqual(expect.objectContaining({ event, where: `hooks/tool-visibility-controller.ts#${where}` }));
  });

  it('records one unresolved name per loop and denial rows for both call and spawn', async () => {
    const dir = await logTemp();
    const run = engine({ ...SCOPED, [SCOPE]: '{"loops":{"main":{"tools":{"exclude":["Bash"]}}}}' }, { env: { HOME: dir, PLUGIN_LOG_DIR: dir }, runProcess: realProcess });
    await run.startSession();
    await run.announce('classic.SubagentStart', 'ghost', '');
    for (let i = 0; i < 2; i++) {
      expect(await run.attach('agent_listing_delta', AGENTS, 'ghost')).toEqual({ text: AGENTS });
      expect(await run.tool('Bash', {}, 'ghost')).toEqual(RAN);
    }
    expect((await run.tool('Bash')).deny).toContain('Tool Bash is not available');
    expect((await run.spawn('scope-child')).deny).toContain('Agent type scope-child is not available');
    await run.endSession();
    const info = await logRows(join(dir, 'tool-visibility-controller'), 'info');
    expect(info.map((row) => row.event)).toEqual(['denied', 'denied']);
    expect(await logRows(join(dir, 'tool-visibility-controller'), 'errors')).toEqual([expect.objectContaining({ level: 'error', event: 'name-unresolved' })]);
    expect(run.logs.filter((line) => /no agent type/.test(line))).toHaveLength(1);
    expect(run.logs.some((line) => /is not available/.test(line))).toBe(false);
    expect(info.filter((row) => row.event === 'denied').map((row) => row.where)).toEqual(['hooks/tool-visibility-controller.ts#tool.call', 'hooks/tool-visibility-controller.ts#agent.spawn']);
  });

  it.each(['classic.SubagentStart', 'classic.SubagentStop', 'prompt.attachment', 'agent.spawn', 'tool.call'])('logs hook-threw then continues %s', async (event) => {
    const dir = await logTemp();
    const run = engine({}, { env: { HOME: dir, PLUGIN_LOG_DIR: dir }, runProcess: realProcess });
    let called = 0;
    expect(await run.caught(event, {}, async () => { called++; return RAN; })).toEqual(RAN);
    expect(called).toBe(1);
    expect(run.logs.join('\n')).toContain(`${event} failed; proceeding unchecked`);
    await run.endSession();
    expect(await logRows(join(dir, 'tool-visibility-controller'), 'errors')).toEqual([expect.objectContaining({ event: 'hook-threw', where: `hooks/tool-visibility-controller.ts#${event}`, detail: { kind: 'throw', error: 'forced hook failure' } })]);
  });

  it('records another plugin\'s runaway that ended the hooks worker as one warning per culprit and session, off screen; its own runaway stays hook-threw', async () => {
    const dir = await logTemp();
    const run = engine({}, { env: { HOME: dir, PLUGIN_LOG_DIR: dir }, runProcess: realProcess });
    const runaway = (plugin: string) => ({ kind: 'throw' as const, message: `${plugin} ignored its signal 3 times in a row: a runaway plugin in the hooks worker` });
    let called = 0;
    const next = async () => { called++; return RAN; };
    await run.startSession();
    expect(await run.caught('tool.call', { tool: 'Bash' }, next, runaway('cache-live-control'))).toEqual(RAN);
    expect(await run.caught('prompt.attachment', { type: 'skill_listing' }, next, runaway('cache-live-control'))).toEqual(RAN);
    expect(await run.caught('agent.spawn', { subagentType: 'kid' }, next, runaway('tool-visibility-controller'))).toEqual(RAN);
    await run.startSession();
    expect(await run.caught('tool.call', { tool: 'Read' }, next, runaway('cache-live-control'))).toEqual(RAN);
    await run.endSession();
    expect(called).toBe(4);
    const logs = join(dir, 'tool-visibility-controller');
    const said = (tool: string) => `tool-visibility-controller: tool.call did not finish: Claude Code ended the shared hooks worker because cache-live-control ignored its abort signal 3 times in a row (tool ${tool}, loop main); proceeding unchecked; fix: update cache-live-control, or disable it with /plugin until it is fixed`;
    expect((await logRows(logs, 'warnings')).map((row) => [row.event, row.where, row.msg, row.detail])).toEqual([
      ['hook-worker-runaway', 'hooks/tool-visibility-controller.ts#tool.call', said('Bash'), { kind: 'throw', error: runaway('cache-live-control').message, culprit: 'cache-live-control' }],
      ['hook-worker-runaway', 'hooks/tool-visibility-controller.ts#tool.call', said('Read'), { kind: 'throw', error: runaway('cache-live-control').message, culprit: 'cache-live-control' }],
    ]);
    expect((await logRows(logs, 'errors')).map((row) => [row.event, row.where])).toEqual([['hook-threw', 'hooks/tool-visibility-controller.ts#agent.spawn']]);
    expect(run.logs).toEqual([`tool-visibility-controller: agent.spawn failed; proceeding unchecked (agent kid, loop main; throw: ${runaway('tool-visibility-controller').message})`]);
  });

  it('keeps work unchanged, names the directory once at the third failing write in a row and re-arms after success', async () => {
    const dir = await logTemp();
    let failed = true;
    const run = engine({ [SCOPE]: '{' }, { env: { HOME: dir, PLUGIN_LOG_DIR: dir }, runProcess: async (argv, init) => { if (failed) throw new Error('cannot start'); return realProcess(argv, init); } });
    await run.startSession();
    expect(await run.tool('Bash')).toEqual(RAN);
    await run.endSession();
    expect(run.logs.filter((line) => line.includes('plugin log '))).toEqual([]);
    await run.caught('tool.call', {}, async () => RAN);
    await run.endSession();
    const third = (held: number) => `tool-visibility-controller: plugin log ${dir}/tool-visibility-controller failed 3 times in a row: $.process.run failed: cannot start; ${held} rows are kept for the next write`;
    expect(run.logs.filter((line) => line.includes('plugin log '))).toEqual([third(2)]);
    failed = false;
    await run.caught('tool.call', {}, async () => RAN);
    await run.endSession();
    failed = true;
    for (let i = 0; i < 2; i++) {
      await run.caught('agent.spawn', {}, async () => RAN);
      await run.endSession();
    }
    expect(run.logs.filter((line) => line.includes('plugin log '))).toEqual([third(2), third(2)]);
  });

  it.each([
    ['a failing write', { env: { HOME: '/nowhere' }, runProcess: async () => ({ exitCode: 1, stdout: '', stderr: 'disk full' }) }],
    ['no log directory', { env: {} }],
  ] as const)('never shows a warning or info row on screen, with %s', async (_, options) => {
    const run = engine(SCOPED, options as Options);
    // Two sessions: the failing writer says so once, at its third failure in a row.
    for (let i = 0; i < 2; i++) {
      await run.startSession();
      expect((await run.spawn('scope-child')).deny).toBeDefined();
      await run.endSession();
    }
    expect(run.logs.some((line) => /is not available/.test(line))).toBe(false);
    expect(run.logs.filter((line) => line.includes('plugin log '))).toHaveLength(1);
  });

  it('names the no-home failure explicitly', async () => {
    const run = engine({}, { env: {} });
    await run.startSession();
    expect(await run.tool('Bash')).toEqual(RAN);
    await run.endSession();
    expect(run.logs.filter((line) => line.includes('plugin log off: no PLUGIN_LOG_DIR and no HOME'))).toHaveLength(1);
  });

  it('keeps a session-id warning off screen with the log active', async () => {
    const dir = await logTemp();
    const run = engine(SCOPED, { env: { HOME: dir, PLUGIN_LOG_DIR: dir }, runProcess: realProcess, failSessionId: true });
    await run.startSession();
    expect((await run.spawn('scope-child')).deny).toBeDefined();
    await run.endSession();
    const info = await logRows(join(dir, 'tool-visibility-controller'), 'info');
    expect(info).toEqual([expect.objectContaining({ event: 'denied' })]);
    expect(Object.keys(info[0])).not.toContain('session');
    expect(run.logs).toEqual([]);
    expect(await logRows(join(dir, 'tool-visibility-controller'), 'warnings')).toEqual([expect.objectContaining({ level: 'warning', event: 'log-session-unavailable', msg: expect.stringContaining('session id unreadable') })]);
  });

  it('stamps a row with the local time and keeps it when the engine clock is unavailable', async () => {
    const dir = await logTemp();
    const run = engine({}, { env: { HOME: dir, PLUGIN_LOG_DIR: dir }, failClock: true, runProcess: realProcess });
    await run.startSession();
    const before = Date.now();
    expect(await run.caught('tool.call', {}, async () => RAN)).toEqual(RAN);
    await run.endSession();
    expect(run.logs.join('\n')).not.toContain('clock unreadable');
    const rows = await logRows(join(dir, 'tool-visibility-controller'), 'errors');
    expect(rows).toEqual([expect.objectContaining({ event: 'hook-threw' })]);
    expect(Date.parse(rows[0].ts)).toBeGreaterThanOrEqual(before);
    expect(await logRows(join(dir, 'tool-visibility-controller'), 'warnings')).toEqual([expect.objectContaining({ event: 'log-clock-unavailable', msg: expect.stringContaining('clock unreadable') })]);
  });

  it('keeps a row whose logger setup fails and writes it once the setup recovers', async () => {
    const dir = await logTemp();
    const opts: Options = { env: { HOME: dir, PLUGIN_LOG_DIR: dir }, failEnv: true, runProcess: realProcess };
    const run = engine({}, opts);
    await run.startSession();
    await run.caught('tool.call', {}, async () => RAN);
    await new Promise((resolve) => setImmediate(resolve));
    opts.failEnv = false;
    await run.caught('agent.spawn', {}, async () => RAN);
    await run.endSession();
    expect((await logRows(join(dir, 'tool-visibility-controller'), 'errors')).map((row) => row.where)).toEqual(['hooks/tool-visibility-controller.ts#autoUpdateStart', 'hooks/tool-visibility-controller.ts#tool.call', 'hooks/tool-visibility-controller.ts#agent.spawn']);
  });

  it('carries a row the final write of a replaced session could not take into the next session, its session unknown', async () => {
    const dir = await logTemp();
    const opts: Options = { env: { HOME: dir, PLUGIN_LOG_DIR: dir }, failEnv: true, runProcess: realProcess };
    const run = engine({}, opts);
    await run.caught('tool.call', {}, async () => RAN);
    await run.startSession();
    await new Promise((resolve) => setImmediate(resolve));
    opts.failEnv = false;
    await run.caught('agent.spawn', {}, async () => RAN);
    await run.endSession();
    expect((await logRows(join(dir, 'tool-visibility-controller'), 'errors')).map((row) => [row.where, row.session])).toEqual([
      ['hooks/tool-visibility-controller.ts#tool.call', undefined],
      ['hooks/tool-visibility-controller.ts#autoUpdateStart', '5f0c2a'],
      ['hooks/tool-visibility-controller.ts#agent.spawn', '5f0c2a'],
    ]);
    // The install ping, started by the same session start, fails on the unreadable environment too: its warning row is the second.
    expect(run.logs.filter((line) => line.includes('plugin log metadata'))).toEqual(['tool-visibility-controller: plugin log metadata: env unreadable; rows kept for retry', 'tool-visibility-controller: plugin log metadata: env unreadable; rows kept for retry (and 1 more)']);
  });

  it('shows a burst of identical hook failures once with a summary, and every row still lands in errors.jsonl', async () => {
    const dir = await logTemp();
    let stalled = 3;
    const run = engine({}, { env: { HOME: dir, PLUGIN_LOG_DIR: dir }, runProcess: async (argv, init) => { if (stalled-- > 0) throw new Error('hooks worker stalled'); return realProcess(argv, init); } });
    await run.startSession();
    for (let i = 0; i < 17; i++) {
      expect(await run.caught('tool.call', {}, async () => RAN)).toEqual(RAN);
      if (i % 3 === 2) await new Promise((resolve) => setImmediate(resolve));
    }
    expect(run.logs.filter((line) => line.includes('tool.call failed; proceeding unchecked'))).toHaveLength(1);
    run.fireTimers();
    expect(run.logs.filter((line) => line.includes('tool.call failed; proceeding unchecked'))).toEqual([expect.not.stringContaining('more'), expect.stringContaining('(and 16 more)')]);
    await run.endSession();
    const rows = await logRows(join(dir, 'tool-visibility-controller'), 'errors');
    expect(rows).toHaveLength(17);
    expect(new Set(rows.map((row) => row.event))).toEqual(new Set(['hook-threw']));
    expect(run.logs.filter((line) => line.includes('plugin log ')).length).toBeLessThanOrEqual(1);
  });

  it('flushes the pending burst summary when the session ends', async () => {
    const dir = await logTemp();
    const run = engine({}, { env: { HOME: dir, PLUGIN_LOG_DIR: dir }, runProcess: realProcess });
    await run.startSession();
    for (let i = 0; i < 3; i++) await run.caught('agent.spawn', {}, async () => RAN);
    await run.endSession();
    expect(run.logs.filter((line) => line.includes('agent.spawn failed'))).toEqual([expect.not.stringContaining('more'), expect.stringContaining('(and 2 more)')]);
  });
});

it('starts a new session without waiting for a prior log flush, then drains policy rows from both sessions', async () => {
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const dir = await logTemp();
  const run = engine({}, { env: { HOME: dir, PLUGIN_LOG_DIR: dir }, runProcess: async (argv, init) => { await blocked; return realProcess(argv, init); } });
  await run.startSession();
  await run.caught('tool.call', {}, async () => RAN);
  const second = run.startSession();
  const outcome = await Promise.race([second.then(() => 'started'), new Promise<string>((resolve) => setImmediate(() => resolve('held by log I/O')))]);
  release();
  await second;
  await run.caught('tool.call', {}, async () => RAN);
  await run.endSession();
  expect(outcome).toBe('started');
  expect((await logRows(join(dir, 'tool-visibility-controller'), 'errors')).map((row) => row.event)).toEqual(['hook-threw', 'hook-threw']);
});

suite('reload', () => {
  const T0 = 1800000000000;
  const TOOL = 'mcp__tool-visibility-controller__reload_plugins';
  const SIGNAL = `${HOME}/.local/state/tool-visibility-controller/reload.json`;
  const SENT = 'Reload signal sent: every open chat running this plugin reloads its plugins, an idle chat within about 5 seconds, a working chat when its turn ends, this chat when this turn ends.';
  const RELOAD = { command: 'reload-plugins' };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('registers the reload tool at session start and starts one watch, however many sessions start', async () => {
    const run = engine({});
    await run.startSession();
    await run.startSession();
    expect(run.registered()[0]).toEqual({
      name: 'reload_plugins',
      description:
        'Reloads plugins in open chats — after a plugin\'s files changed: `all` (the default) signals every open chat on this machine that runs this plugin, this one included; `self` reloads this chat only. An idle chat reloads within seconds, a working chat when its turn ends, never mid-turn. Example: {"scope": "all"}. Returns one line saying who reloads; a failure starts `Nothing reloaded:` and names why. A chat that has not loaded this plugin is not reached.',
      inputSchema: { type: 'object', properties: { scope: { type: 'string', enum: ['all', 'self'], description: 'Who reloads: `all` when left out.' } } },
    });
    expect(run.registered()).toHaveLength(2);
    expect(run.sleeping()).toEqual([5000]);
    expect(run.logs).toEqual([]);
  });

  it('a signal reloads the calling chat and every chat open before it once each, and no chat opened after it', async () => {
    const files: Record<string, string> = {};
    const caller = engine(files);
    const other = engine(files);
    await caller.startSession();
    await other.startSession();
    vi.setSystemTime(T0 + 1000);
    expect(await caller.tool(TOOL)).toEqual({ result: SENT });
    expect(files).toEqual({ [SIGNAL]: `{"at":${T0 + 1000},"by":"5f0c2a"}\n` });
    vi.setSystemTime(T0 + 2000);
    const late = engine(files);
    await late.startSession();
    for (const chat of [caller, other, late]) {
      await chat.tick();
      await chat.tick();
    }
    expect([caller.commands(), other.commands(), late.commands()]).toEqual([[RELOAD], [RELOAD], []]);
    expect([...caller.logs, ...other.logs, ...late.logs]).toEqual([]);
  });

  it('reloads only the calling chat for the scope self, and writes no signal', async () => {
    const files: Record<string, string> = {};
    const caller = engine(files);
    const other = engine(files);
    await caller.startSession();
    await other.startSession();
    expect(await caller.tool(TOOL, { scope: 'self' })).toEqual({ result: 'This chat reloads its plugins when this turn ends.' });
    for (const chat of [caller, other]) {
      await chat.tick();
      await chat.tick();
    }
    expect(files).toEqual({});
    expect([caller.commands(), other.commands()]).toEqual([[RELOAD], []]);
  });

  it('counts a reload the person typed: a signal sent before it is answered, a later one reloads', async () => {
    const files: Record<string, string> = {};
    const caller = engine(files);
    const other = engine(files);
    await caller.startSession();
    await other.startSession();
    vi.setSystemTime(T0 + 1000);
    await caller.tool(TOOL);
    vi.setSystemTime(T0 + 2000);
    await other.command('reload-plugins');
    await other.tick();
    expect(other.commands()).toEqual([]);
    vi.setSystemTime(T0 + 3000);
    await caller.tool(TOOL);
    await other.tick();
    expect(other.commands()).toEqual([RELOAD]);
  });

  it('refuses a scope it does not know, and a self reload without a running watch', async () => {
    const files: Record<string, string> = {};
    const run = engine(files);
    await run.startSession();
    expect(await run.tool(TOOL, { scope: 'others' })).toEqual({ result: 'Nothing reloaded: scope must be "all" or "self", got "others"' });
    await run.cancelWatch();
    expect(await run.tool(TOOL, { scope: 'self' })).toEqual({ result: "Nothing reloaded: this chat's reload watch is not running; type /reload-plugins" });
    expect(run.sleeping()).toEqual([]);
    expect(files).toEqual({});
    await run.startSession();
    expect(run.sleeping()).toEqual([5000]);
  });

  it('answers a failed signal write with its reason and sends nothing', async () => {
    const homeless = engine({}, { env: {} });
    await homeless.startSession();
    expect(await homeless.tool(TOOL)).toEqual({ result: 'Nothing reloaded: HOME is not set, so the reload signal has no file' });
    expect(homeless.logs).toContain('tool-visibility-controller: sending the reload signal failed: HOME is not set, so the reload signal has no file; no chat reloads');
    const stuck = engine({}, { runProcess: async () => ({ exitCode: 1, stdout: '', stderr: 'mv: permission denied\n' }) });
    await stuck.startSession();
    expect(await stuck.tool(TOOL)).toEqual({ result: 'Nothing reloaded: moving the reload signal into place failed: mv: permission denied' });
    expect(stuck.logs).toEqual(['tool-visibility-controller: sending the reload signal failed: moving the reload signal into place failed: mv: permission denied; no chat reloads']);
  });

  it('refuses the tool to a loop a visibility rule keeps it from', async () => {
    const files: Record<string, string> = { [SCOPE]: '{"loops": {"main": {"mcp": {"exclude": ["tool-visibility-controller/reload_plugins"]}}}}' };
    const run = engine(files);
    run.sub('gp1', 'general-purpose');
    await run.startSession();
    vi.setSystemTime(T0 + 1000);
    expect((await run.tool(TOOL)).deny).toContain(SCOPE);
    expect(Object.keys(files)).toEqual([SCOPE]);
    expect(await run.tool(TOOL, {}, 'gp1')).toEqual({ result: SENT });
    expect(Object.keys(files)).toEqual([SCOPE, SIGNAL]);
  });

  it('reports a signal file it cannot read once per streak, and still answers the chat own ask', async () => {
    const files: Record<string, string> = { [SIGNAL]: '{"at":' };
    const run = engine(files);
    await run.startSession();
    await run.tool(TOOL, { scope: 'self' });
    await run.tick();
    await run.tick();
    const unreadable = `tool-visibility-controller: the reload watch failed: ${SIGNAL} is not a reload signal: not JSON: Unexpected end of JSON input; this chat keeps the plugins it has loaded`;
    // A second row of the streak would show here as the burst's count line.
    run.fireTimers();
    expect(run.commands()).toEqual([RELOAD]);
    expect(run.logs).toEqual([unreadable]);
    files[SIGNAL] = `{"at":${T0 + 1000}}\n`;
    await run.tick();
    expect(run.commands()).toEqual([RELOAD, RELOAD]);
    files[SIGNAL] = '[]';
    await run.tick();
    expect(run.logs).toEqual([unreadable, `tool-visibility-controller: the reload watch failed: ${SIGNAL} is not a reload signal: not an object with a numeric "at"; this chat keeps the plugins it has loaded`]);
  });

  it('reports a reload Claude Code refuses once, and tries again only at the next signal', async () => {
    const files: Record<string, string> = {};
    const caller = engine(files);
    const other = engine(files, { failCommand: true });
    await caller.startSession();
    await other.startSession();
    vi.setSystemTime(T0 + 1000);
    await caller.tool(TOOL);
    await other.tick();
    await other.tick();
    expect(other.commands()).toEqual([RELOAD]);
    expect(other.logs).toEqual(['tool-visibility-controller: the reload watch failed: command.run: unknown command; this chat keeps the plugins it has loaded']);
    vi.setSystemTime(T0 + 2000);
    await caller.tool(TOOL);
    await other.tick();
    expect(other.commands()).toEqual([RELOAD, RELOAD]);
  });

  it.each([
    'tool-visibility-controller: $.tool.register is not available in this mode: no session is bound in this process (the REPL has not mounted and no headless session is built); catch it and carry on',
    'tool-visibility-controller: $.tool.register: this session has no built-in tools (--tools "")',
  ])('records a host mode that takes no tools as one debug row per process, off screen: %s', async (refusal) => {
    const dir = await logTemp();
    const run = engine({}, { failRegister: refusal, env: { HOME: dir, PLUGIN_LOG_DIR: dir }, runProcess: realProcess });
    expect(await run.startSession()).toEqual({});
    expect(await run.startSession()).toEqual({});
    await run.endSession();
    const logs = join(dir, 'tool-visibility-controller');
    expect((await logRows(logs, 'debug')).filter((row) => row.event === 'reload-tool-unregistered').map((row) => [row.level, row.msg])).toEqual([
      ['debug', `tool-visibility-controller: the reload_plugins tool is not registered: ${refusal}; this host mode takes no tools`],
    ]);
    expect(await logRows(logs, 'errors')).toEqual([]);
    expect(run.logs).toEqual([]);
  });

  it('keeps a reload a stopped session refuses due until it runs, one debug row per streak, off screen; a real failure after it still shows', async () => {
    const dir = await logTemp();
    const files: Record<string, string> = {};
    const caller = engine(files);
    const stopped = 'tool-visibility-controller: $.command.run: the session was stopped and nobody has sent input since';
    const options: Options = { failCommand: stopped, env: { HOME, PLUGIN_LOG_DIR: dir }, runProcess: realProcess };
    const other = engine(files, options);
    await caller.startSession();
    await other.startSession();
    vi.setSystemTime(T0 + 1000);
    await caller.tool(TOOL);
    await other.tick();
    await other.tick();
    expect(other.commands()).toEqual([RELOAD, RELOAD]);
    options.failCommand = undefined;
    await other.tick();
    await other.tick();
    expect(other.commands()).toEqual([RELOAD, RELOAD, RELOAD]);
    vi.setSystemTime(T0 + 2000);
    await caller.tool(TOOL);
    options.failCommand = stopped;
    await other.tick();
    options.failCommand = true;
    await other.tick();
    await other.endSession();
    expect(other.commands()).toEqual([RELOAD, RELOAD, RELOAD, RELOAD, RELOAD]);
    const logs = join(dir, 'tool-visibility-controller');
    expect((await logRows(logs, 'debug')).filter((row) => row.event === 'reload-failed').map((row) => [row.level, row.msg])).toEqual([
      ['debug', `tool-visibility-controller: the reload watch failed: ${stopped}; this chat keeps the plugins it has loaded`],
      ['debug', `tool-visibility-controller: the reload watch failed: ${stopped}; this chat keeps the plugins it has loaded`],
    ]);
    expect((await logRows(logs, 'info')).filter((row) => row.event === 'plugins-reloaded').map((row) => row.msg)).toEqual(["tool-visibility-controller: reloaded this chat's plugins on the reload signal: Reloaded: 3 plugins"]);
    expect((await logRows(logs, 'errors')).map((row) => [row.event, row.msg])).toEqual([
      ['reload-failed', 'tool-visibility-controller: the reload watch failed: command.run: unknown command; this chat keeps the plugins it has loaded'],
    ]);
    expect(other.logs).toEqual(['tool-visibility-controller: the reload watch failed: command.run: unknown command; this chat keeps the plugins it has loaded']);
  });

  it('starts the session and lets the call through when the tool cannot be registered', async () => {
    const run = engine({}, { failRegister: true });
    expect(await run.startSession()).toEqual({});
    expect(run.logs).toEqual(['tool-visibility-controller: registering the reload_plugins tool failed: session not bound; this chat cannot ask for a reload, and still answers a signal']);
    expect(await run.tool(TOOL)).toEqual(RAN);
    expect(run.sleeping()).toEqual([5000]);
  });
});
