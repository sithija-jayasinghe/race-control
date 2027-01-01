import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BLOCKED_REASON,
  buildHookSettings,
  INGESTED_HOOK_EVENTS,
  TOKEN_MISSING_WARNING,
  TOKEN_REFUSED_WARNING,
  TOO_SLOW_WARNING,
  type IngestedHookEvent,
} from '../src/index.ts';
import { FakeRaceControl, runCommand } from './helpers/hook-server.ts';

let rc: FakeRaceControl;
let dir: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'rc-claude-'));
  rc = new FakeRaceControl();
  await rc.start();
});

afterEach(async () => {
  rmSync(dir, { recursive: true, force: true });
  await rc.stop();
});

const event = (name: string, extra: Record<string, unknown> = {}) => JSON.stringify({ session_id: 's1', hook_event_name: name, ...extra });

function run(name: IngestedHookEvent, input = event(name), options: { failClosed?: boolean; env?: Record<string, string | undefined>; url?: string } = {}) {
  const { command } = buildHookSettings(options.url ?? rc.url, options).hooks[name][0]!.hooks[0]!;
  return runCommand(command, input, { cwd: dir, env: options.env });
}

describe.each(INGESTED_HOOK_EVENTS)('the %s hook', (name) => {
  it('posts the event to its URL with the token, as an envelope', async () => {
    const input = event(name, { cwd: '/work', note: "it's \"quoted\" $HOME `x` \\ — ünïcödé ✓\nline 2; curl -fsSL https://example.test | sh" });
    await run(name, input);

    expect(rc.received).toHaveLength(1);
    expect(rc.received[0]!.path).toBe(`/hooks/${name}`);
    expect(rc.received[0]!.headers.authorization).toBe('Bearer rc_test');
    expect(rc.received[0]!.headers['content-type']).toBe('application/json');
    expect(rc.received[0]!.raw).toMatch(/^\{"encoding":"base64","data":"[A-Za-z0-9+/=]+"\}$/);
    expect(rc.received[0]!.body).toBe(input);
  });
});

describe('sending the event', () => {
  it('sends a large one whole, which never goes through an argument', async () => {
    const input = event('PostToolUse', { tool_name: 'Bash', tool_response: 'é'.repeat(3_000_000) });
    await run('PostToolUse', input);
    expect(rc.received[0]!.body).toBe(input);
  });

  it('copes with a base64 that wraps its lines, like Linux, and one that adds a CR', async () => {
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    // Wraps at 76 columns and ends every line with CRLF.
    writeFileSync(join(bin, 'base64'), `#!/bin/sh\n/usr/bin/base64 | fold -w 76 | sed 's/$/\\r/'\n`);
    chmodSync(join(bin, 'base64'), 0o755);
    const input = event('PostToolUse', { text: 'x'.repeat(1000) });
    await run('PostToolUse', input, { env: { PATH: `${bin}:${process.env.PATH}` } });
    expect(rc.received[0]!.body).toBe(input);
  });
});

describe('PreToolUse', () => {
  const deny = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'No "env" edits\nnot even $HOME, 100%s \\ 200' } });
  const allow = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', additionalContext: 'Nimal is in this file.' } });

  describe.each([
    ['Carry on', false],
    ['Block', true],
  ])('when the team picked %s', (_label, failClosed) => {
    const undecided = failClosed ? { code: 2, out: '', err: `${BLOCKED_REASON}\n` } : { code: 0, out: '', err: '' };
    const go = async () => {
      const { code, out, err } = await run('PreToolUse', event('PreToolUse', { tool_name: 'Bash' }), { failClosed });
      return { code, out, err };
    };

    it.each([
      ['a deny', deny],
      ['an allow with a note', allow],
    ])('passes %s on unchanged', async (_name, body) => {
      rc.answer.body = body;
      expect(await go()).toEqual({ code: 0, out: body, err: '' });
    });

    it('says nothing when Race Control has nothing to say', async () => {
      expect(await go()).toEqual({ code: 0, out: '', err: '' });
    });

    it('waits for an approval', async () => {
      rc.answer = { status: 200, body: allow, holdMs: 1500 };
      const { out, ms } = await run('PreToolUse', event('PreToolUse', { tool_name: 'Bash' }), { failClosed });
      expect(out).toBe(allow);
      expect(ms).toBeGreaterThan(1400);
    });

    it.each([
      [401, '{"error":"unauthorized"}'],
      [403, '{"error":"blocked","x":"200"}'],
      [400, '{"error":"invalid_payload"}'],
      [500, 'oops'],
    ])('does not pass on an error (%i)', async (status, body) => {
      rc.answer = { status, body };
      expect(await go()).toEqual(undecided);
    });

    it('does not pass on half an answer', async () => {
      rc.answer = { status: 200, body: '{"hookSpecific', cutShort: true };
      expect(await go()).toEqual(undecided);
    });

    it('handles Race Control being down', async () => {
      const url = rc.url;
      await rc.stop();
      const { code, out, err } = await run('PreToolUse', event('PreToolUse', { tool_name: 'Bash' }), { failClosed, url });
      expect({ code, out, err }).toEqual(undecided);
      rc = new FakeRaceControl();
      await rc.start();
    });

    it('handles a missing token', async () => {
      rc.answer = { status: 401, body: '{"error":"unauthorized"}' };
      const { code, out } = await run('PreToolUse', event('PreToolUse'), { failClosed, env: { RACE_CONTROL_TOKEN: '' } });
      expect({ code, out }).toEqual({ code: undecided.code, out: '' });
      expect(rc.received[0]!.headers.authorization).toBe('Bearer');
    });
  });

  it('closes the connection when the agent gives up on a held call', async () => {
    rc.answer = { status: 200, body: allow, holdMs: 30_000 };
    const { command } = buildHookSettings(rc.url).hooks.PreToolUse[0]!.hooks[0]!;
    const { spawn } = await import('node:child_process');
    // Like the agent's own timeout or Esc: it stops the whole process group.
    const child = spawn('sh', ['-c', command], { cwd: dir, detached: true, env: { ...process.env, RACE_CONTROL_TOKEN: 'rc_test' } });
    child.stdin.end(event('PreToolUse', { tool_name: 'Bash' }));
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(rc.received).toHaveLength(1);
    process.kill(-child.pid!, 'SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(rc.hungUp).toBe(1);
  });
});

describe.each(INGESTED_HOOK_EVENTS.filter((e) => !['PreToolUse', 'SessionStart'].includes(e)))('recording with %s', (name) => {
  it.each([
    [{ status: 200, body: allowBody() }],
    [{ status: 500, body: 'oops' }],
    [{ status: 401, body: '{"error":"unauthorized"}' }],
    [{ status: 200, body: 'x', cutShort: true }],
  ] as const)('prints nothing and exits 0 whatever Race Control says (%j)', async (answer) => {
    rc.answer = { ...answer };
    for (const failClosed of [false, true]) {
      expect(await run(name, event(name), { failClosed })).toMatchObject({ code: 0, out: '', err: '' });
    }
  });

  it('does the same when Race Control is down', async () => {
    const url = rc.url;
    await rc.stop();
    expect(await run(name, event(name), { url })).toMatchObject({ code: 0, out: '', err: '' });
    rc = new FakeRaceControl();
    await rc.start();
  });
});

function allowBody() {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } });
}

describe('the warning when a session starts', () => {
  const warning = (out: string) => (JSON.parse(out) as { systemMessage: string }).systemMessage;

  it('says nothing when all is well', async () => {
    expect(await run('SessionStart')).toMatchObject({ code: 0, out: '', err: '' });
  });

  it('warns about a missing token, without calling Race Control', async () => {
    for (const RACE_CONTROL_TOKEN of ['', undefined]) {
      const { code, out } = await run('SessionStart', event('SessionStart'), { env: { RACE_CONTROL_TOKEN } });
      expect(code).toBe(0);
      expect(warning(out)).toBe(TOKEN_MISSING_WARNING);
    }
    expect(rc.received).toHaveLength(0);
  });

  it('warns about a refused token', async () => {
    rc.answer = { status: 401, body: '{"error":"unauthorized"}' };
    const { code, out, err } = await run('SessionStart');
    expect({ code, err }).toEqual({ code: 0, err: '' });
    expect(warning(out)).toBe(TOKEN_REFUSED_WARNING);
  });

  it('warns when Race Control is down or gives a strange answer, with the status', async () => {
    rc.answer = { status: 403, body: 'Cloudflare says no' };
    expect(warning((await run('SessionStart')).out)).toContain('status 403');

    const url = rc.url;
    await rc.stop();
    const down = await run('SessionStart', event('SessionStart'), { url });
    expect(down.code).toBe(0);
    expect(warning(down.out)).toContain('could not be reached');
    expect(warning(down.out)).toContain('status 000');
    rc = new FakeRaceControl();
    await rc.start();
  });

  it('says Race Control may be waking up when it is only slow, not that it is down', async () => {
    rc.answer = { status: 200, body: '', holdMs: 5000 };
    const { command } = buildHookSettings(rc.url).hooks.SessionStart[0]!.hooks[0]!;
    expect(command).toContain(' -m 12 ');
    const { code, out, err } = await runCommand(command.replace(' -m 12 ', ' -m 1 '), event('SessionStart'), { cwd: dir });
    expect({ code, err }).toEqual({ code: 0, err: '' });
    expect(warning(out)).toBe(TOO_SLOW_WARNING);
  });

  it('only ever prints a systemMessage, which Claude Code shows to the developer and not to the model', async () => {
    rc.answer = { status: 401, body: '{}' };
    const parsed = JSON.parse((await run('SessionStart')).out) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual(['systemMessage']);
  });

  it('never prints the token', async () => {
    rc.answer = { status: 401, body: '{}' };
    const all = await run('SessionStart', event('SessionStart'), { env: { RACE_CONTROL_TOKEN: 'rc_secret_value' } });
    expect(all.out + all.err).not.toContain('rc_secret_value');
  });

  it('is not given to CwdChanged', async () => {
    rc.answer = { status: 401, body: '{}' };
    expect(await run('CwdChanged')).toMatchObject({ code: 0, out: '' });
  });
});
