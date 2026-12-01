import { describe, expect, it } from 'vitest';
import { hookFailureText, message, missingDefinition, registrationRefused, runawayCulprit, sessionStopped, unresolvedLoopText } from '../plugins/tool-visibility-controller/src/failures.ts';

describe('failure diagnostics', () => {
  it.each([
    Object.assign(new Error('file missing'), { code: 'ENOENT' }),
    new Error("ENOENT: no such file or directory, open '/defs/missing.md'"),
    { message: 'ENOENT: serialized missing file' },
    { code: undefined, message: 'ENOENT: missing file without an errno code' },
    'ENOENT: missing file',
    new Error('tool-visibility-controller: $.fs.read(/p/.claude/agents/foo.md) failed: ENOENT'),
    new Error('tool-visibility-controller: $.fs.read(/p/.claude/agents/foo.md) failed: ENOTDIR'),
    Object.assign(new Error('folder became a file'), { code: 'ENOTDIR' }),
  ])('recognizes a missing definition: %s', (error) => {
    expect(missingDefinition(error)).toBe(true);
  });

  it.each([
    Object.assign(new Error('ENOENT in unrelated context'), { code: 'EACCES' }),
    new Error("EACCES: permission denied, open '/defs/ENOENT.md'"),
    new Error('read failed'),
    new Error('ENOENTISH is not an errno'),
    { code: 'EIO' },
    new Error('tool-visibility-controller: $.fs.read(/p/.claude/agents/foo.md) failed: EACCES'),
    null,
    undefined,
  ])('does not skip another failure as missing: %s', (error) => {
    expect(missingDefinition(error)).toBe(false);
  });

  it('keeps error messages from both engine objects and thrown values', () => {
    expect(message(new Error('reason'))).toBe('reason');
    expect(message({ message: 'serialized reason' })).toBe('serialized reason');
    expect(message('reason')).toBe('reason');
    expect(message(null)).toBe('null');
  });

  it('names the unresolved identity, unchecked action, fallback and recovery', () => {
    expect(unresolvedLoopText('worker1', 'rewriting agent_listing_delta')).toMatch(
      /worker1.*no agent type.*rewriting agent_listing_delta.*unchecked.*left whole.*restore.*agent-list.*SubagentStart/,
    );
  });

  it('explicitly names a failure with no engine message rather than printing undefined', () => {
    expect(hookFailureText('tool.call', { kind: 'timeout' }, 'tool Read, loop main')).toContain(
      'timeout: engine supplied no failure message',
    );
  });

  it.each(['throw', 'timeout', 're-entry'] as const)('names the hook, %s reason and target context', (kind) => {
    expect(hookFailureText('tool.call', { kind, message: 'worker unavailable' }, 'tool Read, loop worker1')).toBe(
      `tool.call failed; proceeding unchecked (tool Read, loop worker1; ${kind}: worker unavailable)`,
    );
  });

  it.each([
    ['cache-live-control ignored its signal 3 times in a row: a runaway plugin in the hooks worker', { plugin: 'cache-live-control', times: 3 }],
    ['the hooks worker ended: cache-live-control ignored its signal 12 times in a row', { plugin: 'cache-live-control', times: 12 }],
    ['tool-visibility-controller@professor ignored its signal 4 times in a row: a runaway plugin in the hooks worker', { plugin: 'tool-visibility-controller', times: 4 }],
    ['the hooks worker ended (close code 1006)', undefined],
    ['forced hook failure', undefined],
    [undefined, undefined],
  ])('names the runaway plugin that ended the hooks worker in %j', (text, culprit) => {
    expect(runawayCulprit({ message: text })).toEqual(culprit);
  });

  it.each([
    ['tool-visibility-controller: $.tool.register is not available in this mode: no session is bound in this process (the REPL has not mounted and no headless session is built)', true],
    ['$.tool.register: this session has no built-in tools (--tools "")', true],
    ['session not bound', false],
    ['$.tool.register: a tool of that name is already registered', false],
  ])('tells a host mode that takes no tools from a registration fault: %s', (text, refused) => {
    expect(registrationRefused(new Error(text))).toBe(refused);
  });

  it.each([
    ['tool-visibility-controller: $.command.run: the session was stopped and nobody has sent input since', true],
    ['command.run: unknown command', false],
  ])('tells a stopped session from a failed reload: %s', (text, stopped) => {
    expect(sessionStopped(new Error(text))).toBe(stopped);
  });
});
