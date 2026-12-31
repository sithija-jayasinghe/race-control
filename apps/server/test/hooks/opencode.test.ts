import type { LiveMessage, SessionTimeline, YellowFlag } from '@race-control/shared';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '../../src/db/schema.ts';
import { addMember, createTeamAs, createTestApp, signInAs, type SignedInUser, type TestApp } from '../helpers/app.ts';
import { callTool } from '../helpers/mcp.ts';
import { stopEnvFiles } from '../helpers/rules.ts';

const CWD = '/Users/someone/code/api';

let t: TestApp;
let lead: SignedInUser;
let dev: SignedInUser;
let teamId: string;
let token: string;
let devToken: string;

const tokenFor = async (user: SignedInUser) =>
  (await user.request('POST', `/teams/${teamId}/tokens`, { label: 'laptop' })).json<{ token: string }>().token;

/** Sends an event the way Race Control's OpenCode plugin does. */
function send(event: string, body: Record<string, unknown> = {}, bearer = token) {
  return t.app.inject({
    method: 'POST',
    url: `/hooks/${event}`,
    headers: { authorization: `Bearer ${bearer}`, 'x-race-control-agent': 'opencode' },
    payload: { hook_event_name: event, session_id: 'ses_1', cwd: CWD, ...body },
  });
}
const call = (tool_name: string, tool_input: Record<string, unknown> = {}, more: Record<string, unknown> = {}) =>
  send('PreToolUse', { tool_name, tool_input, tool_use_id: 'call_1', ...more });

type Reply = { hookSpecificOutput: { permissionDecision?: string; permissionDecisionReason?: string; additionalContext?: string } };
const answer = (response: Awaited<ReturnType<typeof send>>) => {
  expect(response.statusCode).toBe(200);
  return response.body === '' ? undefined : response.json<Reply>().hookSpecificOutput;
};

const allEvents = () => t.db.select().from(schema.events).orderBy(schema.events.createdAt);
const lastEvent = async () => (await allEvents()).at(-1)!;

async function blockEnvFiles() {
  await stopEnvFiles(t);
  await t.db
    .update(schema.rules)
    .set({ mode: 'enforce' })
    .where(and(eq(schema.rules.teamId, teamId), eq(schema.rules.name, 'Never touch .env files')));
}

beforeEach(async () => {
  t = await createTestApp();
  lead = await signInAs(t, 'lead@example.test');
  dev = await signInAs(t, 'dev@example.test');
  teamId = await createTeamAs(lead, 'BuildFlow');
  await addMember(lead, teamId, dev, 'developer');
  token = await tokenFor(lead);
  devToken = await tokenFor(dev);
});

afterEach(async () => {
  await t.close();
});

describe("OpenCode's calls", () => {
  it.each([
    ['shell', { command: 'ls src' }, 'Bash', 'ls src'],
    ['edit', { path: `${CWD}/src/a.ts` }, 'Edit', 'src/a.ts'],
    ['write', { path: `${CWD}/src/a.ts` }, 'Write', 'src/a.ts'],
    ['image-generate', { path: `${CWD}/logo.png` }, 'Write', 'logo.png'],
    ['image-generate', {}, 'image-generate', null],
    ['read', { path: `${CWD}/src/a.ts` }, 'Read', 'src/a.ts'],
    ['patch', { files: [`${CWD}/src/a.ts`] }, 'apply_patch', 'src/a.ts'],
    ['race-control_claim', {}, 'mcp__race-control__claim', null],
    ['constructor', {}, 'constructor', null],
  ])('%s %j is recorded as %s', async (tool, input, toolName, target) => {
    expect(answer(await call(tool, input))).toBeUndefined();

    expect(await lastEvent()).toMatchObject({ toolName, target, decision: 'none' });
    expect(await t.db.select().from(schema.sessions)).toMatchObject([{ agent: 'opencode', agentSessionId: 'ses_1', status: 'active' }]);
  });

  it('are recorded with every file a patch touches', async () => {
    await call('patch', { files: [`${CWD}/src/a.ts`, `${CWD}/src/b.ts`, '/etc/hosts'] });

    const event = await lastEvent();
    expect(event.payloadRedacted).toMatchObject({ writes: ['src/a.ts', 'src/b.ts', '/etc/hosts'] });
    const timeline = (await lead.request('GET', `/teams/${teamId}/sessions/${event.sessionId}`)).json<SessionTimeline>();
    expect(timeline.events.at(-1)).toMatchObject({ target: null, writes: ['src/a.ts', 'src/b.ts', '/etc/hosts'] });
  });

  it('leave everything else out of the database and the dashboards, whatever the plugin sends', async () => {
    const live: LiveMessage[] = [];
    t.bus.subscribe(teamId, (message) => live.push(message));
    const secret = { text: 'PRIVATE', content: 'PRIVATE', oldString: 'PRIVATE', newString: 'PRIVATE', patchText: 'PRIVATE', code: 'PRIVATE' };
    for (const tool of ['edit', 'write', 'patch', 'read', 'shell', 'glob', 'subagent', 'execute', 'todo', 'race-control_claim', 'other_tool']) {
      const input = { path: `${CWD}/a.ts`, command: 'ls', prompt: 'PRIVATE', ...secret };
      await call(tool, input, { extra: 'PRIVATE' });
      await send('PostToolUse', { tool_name: tool, tool_input: input, tool_response: 'PRIVATE', extra: 'PRIVATE' });
      await send('PostToolUseFailure', { tool_name: tool, tool_input: input, error: 'PRIVATE', extra: 'PRIVATE' });
    }

    expect(await allEvents()).toHaveLength(33);
    expect(JSON.stringify([await allEvents(), await t.db.select().from(schema.sessions), live])).not.toMatch(/PRIVATE/);
  });

  it('show the exit code of a failed command', async () => {
    await send('PostToolUseFailure', { tool_name: 'shell', tool_input: { command: 'npm test' }, error: 'Exit code 1' });
    expect((await lastEvent()).payloadRedacted).toMatchObject({ error: 'Exit code 1' });
  });

  it('are kept apart from another app with the same session id', async () => {
    await send('Stop');
    await t.app.inject({ method: 'POST', url: '/hooks/Stop', headers: { authorization: `Bearer ${token}` }, payload: { hook_event_name: 'Stop', session_id: 'ses_1' } });
    expect((await t.db.select().from(schema.sessions)).map((s) => s.agent).sort()).toEqual(['claude_code', 'opencode']);
  });
});

describe('Rules', () => {
  it.each([
    ['edit', { path: `${CWD}/.env` }],
    ['write', { path: `${CWD}/app/.env` }],
    ['patch', { files: [`${CWD}/src/a.ts`, `${CWD}/.env`] }],
    ['shell', { command: 'echo A=1 > .env' }],
  ])('stop %s %j', async (tool, input) => {
    await blockEnvFiles();
    expect(answer(await call(tool, input))).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('Never touch .env files') as string });
  });

  it('never answer with an allow', async () => {
    await blockEnvFiles();
    expect(answer(await call('edit', { path: `${CWD}/src/a.ts` }))).toBeUndefined();
  });

  const unreadable: [string, Record<string, unknown>][] = [
    ['patch', {}],
    ['patch', { files: [] }],
    ['patch', { files: 'src/a.ts' }],
    ['patch', { files: ['src/a.ts', 5] }],
    ['patch', { files: ['src/a\u0000.ts'] }],
    ['patch', { files: Array.from({ length: 201 }, (_, i) => `f${i}`) }],
    ['patch', { files: ['src/a.ts'], unreadable: true }],
    ['edit', {}],
    ['edit', { path: 7 }],
    ['write', { unreadable: true }],
    ['image-generate', { unreadable: true }],
  ];

  it('stop an edit nobody can read', async () => {
    await blockEnvFiles();
    for (const [tool, input] of unreadable) {
      expect(answer(await call(tool, input))?.permissionDecision, `${tool} ${JSON.stringify(input)}`).toBe('deny');
    }
  });

  it('let it through when no live rule is about files', async () => {
    for (const [tool, input] of unreadable) expect(answer(await call(tool, input))).toBeUndefined();
  });

  it('stop an edit without its folder', async () => {
    await blockEnvFiles();
    expect(answer(await call('patch', { files: ['src/a.ts'] }, { cwd: undefined }))?.permissionDecision).toBe('deny');
  });

  it('read a command from the folder it runs in, and keep the session in its repo', async () => {
    await blockEnvFiles();
    const headers = { authorization: `Bearer ${token}`, 'x-race-control-agent': 'opencode', 'x-race-control-repo-root': CWD, 'x-race-control-repo-remote': 'https://github.com/acme/api.git' };
    await t.app.inject({ method: 'POST', url: '/hooks/SessionStart', headers, payload: { hook_event_name: 'SessionStart', session_id: 'ses_1', cwd: CWD } });
    const repo = async () => (await t.db.select().from(schema.sessions)).map((s) => [s.repoKey, s.repoRoot]);
    const before = await repo();

    await call('shell', { command: 'echo 1 > b.ts' }, { cwd: `${CWD}/packages/web` });
    expect((await lastEvent()).payloadRedacted).toMatchObject({ writes: ['packages/web/b.ts'] });
    await call('shell', { command: 'echo 1 > b.ts' }, { cwd: '/tmp/elsewhere' });
    await call('edit', { path: `${CWD}/src/a.ts` });
    expect((await lastEvent()).target).toBe('src/a.ts');
    expect(await repo()).toEqual(before);

    for (const cwd of [`${CWD}/packages/web`, '/tmp/elsewhere']) {
      expect(answer(await call('shell', { command: 'echo A=1 > .env' }, { cwd }))?.permissionDecision).toBe('deny');
    }
  });
});

describe('OpenCode and Claude Code in the same repo', () => {
  const claudeEdit = (file: string) =>
    t.app.inject({
      method: 'POST',
      url: '/hooks/PreToolUse',
      headers: { authorization: `Bearer ${devToken}` },
      payload: { hook_event_name: 'PreToolUse', session_id: 'claude-1', cwd: CWD, tool_name: 'Edit', tool_input: { file_path: `${CWD}/${file}` } },
    });

  it('raise a yellow flag and hear about each other', async () => {
    await claudeEdit('src/a.ts');
    expect(answer(await call('patch', { files: [`${CWD}/src/a.ts`, `${CWD}/src/b.ts`] }))?.additionalContext).toContain('src/a.ts');
    expect(answer(await claudeEdit('src/b.ts'))?.additionalContext).toContain('OpenCode');

    expect((await lead.request('GET', `/teams/${teamId}/flags`)).json<YellowFlag[]>().map((f) => f.target).sort()).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('see a claim as OpenCode made it, linked to its session', async () => {
    const claimed = JSON.stringify(await callTool(t.app, token, 'claim', { repo: 'api', paths: ['src/a.ts'] }, 'opencode'));
    expect(claimed).toMatch(/claim id [0-9a-f-]{36}/i);
    await send('PostToolUse', { tool_name: 'race-control_claim', tool_input: {}, tool_response: claimed });

    const session = (await t.db.select().from(schema.sessions)).find((s) => s.agent === 'opencode');
    expect(await t.db.select().from(schema.claims)).toMatchObject([{ agent: 'opencode', sessionId: session?.id }]);
  });
});
