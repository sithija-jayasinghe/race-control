import type { Approval, PushDevice, PushMessage, PushSettings } from '@race-control/shared';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '../../src/db/schema.ts';
import type { PushResult, PushSender } from '../../src/lib/push-sender.ts';
import { SESSION_COOKIE, SESSION_TTL_MS } from '../../src/plugins/auth.ts';
import { addMember, createTeamAs, createTestApp, lastMagicLinkToken, signInAs, type SignedInUser, type TestApp } from '../helpers/app.ts';
import { phone } from '../helpers/push.ts';

const WAIT_MS = 150;

let t: TestApp;
let lead: SignedInUser;
let dev: SignedInUser;
let teamId: string;
let devToken: string;
let sent: Array<{ endpoint: string; message: PushMessage; ttlMs: number }>;
let answer: (device: PushDevice) => Promise<PushResult>;

const push: PushSender = {
  publicKey: 'the-public-key',
  send(device, message, ttlMs) {
    sent.push({ endpoint: device.endpoint, message, ttlMs });
    return answer(device);
  },
};

const add = (user: SignedInUser, device: PushDevice) => user.request('POST', '/push/devices', device);
const settings = async (user: SignedInUser) => (await user.request('GET', '/push')).json<PushSettings>();
const reached = () => sent.map((s) => s.endpoint.split('/').pop()).sort();

async function enforceMigrationRule(team: string) {
  await t.db
    .update(schema.rules)
    .set({ mode: 'enforce' })
    .where(and(eq(schema.rules.teamId, team), eq(schema.rules.name, 'Migrations need a lead')));
}

/** Amaya's agent edits a migration, and nobody answers. Resolves with what the agent is told. */
async function holdMigration(token = devToken) {
  const response = await t.app.inject({
    method: 'POST',
    url: '/hooks/PreToolUse',
    headers: { authorization: `Bearer ${token}` },
    payload: {
      hook_event_name: 'PreToolUse',
      session_id: 's1',
      cwd: '/Users/amaya/code/api',
      tool_name: 'Write',
      tool_input: { file_path: '/Users/amaya/code/api/db/migrations/0042_users.sql', content: 'ALTER TABLE users;' },
    },
  });
  return response.json<{ hookSpecificOutput: { permissionDecision: string } }>().hookSpecificOutput.permissionDecision;
}

/** Opens a sign-in link in a browser that already has a login. */
async function signInOver(cookie: string, email: string) {
  await t.app.inject({ method: 'POST', url: '/auth/magic-link', payload: { email } });
  const cookies = { [SESSION_COOKIE]: cookie };
  const response = await t.app.inject({ method: 'POST', url: '/auth/verify', payload: { token: lastMagicLinkToken(t.sent, email) }, cookies });
  expect(response.statusCode).toBe(200);
}

beforeEach(async () => {
  sent = [];
  answer = () => Promise.resolve('sent');
  t = await createTestApp({ approvalWaitMs: WAIT_MS, push });
  lead = await signInAs(t, 'lead@example.test');
  dev = await signInAs(t, 'amaya@example.test');
  teamId = await createTeamAs(lead, 'BuildFlow');
  await addMember(lead, teamId, dev, 'developer');
  devToken = (await dev.request('POST', `/teams/${teamId}/tokens`, { label: 'laptop' })).json<{ token: string }>().token;
  await enforceMigrationRule(teamId);
});

afterEach(async () => {
  await t.close();
});

describe('who is notified', () => {
  it("reaches every device of the team's leads, with the page to open", async () => {
    await add(lead, phone('lead-phone'));
    await add(lead, phone('lead-laptop', 'fcm.googleapis.com'));
    expect(await holdMigration()).toBe('deny');

    expect(reached()).toEqual(['lead-laptop', 'lead-phone']);
    const [approval] = (await lead.request('GET', `/teams/${teamId}/approvals`)).json<Approval[]>();
    expect(sent[0]).toMatchObject({
      ttlMs: WAIT_MS,
      message: {
        title: "amaya's agent needs your OK",
        body: 'write db/migrations/0042_users.sql\nMigrations need a lead · api',
        path: `/t/${teamId}/approvals/${approval!.id}`,
        tag: `approval-${approval!.id}`,
      },
    });
    expect(JSON.stringify(sent)).not.toContain('example.test');
  });

  it("includes a lead whose own agent is waiting, but not the team's developers", async () => {
    await add(lead, phone('lead-phone'));
    await add(dev, phone('dev-phone'));
    const leadToken = (await lead.request('POST', `/teams/${teamId}/tokens`, { label: 'mac' })).json<{ token: string }>().token;
    await holdMigration(leadToken);
    expect(reached()).toEqual(['lead-phone']);
  });

  it("never reaches another team's lead", async () => {
    const rival = await signInAs(t, 'rival@example.test');
    const rivalTeam = await createTeamAs(rival, 'Rivals');
    await enforceMigrationRule(rivalTeam);
    await add(rival, phone('rival-phone'));
    await add(lead, phone('lead-phone'));

    await holdMigration();
    expect(reached()).toEqual(['lead-phone']);

    sent = [];
    const rivalToken = (await rival.request('POST', `/teams/${rivalTeam}/tokens`, { label: 'mac' })).json<{ token: string }>().token;
    await holdMigration(rivalToken);
    expect(reached()).toEqual(['rival-phone']);
  });

  it('stops when a lead becomes a developer or leaves the team', async () => {
    const second = await signInAs(t, 'second@example.test');
    await addMember(lead, teamId, second, 'lead');
    await add(second, phone('second-phone'));
    const membership = and(eq(schema.memberships.teamId, teamId), eq(schema.memberships.userId, second.id));

    await holdMigration();
    expect(reached()).toEqual(['second-phone']);

    sent = [];
    await t.db.update(schema.memberships).set({ role: 'developer' }).where(membership);
    await holdMigration();
    await t.db.delete(schema.memberships).where(membership);
    await holdMigration();
    expect(sent).toEqual([]);
  });

  it('stops after signing out, and once the login runs out', async () => {
    await add(lead, phone('lead-phone'));
    t.clock.advance(SESSION_TTL_MS + 1);
    await holdMigration();
    expect(sent).toEqual([]);

    const again = await signInAs(t, 'lead@example.test');
    await add(again, phone('lead-phone'));
    await holdMigration();
    expect(reached()).toEqual(['lead-phone']);

    sent = [];
    await again.request('POST', '/auth/logout');
    await holdMigration();
    expect(sent).toEqual([]);
    expect(await t.db.$count(schema.pushDevices)).toBe(0);
  });

  it('stops for the previous person when someone else signs in over their login', async () => {
    await add(lead, phone('shared-laptop'));
    await signInOver(lead.cookie, 'someone@example.test');
    await holdMigration();
    expect(sent).toEqual([]);
    expect((await lead.request('GET', '/me')).statusCode).toBe(401);
  });

  it('carries on when the same person signs in again', async () => {
    await add(lead, phone('lead-phone'));
    await signInOver(lead.cookie, 'lead@example.test');
    await holdMigration();
    expect(reached()).toEqual(['lead-phone']);
    expect(await t.db.$count(schema.authSessions, eq(schema.authSessions.userId, lead.id))).toBe(1);
  });

  it('sends nothing for a rule in shadow mode', async () => {
    await add(lead, phone('lead-phone'));
    await t.db.update(schema.rules).set({ mode: 'shadow' }).where(eq(schema.rules.teamId, teamId));
    const response = await t.app.inject({
      method: 'POST',
      url: '/hooks/PreToolUse',
      headers: { authorization: `Bearer ${devToken}` },
      payload: { hook_event_name: 'PreToolUse', session_id: 's1', cwd: '/w/api', tool_name: 'Write', tool_input: { file_path: '/w/api/db/migrations/1.sql' } },
    });
    expect(response.body).toBe('');
    expect(sent).toEqual([]);
  });
});

describe('what a notification says', () => {
  async function bodyFor(command: string) {
    await add(lead, phone('lead-phone'));
    await t.app.inject({
      method: 'POST',
      url: '/hooks/PreToolUse',
      headers: { authorization: `Bearer ${devToken}` },
      payload: { hook_event_name: 'PreToolUse', session_id: 's1', cwd: '/w/api', tool_name: 'Bash', tool_input: { command } },
    });
    expect(sent).toHaveLength(1);
    return sent[0]!.message.body;
  }

  it('names the file instead of the command that writes it', async () => {
    const body = await bodyFor("python3 - <<'EOF'\nopen('db/migrations/1.sql', 'w').write('select 1;')\nEOF");
    expect(body).toBe('db/migrations/1.sql\nMigrations need a lead · api');
  });

  it('counts the other files', async () => {
    expect(await bodyFor('rm db/migrations/1.sql db/migrations/2.sql README.md db/migrations/3.sql')).toBe(
      'db/migrations/1.sql +2 more\nMigrations need a lead · api',
    );
  });

  it("keeps the file's name when its path is long", async () => {
    const body = await bodyFor(`rm ${'packages/'.repeat(30)}db/migrations/0042_users.sql db/migrations/1.sql`);
    expect(body).toMatch(/^….*\/db\/migrations\/0042_users\.sql \+1 more\nMigrations need a lead · api$/);
    expect(body.length).toBeLessThanOrEqual(180);
  });

  it('has secrets removed and long commands cut short', async () => {
    await add(lead, phone('lead-phone'));
    const secret = `sk-ant-api03-${'a'.repeat(40)}`;
    const rule = (await lead.request('POST', `/teams/${teamId}/rules`, { name: 'Deploys', tool: 'Bash', pattern: 'deploy *', action: 'approve' })).json<{ id: string }>();
    await lead.request('PATCH', `/teams/${teamId}/rules/${rule.id}`, { mode: 'enforce' });
    await t.app.inject({
      method: 'POST',
      url: '/hooks/PreToolUse',
      headers: { authorization: `Bearer ${devToken}` },
      payload: { hook_event_name: 'PreToolUse', session_id: 's1', cwd: '/w/api', tool_name: 'Bash', tool_input: { command: `deploy --key ${secret} ${'x '.repeat(200)}` } },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.message.body).toContain('[REDACTED]');
    expect(JSON.stringify(sent)).not.toContain(secret);
    expect(sent[0]!.message.body).toMatch(/…\nDeploys · api$/);
    expect(sent[0]!.message.body.length).toBeLessThanOrEqual(180);
  });
});

describe("the agent's request", () => {
  it.each<[string, () => Promise<PushResult>]>([
    ['never answers', () => new Promise(() => {})],
    ['fails', () => Promise.resolve('failed')],
    ['throws', () => Promise.reject(new Error('boom'))],
  ])('is answered as usual when the push service %s', async (_name, reply) => {
    answer = reply;
    await add(lead, phone('lead-phone'));
    expect(await holdMigration()).toBe('deny');
    expect(sent).toHaveLength(1);
    expect((await settings(lead)).endpoints).toHaveLength(1);
  });

  it('forgets a device the browser dropped, and still reaches the others', async () => {
    await add(lead, phone('old-phone'));
    await add(lead, phone('new-phone'));
    answer = (device) => Promise.resolve(device.endpoint.endsWith('old-phone') ? 'gone' : 'sent');
    await holdMigration();
    expect(reached()).toEqual(['new-phone', 'old-phone']);
    expect((await settings(lead)).endpoints).toEqual([phone('new-phone').endpoint]);
  });
});
