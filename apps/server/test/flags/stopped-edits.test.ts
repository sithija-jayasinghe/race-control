import type { Approval, LiveMessage, YellowFlag } from '@race-control/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '../../src/db/schema.ts';
import { addMember, createTeamAs, createTestApp, signInAs, type SignedInUser, type TestApp } from '../helpers/app.ts';
import { stopEnvFiles } from '../helpers/rules.ts';

const MIGRATION = 'db/migrations/0042.sql';

let t: TestApp;
let lead: SignedInUser;
let teamId: string;
let leadToken: string;
let devToken: string;
let live: LiveMessage[];

function toolCall(token: string, tool: string, file: string) {
  const cwd = '/Users/someone/code/api';
  return t.app.inject({
    method: 'POST',
    url: '/hooks/PreToolUse',
    headers: { authorization: `Bearer ${token}` },
    payload: { hook_event_name: 'PreToolUse', session_id: token.slice(-8), cwd, tool_name: tool, tool_input: { file_path: `${cwd}/${file}` } },
  });
}

const flags = async () => (await lead.request('GET', `/teams/${teamId}/flags`)).json<YellowFlag[]>().map((f) => f.target);
const liveFlags = () => live.filter((m) => m.type === 'flag').length;

/** Answers the approval the held call is waiting for. */
async function decide(decision: 'approve' | 'deny') {
  for (let i = 0; i < 100; i++) {
    const waiting = (await lead.request('GET', `/teams/${teamId}/approvals`)).json<Approval[]>().find((a) => a.status === 'pending');
    if (waiting) return lead.request('POST', `/teams/${teamId}/approvals/${waiting.id}/decision`, { decision });
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('no pending approval');
}

beforeEach(async () => {
  t = await createTestApp({ approvalWaitMs: 1500 });
  lead = await signInAs(t, 'lead@example.test');
  const dev = await signInAs(t, 'dev@example.test');
  teamId = await createTeamAs(lead, 'BuildFlow');
  await addMember(lead, teamId, dev, 'developer');
  const tokenFor = async (user: SignedInUser) => (await user.request('POST', `/teams/${teamId}/tokens`, { label: 'laptop' })).json<{ token: string }>().token;
  leadToken = await tokenFor(lead);
  devToken = await tokenFor(dev);
  live = [];
  t.bus.subscribe(teamId, (m) => live.push(m));
  await stopEnvFiles(t);
  await t.db.update(schema.rules).set({ mode: 'enforce' }).where(eq(schema.rules.teamId, teamId));
});

afterEach(async () => {
  await t.close();
});

describe('edits that never happened', () => {
  it('raise no flag and no heads-up when a rule blocks them', async () => {
    expect((await toolCall(leadToken, 'Edit', '.env')).body).toContain('Blocked by team rule');
    await toolCall(devToken, 'Edit', '.env');
    expect(await flags()).toEqual([]);
    expect((await toolCall(devToken, 'Read', '.env')).body).toBe('');
  });

  it('raise none when a lead denies them, or nobody answers', async () => {
    await Promise.all([toolCall(leadToken, 'Write', MIGRATION), decide('deny')]);
    await toolCall(devToken, 'Write', MIGRATION); // waits out the 1.5 s
    expect(await flags()).toEqual([]);
    expect(liveFlags()).toBe(0);
  });

  it('count once a lead approves them, and not while they wait', async () => {
    await Promise.all([toolCall(leadToken, 'Write', MIGRATION), decide('approve')]);
    const held = toolCall(devToken, 'Write', MIGRATION);
    await expect.poll(() => live.filter((m) => m.type === 'approval' && m.approval.status === 'pending').length).toBe(2);
    expect(await flags()).toEqual([]);
    expect(liveFlags()).toBe(0);

    await decide('approve');
    await held;
    expect(await flags()).toEqual([MIGRATION]);
    expect(liveFlags()).toBe(1);
  });
});
