import { STARTER_RULES, type Approval, type LiveMessage, type RulePreview, type RuleTestResult, type SessionTimeline } from '@race-control/shared';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '../../src/db/schema.ts';
import { RULE_CACHE_MS } from '../../src/modules/rules/cache.ts';
import { addMember, createTeamAs, createTestApp, signInAs, type SignedInUser, type TestApp } from '../helpers/app.ts';
import { stopEnvFiles } from '../helpers/rules.ts';

let t: TestApp;
let lead: SignedInUser;
let teamId: string;
let token: string;

async function tokenFor(user: SignedInUser, team = teamId) {
  return (await user.request('POST', `/teams/${team}/tokens`, { label: 'laptop' })).json<{ token: string }>().token;
}

/** One tool call from an agent working in `~/code/api`. */
function toolCall(tool: string, input: Record<string, unknown>, options: { token?: string; session?: string } = {}) {
  return t.app.inject({
    method: 'POST',
    url: '/hooks/PreToolUse',
    headers: { authorization: `Bearer ${options.token ?? token}` },
    payload: {
      hook_event_name: 'PreToolUse',
      session_id: options.session ?? 's1',
      cwd: '/Users/someone/code/api',
      tool_name: tool,
      tool_input: input,
    },
  });
}
const editFile = (file: string, options?: { token?: string; session?: string }) =>
  toolCall('Edit', { file_path: `/Users/someone/code/api/${file}`, old_string: 'a', new_string: 'b' }, options);

/** Changes a team's starter rule, the way the Rules page will. */
async function setRule(name: string, values: Partial<typeof schema.rules.$inferInsert>, team = teamId) {
  await t.db
    .update(schema.rules)
    .set(values)
    .where(and(eq(schema.rules.teamId, team), eq(schema.rules.name, name)));
}

const lastEvent = async () => {
  const rows = await t.db.select().from(schema.events).orderBy(schema.events.createdAt);
  return rows.at(-1)!;
};

beforeEach(async () => {
  t = await createTestApp();
  lead = await signInAs(t, 'lead@example.test');
  teamId = await createTeamAs(lead, 'BuildFlow');
  token = await tokenFor(lead);
  await stopEnvFiles(t);
});

afterEach(async () => {
  await t.close();
});

describe('starter rules', () => {
  it('are added to every new team, in shadow mode', async () => {
    const newTeam = await createTeamAs(lead, 'New');
    const rules = await t.db.select().from(schema.rules).where(eq(schema.rules.teamId, newTeam)).orderBy(schema.rules.createdAt);

    expect(rules.map((r) => [r.name, r.mode, r.enabled])).toEqual(STARTER_RULES.map((r) => [r.name, 'shadow', true]));
  });
});

describe('rules on PreToolUse', () => {
  it('in shadow mode, records what would have matched and changes nothing', async () => {
    const response = await editFile('.env');

    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('');
    const event = await lastEvent();
    expect(event.decision).toBe('none');
    expect(event.payloadRedacted).toMatchObject({ shadow: [{ name: 'Never touch .env files', action: 'block' }] });
  });

  it('blocks with deny, shows the agent the rule, and tells the dashboard', async () => {
    await setRule('Never touch .env files', { mode: 'enforce' });
    const live: LiveMessage[] = [];
    t.bus.subscribe(teamId, (m) => live.push(m));

    const response = await editFile('apps/api/.env.local');

    expect(response.json()).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'Blocked by team rule: Never touch .env files',
      },
    });
    expect(live.find((m) => m.type === 'event')).toMatchObject({ event: { decision: 'deny', target: 'apps/api/.env.local' } });
    const event = await lastEvent();
    expect(event.payloadRedacted).toMatchObject({ rule: { name: 'Never touch .env files', action: 'block' } });

    const timeline = (await lead.request('GET', `/teams/${teamId}/sessions/${event.sessionId}`)).json<SessionTimeline>();
    expect(timeline.events.at(-1)).toMatchObject({ decision: 'deny', detail: 'Blocked by rule: Never touch .env files' });
  });

  it('matches Bash rules on the real command but never stores its secrets', async () => {
    await t.db.insert(schema.rules).values({
      teamId,
      name: 'No live Stripe keys in commands',
      tool: 'Bash',
      pattern: 'curl*sk_live_*',
      action: 'block',
      mode: 'enforce',
    });

    const response = await toolCall('Bash', { command: 'curl -u sk_live_51HxAbCdEfGhIjKl: https://api.stripe.com/v1/charges' });

    expect(response.json()).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
    expect(JSON.stringify(await t.db.select().from(schema.events))).not.toContain('sk_live_51');
  });

  it('answers nothing for an allow rule, leaving Claude Code to ask as usual, and records it', async () => {
    await setRule('Migrations need a lead', { mode: 'enforce' });
    await lead.request('POST', `/teams/${teamId}/rules`, { name: 'Seed data is fine', tool: 'Edit', pattern: 'db/migrations/seed.sql', action: 'allow' });
    await setRule('Seed data is fine', { mode: 'enforce' });

    expect((await editFile('db/migrations/seed.sql')).body).toBe('');
    const event = await lastEvent();
    expect(event.decision).toBe('none');
    expect(event.payloadRedacted).toMatchObject({ rule: { name: 'Seed data is fine', action: 'allow' } });
    const timeline = (await lead.request('GET', `/teams/${teamId}/sessions/${event.sessionId}`)).json<SessionTimeline>();
    expect(timeline.events.at(-1)?.detail).toBe('Allowed by rule: Seed data is fine');
  });

  it('never lets an allow rule beat a block', async () => {
    await setRule('Never touch .env files', { mode: 'enforce' });
    await lead.request('POST', `/teams/${teamId}/rules`, { name: 'Env is fine', tool: '*', pattern: '.env', action: 'allow' });
    await setRule('Env is fine', { mode: 'enforce' });

    expect((await editFile('.env')).json()).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
  });

  it('ignores disabled rules', async () => {
    await setRule('Never touch .env files', { mode: 'enforce', enabled: false });

    expect((await editFile('.env')).body).toBe('');
  });

  it("never applies another team's rules", async () => {
    const outsider = await signInAs(t, 'outsider@example.test');
    const otherTeam = await createTeamAs(outsider, 'Other');
    await stopEnvFiles(t);
    await setRule('Never touch .env files', { mode: 'enforce' }, otherTeam);

    expect((await editFile('.env')).body).toBe('');
    expect((await editFile('.env', { token: await tokenFor(outsider, otherTeam), session: 'z' })).json()).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny' },
    });
  });

  it('sends no Team Radio and raises no yellow flag for a blocked edit', async () => {
    const dev = await signInAs(t, 'dev@example.test');
    await addMember(lead, teamId, dev, 'developer');
    await setRule('Never touch .env files', { mode: 'enforce' });
    await t.db.insert(schema.rules).values({ teamId, name: 'README is frozen', tool: 'Edit', pattern: 'README.md', action: 'block', mode: 'enforce' });
    await toolCall('Write', { file_path: '/Users/someone/code/api/README.md', content: 'x' });
    const live: LiveMessage[] = [];
    t.bus.subscribe(teamId, (m) => live.push(m));

    const response = await editFile('README.md', { token: await tokenFor(dev), session: 's2' });

    expect(response.json()).toEqual({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Blocked by team rule: README is frozen' },
    });
    expect(live.filter((m) => m.type === 'radio' || m.type === 'flag')).toEqual([]);
  });

  it('picks up rule changes made elsewhere within 30 seconds', async () => {
    await editFile('.env');
    await setRule('Never touch .env files', { mode: 'enforce' });

    expect((await editFile('.env')).body).toBe('');
    t.clock.advance(RULE_CACHE_MS);
    expect((await editFile('.env')).json()).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
  });
});

describe('file rules on shell commands', () => {
  const run = (command: string) => toolCall('Bash', { command });

  it('blocks a command that writes a protected file', async () => {
    await setRule('Never touch .env files', { mode: 'enforce' });

    expect((await run("cd apps && printf 'A=1' >> web/.env.local")).json()).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'Blocked by team rule: Never touch .env files' },
    });
    expect((await lastEvent()).payloadRedacted).toMatchObject({ writes: ['apps/web/.env.local'] });
    expect((await run('cat .env')).body).toBe('');
  });

  it('blocks an inline Python script that writes a protected file, and never stores its secrets', async () => {
    await setRule('Never touch .env files', { mode: 'enforce' });

    const response = await run("python3 - <<'EOF'\np = 'apps/web/.env'\ns = open(p).read()\nopen(p, 'w').write(s + 'A=1')\nEOF");
    expect(response.json()).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'Blocked by team rule: Never touch .env files' },
    });
    expect((await lastEvent()).payloadRedacted).toMatchObject({ writes: ['apps/web/.env'] });

    expect((await run("python3 - <<'EOF'\nprint(open('.env').read())\nEOF")).body).toBe('');
    await run("python3 -c \"api_token = 'abc123'; open(f'out-{api_token}', 'w')\"");
    expect(JSON.stringify((await lastEvent()).payloadRedacted)).not.toContain('out-abc123');
  });

  it('records what shadow rules would have caught', async () => {
    expect((await run('f=db/migrations/1.sql; echo x > $f')).body).toBe('');

    expect((await lastEvent()).payloadRedacted).toMatchObject({ shadow: [{ name: 'Migrations need a lead' }] });
  });

  it('stores the file paths redacted, and nothing when no file is written', async () => {
    await run('echo x > notes/sk_live_51HxAbCdEfGhIjKl.txt');
    expect((await lastEvent()).payloadRedacted).toMatchObject({ writes: ['notes/[REDACTED].txt'] });

    await run('TOKEN=abc123; echo x > out-$TOKEN.txt');
    expect(JSON.stringify(await lastEvent())).not.toContain('abc123');

    await run('npm test 2>&1');
    expect((await lastEvent()).payloadRedacted).not.toHaveProperty('writes');
  });

  it('shows in the test lane and the new-rule preview', async () => {
    await run('echo x > db/migrations/1.sql');

    const result = (await lead.request('POST', `/teams/${teamId}/rules/test`, { input: 'echo x > db/migrations/1.sql' })).json<RuleTestResult>();
    const preview = (await lead.request('POST', `/teams/${teamId}/rules/preview`, { tool: 'Edit', pattern: 'db/**' })).json<RulePreview>();

    expect(result.shadowIds).toHaveLength(1);
    expect(preview).toEqual({ count: 1, examples: ['echo [text hidden] > db/migrations/1.sql'] });
  });
});

describe('files a shell command changed after all', () => {
  /** A command, and what Claude Code reported it changed. */
  async function ran(command: string, bashEditDiff: Record<string, unknown> | undefined, id = 'toolu_1') {
    const call = {
      session_id: 's1',
      cwd: '/Users/someone/code/api',
      tool_name: 'Bash',
      tool_use_id: id,
      tool_input: { command },
    };
    const send = (event: string, extra = {}) =>
      t.app.inject({
        method: 'POST',
        url: `/hooks/${event}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { ...call, hook_event_name: event, ...extra },
      });
    await send('PreToolUse');
    t.clock.advance(1000);
    const response = await send('PostToolUse', { tool_response: { stdout: 'secret output', bashEditDiff } });
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('');
    return lastEvent();
  }
  const migration = '/Users/someone/code/api/db/migrations/1.sql';
  const diff = {
    changedFiles: ['/Users/someone/code/api/README.md', migration],
    files: [{ filePath: migration, hunks: [{ lines: ['+select private_data;'] }] }],
    moreFiles: 0,
  };

  it('reports a live rule the command got past, on the dashboard and the timeline', async () => {
    await setRule('Migrations need a lead', { mode: 'enforce' });
    const live: LiveMessage[] = [];
    t.bus.subscribe(teamId, (m) => live.push(m));

    const event = await ran('python3 fix.py', diff);

    const missed = [{ rule: 'Migrations need a lead', file: 'db/migrations/1.sql' }];
    expect(event.payloadRedacted).toMatchObject({ missed });
    expect(live.filter((m) => m.type === 'event').at(-1)).toMatchObject({ event: { type: 'PostToolUse', missed } });
    const timeline = (await lead.request('GET', `/teams/${teamId}/sessions/${event.sessionId}`)).json<SessionTimeline>();
    expect(timeline.events.at(-1)).toMatchObject({ missed });
    const recent = (await lead.request('GET', `/teams/${teamId}/events`)).json<Array<{ missed?: unknown }>>();
    expect(recent.map((e) => e.missed)).toEqual([undefined, missed]);
    // Neither the output nor the diff is kept.
    expect(JSON.stringify(await t.db.select().from(schema.events))).not.toMatch(/secret output|private_data/);
  });

  it('records shadow rules as usual', async () => {
    const event = await ran('python3 fix.py', diff);

    expect(event.payloadRedacted).toMatchObject({ shadow: [{ name: 'Migrations need a lead' }] });
    expect(event.payloadRedacted).not.toHaveProperty('missed');
  });

  it("doesn't repeat what was already checked before the command ran", async () => {
    const event = await ran('rm -rf db/migrations', { changedFiles: [migration] });

    expect(event.payloadRedacted).not.toHaveProperty('shadow');
  });

  it.each([
    ['no list', undefined],
    ['an unexpected shape', { changedFiles: 'all of them' }],
    ['a list mixed with another command', { ...diff, shared: true }],
    ['an incomplete list', { ...diff, unavailable: true }],
    ['a Git command that moved the working tree', { ...diff, skipped: true }],
  ])('says nothing with %s', async (_, bashEditDiff) => {
    await setRule('Migrations need a lead', { mode: 'enforce' });

    expect((await ran('python3 fix.py', bashEditDiff)).payloadRedacted).not.toHaveProperty('missed');
  });

  it('respects an allow rule for that file', async () => {
    await setRule('Migrations need a lead', { mode: 'enforce' });
    await t.db.insert(schema.rules).values({ teamId, name: 'ok', tool: 'Edit', pattern: 'db/migrations/1.sql', action: 'allow', mode: 'enforce' });

    expect((await ran('python3 fix.py', diff)).payloadRedacted).not.toHaveProperty('missed');
  });
});

describe('commands inside other commands', () => {
  const held = 'No approval within';

  it('are held like the plain command', async () => {
    await setRule('Publishing needs a lead', { mode: 'enforce' });

    for (const command of ['sudo npm publish', 'npm run build & npm publish', 'NPM_TOKEN=x npm publish']) {
      expect((await toolCall('Bash', { command })).body).toContain(held);
    }
    expect((await toolCall('Bash', { command: 'echo "npm publish"' })).body).toBe('');
  });

  it.each(['sudo npm publish', 'npm run build & npm publish'])('pass once a lead always allows exactly them: %s', async (command) => {
    await setRule('Publishing needs a lead', { mode: 'enforce' });
    const reply = toolCall('Bash', { command });
    let approval: Approval | undefined;
    await expect
      .poll(async () => (approval = (await lead.request('GET', `/teams/${teamId}/approvals`)).json<Approval[]>().find((a) => a.status === 'pending')))
      .toBeDefined();
    await lead.request('POST', `/teams/${teamId}/approvals/${approval!.id}/decision`, { decision: 'approve', alwaysAllow: true });
    expect((await reply).body).toContain('"allow"');

    expect((await toolCall('Bash', { command })).body).toBe('');
    expect((await toolCall('Bash', { command: 'npm publish' })).body).toContain(held);
  });

  it('never leave a secret in what is stored, sent or answered', async () => {
    await setRule('Publishing needs a lead', { mode: 'enforce' });
    const live: LiveMessage[] = [];
    t.bus.subscribe(teamId, (m) => live.push(m));
    const secret = ['sk-ant-api03', 'AbCdEfGhIjKlMnOpQrSt'];
    // The reader joins the halves; redaction only ever sees them apart.
    const reply = await toolCall('Bash', { command: `a=${secret[0]}; b=${secret[1]}; sudo npm publish --otp "$a-$b"` });

    expect(reply.body).toContain(held);
    const stored = [await t.db.select().from(schema.events), await t.db.select().from(schema.approvals)];
    expect(JSON.stringify([stored, live, reply.body])).not.toContain(secret.join('-'));
  });

  it('count in the test lane and the new-rule preview', async () => {
    await setRule('Publishing needs a lead', { mode: 'enforce' });
    await toolCall('Bash', { command: 'sudo npm version major' });

    const lane = (await lead.request('POST', `/teams/${teamId}/rules/test`, { input: 'sudo npm publish' })).json<RuleTestResult>();
    const preview = (await lead.request('POST', `/teams/${teamId}/rules/preview`, { tool: 'Bash', pattern: 'npm version*' })).json<RulePreview>();
    expect(lane.decision).toBe('ask');
    expect(preview).toEqual({ count: 1, examples: ['sudo npm version major'] });
  });
});
