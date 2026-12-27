import type { AgentSession, SessionTimeline, YellowFlag } from '@race-control/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '../../src/db/schema.ts';
import { hideHome } from '../../src/lib/redact.ts';
import { shellWrites } from '../../src/lib/shell-writes.ts';
import { agentPath, toPosixPath } from '../../src/lib/windows-paths.ts';
import { addMember, createTeamAs, createTestApp, signInAs, type SignedInUser, type TestApp } from '../helpers/app.ts';
import { stopEnvFiles } from '../helpers/rules.ts';

// The paths Claude Code sends on Windows, git's `C:/…` in the session hook, and Git Bash's `/c/…`.
const CWD = 'C:\\Users\\nimal\\code\\api';

let t: TestApp;
let lead: SignedInUser;
let teamId: string;
let windows: string;
let mac: string;

function send(token: string, event: string, cwd: string, body: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return t.app.inject({
    method: 'POST',
    url: `/hooks/${event}`,
    headers: { authorization: `Bearer ${token}`, ...headers },
    payload: { hook_event_name: event, session_id: `session-${cwd.length}`, cwd, ...body },
  });
}
const call = (tool: string, input: Record<string, unknown>, cwd = CWD) => send(windows, 'PreToolUse', cwd, { tool_name: tool, tool_input: input });

beforeEach(async () => {
  t = await createTestApp();
  lead = await signInAs(t, 'nimal@example.test');
  const dev = await signInAs(t, 'kasun@example.test');
  teamId = await createTeamAs(lead, 'BuildFlow');
  await addMember(lead, teamId, dev, 'developer');
  const tokenFor = async (user: SignedInUser) => (await user.request('POST', `/teams/${teamId}/tokens`, { label: 'laptop' })).json<{ token: string }>().token;
  windows = await tokenFor(lead);
  mac = await tokenFor(dev);
  await stopEnvFiles(t);
  await t.db.update(schema.rules).set({ mode: 'enforce' }).where(eq(schema.rules.teamId, teamId));
});

afterEach(async () => {
  await t.close();
});

describe('an agent on Windows', () => {
  it.each([
    ['a file', 'Edit', { file_path: `${CWD}\\.env` }],
    ['a file in a folder', 'Write', { file_path: `${CWD}\\apps\\web\\.env.local` }],
    ['a shell command', 'Bash', { command: 'echo x > .env' }],
    ['a full path in Git Bash', 'Bash', { command: 'echo x > /c/Users/nimal/code/api/.env' }],
    ['a quoted Windows path', 'Bash', { command: 'echo x > "C:\\Users\\nimal\\code\\api\\.env"' }],
  ])('is stopped by file rules: %s', async (_, tool, input) => {
    expect((await call(tool, input)).body).toContain('Blocked by team rule: Never touch .env files');
  });

  it('is held for a migration', async () => {
    expect((await call('Write', { file_path: `${CWD}\\db\\migrations\\0042_users.sql` })).body).toContain('No approval within');
  });

  it('shares yellow flags with a teammate on a Mac, and keeps the username out', async () => {
    const remote = { 'x-race-control-repo-remote': 'git@github.com:org/api.git' };
    await send(windows, 'SessionStart', CWD, {}, { ...remote, 'x-race-control-repo-root': 'C:/Users/nimal/code/api' });
    await send(mac, 'SessionStart', '/Users/kasun/api', {}, { ...remote, 'x-race-control-repo-root': '/Users/kasun/api' });
    // The drive letter's case varies between tools.
    await call('Edit', { file_path: 'c:\\Users\\nimal\\code\\api\\src\\app.ts' });
    await send(mac, 'PreToolUse', '/Users/kasun/api', { tool_name: 'Edit', tool_input: { file_path: '/Users/kasun/api/src/app.ts' } });

    const flags = (await lead.request('GET', `/teams/${teamId}/flags`)).json<YellowFlag[]>();
    expect(flags.map((f) => [f.repoName, f.target])).toEqual([['api', 'src/app.ts']]);

    const sessions = (await lead.request('GET', `/teams/${teamId}/sessions`)).json<AgentSession[]>();
    expect(sessions.map((s) => s.repoName)).toEqual(['api', 'api']);
    const stored = JSON.stringify([await t.db.select().from(schema.sessions), await t.db.select().from(schema.events)]);
    expect(stored).not.toMatch(/Users[\\/]+(?:nimal|kasun)/i);
  });

  it('shows track limits for files a command changed', async () => {
    await send(windows, 'PostToolUse', CWD, {
      tool_name: 'Bash',
      tool_input: { command: 'python fix.py' },
      tool_response: { bashEditDiff: { changedFiles: ['db\\migrations\\0042.sql', `${CWD}\\db\\migrations\\0043.sql`] } },
    });
    const [session] = (await lead.request('GET', `/teams/${teamId}/sessions`)).json<AgentSession[]>();
    const { events } = (await lead.request('GET', `/teams/${teamId}/sessions/${session!.id}`)).json<SessionTimeline>();
    expect(events[0]!.missed?.map((m) => m.file)).toContain('db/migrations/0042.sql');
  });
});

describe('Windows paths', () => {
  it('become / paths', () => {
    expect(toPosixPath('C:\\code\\a b.ts')).toBe('/c/code/a b.ts');
    expect(toPosixPath('D:/code')).toBe('/d/code');
    expect(toPosixPath('\\\\server\\share\\x')).toBe('//server/share/x');
    expect(agentPath('src\\app.ts', true)).toBe('src/app.ts');
    expect(hideHome('/c/Users/nimal/code')).toBe('~/code');
  });

  it('leave other systems alone, where \\ is a legal character', () => {
    expect(toPosixPath('/Users/nimal/odd\\name')).toBe('/Users/nimal/odd\\name');
    expect(agentPath('odd\\name', false)).toBe('odd\\name');
    expect(hideHome('/c/code')).toBe('/c/code');
  });

  it('are followed through a shell command', () => {
    expect(shellWrites('cd "D:\\other" && rm x.ts && cd ~ && touch y', { cwd: '/c/Users/nimal/api' })).toEqual(['/d/other/x.ts', '/c/Users/nimal/y']);
  });
});
