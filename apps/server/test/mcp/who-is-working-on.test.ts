import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { YELLOW_FLAG_WINDOW_MS } from '../../src/modules/flags/repo.ts';
import { repoKeyFrom, repoPath, whoIsWorkingOn } from '../../src/modules/mcp/service.ts';
import { verifyDevToken } from '../../src/modules/tokens/service.ts';
import { addMember, createTeamAs, createTestApp, signInAs, type SignedInUser, type TestApp } from '../helpers/app.ts';

describe('repoKeyFrom', () => {
  it.each([
    ['git@github.com:Org/Api.git', 'github.com/org/api'],
    ['https://user:secret@github.com/org/api', 'github.com/org/api'],
    ['github.com/org/api', 'github.com/org/api'],
    ['api', 'local:api'],
    ['my api', 'local:my api'],
  ])('reads %s', (value, key) => expect(repoKeyFrom(value)).toBe(key));

  it.each(['', '  ', '/Users/nimal/code/api', 'a`b', 'x\ny'])('refuses %j', (value) => expect(repoKeyFrom(value)).toBeNull());
});

describe('repoPath', () => {
  const roots = ['~/code/api'];
  it.each([
    ['', ''],
    ['.', ''],
    ['./src/auth/', 'src/auth'],
    ['src/../lib/a.ts', 'lib/a.ts'],
    ['src\\auth\\a.ts', 'src/auth/a.ts'],
    ['/Users/nimal/code/api/src/a.ts', 'src/a.ts'],
    ['/Users/nimal/code/api', ''],
  ])('reads %j', (path, expected) => expect(repoPath(path, roots)).toBe(expected));

  it.each(['..', '../web/a.ts', '/etc/passwd', '~/other/a.ts', '/Users/nimal/code/api-2/a.ts'])('refuses %j', (path) =>
    expect(repoPath(path, roots)).toBeNull(),
  );
});

describe('whoIsWorkingOn', () => {
  let t: TestApp;
  let nimal: SignedInUser;
  let kasun: SignedInUser;
  let nimalToken: string;
  let kasunToken: string;
  let outsiderToken: string;

  const tokenFor = async (user: SignedInUser, team: string) =>
    (await user.request('POST', `/teams/${team}/tokens`, { label: 'laptop' })).json<{ token: string }>().token;

  /** One tool call from an agent in `~/code/<repo>`. */
  async function call(token: string, session: string, tool: string, input: Record<string, string>, repo = 'api') {
    const response = await t.app.inject({
      method: 'POST',
      url: '/hooks/PreToolUse',
      headers: { authorization: `Bearer ${token}` },
      payload: { hook_event_name: 'PreToolUse', session_id: session, cwd: `/Users/someone/code/${repo}`, tool_name: tool, tool_input: input },
    });
    expect(response.statusCode).toBe(200);
  }
  const edit = (token: string, session: string, file: string, repo = 'api') =>
    call(token, session, 'Edit', { file_path: `/Users/someone/code/${repo}/${file}` }, repo);

  async function ask(token: string, question: { path?: string; repo?: string }) {
    const deps = { db: t.db, now: t.clock.now };
    return whoIsWorkingOn(deps, (await verifyDevToken(deps, token))!, question);
  }

  beforeAll(async () => {
    t = await createTestApp();
    nimal = await signInAs(t, 'nimal@example.test');
    kasun = await signInAs(t, 'kasun@example.test');
    const outsider = await signInAs(t, 'outsider@example.test');
    const teamId = await createTeamAs(nimal, 'BuildFlow');
    await addMember(nimal, teamId, kasun, 'developer');
    nimalToken = await tokenFor(nimal, teamId);
    kasunToken = await tokenFor(kasun, teamId);
    outsiderToken = await tokenFor(outsider, await createTeamAs(outsider, 'Elsewhere'));
  });
  afterAll(() => t.close());

  it('names whose agent changed a file or anything in a folder, newest first', async () => {
    await edit(nimalToken, 'a', 'src/auth/session.ts');
    await edit(nimalToken, 'a', 'src/auth/session.ts');
    t.clock.advance(3 * 60_000);
    await call(nimalToken, 'a', 'Bash', { command: 'echo x > src/auth/new.ts' });
    await edit(nimalToken, 'a', 'src/authors.ts');
    await call(nimalToken, 'a', 'Read', { file_path: '/Users/someone/code/api/src/auth/read.ts' });

    expect(await ask(kasunToken, { repo: 'api', path: 'src/auth' })).toEqual({
      text: [
        'Changes to `src/auth` in `api` in the last 30 minutes, newest first:',
        "- nimal's Claude Code agent edited `src/auth/new.ts` less than a minute ago.",
        "- nimal's Claude Code agent edited `src/auth/session.ts` 3 minutes ago.",
        "They may not be in your copy yet. If they aren't, `git fetch` shows them once they're pushed.",
      ].join('\n'),
    });
    expect((await ask(kasunToken, { repo: 'api', path: './src/auth/session.ts' })).text).toContain('session.ts` 3 minutes ago');
    expect((await ask(kasunToken, { repo: 'api' })).text).toContain('src/authors.ts');
    expect((await ask(nimalToken, { repo: 'api', path: 'src/authors.ts' })).text).toContain("Your developer's Claude Code agent (maybe you) edited");
  });

  it('says so when nobody did, and when it has never seen the repo', async () => {
    expect((await ask(kasunToken, { repo: 'api', path: 'docs' })).text).toBe('No agent Race Control can see changed `docs` in `api` in the last 30 minutes.');
    expect((await ask(kasunToken, { repo: 'github.com/org/typo' })).text).toContain('has never seen an agent on this team');
  });

  it("never shows another team's work", async () => {
    const { text } = await ask(outsiderToken, { repo: 'api' });
    expect(text).toContain('has never seen an agent on this team');
    expect(text).not.toContain('nimal');
    expect(await ask(outsiderToken, {})).toMatchObject({ isError: true });
  });

  it("uses the caller's own repo only when there's exactly one", async () => {
    expect(await ask(kasunToken, { path: 'src/auth' })).toMatchObject({ isError: true, text: expect.stringContaining('Which repo?') as string });
    expect((await ask(nimalToken, { path: 'src/auth' })).text).toContain('in `api`');
    await edit(nimalToken, 'w', 'index.html', 'web');
    expect(await ask(nimalToken, { path: 'src/auth' })).toMatchObject({ isError: true });
  });

  it('refuses a repo or path it cannot place', async () => {
    expect(await ask(kasunToken, { repo: '/etc' })).toMatchObject({ isError: true });
    expect(await ask(kasunToken, { repo: 'api', path: '../web' })).toMatchObject({ isError: true });
  });

  it('cuts a long answer short, and forgets old edits', async () => {
    for (let i = 0; i < 23; i++) await edit(nimalToken, 'l', `many/${i}.ts`, 'long');
    const { text } = await ask(kasunToken, { repo: 'long' });
    expect(text.match(/edited/g)).toHaveLength(20);
    expect(text).toContain('And 3 more');

    t.clock.advance(YELLOW_FLAG_WINDOW_MS + 1);
    expect((await ask(kasunToken, { repo: 'long' })).text).toContain('No agent');
  });
});
