import { LIVE_REMOVED_CODE, type LiveEvent } from '@race-control/shared';
import { QueryClient } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { applyLiveMessage, eventsKey } from '../src/lib/live.ts';
import { sessionsKey } from '../src/lib/sessions.ts';
import { TEAM, TEAMMATE, agentSession, fakeServer, liveEvent, renderApp } from './helpers.tsx';
import { FakeWebSocket } from './setup.ts';

const openPitWall = () => renderApp(`/t/${TEAM.id}`);

async function connectedSocket() {
  await waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0));
  const socket = FakeWebSocket.latest();
  act(() => socket.open());
  return socket;
}

describe('live channel', () => {
  it("connects to the team's channel and shows LIVE", async () => {
    fakeServer({ signedIn: true });
    openPitWall();

    const socket = await connectedSocket();

    expect(socket.url).toBe(`ws://${window.location.host}/api/teams/${TEAM.id}/live`);
    expect(await screen.findByText('Live')).toBeInTheDocument();
  });

  it('puts new sessions on the Pit wall as they arrive', async () => {
    fakeServer({ signedIn: true });
    openPitWall();
    const socket = await connectedSocket();
    expect(await screen.findByRole('heading', { level: 1, name: 'No cars on track' })).toBeInTheDocument();

    act(() =>
      socket.receive({
        type: 'session',
        session: agentSession({ userId: TEAMMATE.id, userEmail: TEAMMATE.email, userName: 'Nimal', lastAction: 'edit src/app.ts' }),
      }),
    );

    const tower = await screen.findByRole('region', { name: 'Timing tower' });
    expect(within(tower).getByRole('button', { name: /P1, Nimal/ })).toBeInTheDocument();
  });

  it('ignores messages it does not understand', async () => {
    fakeServer({ signedIn: true });
    openPitWall();
    const socket = await connectedSocket();

    act(() => {
      socket.receive('not json');
      socket.receive({ type: 'session', session: { id: 'bad' } });
      socket.receive({ type: 'something-new' });
    });

    expect(await screen.findByRole('heading', { level: 1, name: 'No cars on track' })).toBeInTheDocument();
  });

  it('says it is reconnecting when the connection drops, then reconnects', async () => {
    fakeServer({ signedIn: true });
    openPitWall();
    const first = await connectedSocket();

    act(() => first.close());

    expect(await screen.findByText('Reconnecting')).toBeInTheDocument();
    expect(screen.getByText('updates every 10 s')).toBeInTheDocument();
    await waitFor(() => expect(FakeWebSocket.instances.length).toBe(2), { timeout: 2000 });
  });

  it('closes the team and stops reconnecting when you are removed from it', async () => {
    const server = fakeServer({ signedIn: true });
    const { queryClient } = openPitWall();
    const socket = await connectedSocket();
    await waitFor(() => expect(queryClient.getQueryData(sessionsKey(TEAM.id))).toBeDefined());

    const opened = FakeWebSocket.instances.length;
    server.state.teams = [];
    act(() => socket.close(LIVE_REMOVED_CODE));

    expect(await screen.findByRole('heading', { name: 'Off track' })).toBeInTheDocument();
    await waitFor(() => expect(queryClient.getQueryData(sessionsKey(TEAM.id))).toBeUndefined());
    await new Promise((r) => setTimeout(r, 1200)); // a reconnect would come after 1 s
    expect(FakeWebSocket.instances).toHaveLength(opened);
  });

  it('closes the connection when you leave the team', async () => {
    fakeServer({ signedIn: true });
    const { unmount } = openPitWall();
    const socket = await connectedSocket();

    unmount();

    expect(socket.closed).toBe(true);
  });
});

describe('the event feed', () => {
  const files = (queryClient: QueryClient) => queryClient.getQueryData<LiveEvent[]>(eventsKey(TEAM.id))?.map((e) => e.target);
  const event = (target: string, minute: number) => liveEvent({ target, createdAt: `2026-10-30T10:0${minute}:00.000Z` });

  it('fetches what happened while the connection was down', async () => {
    const server = fakeServer({ signedIn: true });
    server.state.events.set(TEAM.id, [event('before.ts', 1)]);
    const { queryClient } = openPitWall();
    const socket = await connectedSocket();
    await waitFor(() => expect(files(queryClient)).toEqual(['before.ts']));

    const opened = FakeWebSocket.instances.length;
    act(() => socket.close());
    server.state.events.set(TEAM.id, [event('before.ts', 1), event('missed.ts', 2)]);
    await waitFor(() => expect(FakeWebSocket.instances.length).toBe(opened + 1), { timeout: 2000 });
    act(() => FakeWebSocket.latest().open());

    await waitFor(() => expect(files(queryClient)).toEqual(['before.ts', 'missed.ts']));
  });

  it('still loads earlier events on the Pit wall after some arrived on another page', async () => {
    const server = fakeServer({ signedIn: true });
    const live = event('live.ts', 2);
    const { queryClient, router } = renderApp(`/t/${TEAM.id}/team`);
    const socket = await connectedSocket();
    act(() => socket.receive({ type: 'event', event: live }));
    act(() => socket.receive({ type: 'event', event: event('live-2.ts', 3) }));
    server.state.events.set(TEAM.id, [event('earlier.ts', 1), live]);

    await act(() => router.navigate(`/t/${TEAM.id}`));

    // live-2.ts isn't in the server's answer yet, and is kept.
    await waitFor(() => expect(files(queryClient)).toEqual(['earlier.ts', 'live.ts', 'live-2.ts']));
  });
});

describe('applyLiveMessage', () => {
  it('updates a session in place and keeps the newest first', () => {
    const client = new QueryClient();
    const older = agentSession({ lastEventAt: '2026-10-30T10:00:00.000Z' });
    const other = agentSession({ lastEventAt: '2026-10-30T10:05:00.000Z' });
    client.setQueryData(sessionsKey(TEAM.id), [other, older]);

    applyLiveMessage(client, TEAM.id, {
      type: 'session',
      session: { ...older, status: 'idle', lastEventAt: '2026-10-30T10:10:00.000Z' },
    });

    const sessions = client.getQueryData<Array<{ id: string; status: string }>>(sessionsKey(TEAM.id))!;
    expect(sessions.map((s) => s.id)).toEqual([older.id, other.id]);
    expect(sessions[0]!.status).toBe('idle');
  });

  it('keeps the latest 200 events for the feed', () => {
    const client = new QueryClient();
    for (let i = 0; i < 205; i++) {
      applyLiveMessage(client, TEAM.id, {
        type: 'event',
        event: {
          id: `77777777-7777-4777-8777-${String(i).padStart(12, '0')}`,
          sessionId: '88888888-8888-4888-8888-888888888888',
          type: 'PreToolUse',
          toolName: 'Read',
          target: `file${i}.ts`,
          summary: `read file${i}.ts`,
          decision: 'none',
          createdAt: new Date().toISOString(),
        },
      });
    }

    const events = client.getQueryData<Array<{ target: string }>>(eventsKey(TEAM.id))!;
    expect(events).toHaveLength(200);
    expect(events.at(-1)!.target).toBe('file204.ts');
  });
});
