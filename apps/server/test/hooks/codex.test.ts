import type { Approval, ApprovalDecisionResult, LiveMessage, RulePreview, RuleTestResult, SessionTimeline, YellowFlag } from '@race-control/shared';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '../../src/db/schema.ts';
import { addMember, createTeamAs, createTestApp, signInAs, type SignedInUser, type TestApp } from '../helpers/app.ts';
import { addFiles, CODEX_CWD, codexEvents, patchCall, patchDone, REAL_PATCH } from '../helpers/codex.ts';
import { callTool } from '../helpers/mcp.ts';
import { stopEnvFiles } from '../helpers/rules.ts';

let t: TestApp;
let lead: SignedInUser;
let dev: SignedInUser;
let teamId: string;
let token: string;
let devToken: string;

const tokenFor = async (user: SignedInUser, team = teamId) =>
  (await user.request('POST', `/teams/${team}/tokens`, { label: 'laptop' })).json<{ token: string }>().token;

/** Sends a hook event the way Codex's hook command does. */
function codex(body: { hook_event_name: string } & Record<string, unknown>, bearer = token) {
  return t.app.inject({
    method: 'POST',
    url: `/hooks/${body.hook_event_name}`,
    headers: { authorization: `Bearer ${bearer}`, 'x-race-control-agent': 'codex' },
    payload: body,
  });
}
const patch = (command: unknown, bearer = token) => codex(patchCall(command), bearer);

/** One edit from someone else's Claude Code in the same repo. */
const claudeEdit = (file: string, bearer = devToken, tool = 'Edit') =>
  t.app.inject({
    method: 'POST',
    url: '/hooks/PreToolUse',
    headers: { authorization: `Bearer ${bearer}` },
    payload: { hook_event_name: 'PreToolUse', session_id: 'claude-1', cwd: CODEX_CWD, tool_name: tool, tool_input: { file_path: `${CODEX_CWD}/${file}` } },
  });

type Reply = { hookSpecificOutput: { hookEventName: string; permissionDecision?: string; permissionDecisionReason?: string; additionalContext?: string } };
const answer = (response: Awaited<ReturnType<typeof codex>>) => {
  expect(response.statusCode).toBe(200);
  return response.body === '' ? undefined : response.json<Reply>().hookSpecificOutput;
};

const setRule = (name: string, values: Partial<typeof schema.rules.$inferInsert>, team = teamId) =>
  t.db
    .update(schema.rules)
    .set(values)
    .where(and(eq(schema.rules.teamId, team), eq(schema.rules.name, name)));
/** A live rule that stops edits to `.env` files, for this team only. */
async function blockEnvFiles() {
  await stopEnvFiles(t);
  await setRule('Never touch .env files', { mode: 'enforce' });
}
const allEvents = () => t.db.select().from(schema.events).orderBy(schema.events.createdAt);
const lastEvent = async () => (await allEvents()).at(-1)!;
const flags = async () => (await lead.request('GET', `/teams/${teamId}/flags`)).json<YellowFlag[]>();
const pending = async () => (await lead.request('GET', `/teams/${teamId}/approvals`)).json<Approval[]>().find((a) => a.status === 'pending');

/** Answers the approval the next call is held for, once it shows up. */
async function decide(decision: 'approve' | 'deny') {
  for (;;) {
    const approval = await pending();
    if (approval) return lead.request('POST', `/teams/${teamId}/approvals/${approval.id}/decision`, { decision });
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

beforeEach(async () => {
  t = await createTestApp({ approvalWaitMs: 3000 });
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

describe("Codex's events", () => {
  it('are all taken as they really look', async () => {
    for (const event of Object.values(codexEvents)) expect((await codex(event)).body).toBe('');

    expect(await t.db.select().from(schema.sessions)).toMatchObject([{ agent: 'codex', agentSessionId: 'codex-1', status: 'ended' }]);
    expect((await allEvents()).map((e) => [e.type, e.toolName, e.target])).toEqual([
      ['SessionStart', null, null],
      ['PreToolUse', 'Bash', 'cat src/a.txt'],
      ['PostToolUse', 'Bash', 'cat src/a.txt'],
      ['Stop', null, null],
      ['SessionEnd', null, null],
    ]);
  });

  it('leave file contents, output and replies out of the database and the dashboards', async () => {
    const live: LiveMessage[] = [];
    t.bus.subscribe(teamId, (message) => live.push(message));
    const text = addFiles(['src/a.ts'], 'PRIVATE');
    const extra = { prompt: 'PRIVATE', some_new_field: 'PRIVATE' };
    await codex({ ...patchCall(text), ...extra });
    await codex({ ...patchDone(text), tool_response: 'PRIVATE', ...extra });
    await codex({ ...codexEvents.PostToolUse, tool_response: 'PRIVATE', ...extra });
    await codex({ ...codexEvents.Stop, last_assistant_message: 'PRIVATE', ...extra });
    // Text that isn't a patch at all, and input in a shape nobody expects.
    await patch('PRIVATE');
    await patch({ PRIVATE: 'PRIVATE' });
    await codex({ ...patchCall(''), tool_input: { patch: 'PRIVATE', input: 'PRIVATE' } });

    const stored = await allEvents();
    expect(stored).toHaveLength(7);
    expect(live.length).toBeGreaterThanOrEqual(7);
    expect(JSON.stringify([stored, await t.db.select().from(schema.sessions), live])).not.toMatch(/PRIVATE/);
  });
});

describe("a Codex edit's files", () => {
  it('are all recorded when there are several, moves included', async () => {
    await patch(REAL_PATCH);

    const event = await lastEvent();
    expect(event).toMatchObject({ toolName: 'apply_patch', target: null, summary: 'edit src/a.txt and 4 more files', decision: 'none' });
    expect(event.payloadRedacted).toMatchObject({ writes: ['src/a.txt', 'src/new.txt', 'src/c.txt', 'src/b.txt', 'src/d.txt'], input: {} });
    const timeline = (await lead.request('GET', `/teams/${teamId}/sessions/${event.sessionId}`)).json<SessionTimeline>();
    expect(timeline.events.at(-1)).toMatchObject({ target: null, writes: ['src/a.txt', 'src/new.txt', 'src/c.txt', 'src/b.txt', 'src/d.txt'] });
  });

  it('are the target when there is one', async () => {
    await patch(addFiles(['src/a.ts']));
    expect(await lastEvent()).toMatchObject({ target: 'src/a.ts', summary: 'edit src/a.ts' });
  });

  it('are listed as written once, by the call itself and not its result', async () => {
    await patch(REAL_PATCH);
    await codex(patchDone(REAL_PATCH));

    const [before, after] = await allEvents();
    expect(before!.payloadRedacted).toHaveProperty('writes');
    expect(after!.payloadRedacted).not.toHaveProperty('writes');
    expect(after!.summary).toBe('edit src/a.txt and 4 more files');
  });

  it('are read from the folder the call ran in, also on Windows', async () => {
    await codex({ ...patchCall(addFiles(['../web/b.ts'])), cwd: `${CODEX_CWD}/src` });
    expect((await lastEvent()).target).not.toContain('/Users/someone');

    await codex({ ...patchCall(addFiles(['src\\a.ts', 'b.ts'])), session_id: 'win', cwd: 'C:\\Users\\Someone\\code\\api' });
    expect((await lastEvent()).payloadRedacted).toMatchObject({ writes: ['src/a.ts', 'b.ts'] });
  });
});

describe('team rules on a Codex edit', () => {
  beforeEach(blockEnvFiles);

  it('block it when any of its files is covered, and tell Codex why', async () => {
    expect(answer(await patch(addFiles(['src/a.ts', 'config/.env'])))).toEqual({
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: 'Blocked by team rule: Never touch .env files',
    });
    expect(await lastEvent()).toMatchObject({ decision: 'deny' });
    expect(answer(await patch(addFiles(['src/a.ts', 'src/b.ts'])))).toBeUndefined();
  });

  it.each([
    ['moved to', '*** Begin Patch\n*** Update File: env.txt\n*** Move to: .env\n@@\n-a\n+b\n*** End Patch'],
    ['moved away', '*** Begin Patch\n*** Update File: .env\n*** Move to: env.txt\n@@\n-a\n+b\n*** End Patch'],
    ['deleted', '*** Begin Patch\n*** Delete File: .env\n*** End Patch'],
    ['reached by a longer path', addFiles(['src/../.env'])],
    ['named in full', addFiles([`${CODEX_CWD}/.env`])],
  ])('cover a file that is %s', async (_how, text) => {
    expect(answer(await patch(text))?.permissionDecision).toBe('deny');
  });

  it('hold it for a lead, showing the files, and send no "allow" once approved', async () => {
    await setRule('Migrations need a lead', { mode: 'enforce' });
    const held = patch(addFiles(['src/a.ts', 'db/migrations/1.sql', 'db/migrations/2.sql']));
    const decided = (await decide('approve')).json<ApprovalDecisionResult>();

    expect(decided.approval).toMatchObject({ status: 'approved', files: ['db/migrations/1.sql', 'db/migrations/2.sql'], target: null });
    expect(answer(await held)).toBeUndefined();
    expect((await lastEvent()).payloadRedacted).toMatchObject({ rule: { files: ['db/migrations/1.sql', 'db/migrations/2.sql'] } });
  });

  it('pass on a lead’s no', async () => {
    await setRule('Migrations need a lead', { mode: 'enforce' });
    const held = patch(addFiles(['db/migrations/1.sql']));
    await decide('deny');

    expect(answer(await held)).toMatchObject({ permissionDecision: 'deny' });
  });

  it('only watch in shadow mode', async () => {
    expect(answer(await patch(addFiles(['db/migrations/1.sql', 'a.ts'])))).toBeUndefined();
    expect((await lastEvent()).payloadRedacted).toMatchObject({ shadow: [{ name: 'Migrations need a lead' }] });
  });

  it("never use another team's rules", async () => {
    const rival = await signInAs(t, 'rival@example.test');
    const rivalTeam = await createTeamAs(rival, 'Rivals');
    const rivalToken = await tokenFor(rival, rivalTeam);

    expect(answer(await patch(addFiles(['.env']), rivalToken))).toBeUndefined();
    expect(answer(await patch('not a patch', rivalToken))).toBeUndefined();
    expect(answer(await patch(addFiles(['.env'])))?.permissionDecision).toBe('deny');
  });

  it('are previewed and tested with its files too', async () => {
    await patch(addFiles(['src/a.ts', 'pnpm-lock.yaml']));

    const preview = await lead.request('POST', `/teams/${teamId}/rules/preview`, { tool: 'Edit|Write', pattern: '**/pnpm-lock.yaml' });
    expect(preview.json<RulePreview>()).toEqual({ count: 1, examples: ['pnpm-lock.yaml'] });
    const test = await lead.request('POST', `/teams/${teamId}/rules/test`, { input: '.env' });
    expect(test.json<RuleTestResult>()).toMatchObject({ decision: 'deny' });
  });
});

describe('an edit nobody can read', () => {
  const unreadable = ['not a patch', '', 42, null];

  it('is stopped once the team has a live rule on files', async () => {
    await blockEnvFiles();
    for (const text of unreadable) {
      const reply = answer(await patch(text));
      expect(reply?.permissionDecision).toBe('deny');
      expect(reply?.permissionDecisionReason).toMatch(/couldn't read which files.*Never touch \.env files/);
    }
    expect(await lastEvent()).toMatchObject({ decision: 'deny', summary: 'edit files' });
  });

  it('is stopped, not held, when the rule only asks for a lead', async () => {
    await setRule('Migrations need a lead', { mode: 'enforce' });

    expect(answer(await patch('not a patch'))?.permissionDecision).toBe('deny');
    expect(await t.db.$count(schema.approvals)).toBe(0);
  });

  it('is stopped when it runs from the shell too', async () => {
    await blockEnvFiles();
    const command = 'apply_patch "$(cat change.patch)"';
    const reply = answer(await codex({ ...codexEvents.PreToolUse, tool_input: { command } }));

    expect(reply?.permissionDecision).toBe('deny');
  });

  it('never stops a command that only mentions a patch, nor any from Claude Code, which has no patches', async () => {
    await blockEnvFiles();
    const mentions = ['grep -rn "apply_patch" src', 'git commit -m "fix apply_patch reader"', "cat <<'EOF' > notes.md\n*** Begin Patch\nEOF"];
    const long = `echo ${'x'.repeat(100_000)} apply_patch`;
    for (const command of mentions) {
      expect(answer(await codex({ ...codexEvents.PreToolUse, tool_input: { command } }))?.permissionDecision).toBeUndefined();
    }
    for (const command of [...mentions, long, 'apply_patch < fix.patch']) {
      const response = await t.app.inject({
        method: 'POST',
        url: '/hooks/PreToolUse',
        headers: { authorization: `Bearer ${devToken}` },
        payload: { hook_event_name: 'PreToolUse', session_id: 'claude-1', cwd: CODEX_CWD, tool_name: 'Bash', tool_input: { command } },
      });
      expect(answer(response)?.permissionDecision).toBeUndefined();
    }
  });

  it('goes ahead when no live rule is about files', async () => {
    await setRule('No rm -rf /', { mode: 'enforce' });
    for (const text of unreadable) expect(answer(await patch(text))).toBeUndefined();
  });
});

describe('Codex and Claude Code in the same repo', () => {
  it('raise a yellow flag for each file both edit', async () => {
    await claudeEdit('src/a.ts');
    await claudeEdit('src/b.ts');
    await patch(addFiles(['src/a.ts', 'src/b.ts', 'src/c.ts']));

    expect((await flags()).map((f) => f.target).sort()).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('raise none for an edit that was blocked', async () => {
    await blockEnvFiles();
    await claudeEdit('src/a.ts');
    await patch(addFiles(['src/a.ts', '.env']));

    expect(await flags()).toEqual([]);
  });

  it('hear about each other', async () => {
    await claudeEdit('src/a.ts');
    const toCodex = answer(await patch(addFiles(['src/z.ts', 'src/a.ts'])));
    expect(toCodex).toEqual({ hookEventName: 'PreToolUse', additionalContext: expect.stringContaining('src/a.ts') as string });

    const toClaude = answer(await claudeEdit('src/z.ts'));
    expect(toClaude?.additionalContext).toContain('src/z.ts');
  });

  it("tell Codex about a teammate's claim, still without an allow after approval", async () => {
    await callTool(t.app, devToken, 'claim', { repo: 'api', paths: ['db/migrations/1.sql'] }, 'claude-code');
    await setRule('Migrations need a lead', { mode: 'enforce' });
    const held = patch(addFiles(['src/a.ts', 'db/migrations/1.sql']));
    await decide('approve');

    const reply = answer(await held);
    expect(reply?.additionalContext).toContain('db/migrations/1.sql');
    expect(reply).not.toHaveProperty('permissionDecision');
  });
});
