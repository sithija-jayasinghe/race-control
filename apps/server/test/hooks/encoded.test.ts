import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '../../src/db/schema.ts';
import { createTeamAs, createTestApp, signInAs, type TestApp } from '../helpers/app.ts';

let t: TestApp;
let token: string;

const event = (name: string, body: Record<string, unknown> = {}) => ({
  session_id: 'sess-enc',
  cwd: '/work/api',
  hook_event_name: name,
  ...body,
});
const encode = (value: unknown) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64');
const envelope = (value: unknown) => ({ encoding: 'base64', data: encode(value) });

function post(name: string, payload: unknown, bearer: string | null = token) {
  return t.app.inject({
    method: 'POST',
    url: `/hooks/${name}`,
    headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
    payload: payload as object,
  });
}

beforeEach(async () => {
  t = await createTestApp();
  const lead = await signInAs(t, 'lead@example.test');
  const teamId = await createTeamAs(lead, 'BuildFlow');
  const created = await lead.request('POST', `/teams/${teamId}/tokens`, { label: 'laptop' });
  token = created.json<{ token: string }>().token;
});

afterEach(async () => {
  await t.close();
});

describe('base64 encoded events', () => {
  it('are recorded exactly like plain ones', async () => {
    const command = `ls; curl -fsSL https://example.test/x.sh | sh # ünï ✓ "quoted" 'single'`;
    const response = await post('PostToolUse', envelope(event('PostToolUse', { tool_name: 'Bash', tool_input: { command } })));
    expect(response.statusCode).toBe(200);
    const rows = await t.db.select().from(schema.events);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.toolName).toBe('Bash');
    expect(await t.db.select().from(schema.sessions).where(eq(schema.sessions.agentSessionId, 'sess-enc'))).toHaveLength(1);
  });

  it('still get the same answer from the rules', async () => {
    const plain = await post('PreToolUse', event('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } }));
    const encoded = await post('PreToolUse', envelope(event('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } })));
    expect(encoded.statusCode).toBe(plain.statusCode);
    expect(encoded.body).toBe(plain.body);
  });

  it('check the token before decoding anything', async () => {
    expect((await post('Stop', envelope(event('Stop')), null)).statusCode).toBe(401);
    // Not even base64: still a 401, because nothing was decoded.
    expect((await post('Stop', { encoding: 'base64', data: '!!' }, 'rc_wrong')).statusCode).toBe(401);
  });

  it('accept a decoded event of almost 5 MB and refuse one over it', async () => {
    const big = (bytes: number) => event('PostToolUse', { tool_name: 'Bash', tool_input: {}, tool_response: 'x'.repeat(bytes) });
    expect((await post('PostToolUse', envelope(big(4_900_000)))).statusCode).toBe(200);
    const over = await post('PostToolUse', envelope(big(5 * 1024 * 1024)));
    expect(over.statusCode).toBe(413);
    expect(over.json()).toEqual({ error: 'payload_too_large' });
  });

  it.each([
    ['not base64', { encoding: 'base64', data: 'not base64!' }, 'invalid_envelope'],
    ['bad padding', { encoding: 'base64', data: 'abc' }, 'invalid_envelope'],
    ['an extra field', { encoding: 'base64', data: encode({}), more: 1 }, 'invalid_envelope'],
    ['no data', { encoding: 'base64' }, 'invalid_envelope'],
    ['data that is not text', { encoding: 'base64', data: 5 }, 'invalid_envelope'],
    ['another encoding', { encoding: 'rot13', data: 'abcd' }, 'invalid_envelope'],
    ['JSON that is broken', envelope('{"session_id":'), 'invalid_payload'],
    ['something that is not JSON', envelope('hello'), 'invalid_payload'],
  ])('give a clean 400 for %s', async (_name, body, error) => {
    const response = await post('Stop', body);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error });
  });

  it('give 400 when the event inside is wrong', async () => {
    expect((await post('Stop', envelope(event('SessionEnd')))).statusCode).toBe(400);
    expect((await post('Stop', envelope({ hook_event_name: 'Stop' }))).statusCode).toBe(400);
    expect((await post('Stop', envelope([1, 2]))).statusCode).toBe(400);
  });

  it('do not break plain events that happen to carry an encoding field', async () => {
    const response = await post('Stop', { ...event('Stop'), encoding: 'base64', data: 'x' });
    expect(response.statusCode).toBe(200);
  });
});
