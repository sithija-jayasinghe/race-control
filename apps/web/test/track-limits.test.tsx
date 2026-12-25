import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { TEAM, TEAMMATE, agentSession, fakeServer, liveEvent, renderApp, yellowFlag } from './helpers.tsx';
import { FakeWebSocket } from './setup.ts';

const nimal = () => agentSession({ userId: TEAMMATE.id, userEmail: TEAMMATE.email, userName: 'Nimal' });
const missed = [{ rule: 'Migrations need a lead', file: 'db/migrations/1.sql' }];
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const gotPast = (sessionId: string, minutes = 1) =>
  liveEvent({ sessionId, type: 'PostToolUse', toolName: 'Bash', summary: 'bash python3 fix.py', missed, createdAt: ago(minutes) });

describe('a rule an agent got past', () => {
  it('shows on the Pit wall above yellow flags, until dismissed', async () => {
    const server = fakeServer({ signedIn: true });
    const [a, b] = [nimal(), agentSession({ userName: 'Kasun' })];
    server.state.sessions.set(TEAM.id, [a, b]);
    server.state.flags.set(TEAM.id, [yellowFlag([a, b])]);
    server.state.events.set(TEAM.id, [gotPast(a.id)]);
    renderApp(`/t/${TEAM.id}`);

    const banners = await screen.findByRole('region', { name: 'Race Control' });
    await waitFor(() => expect(within(banners).getAllByRole('status')).toHaveLength(2));
    const [first] = within(banners).getAllByRole('status');
    expect(first).toHaveTextContent('Track limitsRACE CONTROLNIM · Migrations need a leaddb/migrations/1.sql');

    await userEvent.click(within(first!).getByRole('button', { name: 'Dismiss' }));

    expect(screen.queryByText('Track limits')).not.toBeInTheDocument();
    expect(within(banners).getByText('Yellow flag')).toBeInTheDocument();
  });

  it('arrives on the live channel, and older ones stay down', async () => {
    const server = fakeServer({ signedIn: true });
    const a = nimal();
    server.state.sessions.set(TEAM.id, [a]);
    server.state.events.set(TEAM.id, [gotPast(a.id, 31)]);
    renderApp(`/t/${TEAM.id}`);
    await screen.findByRole('region', { name: 'Timing tower' });
    await waitFor(() => expect(server.callsTo(`GET /teams/${TEAM.id}/events`).length).toBeGreaterThan(0));
    expect(screen.queryByText('Track limits')).not.toBeInTheDocument();
    await waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0));
    const socket = FakeWebSocket.latest();
    act(() => socket.open());

    act(() => socket.receive({ type: 'event', event: gotPast(a.id) }));

    expect(await screen.findByText('Track limits')).toBeInTheDocument();
  });

  it('is a step on the timeline that says it was not stopped', async () => {
    const server = fakeServer({ signedIn: true });
    const a = nimal();
    server.state.sessions.set(TEAM.id, [a]);
    server.state.events.set(TEAM.id, [gotPast(a.id)]);
    renderApp(`/t/${TEAM.id}/sessions/${a.id}`);

    const step = within(await screen.findByRole('list', { name: 'Timeline' })).getByRole('listitem');

    expect(step).toHaveTextContent('db/migrations/1.sql changedTrack limitsAlready done, not stopped. Rule: Migrations need a lead');
  });
});
