import { buildOpenCodePlugin } from '@race-control/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { timeAgo } from '../src/lib/time.ts';
import { TEAM, TEAMMATE, USER, agentSession, fakeServer, renderApp } from './helpers.tsx';

const openSettings = () => renderApp(`/t/${TEAM.id}/settings`);

async function createToken(label: string) {
  const user = userEvent.setup();
  await user.type(await screen.findByRole('textbox', { name: 'Token name' }), label);
  await user.click(screen.getByRole('button', { name: 'Create token' }));
  return user;
}

describe('agent tokens', () => {
  it('shows a new token once, with copy buttons for the token and the export line', async () => {
    const server = fakeServer({ signedIn: true });
    openSettings();

    const user = await createToken('  Work laptop ');

    const token = await screen.findByRole<HTMLInputElement>('textbox', { name: 'New token' });
    expect(token.value).toMatch(/^rc_/);
    expect(screen.getByText(/it won't be shown again/)).toBeInTheDocument();
    expect(server.callsTo(`POST /teams/${TEAM.id}/tokens`)).toEqual([
      expect.objectContaining({ body: { label: 'Work laptop' } }),
    ]);

    await user.click(screen.getByRole('button', { name: 'Copy Claude Code setting' }));
    expect(await navigator.clipboard.readText()).toBe(`"RACE_CONTROL_TOKEN": "${token.value}"`);

    await user.click(screen.getByRole('button', { name: 'Copy export line' }));
    expect(await navigator.clipboard.readText()).toBe(`export RACE_CONTROL_TOKEN=${token.value}`);

    const list = await screen.findByRole('list', { name: 'Active tokens' });
    expect(within(list).getByText('Work laptop')).toBeInTheDocument();
    expect(within(list).getByText(/never used/)).toBeInTheDocument();
    expect(list).not.toHaveTextContent(token.value);
  });

  it('asks for a name before creating anything', async () => {
    const server = fakeServer({ signedIn: true });
    openSettings();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Create token' }));

    expect(screen.getByText(/Name the token after where it runs/)).toBeInTheDocument();
    expect(server.callsTo(`POST /teams/${TEAM.id}/tokens`)).toHaveLength(0);
  });

  it('explains the token limit', async () => {
    const server = fakeServer({ signedIn: true });
    server.on(`POST /teams/${TEAM.id}/tokens`, () => ({ status: 409, body: { error: 'too_many_tokens' } }));
    openSettings();

    await createToken('One more');

    expect(await screen.findByRole('alert')).toHaveTextContent('You have 10 active tokens');
  });

  it('revokes a token after confirming', async () => {
    fakeServer({ signedIn: true });
    openSettings();
    const user = await createToken('Old laptop');
    const list = await screen.findByRole('list', { name: 'Active tokens' });

    await user.click(within(list).getByRole('button', { name: 'Revoke Old laptop' }));
    expect(screen.getByText(/Agents using it stop reporting/)).toBeInTheDocument();
    await user.click(within(list).getByRole('button', { name: 'Revoke' }));

    await waitFor(() => expect(screen.queryByRole('list', { name: 'Active tokens' })).not.toBeInTheDocument());
  });

  it("shows whose token it is when a lead sees a teammate's", async () => {
    const server = fakeServer({ signedIn: true });
    server.state.tokens.set(TEAM.id, [
      { id: '66666666-6666-4666-8666-0000000000a1', label: 'Nimal desktop', userId: TEAMMATE.id, userEmail: TEAMMATE.email, createdAt: new Date().toISOString(), lastUsedAt: null },
      { id: '66666666-6666-4666-8666-0000000000a2', label: 'My laptop', userId: USER.id, userEmail: USER.email, createdAt: new Date().toISOString(), lastUsedAt: null },
    ]);
    openSettings();

    const list = await screen.findByRole('list', { name: 'Active tokens' });
    expect(within(list).getByText('Nimal desktop').parentElement).toHaveTextContent(TEAMMATE.email);
    expect(within(list).getByText('My laptop').parentElement).not.toHaveTextContent(USER.email);
    expect(screen.getByRole('heading', { name: 'Agent tokens' })).toBeInTheDocument();
  });
});

describe('appearance', () => {
  it('switches the theme', async () => {
    fakeServer({ signedIn: true });
    openSettings();

    await userEvent.click(await screen.findByRole('radio', { name: 'Light' }));

    expect(document.documentElement).not.toHaveClass('dark');
    expect(screen.getByRole('radio', { name: 'Light' })).toHaveAttribute('aria-checked', 'true');
  });
});

describe('timeAgo', () => {
  const now = Date.parse('2026-10-29T12:00:00Z');
  it.each([
    ['2026-10-29T11:59:30Z', 'just now'],
    ['2026-10-29T11:55:00Z', '5 min. ago'],
    ['2026-10-29T09:00:00Z', '3 hr. ago'],
    ['2026-10-28T12:00:00Z', 'yesterday'],
    ['2026-10-19T12:00:00Z', '10 days ago'],
  ])('%s → %s', (iso, text) => {
    expect(timeAgo(iso, now)).toBe(text);
  });
});

describe('connect your agent', () => {
  it('shows hook settings for this server that read the token from the environment', async () => {
    fakeServer({ signedIn: true });
    openSettings();
    const user = userEvent.setup();

    const snippet = await screen.findByLabelText('Hook settings');
    expect(snippet).toHaveTextContent('http://api.test/hooks/PreToolUse');
    expect(snippet).toHaveTextContent('Authorization: Bearer $RACE_CONTROL_TOKEN');
    expect(snippet).not.toHaveTextContent('"type": "http"');
    expect(screen.getByText('.claude/settings.json')).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'All my projects' }));
    expect(screen.getAllByText('~/.claude/settings.json')).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: 'Copy hook settings' }));
    const copied = JSON.parse(await navigator.clipboard.readText()) as { hooks: Record<string, unknown> };
    expect(Object.keys(copied.hooks)).toContain('SessionEnd');
  });

  it('can block tool calls while Race Control is down', async () => {
    fakeServer({ signedIn: true });
    openSettings();
    const user = userEvent.setup();

    const snippet = await screen.findByLabelText('Hook settings');
    expect(snippet).not.toHaveTextContent('exit 2');
    expect(screen.getByRole('radio', { name: 'Carry on' })).toHaveAttribute('aria-checked', 'true');

    await user.click(screen.getByRole('radio', { name: 'Block' }));

    expect(snippet).toHaveTextContent('exit 2');
    expect(screen.getByText(/Every tool call is blocked until it’s back/)).toHaveTextContent('Needs Claude Code 2.1.295 or later.');
  });

  it("shows Codex's own hook settings, without a choice of folder", async () => {
    fakeServer({ signedIn: true });
    openSettings();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('radio', { name: /^Codex/ }));

    const snippet = await screen.findByLabelText('Hook settings');
    expect(snippet).toHaveTextContent('http://api.test/hooks/PreToolUse');
    expect(snippet).toHaveTextContent('x-race-control-agent: codex');
    expect(screen.getByText('.codex/hooks.json')).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'All my projects' })).not.toBeInTheDocument();
    expect(screen.getByText('/hooks').parentElement).toHaveTextContent('Until you do, Codex skips them without telling you.');

    expect(snippet).not.toHaveTextContent('exit 2');
    await user.click(screen.getByRole('radio', { name: 'Block' }));
    expect(snippet).toHaveTextContent('exit 2');
    expect(screen.getByText(/Every tool call is blocked until it’s back/)).toHaveTextContent('If Codex itself gives up waiting');
  });

  it('gives OpenCode a plugin file, and commands to hand it the token', async () => {
    fakeServer({ signedIn: true });
    openSettings();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('radio', { name: /^OpenCode/ }));

    const plugin = await screen.findByLabelText('Plugin file');
    expect(screen.getByText('.opencode/plugins/race-control.js')).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'All my projects' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Hook settings')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy token commands' }));
    expect(await navigator.clipboard.readText()).toBe(
      'opencode service set env RACE_CONTROL_TOKEN "$RACE_CONTROL_TOKEN"\nopencode service restart',
    );

    await user.click(screen.getByRole('button', { name: 'Copy plugin file' }));
    expect(await navigator.clipboard.readText()).toBe(buildOpenCodePlugin('http://api.test/hooks'));
    await user.click(screen.getByRole('radio', { name: 'Block' }));
    expect(plugin.textContent).toBe(buildOpenCodePlugin('http://api.test/hooks', { failClosed: true }));
    expect(screen.getByText(/Every tool call is blocked until it’s back/)).toHaveTextContent(/missing or revoked\.$/);

    expect(screen.getByText('opencode.jsonc')).toBeInTheDocument();
    expect(screen.getByLabelText('Connection settings')).toHaveTextContent('Bearer {env:RACE_CONTROL_TOKEN}');
    expect(screen.getByText('AGENTS.md')).toBeInTheDocument();
  });

  it('shows how each app can ask about the team, without the token', async () => {
    fakeServer({ signedIn: true });
    openSettings();
    const user = userEvent.setup();

    const snippet = await screen.findByLabelText('Connection settings');
    expect(snippet).toHaveTextContent('"url": "http://api.test/mcp"');
    expect(snippet).toHaveTextContent('Bearer ${RACE_CONTROL_TOKEN}');
    expect(screen.getByText('.mcp.json')).toBeInTheDocument();
    expect(screen.getByText('CLAUDE.md')).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: /^Codex/ }));
    expect(screen.getByText('.codex/config.toml')).toBeInTheDocument();
    expect(screen.getByText('AGENTS.md')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy connection settings' }));
    expect(await navigator.clipboard.readText()).toContain('bearer_token_env_var = "RACE_CONTROL_TOKEN"');
  });

  it.each([
    ['claude_code', 'Claude Code', 'Codex'],
    ['codex', 'Codex', 'OpenCode'],
    ['opencode', 'OpenCode', 'Claude Code'],
  ] as const)('confirms the connection only for the app that reported: %s', async (agent, mine, other) => {
    const server = fakeServer({ signedIn: true });
    server.state.sessions.set(TEAM.id, [agentSession({ agent })]);
    openSettings();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('radio', { name: `${mine} Connected` }));

    expect(screen.getByText(/Connected. Your last activity arrived/)).toBeInTheDocument();
    expect(screen.getAllByLabelText('Done')).toHaveLength(2);

    await user.click(screen.getByRole('radio', { name: `${other} Not yet` }));
    expect(screen.queryByText(/Your last activity arrived/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Done')).not.toBeInTheDocument();
  });

  it("doesn't count a teammate's Codex as yours", async () => {
    const server = fakeServer({ signedIn: true });
    server.state.sessions.set(TEAM.id, [agentSession({ agent: 'codex', userId: TEAMMATE.id, userEmail: TEAMMATE.email }), agentSession()]);
    openSettings();

    expect(await screen.findByRole('radio', { name: 'Claude Code Connected' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Codex Not yet' })).toBeInTheDocument();
  });
});
