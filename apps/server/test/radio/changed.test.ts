import type { LiveMessage, SessionTimeline } from '@race-control/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { events, sessions } from '../../src/db/schema.ts';
import { READ_WINDOW_MS } from '../../src/modules/radio/changed.ts';
import { addMember, createTeamAs, createTestApp, signInAs, type SignedInUser, type TestApp } from '../helpers/app.ts';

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

const MINUTE = 60_000;
const tokenFor = async (user: SignedInUser, team: string) =>
  (await user.request('POST', `/teams/${team}/tokens`, { label: 'laptop' })).json<{ token: string }>().token;

/** One tool call, a second after the one before, and what the agent was told, if anything. */
async function call(token: string, session: string, tool_name: string, tool_input: object, repo = 'api') {
  t.clock.advance(1000);
  const response = await t.app.inject({
    method: 'POST',
    url: '/hooks/PreToolUse',
    headers: { authorization: `Bearer ${token}` },
    payload: { hook_event_name: 'PreToolUse', session_id: session, cwd: `/Users/someone/code/${repo}`, tool_name, tool_input },
  });
  expect(response.statusCode).toBe(200);
  return response.body === '' ? undefined : response.json<{ hookSpecificOutput: { additionalContext?: string } }>().hookSpecificOutput.additionalContext;
}
const file = (token: string, session: string, tool: string, path: string, repo = 'api') =>
  call(token, session, tool, { file_path: `/Users/someone/code/${repo}/${path}` }, repo);
const read = (token: string, session: string, path: string) => file(token, session, 'Read', path);
const edit = (token: string, session: string, path: string) => file(token, session, 'Edit', path);
const shell = (token: string, session: string, command: string) => call(token, session, 'Bash', { command });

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
  live = [];
  await t.db.delete(events);
  await t.db.delete(sessions);
});
afterAll(() => t.close());

describe('files that changed after an agent read them', () => {
  it('tells it on its next edit of another file, once', async () => {
    await read(kasunToken, 'b', 'routes/orders.ts');
    await edit(nimalToken, 'a', 'routes/orders.ts');
    t.clock.advance(4 * MINUTE);

    expect(await edit(kasunToken, 'b', 'web/orders.tsx')).toBe(
      "Race Control (team note): nimal's Claude Code agent edited `routes/orders.ts` 4 minutes ago, after you read it. That change may not be in your copy yet.",
    );
    expect(await edit(kasunToken, 'b', 'web/orders.tsx')).toBeUndefined();
    await edit(nimalToken, 'a', 'routes/orders.ts');
    expect(await edit(kasunToken, 'b', 'web/cart.tsx')).toBeUndefined();
  });

  it.each(['git commit -m "orders"', 'git add -A && git -C . commit -m x'])('tells it when it commits: %s', async (command) => {
    await read(kasunToken, 'b', 'db/schema.ts');
    await shell(nimalToken, 'a', "sed -i '' 's/a/b/' db/schema.ts");

    expect(await shell(kasunToken, 'b', 'pnpm test')).toBeUndefined();
    expect(await shell(kasunToken, 'b', 'git commit-graph write')).toBeUndefined();
    expect(await shell(kasunToken, 'b', command)).toContain('edited `db/schema.ts`');
  });

  it('counts files read and edited from the shell', async () => {
    await shell(kasunToken, 'b', "sed -n '1,80p' routes/orders.ts && cat db/schema.ts");
    await shell(nimalToken, 'a', 'echo x >> db/schema.ts');

    expect(await shell(kasunToken, 'b', 'echo y > web/orders.tsx')).toContain('edited `db/schema.ts`');
  });

  it('only counts changes made after the last time it saw the file', async () => {
    await edit(nimalToken, 'a', 'x.ts');
    await shell(kasunToken, 'b', 'cat x.ts');
    expect(await edit(kasunToken, 'b', 'other.ts')).toBeUndefined();

    // It opened the file again, or edited it, after the change.
    await edit(nimalToken, 'a', 'x.ts');
    await shell(kasunToken, 'b', 'cat x.ts');
    expect(await edit(kasunToken, 'b', 'other.ts')).toBeUndefined();
    await edit(nimalToken, 'a', 'x.ts');
    await edit(kasunToken, 'b', 'x.ts');
    expect(await edit(kasunToken, 'b', 'other.ts')).toBeUndefined();
  });

  it('leaves the files of this very call to the other heads-ups', async () => {
    await read(kasunToken, 'b', 'x.ts');
    await edit(nimalToken, 'a', 'x.ts');

    const told = await edit(kasunToken, 'b', 'x.ts');
    expect(told).toContain('in another session');
    expect(told).not.toContain('after you read it');
  });

  it('stays silent about its own edits, other repos, files it never read and old reads', async () => {
    await read(kasunToken, 'b', 'x.ts');
    await edit(kasunToken, 'b', 'x.ts');
    await file(nimalToken, 'w', 'Edit', 'x.ts', 'web');
    await edit(nimalToken, 'a', 'unread.ts');
    expect(await edit(kasunToken, 'b', 'other.ts')).toBeUndefined();

    await read(kasunToken, 'b', 'old.ts');
    t.clock.advance(READ_WINDOW_MS);
    await edit(nimalToken, 'a', 'old.ts');
    expect(await edit(kasunToken, 'b', 'other.ts')).toBeUndefined();
  });

  it('reaches further back than the yellow flag', async () => {
    await read(kasunToken, 'b', 'x.ts');
    await edit(nimalToken, 'a', 'x.ts');
    t.clock.advance(90 * MINUTE);

    expect(await edit(kasunToken, 'b', 'other.ts')).toContain('edited `x.ts` 90 minutes ago');
  });

  it("includes the person's own other agents", async () => {
    await read(kasunToken, 'b', 'x.ts');
    await edit(kasunToken, 'c', 'x.ts');

    expect(await edit(kasunToken, 'b', 'other.ts')).toContain("Another Claude Code agent of your developer's edited `x.ts`");
  });

  it('names three files, latest first, and the rest next time', async () => {
    await shell(kasunToken, 'b', 'cat 1.ts 2.ts 3.ts 4.ts');
    for (const name of ['1.ts', '2.ts', '3.ts']) await edit(nimalToken, 'a', name);
    await edit(kasunToken, 'c', '4.ts');

    expect(await edit(kasunToken, 'b', 'other.ts')).toBe(
      "Race Control (team note): Files were edited after you read them: `4.ts` (another Claude Code agent of your developer's, less than a minute ago), " +
        "`3.ts` (nimal's Claude Code agent, less than a minute ago), `2.ts` (nimal's Claude Code agent, less than a minute ago) and 1 more. Those changes may not be in your copy yet.",
    );
    expect(await edit(kasunToken, 'b', 'other.ts')).toContain('edited `1.ts`');
    expect(await edit(kasunToken, 'b', 'other.ts')).toBeUndefined();
  });

  it('ignores calls a rule stopped, on either side, and says nothing on one', async () => {
    const rule = (await nimal.request('POST', `/teams/${teamId}/rules`, { name: 'No locked files', tool: 'Edit', pattern: 'locked/**', action: 'block' })).json<{ id: string }>();
    expect((await nimal.request('PATCH', `/teams/${teamId}/rules/${rule.id}`, { mode: 'enforce' })).statusCode).toBe(200);

    // The change never happened.
    await shell(kasunToken, 'b', 'cat locked/a.ts x.ts');
    await edit(nimalToken, 'a', 'locked/a.ts');
    expect(await edit(kasunToken, 'b', 'other.ts')).toBeUndefined();

    await edit(nimalToken, 'a', 'x.ts');
    expect(await edit(kasunToken, 'b', 'locked/b.ts')).toBeUndefined();
    expect(await edit(kasunToken, 'b', 'other.ts')).toContain('edited `x.ts`');

    await nimal.request('DELETE', `/teams/${teamId}/rules/${rule.id}`);
  });

  it('never crosses teams', async () => {
    await read(outsiderToken, 'b', 'x.ts');
    await read(kasunToken, 'b', 'y.ts');
    await edit(nimalToken, 'a', 'x.ts');
    await edit(outsiderToken, 'z', 'y.ts');
    live = [];

    expect(await edit(outsiderToken, 'b', 'other.ts')).toBeUndefined();
    expect(await edit(kasunToken, 'b', 'other.ts')).toBeUndefined();
    expect(live.filter((m) => m.type === 'changed_heard')).toEqual([]);
  });

  it("shows the team's dashboards and the timeline which files, without the agent's message", async () => {
    await read(kasunToken, 'b', 'x.ts');
    await edit(nimalToken, 'a', 'x.ts');
    await edit(kasunToken, 'b', 'other.ts');

    const heard = live.flatMap((m) => (m.type === 'changed_heard' ? [m.heard] : []));
    const event = live.findLast((m) => m.type === 'event');
    expect(heard).toEqual([
      {
        eventId: event?.type === 'event' ? event.event.id : '',
        sessionId: expect.any(String) as string,
        files: [{ target: 'x.ts', name: 'nimal' }],
        more: 0,
        createdAt: t.clock.now().toISOString(),
      },
    ]);
    expect(JSON.stringify(live)).not.toContain('team note');

    const timeline = (await nimal.request('GET', `/teams/${teamId}/sessions/${heard[0]!.sessionId}`)).json<SessionTimeline>();
    expect(timeline.events.map((e) => e.changed)).toEqual([undefined, { files: [{ target: 'x.ts', name: 'nimal' }], more: 0 }]);
  });
});
