import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildOpenCodePlugin, OPENCODE_BLOCKED_REASON, OPENCODE_PLUGIN_VERSION } from '../src/index.ts';

type Content = { type: string; text: string }[];
type Result = { output?: unknown; content: Content; metadata?: Record<string, unknown> };
type Call = {
  tool: string;
  input: unknown;
  sessionID: string;
  agent: string;
  id: string;
  codemode: boolean;
  status?: 'completed' | 'error';
  result?: Result;
};
type Hook = (event: Call) => Promise<void>;
type Received = { path: string; headers: IncomingHttpHeaders; body: Record<string, unknown> & { tool_input: Record<string, unknown> } };

let dir: string;
let server: Server;
let url: string;
let received: Received[];
/** What the fake Race Control says to PreToolUse. `hang` never answers anything. */
/** The server unwraps the base64 envelope; so does this. The raw body must be one. */
function decode(text: string): Received['body'] {
  const envelope = JSON.parse(text) as { encoding?: string; data?: string };
  if (envelope.encoding !== 'base64') throw new Error('Not an envelope: ' + text.slice(0, 80));
  return JSON.parse(Buffer.from(envelope.data!, 'base64').toString('utf8')) as Received['body'];
}

let answer: { status: number; body: string; hang?: boolean };
/** Runs before PreToolUse is answered. */
let held: Promise<void> | undefined;
/** How many SessionStart events the fake Race Control fails to take. */
let lostStarts: number;

let hooks: { before: Hook; after: Hook };
let cleanup: (() => Promise<void>) | undefined;
let emit: (type: string, sessionID: string) => void;
let parents: Record<string, string>;
let copies = 0;

const stopServer = () =>
  new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });

beforeEach(async () => {
  vi.stubEnv('RACE_CONTROL_TOKEN', 'rc_test');
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'rc-opencode-')));
  received = [];
  answer = { status: 200, body: '' };
  held = undefined;
  lostStarts = 0;
  parents = {};
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += String(chunk)));
    request.on('end', () => {
      if (answer.hang) return;
      if (request.method === 'GET') return void response.writeHead(404).end();
      received.push({ path: request.url!, headers: request.headers, body: decode(body) });
      if (request.url!.endsWith('/SessionStart') && lostStarts-- > 0) return void response.writeHead(500).end();
      if (!request.url!.endsWith('/PreToolUse')) return void response.end();
      void (held ?? Promise.resolve()).then(() => response.writeHead(answer.status).end(answer.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hooks`;
});

afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  await stopServer();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

/** Loads the plugin from a file, like OpenCode, into a stand-in for OpenCode. */
async function load(options: { failClosed?: boolean; hooksUrl?: string; quick?: boolean } = {}) {
  let source = buildOpenCodePlugin(options.hooksUrl ?? url, options);
  if (options.quick) source = source.replace('RECORD_MS = 5_000', 'RECORD_MS = 100');
  const file = join(dir, `race-control-${copies++}.mjs`);
  writeFileSync(file, source);
  const plugin = ((await import(/* @vite-ignore */ pathToFileURL(file).href)) as { default: { id: string; setup: (ctx: unknown) => () => Promise<void> } }).default;

  const waiting: unknown[] = [];
  let wake = () => {};
  emit = (type, sessionID) => {
    waiting.push({ type, data: { sessionID } });
    wake();
  };
  const found: Record<string, Hook> = {};
  cleanup = plugin.setup({
    location: { directory: dir },
    tool: { hook: (name: string, callback: Hook) => (found[name] = callback) },
    session: { get: ({ sessionID }: { sessionID: string }) => Promise.resolve({ id: sessionID, parentID: parents[sessionID] }) },
    event: {
      async *subscribe({ signal }: { signal: AbortSignal }) {
        while (!signal.aborted) {
          while (waiting.length > 0) yield waiting.shift();
          await new Promise<void>((resolve) => {
            wake = resolve;
            signal.addEventListener('abort', () => resolve());
          });
        }
      },
    },
  });
  hooks = { before: found['execute.before']!, after: found['execute.after']! };
}

const call = (tool: string, input: unknown, more: Partial<Call> = {}): Call => ({ tool, input, sessionID: 'ses_1', agent: 'build', id: 'call_1', codemode: false, ...more });
const done = (tool: string, input: unknown, result: Partial<Result> = {}, more: Partial<Call> = {}): Call =>
  call(tool, input, { status: 'completed', result: { content: [{ type: 'text', text: 'PRIVATE output' }], ...result }, ...more });

const sent = (event: string) => received.filter((r) => r.path === `/hooks/${event}`);
async function inputSent(tool: string, input: unknown) {
  await hooks.before(call(tool, input));
  return sent('PreToolUse').at(-1)!.body.tool_input;
}
const deny = (reason: string, additionalContext?: string) =>
  JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason, additionalContext } });
const headsUp = (additionalContext: string) => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext } });

describe('the OpenCode plugin file', () => {
  it('holds the name of the token, never a token, and nothing left to fill in', () => {
    const source = buildOpenCodePlugin('https://rc.example/hooks/');
    expect(source).toContain('const HOOKS_URL = "https://rc.example/hooks";');
    expect(source).toContain('process.env.RACE_CONTROL_TOKEN');
    expect(source).not.toMatch(/rc_[A-Za-z0-9]|__[A-Z]/);
  });

  it('cannot be broken by the address', () => {
    expect(buildOpenCodePlugin('https://rc.example/"$&/hooks')).toContain('const HOOKS_URL = "https://rc.example/\\"$&/hooks";');
  });
});

describe('what the OpenCode plugin sends', () => {
  it('starts the session once, before its first call, with the repo but no credentials', async () => {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['remote', 'add', 'origin', 'https://nimal:ghp_secret123@github.com/org/api.git'], { cwd: dir });
    await load();
    await Promise.all([hooks.before(call('shell', { command: 'ls' })), hooks.before(call('shell', { command: 'pwd' }))]);

    expect(received.map((r) => r.path)).toEqual(['/hooks/SessionStart', '/hooks/PreToolUse', '/hooks/PreToolUse']);
    expect(received[0]!.headers).toMatchObject({
      authorization: 'Bearer rc_test',
      'x-race-control-agent': 'opencode',
      'x-race-control-repo-root': dir,
      'x-race-control-repo-remote': 'https://github.com/org/api.git',
    });
    expect(received[0]!.body).toMatchObject({ hook_event_name: 'SessionStart', session_id: 'ses_1', cwd: dir, plugin_version: OPENCODE_PLUGIN_VERSION });
    expect(received[1]!.body).toMatchObject({ hook_event_name: 'PreToolUse', session_id: 'ses_1', cwd: dir, tool_name: 'shell', tool_use_id: 'call_1' });
  });

  it('says which repo it is again when Race Control missed it', async () => {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    lostStarts = 1;
    await load();
    for (let i = 0; i < 3; i++) await hooks.before(call('shell', { command: 'ls' }));

    expect(received.map((r) => r.path.slice('/hooks/'.length))).toEqual(['SessionStart', 'PreToolUse', 'SessionStart', 'PreToolUse', 'PreToolUse']);
    expect(received[2]!.headers['x-race-control-repo-root']).toBe(dir);
  });

  it.each([
    ['shell', { command: 'ls' }, { command: 'ls' }],
    ['websearch', { query: 'zod' }, { query: 'zod' }],
    ['grep', { pattern: 'a', path: 'src' }, { pattern: 'a', path: 'src' }],
    ['subagent', { agent: 'explore', description: 'Look', prompt: 'PRIVATE' }, { agent: 'explore', description: 'Look' }],
    ['image-generate', { prompt: 'PRIVATE' }, {}],
    ['execute', { code: 'PRIVATE' }, {}],
    ['other_tool', { anything: 'PRIVATE' }, {}],
  ])('keeps only what is needed of %s', async (tool, input, expected) => {
    await load();
    expect(await inputSent(tool, input)).toEqual(expected);
  });

  it('sends full paths the way OpenCode reads them, and no file contents', async () => {
    await load();
    const a = join(dir, 'src/a.ts');
    expect(await inputSent('edit', { path: 'src/a.ts', oldString: 'PRIVATE', newString: 'PRIVATE' })).toEqual({ path: a });
    expect(await inputSent('write', { path: './x/../src/a.ts', content: 'PRIVATE' })).toEqual({ path: a });
    expect(await inputSent('write', { path: `local:${a}` })).toEqual({ path: a });
    expect(await inputSent('write', { path: '~/.env' })).toEqual({ path: join(homedir(), '.env') });
    expect(await inputSent('read', { path: '/etc/hosts' })).toEqual({ path: '/etc/hosts' });
    expect(await inputSent('image-generate', { path: 'logo.png' })).toEqual({ path: join(dir, 'logo.png') });
    expect(JSON.stringify(received)).not.toContain('PRIVATE');
  });

  it.each([{}, { path: '' }, { path: 5 }, { path: 'devbox:/srv/a.ts' }, null, 'text'])('says so when an edit can not be read: %j', async (input) => {
    await load();
    expect(await inputSent('write', input)).toEqual({ unreadable: true });
  });

  it('says where a command runs', async () => {
    await load();
    for (const [workdir, cwd] of [[undefined, dir], ['packages/web', join(dir, 'packages/web')], ['/tmp', '/tmp'], ['devbox:/srv', undefined]]) {
      await hooks.before(call('shell', { command: 'ls', workdir }));
      expect(sent('PreToolUse').at(-1)!.body.cwd).toBe(cwd);
    }
  });

  it('sends every file of a patch, and never its text', async () => {
    await load();
    const patchText = [
      '*** Begin Patch',
      '*** Add File:  .env ',
      '+PRIVATE',
      '+*** Add File: not-a-file',
      '  *** Delete File: b.txt\r',
      '*** Update File: c.txt',
      '*** Move to: sub/d.txt',
      '@@',
      '-PRIVATE',
      '*** End Patch',
    ].join('\n');
    expect(await inputSent('patch', { patchText })).toEqual({ files: ['.env', 'b.txt', 'c.txt', 'sub/d.txt'].map((f) => join(dir, f)) });
    expect(JSON.stringify(received)).not.toContain('PRIVATE');
  });

  it.each([undefined, 7, '', 'no patch', '*** Begin Patch\n*** End Patch', '*** Add File: \n+a', '*** Add File: a\n*** Add File: devbox:/b'])(
    'says so when a patch can not be read: %j',
    async (patchText) => {
      await load();
      expect(await inputSent('patch', { patchText })).toEqual({ unreadable: true });
    },
  );

  it("follows OpenCode's cd", async () => {
    await load();
    await hooks.after(done('cd', {}, { output: { cwd: '/srv/app', environment: 'local' } }));
    expect(await inputSent('write', { path: 'a.ts' })).toEqual({ path: '/srv/app/a.ts' });
    await hooks.after(done('cd', {}, { output: { cwd: '/srv/app', environment: 'devbox' } }));
    expect(await inputSent('write', { path: '/a.ts' })).toEqual({ unreadable: true });
    await hooks.after(done('cd', {}, { output: { cwd: null, environment: 'local' } }));
    expect(await inputSent('write', { path: 'a.ts' })).toEqual({ path: join(dir, 'a.ts') });
  });

  it("puts a subagent's calls in the developer's session", async () => {
    parents = { ses_3: 'ses_2', ses_2: 'ses_1' };
    await load();
    await hooks.before(call('shell', { command: 'ls' }, { sessionID: 'ses_3', agent: 'explore' }));

    expect(sent('SessionStart').map((r) => r.body.session_id)).toEqual(['ses_1']);
    expect(sent('PreToolUse')[0]!.body).toMatchObject({ session_id: 'ses_1', agent_id: 'ses_3', agent_type: 'explore' });
  });

  it('reports how a call ended without its output', async () => {
    await load();
    await hooks.after(done('shell', { command: 'ls' }, { metadata: { exit: 0 } }));
    await hooks.after(done('shell', { command: 'npm test' }, { metadata: { exit: 1 } }));
    await hooks.after(call('edit', { path: 'a.ts' }, { status: 'error' }));

    expect(received.map((r) => [r.path, r.body.error])).toEqual([
      ['/hooks/PostToolUse', undefined],
      ['/hooks/PostToolUseFailure', 'Exit code 1'],
      ['/hooks/PostToolUseFailure', undefined],
    ]);
    expect(JSON.stringify(received)).not.toContain('PRIVATE');
  });

  it("sends the text of a claim, which links it to the session, and no other tool's", async () => {
    await load();
    const content = [{ type: 'text', text: `Claimed. claim id 1${'x'.repeat(9_000)}` }];
    await hooks.after(done('race-control_claim', { paths: ['a'] }, { content }));
    await hooks.after(done('race-control_read_notes', {}));

    expect(received[0]!.body.tool_response).toMatch(/^Claimed\. claim id 1x+$/);
    expect(received[0]!.body.tool_response).toHaveLength(4_000);
    expect(received[1]!.body).not.toHaveProperty('tool_response');
  });
});

describe('when OpenCode stops', () => {
  it('ends the turn and the session, only for sessions of this project', async () => {
    parents = { ses_2: 'ses_1' };
    await load();
    await hooks.before(call('shell', { command: 'ls' }));
    await hooks.before(call('shell', { command: 'ls' }, { sessionID: 'ses_2' }));
    emit('session.execution.succeeded', 'ses_other');
    emit('session.execution.succeeded', 'ses_2');
    emit('session.updated', 'ses_1');
    emit('session.execution.succeeded', 'ses_1');
    await vi.waitFor(() => expect(sent('Stop')).toHaveLength(1));
    emit('session.deleted', 'ses_1');
    await vi.waitFor(() => expect(sent('SessionEnd')).toHaveLength(1));

    expect([...sent('Stop'), ...sent('SessionEnd')].map((r) => r.body.session_id)).toEqual(['ses_1', 'ses_1']);
  });

  it('stops waiting for a lead when the developer interrupts, without letting the call through', async () => {
    held = new Promise(() => {});
    await load();
    const waiting = expect(hooks.before(call('shell', { command: 'ls' }))).rejects.toThrow('Interrupted');
    await vi.waitFor(() => expect(sent('PreToolUse')).toHaveLength(1));
    emit('session.execution.interrupted', 'ses_1');
    await waiting;

    held = undefined;
    await hooks.before(call('shell', { command: 'ls' }));
  });

  it('ends the turn when OpenCode closes in the middle of it', async () => {
    await load();
    await hooks.before(call('shell', { command: 'ls' }));
    await cleanup!();
    expect(sent('Stop')).toHaveLength(1);
  });
});

describe.each([
  ['Carry on', false],
  ['Block', true],
])('when the team picked %s', (_label, failClosed) => {
  const undecided = async (input: unknown = { command: 'ls' }) => {
    const asked = hooks.before(call('shell', input));
    if (failClosed) await expect(asked).rejects.toThrow(OPENCODE_BLOCKED_REASON);
    else await expect(asked).resolves.toBeUndefined();
  };

  it('stops a blocked call and tells the agent why', async () => {
    await load({ failClosed });
    answer.body = deny('Never touch .env files', 'Alice is editing it');
    await expect(hooks.before(call('shell', { command: 'ls' }))).rejects.toThrow('Never touch .env files\n\nAlice is editing it');
  });

  it("lets a call through when Race Control has nothing to say", async () => {
    await load({ failClosed });
    await expect(hooks.before(call('shell', { command: 'ls' }))).resolves.toBeUndefined();
  });

  it.each([
    [400, ''],
    [401, deny('no')],
    [413, ''],
    [500, ''],
    [302, ''],
    [200, '<html>'],
    [200, '{"hookSpecific'],
    [200, '{"ok":true}'],
    [200, 'null'],
  ])('does not take %i %s for an answer', async (status, body) => {
    await load({ failClosed });
    answer = { status, body };
    await undecided();
  });

  it('handles a missing token without sending anything', async () => {
    vi.stubEnv('RACE_CONTROL_TOKEN', '');
    await load({ failClosed });
    await undecided();
    expect(received).toEqual([]);
  });

  it('handles Race Control being down', async () => {
    await load({ failClosed });
    await stopServer();
    await undecided();
  });

  it('handles Race Control not answering at all, long before the time a lead has', async () => {
    await load({ failClosed, quick: true });
    answer.hang = true;
    await undecided();
  });

  it('keeps waiting for a lead while Race Control is there', async () => {
    let decide = () => {};
    held = new Promise((resolve) => (decide = resolve));
    await load({ failClosed, quick: true });
    answer.body = deny('A lead said no');
    const asked = expect(hooks.before(call('shell', { command: 'ls' }))).rejects.toThrow('A lead said no');
    await new Promise((resolve) => setTimeout(resolve, 500));
    decide();
    await asked;
  });
});

describe('a heads-up', () => {
  it("is added to the call's result, once", async () => {
    await load();
    answer.body = headsUp('Alice is editing a.ts');
    await hooks.before(call('edit', { path: 'a.ts' }));

    const first = done('edit', { path: 'a.ts' }, { output: 'kept' });
    await hooks.after(first);
    expect(first.result).toEqual({ output: 'kept', content: [{ type: 'text', text: 'PRIVATE output' }, { type: 'text', text: 'Alice is editing a.ts' }] });
    const second = done('edit', { path: 'a.ts' });
    await hooks.after(second);
    expect(second.result!.content).toHaveLength(1);
  });

  it('waits for a result the agent will see', async () => {
    await load();
    answer.body = headsUp('Alice is editing a.ts');
    await hooks.before(call('edit', { path: 'a.ts' }, { codemode: true }));
    const nested = done('edit', { path: 'a.ts' }, {}, { codemode: true });
    await hooks.after(nested);
    expect(nested.result!.content).toHaveLength(1);
    await hooks.after(call('edit', {}, { status: 'error' }));

    const script = done('execute', { code: '' });
    await hooks.after(script);
    expect(script.result!.content.at(-1)!.text).toBe('Alice is editing a.ts');
  });

  it('never breaks a finished call', async () => {
    await load();
    await stopServer();
    for (const odd of [{ ...call('cd', null), status: 'completed' as const }, done('cd', {}, { output: null }), done('shell', 5, { content: undefined as unknown as Content })]) {
      await expect(hooks.after(odd)).resolves.toBeUndefined();
    }
  });
});
