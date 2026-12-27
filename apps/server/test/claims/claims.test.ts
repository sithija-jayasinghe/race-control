import { CLAIM_LIFETIME_MS, type LiveMessage, type SessionTimeline, type TeamNotes } from '@race-control/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { claims, events, sessions } from '../../src/db/schema.ts';
import { claimCallFrom, MAX_CLAIMS_PER_PERSON } from '../../src/modules/claims/service.ts';
import { addMember, createTeamAs, createTestApp, signInAs, type SignedInUser, type TestApp } from '../helpers/app.ts';
import { callTool } from '../helpers/mcp.ts';

let t: TestApp;
let nimal: SignedInUser;
let kasun: SignedInUser;
let outsider: SignedInUser;
let teamId: string;
let otherTeam: string;
let nimalToken: string;
let kasunToken: string;
let outsiderToken: string;
let live: LiveMessage[];

const tokenFor = async (user: SignedInUser, team: string) =>
  (await user.request('POST', `/teams/${team}/tokens`, { label: 'laptop' })).json<{ token: string }>().token;
const tool = (token: string, name: string, args: Record<string, unknown> = {}, client?: string) =>
  callTool(t.app, token, name, { repo: 'api', ...args }, client);
const claim = async (token: string, ...paths: string[]) => {
  const answer = await tool(token, 'claim', { paths }, 'claude-code');
  expect(answer.isError, answer.text).toBe(false);
  return answer.text;
};
const list = async (user: SignedInUser, team = teamId) => (await user.request('GET', `/teams/${team}/notes`)).json<TeamNotes>().claims;

const hook = (token: string, session: string, event: string, body: object) =>
  t.app.inject({
    method: 'POST',
    url: `/hooks/${event}`,
    headers: { authorization: `Bearer ${token}` },
    payload: { hook_event_name: event, session_id: session, cwd: '/Users/someone/code/api', ...body },
  });
/** Opens a file and returns what the agent was told, if anything. */
async function open(token: string, session: string, file: string, toolName = 'Read') {
  const response = await hook(token, session, 'PreToolUse', { tool_name: toolName, tool_input: { file_path: `/Users/someone/code/api/${file}` } });
  expect(response.statusCode).toBe(200);
  return response.body === '' ? undefined : response.json<{ hookSpecificOutput: { additionalContext: string } }>().hookSpecificOutput.additionalContext;
}
/** What Claude Code's hook sends once its `claim` call has an answer. */
const claimAnswered = (token: string, session: string, text: string) =>
  hook(token, session, 'PostToolUse', { tool_name: 'mcp__race-control__claim', tool_input: { paths: ['x'] }, tool_response: [{ type: 'text', text }] });

beforeAll(async () => {
  t = await createTestApp();
  nimal = await signInAs(t, 'nimal@example.test');
  kasun = await signInAs(t, 'kasun@example.test');
  outsider = await signInAs(t, 'outsider@example.test');
  teamId = await createTeamAs(nimal, 'BuildFlow');
  otherTeam = await createTeamAs(outsider, 'Elsewhere');
  await addMember(nimal, teamId, kasun, 'developer');
  nimalToken = await tokenFor(nimal, teamId);
  kasunToken = await tokenFor(kasun, teamId);
  outsiderToken = await tokenFor(outsider, otherTeam);
  t.bus.subscribe(teamId, (message) => live.push(message));
});
beforeEach(async () => {
  await t.db.delete(claims);
  await t.db.delete(events);
  await t.db.delete(sessions);
  live = [];
});
afterAll(() => t.close());

describe('claim and release', () => {
  it('show the team who has what, until it is released', async () => {
    const answer = await claim(kasunToken, './src/auth/', 'README.md');
    expect(answer).toMatch(/^Claimed `src\/auth`, `README\.md` in `api` for 2 hours \(claim id [0-9a-f-]{36}\)\./);
    expect(await list(nimal)).toMatchObject([
      { path: 'README.md', agent: 'claude_code', repoName: 'api', userEmail: kasun.email },
      { path: 'src/auth' },
    ]);
    expect(live).toEqual([{ type: 'notes_changed' }]);

    expect(await tool(kasunToken, 'release', { paths: ['src/auth'] })).toEqual({ text: 'Released `src/auth`.', isError: false });
    expect(await tool(kasunToken, 'release', { paths: ['src/auth'] })).toMatchObject({ isError: true });
    expect((await list(nimal)).map((c) => c.path)).toEqual(['README.md']);
  });

  it("refuse what a teammate has, in it or around it, and then claim nothing", async () => {
    await claim(kasunToken, 'src/auth');
    for (const path of ['src/auth', 'src/auth/session.ts', 'src']) {
      const refused = await tool(nimalToken, 'claim', { paths: ['docs', path] });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain("kasun's Claude Code agent claimed `src/auth` less than a minute ago, for another 2 hours");
    }
    expect(await list(nimal)).toHaveLength(1);
    await claim(nimalToken, 'src/authors');
    expect((await tool(nimalToken, 'claim', { paths: ['src/auth'], repo: 'web' })).isError).toBe(false);
  });

  it('give a file to one of two agents that ask at once', async () => {
    const answers = await Promise.all([nimalToken, kasunToken].map((token) => tool(token, 'claim', { paths: ['src/a.ts'] })));
    expect(answers.filter((a) => a.isError)).toHaveLength(1);
    expect(await list(nimal)).toHaveLength(1);
  });

  it('end after 2 hours, or 2 hours after the last claim', async () => {
    await claim(kasunToken, 'src/a.ts', 'src/b.ts');
    t.clock.advance(CLAIM_LIFETIME_MS - 60_000);
    expect(await claim(kasunToken, 'src/a.ts')).toContain("already had `src/a.ts`");
    t.clock.advance(60_000);
    expect((await list(nimal)).map((c) => c.path)).toEqual(['src/a.ts']);
    await claim(nimalToken, 'src/b.ts');
  });

  it(`stop at ${MAX_CLAIMS_PER_PERSON} for each person, not counting renewals`, async () => {
    const paths = Array.from({ length: MAX_CLAIMS_PER_PERSON }, (_, i) => `f${i}.ts`);
    await claim(kasunToken, ...paths);
    await claim(kasunToken, ...paths);
    expect(await tool(kasunToken, 'claim', { paths: ['more.ts'] })).toMatchObject({ isError: true });
    await claim(nimalToken, 'more.ts');
  });

  it('refuse a whole repo, a path outside it, no path, and one that would never match', async () => {
    for (const paths of [[`src/${'a'.repeat(250)}.ts`], ['src/<id>.ts'], ['.'], ['src', '/'], ['../web'], []]) expect(await tool(kasunToken, 'claim', { paths })).toMatchObject({ isError: true });
    expect(await list(nimal)).toEqual([]);
  });

  it('show up in who_is_working_on', async () => {
    await claim(kasunToken, 'src/auth');
    const about = (path?: string) => tool(nimalToken, 'who_is_working_on', { path }).then((a) => a.text);
    expect(await about('src/auth/session.ts')).toContain("- kasun's Claude Code agent claimed `src/auth`");
    expect(await about()).toContain('claimed `src/auth`');
    expect(await about('docs')).not.toContain('claimed');
    expect((await tool(kasunToken, 'who_is_working_on')).text).toContain("Your developer's Claude Code agent (maybe you) claimed");
  });
});

describe('who may see and end claims', () => {
  it("never tells another team's dashboard, or lets its hooks take a claim over", async () => {
    const elsewhere: LiveMessage[] = [];
    const stop = t.bus.subscribe(otherTeam, (message) => elsewhere.push(message));
    const answer = await claim(kasunToken, 'src/auth');
    await open(nimalToken, 'n', 'src/auth/a.ts');
    expect(live.map((m) => m.type)).toContain('claim_heard');
    expect(elsewhere).toEqual([]);
    stop();

    await claimAnswered(outsiderToken, 'o', answer);
    expect(await t.db.select({ sessionId: claims.sessionId }).from(claims)).toEqual([{ sessionId: null }]);
  });

  it('never another team', async () => {
    await claim(kasunToken, 'src/auth');
    const { id } = (await list(nimal))[0]!;

    expect(await list(outsider, otherTeam)).toEqual([]);
    expect((await tool(outsiderToken, 'who_is_working_on')).text).not.toContain('claimed');
    expect(await tool(outsiderToken, 'release', { paths: ['src/auth'] })).toMatchObject({ isError: true });
    expect(await open(outsiderToken, 'o', 'src/auth/session.ts')).toBeUndefined();
    expect((await outsider.request('DELETE', `/teams/${teamId}/claims/${id}`)).statusCode).toBe(404);
    expect((await outsider.request('DELETE', `/teams/${otherTeam}/claims/${id}`)).statusCode).toBe(404);
    expect((await tool(outsiderToken, 'claim', { paths: ['src/auth'] })).isError).toBe(false);
    expect(await list(nimal)).toHaveLength(1);
  });

  it("leads end any, developers and agents only their own", async () => {
    await claim(nimalToken, 'a.ts');
    await claim(kasunToken, 'b.ts', 'c.ts');
    expect(await tool(nimalToken, 'release', { paths: ['b.ts'] })).toMatchObject({ isError: true });
    const id = Object.fromEntries((await list(nimal)).map((c) => [c.path, c.id]));
    const end = async (user: SignedInUser, path: string) => (await user.request('DELETE', `/teams/${teamId}/claims/${id[path]}`)).statusCode;
    expect(await end(kasun, 'a.ts')).toBe(403);
    expect(await end(kasun, 'b.ts')).toBe(204);
    expect(await end(nimal, 'c.ts')).toBe(204);
    expect(await end(nimal, 'c.ts')).toBe(404);
    expect((await list(nimal)).map((c) => c.path)).toEqual(['a.ts']);
  });

  it('nobody while a lead has them turned off', async () => {
    await claim(kasunToken, 'src/a.ts');
    await nimal.request('PATCH', `/teams/${teamId}/notes`, { enabled: false });
    expect(await list(nimal)).toEqual([]);
    expect(await open(nimalToken, 'n', 'src/a.ts')).toBeUndefined();
    expect((await tool(nimalToken, 'who_is_working_on')).text).not.toContain('claimed');
    expect(await tool(nimalToken, 'claim', { paths: ['b.ts'] })).toEqual({ text: 'Notes and claims are turned off for this team.', isError: true });
    await nimal.request('PATCH', `/teams/${teamId}/notes`, { enabled: true });
    expect(await list(nimal)).toHaveLength(1);
  });

  it('go with a member who is removed', async () => {
    const amaya = await signInAs(t, 'amaya@example.test');
    await addMember(nimal, teamId, amaya, 'developer');
    await claim(await tokenFor(amaya, teamId), 'src/a.ts');
    await nimal.request('DELETE', `/teams/${teamId}/members/${amaya.id}`);
    expect(await list(nimal)).toEqual([]);
  });
});

describe('opening a claimed file', () => {
  it('tells the agent once who claimed it, and shows the team', async () => {
    await claim(kasunToken, 'src/auth');
    t.clock.advance(18 * 60_000);
    live = [];

    expect(await open(nimalToken, 'n', 'src/auth/session.ts')).toBe(
      "Race Control (team note): kasun's Claude Code agent claimed `src/auth` 18 minutes ago, for another 102 minutes. A claim asks others to leave it alone for now; it doesn't lock anything.",
    );
    const heard = live.flatMap((m) => (m.type === 'claim_heard' ? [m.heard] : []));
    expect(heard).toMatchObject([{ path: 'src/auth', name: 'kasun' }]);
    expect(await open(nimalToken, 'n', 'src/auth/session.ts', 'Edit')).toBeUndefined();
    expect(await open(nimalToken, 'n', 'src/auth/other.ts')).toBeUndefined();
    expect(await open(nimalToken, 'n2', 'src/auth/other.ts', 'Edit')).toContain('claimed `src/auth`');
    expect(await open(nimalToken, 'n3', 'src/authors.ts')).toBeUndefined();

    const timeline = (await nimal.request('GET', `/teams/${teamId}/sessions/${heard[0]!.sessionId}`)).json<SessionTimeline>();
    expect(timeline.events.map((e) => e.claimedBy)).toEqual(['kasun', undefined, undefined]);
  });

  it('says it together with a heads-up about an edit', async () => {
    await open(kasunToken, 'k', 'src/a.ts', 'Edit');
    await claim(kasunToken, 'src/a.ts');
    const told = (await open(nimalToken, 'n', 'src/a.ts'))!.split('\n');
    expect(told).toEqual([expect.stringContaining('edited `src/a.ts`'), expect.stringContaining('claimed `src/a.ts`')]);
  });

  it("covers files a shell command writes, and stops when the claim ends", async () => {
    await claim(kasunToken, 'src/a.ts');
    const run = (session: string) => hook(nimalToken, session, 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'echo x > src/a.ts' } });
    expect((await run('n')).body).toContain('claimed');
    await tool(kasunToken, 'release', { paths: ['src/a.ts'] });
    expect((await run('n2')).body).toBe('');
    await claim(kasunToken, 'src/a.ts');
    t.clock.advance(CLAIM_LIFETIME_MS);
    expect((await run('n3')).body).toBe('');
  });

  it("tells a person's other agents, but not the one that made the claim", async () => {
    const answer = await claim(kasunToken, 'src/auth');
    expect(await open(kasunToken, 'early', 'src/auth/a.ts')).toContain("Your developer's Claude Code agent (maybe you) claimed");
    await claimAnswered(kasunToken, 'k', answer);

    expect(await open(kasunToken, 'k', 'src/auth/a.ts')).toBeUndefined();
    expect(await open(kasunToken, 'k2', 'src/auth/a.ts')).toContain("Another Claude Code agent of your developer's claimed `src/auth`");
  });

  it("ignores a claim id in someone else's hook, and never stores the answer", async () => {
    const answer = await claim(kasunToken, 'src/auth');
    await claimAnswered(nimalToken, 'n', answer);
    expect(await open(nimalToken, 'n', 'src/auth/a.ts')).toContain('claimed `src/auth`');
    expect(JSON.stringify(await t.db.select().from(events))).not.toContain('claim id');
  });
});

it.each([
  ['mcp__race-control__claim', true],
  ['mcp__rc__claim', true],
  ['mcp__race-control__release', false],
  ['Bash', false],
  [undefined, false],
])('looks for a claim id in the answer of %s: %s', (name, found) => {
  const id = '0b0c0d0e-1111-4222-8333-444455556666';
  expect(claimCallFrom(name, { content: [{ text: `Claimed (claim id ${id})` }] })).toBe(found ? id : null);
  expect(claimCallFrom(name, undefined)).toBeNull();
});
