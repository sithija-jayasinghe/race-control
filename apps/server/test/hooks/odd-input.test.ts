import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '../../src/db/schema.ts';
import { createTeamAs, createTestApp, signInAs, type TestApp } from '../helpers/app.ts';
import { stopEnvFiles } from '../helpers/rules.ts';

let t: TestApp;
let token: string;

function toolCall(tool: string, input: Record<string, unknown>, session = 's1') {
  return t.app.inject({
    method: 'POST',
    url: '/hooks/PreToolUse',
    headers: { authorization: `Bearer ${token}` },
    payload: { hook_event_name: 'PreToolUse', session_id: session, cwd: '/Users/nimal/code/api', tool_name: tool, tool_input: input },
  });
}

beforeEach(async () => {
  t = await createTestApp();
  const lead = await signInAs(t, 'lead@example.test');
  const teamId = await createTeamAs(lead, 'BuildFlow');
  token = (await lead.request('POST', `/teams/${teamId}/tokens`, { label: 'laptop' })).json<{ token: string }>().token;
  await stopEnvFiles(t);
  await t.db.update(schema.rules).set({ mode: 'enforce' }).where(eq(schema.rules.teamId, teamId));
});

afterEach(async () => {
  await t.close();
});

// A hook that fails lets the tool call through, so text that can't be stored must never fail one.
describe('text Postgres cannot store', () => {
  // Commands are cut at 2,000 characters and descriptions at 300; an emoji takes up two.
  it.each([1998, 1999, 2000])('still blocks a command with an emoji %i characters in', async (at) => {
    const start = 'echo x > .env # ';
    const response = await toolCall('Bash', { command: `${start.padEnd(at, 'x')}🚀 and more` });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('Never touch .env files');
  });

  it('still blocks when the emoji is cut in the description', async () => {
    const response = await toolCall('Bash', { command: 'echo x > .env', description: `${'x'.repeat(299)}🚀 more` });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('"deny"');
  });

  it.each([
    ['half an emoji', '\ud83d'],
    ['a NUL character', '\0'],
  ])('still blocks when the agent sends %s', async (_, odd) => {
    for (const [tool, input] of [
      ['Bash', { command: `echo ${odd} > .env`, description: odd }],
      ['Edit', { file_path: `/Users/nimal/code/api/${odd}/.env` }],
    ] as const) {
      const response = await toolCall(tool, input, `session ${odd}`);
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain('"deny"');
    }
  });
});
