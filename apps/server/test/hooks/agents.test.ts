import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '../../src/db/schema.ts';
import { createTeamAs, createTestApp, signInAs, type SignedInUser, type TestApp } from '../helpers/app.ts';

let t: TestApp;
let lead: SignedInUser;
let teamId: string;
let token: string;

const CWD = '/Users/nimal/code/buildflow-api';

async function createToken(user: SignedInUser, team: string) {
  const response = await user.request('POST', `/teams/${team}/tokens`, { label: 'laptop' });
  return response.json<{ token: string }>().token;
}

/** Sends a hook event the way an agent app does; `agent` is the header that names the app. */
function hook(event: string, body: Record<string, unknown>, agent?: string, bearer = token) {
  return t.app.inject({
    method: 'POST',
    url: `/hooks/${event}`,
    headers: { authorization: `Bearer ${bearer}`, ...(agent === undefined ? {} : { 'x-race-control-agent': agent }) },
    payload: { session_id: 'sess-1', cwd: CWD, hook_event_name: event, ...body },
  });
}

const allSessions = () => t.db.select().from(schema.sessions);

beforeEach(async () => {
  t = await createTestApp();
  lead = await signInAs(t, 'lead@example.test');
  teamId = await createTeamAs(lead, 'BuildFlow');
  token = await createToken(lead, teamId);
});

afterEach(async () => {
  await t.close();
});

describe('which agent app is calling', () => {
  it('is Claude Code unless the hook says otherwise', async () => {
    expect((await hook('Stop', {})).statusCode).toBe(200);

    expect(await allSessions()).toMatchObject([{ agent: 'claude_code' }]);
  });

  it('keeps two apps apart when they use the same session id', async () => {
    await hook('Stop', {}, 'claude_code');
    await hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } }, 'codex');

    const sessions = await allSessions();
    expect(sessions.map(({ agent, status }) => [agent, status]).sort()).toEqual([
      ['claude_code', 'idle'],
      ['codex', 'active'],
    ]);
  });

  it("never takes the repo from another app's session with the same id", async () => {
    const start = (agent: string, remote: string) =>
      t.app.inject({
        method: 'POST',
        url: '/hooks/SessionStart',
        headers: {
          authorization: `Bearer ${token}`,
          'x-race-control-agent': agent,
          'x-race-control-repo-root': CWD,
          'x-race-control-repo-remote': remote,
        },
        payload: { session_id: 'sess-1', cwd: CWD, hook_event_name: 'SessionStart', source: 'startup' },
      });
    await start('claude_code', 'git@github.com:buildflow/api.git');
    await start('codex', 'git@github.com:buildflow/web.git');

    const sessions = await allSessions();
    expect(sessions.map(({ agent, repoKey }) => [agent, repoKey]).sort()).toEqual([
      ['claude_code', 'github.com/buildflow/api'],
      ['codex', 'github.com/buildflow/web'],
    ]);
  });

  it("keeps teams apart for one app's session id", async () => {
    const other = await signInAs(t, 'other@example.test');
    const otherTeam = await createTeamAs(other, 'Rivals');
    const otherToken = await createToken(other, otherTeam);

    await hook('Stop', {}, 'codex');
    await hook('Stop', {}, 'codex', otherToken);

    expect((await allSessions()).map((s) => s.teamId).sort()).toEqual([teamId, otherTeam].sort());
  });

  it("refuses an app it doesn't know, and stores nothing", async () => {
    for (const agent of ['opencode', '', 'Codex']) {
      const response = await hook('Stop', {}, agent);
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: 'unknown_agent' });
    }
    expect(await allSessions()).toEqual([]);
  });
});
