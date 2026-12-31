import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamAs, createTestApp, signInAs, TEST_WEB_URL, type SignedInUser, type TestApp } from '../helpers/app.ts';
import { MCP_HEADERS as HEADERS, mcpCurrent as current, mcpMessage as message, mcpOlder as older, type ToolResult } from '../helpers/mcp.ts';

const ASK = { name: 'who_is_working_on', arguments: { repo: 'api', path: 'src' } };

describe('POST /mcp', () => {
  let t: TestApp;
  let nimal: SignedInUser;
  let teamId: string;
  let token: string;
  const logLines: string[] = [];

  beforeAll(async () => {
    t = await createTestApp({ logLines });
    nimal = await signInAs(t, 'nimal@example.test');
    teamId = await createTeamAs(nimal, 'BuildFlow');
    token = (await nimal.request('POST', `/teams/${teamId}/tokens`, { label: 'laptop' })).json<{ token: string }>().token;
    const cwd = '/Users/someone/code/api';
    await t.app.inject({
      method: 'POST',
      url: '/hooks/PreToolUse',
      headers: { authorization: `Bearer ${token}` },
      payload: { hook_event_name: 'PreToolUse', session_id: 'a', cwd, tool_name: 'Edit', tool_input: { file_path: `${cwd}/src/a.ts` } },
    });
  });
  afterAll(() => t.close());

  it('needs a working token, whatever is asked', async () => {
    expect((await t.app.inject({ method: 'POST', url: '/mcp', headers: HEADERS, payload: {} })).statusCode).toBe(401);
    expect((await current(t.app, 'rc_wrong', 'tools/list')).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/mcp' })).statusCode).toBe(401);

    const extra = (await nimal.request('POST', `/teams/${teamId}/tokens`, { label: 'old' })).json<{ id: string; token: string }>();
    expect((await current(t.app, extra.token, 'tools/list')).statusCode).toBe(200);
    await nimal.request('DELETE', `/teams/${teamId}/tokens/${extra.id}`);
    expect((await current(t.app, extra.token, 'tools/list')).statusCode).toBe(401);
  });

  it('refuses pages from other sites', async () => {
    const from = (origin: string) => t.app.inject({ method: 'GET', url: '/mcp', headers: { origin, authorization: `Bearer ${token}` } });
    expect((await from('https://evil.example')).statusCode).toBe(403);
    expect((await from('null')).statusCode).toBe(403);
    expect((await from(TEST_WEB_URL)).statusCode).toBe(405);
  });

  it('answers a current client', async () => {
    const tools = message(await current(t.app, token, 'tools/list')).result!.tools as { name: string; annotations: object }[];
    expect(tools.map((tool) => tool.name)).toEqual(['who_is_working_on', 'read_notes', 'post_note', 'remove_note', 'claim', 'release']);
    expect(tools[0]).toMatchObject({ annotations: { readOnlyHint: true } });

    const result = message(await current(t.app, token, 'tools/call', ASK)).result as unknown as ToolResult;
    expect(result.content[0]!.text).toContain('edited `src/a.ts`');
  });

  // Codex asks a person before every destructive tool, so an agent working alone couldn't release its files.
  it('only calls deleting a note destructive', async () => {
    const tools = message(await current(t.app, token, 'tools/list')).result!.tools as { name: string; annotations: { readOnlyHint: boolean; destructiveHint?: boolean } }[];
    // A tool that isn't read-only counts as destructive unless it says otherwise.
    const destructive = tools.filter(({ annotations }) => !annotations.readOnlyHint && annotations.destructiveHint !== false);
    expect(destructive.map((tool) => tool.name)).toEqual(['remove_note']);
  });

  it('answers a client from 2025, without a session to keep', async () => {
    const hello = await older(t.app, token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    expect(hello.headers['mcp-session-id']).toBeUndefined();
    expect(message(hello).result).toMatchObject({ protocolVersion: '2025-06-18', instructions: expect.stringContaining('who_is_working_on') as string });

    const result = message(await older(t.app, token, 'tools/call', ASK)).result as unknown as ToolResult;
    expect(result.content[0]!.text).toContain('edited `src/a.ts`');
    const stream = await t.app.inject({ method: 'GET', url: '/mcp', headers: { authorization: `Bearer ${token}` } });
    expect(stream.statusCode).toBe(405);
  });

  it('never holds a connection open to announce changes', async () => {
    const answer = message(await current(t.app, token, 'subscriptions/listen', { notifications: { toolsListChanged: true } }));
    expect(answer.error).toBeDefined();
  });

  it('refuses arguments that break the rules, and bodies that are too big', async () => {
    const long = message(await current(t.app, token, 'tools/call', { name: ASK.name, arguments: { path: 'x'.repeat(1001) } }));
    expect((long.result as unknown as ToolResult).isError).toBe(true);
    expect((await current(t.app, token, 'tools/call', { name: ASK.name, arguments: { path: 'x'.repeat(70_000) } })).statusCode).toBe(413);
  });

  // Last: it breaks the database for this file.
  it("tells the agent nothing about an error inside, and doesn't log what it asked", async () => {
    await t.db.execute(sql`alter table events rename to events_gone`);
    const response = await current(t.app, token, 'tools/call', { name: ASK.name, arguments: { repo: 'api', path: 'secret-folder' } });
    expect((message(response).result as unknown as ToolResult).content[0]!.text).toBe('Race Control could not answer just now. Carry on without it.');
    expect(response.body).not.toMatch(/select|events/i);
    const logs = logLines.join('');
    expect(logs).toContain('mcp request failed');
    expect(logs).not.toContain('secret-folder');
    expect(logs).not.toContain(token);
  });
});
