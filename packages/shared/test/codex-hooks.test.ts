import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildCodexHookSettings, CODEX_BLOCKED_REASON } from '../src/index.ts';
import { FakeRaceControl, runCommand } from './helpers/hook-server.ts';

type Settings = ReturnType<typeof buildCodexHookSettings>;
type CodexEvent = keyof Settings['hooks'];
const EVENTS: CodexEvent[] = ['SessionStart', 'PreToolUse', 'PostToolUse', 'Stop', 'SessionEnd'];

describe('buildCodexHookSettings', () => {
  const settings = buildCodexHookSettings('https://rc.example/hooks/');

  it('sends every event Codex has that Race Control records', () => {
    expect(Object.keys(settings.hooks)).toEqual(EVENTS);
    for (const event of EVENTS) {
      expect(settings.hooks[event][0]!.hooks[0]!.command).toContain(`https://rc.example/hooks/${event}`);
    }
  });

  it('gives up before Codex does, which would let the call through', () => {
    for (const event of EVENTS) {
      const { command, timeout } = settings.hooks[event][0]!.hooks[0]!;
      expect(Number(/ -m (\d+)/.exec(command)![1])).toBeLessThan(timeout);
    }
    // A lead has 4 minutes to answer.
    expect(settings.hooks.PreToolUse[0]!.hooks[0]!.command).toContain(' -m 290 ');
    // Codex refuses more.
    expect(settings.hooks.SessionEnd[0]!.hooks[0]!.timeout).toBeLessThanOrEqual(3);
  });

  it('never contains a token, only the name of its variable', () => {
    expect(JSON.stringify(settings)).not.toMatch(/rc_[A-Za-z0-9]/);
    expect(JSON.stringify(settings)).toContain('$RACE_CONTROL_TOKEN');
  });
});

describe('the Codex hook commands', () => {
  let rc: FakeRaceControl;
  let dir: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'rc-codex-'));
    rc = new FakeRaceControl();
    await rc.start();
  });

  afterEach(async () => {
    rmSync(dir, { recursive: true, force: true });
    await rc.stop();
  });

  async function run(event: CodexEvent, options: { failClosed?: boolean } = {}) {
    const { command } = buildCodexHookSettings(rc.url, options).hooks[event][0]!.hooks[0]!;
    const { code, out, err } = await runCommand(command, `{"hook_event_name":"${event}","text":"it's $HOME"}`, { cwd: dir });
    return { code, out, err };
  }

  it.each(EVENTS)('%s says it is Codex, with the token and the event as it came', async (event) => {
    await run(event);

    expect(rc.received).toHaveLength(1);
    expect(rc.received[0]).toMatchObject({
      path: `/hooks/${event}`,
      headers: { authorization: 'Bearer rc_test', 'x-race-control-agent': 'codex', 'content-type': 'application/json' },
      body: `{"hook_event_name":"${event}","text":"it's $HOME"}`,
    });
  });

  it('sends the event as a base64 envelope, so a command in it is not plain text on the way', async () => {
    await run('PostToolUse');
    expect(rc.received[0]!.raw).toMatch(/^\{"encoding":"base64","data":"[A-Za-z0-9+/=]+"\}$/);
  });

  it('tells Race Control which repo the session is in, without credentials', async () => {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['remote', 'add', 'origin', 'https://nimal:ghp_secret123@github.com/org/api.git'], { cwd: dir });

    await run('SessionStart');

    expect(rc.received[0]!.headers['x-race-control-repo-root']).toMatch(/rc-codex-/);
    expect(rc.received[0]!.headers['x-race-control-repo-remote']).toBe('https://github.com/org/api.git');
  });

  describe.each([
    ['Carry on', false],
    ['Block', true],
  ])('when the team picked %s', (_label, failClosed) => {
    const undecided = failClosed ? { code: 2, out: '', err: `${CODEX_BLOCKED_REASON}\n` } : { code: 0, out: '', err: '' };

    it("passes Race Control's answer on unchanged", async () => {
      rc.answer.body = JSON.stringify({ reason: 'Line 1\nsays "no" to 100%s \\ $HOME, code 200' });
      expect(await run('PreToolUse', { failClosed })).toEqual({ code: 0, out: rc.answer.body, err: '' });
    });

    it('says nothing when Race Control has nothing to say', async () => {
      expect(await run('PreToolUse', { failClosed })).toEqual({ code: 0, out: '', err: '' });
    });

    it.each([401, 500])('does not pass on an error (%i)', async (status) => {
      rc.answer = { status, body: '{"error":"200"}' };
      expect(await run('PreToolUse', { failClosed })).toEqual(undecided);
    });

    it('does not pass on half an answer', async () => {
      rc.answer = { status: 200, body: '{"hookSpecific', cutShort: true };
      expect(await run('PreToolUse', { failClosed })).toEqual(undecided);
    });

    it('handles Race Control being down', async () => {
      await rc.stop();
      expect(await run('PreToolUse', { failClosed })).toEqual(undecided);
      rc = new FakeRaceControl();
      await rc.start();
    });

    it('never stops or tells the agent anything when it only records', async () => {
      rc.answer = { status: 500, body: 'oops' };
      for (const event of EVENTS.filter((e) => e !== 'PreToolUse')) {
        expect(await run(event, { failClosed })).toMatchObject({ code: 0, out: '' });
      }
    });
  });
});
