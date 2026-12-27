import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { TEAM, USER, agentSession, claim, fakeServer, liveEvent, note, renderApp } from './helpers.tsx';
import { FakeWebSocket } from './setup.ts';

const panel = () => screen.findByRole('region', { name: 'Team radio' });

function pitWall(options: { role?: 'lead' | 'developer'; onTrack?: boolean } = {}) {
  const server = fakeServer({ signedIn: true, role: options.role });
  if (options.onTrack ?? true) server.state.sessions.set(TEAM.id, [agentSession()]);
  return server;
}

describe('notes on the Pit wall', () => {
  it('shows who left a note, with which agent, about what', async () => {
    const server = pitWall();
    server.state.notes.set(TEAM.id, [note(), note({ text: '<b>not markup</b>', agent: null, paths: [] })]);
    renderApp(`/t/${TEAM.id}`);

    const rows = within(await panel()).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('NIMCDXMoving login to sessions.buildflow-apisrc/auth4 min. ago');
    expect(rows[1]).toHaveTextContent('<b>not markup</b>buildflow-api');
  });

  it('shows two paths, and the rest when asked', async () => {
    const server = pitWall();
    server.state.notes.set(TEAM.id, [note({ paths: ['src/app/page.tsx', 'README.md', 'src/a.ts', 'src/b.ts'] })]);
    renderApp(`/t/${TEAM.id}`);
    const user = userEvent.setup();

    const more = await screen.findByRole('button', { name: '+2 more' });
    const row = within(await panel()).getByRole('listitem');
    expect(row).toHaveTextContent('src/app/page.tsxREADME.md+2 more');
    expect(screen.getByTitle('src/app/page.tsx')).toBeInTheDocument();
    await user.click(more);
    expect(row).toHaveTextContent('README.mdsrc/a.tssrc/b.tsShow fewer');
    await user.click(screen.getByRole('button', { name: 'Show fewer' }));
    expect(row).not.toHaveTextContent('src/a.ts');
  });

  it('lets a lead delete a note and turn notes off', async () => {
    const server = pitWall();
    server.state.notes.set(TEAM.id, [note(), note({ text: 'Second note' })]);
    renderApp(`/t/${TEAM.id}`);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: "Delete Nimal's note: Moving login to sessions." }));
    await waitFor(() => expect(screen.queryByText('Moving login to sessions.')).not.toBeInTheDocument());
    expect(screen.getByText('Second note')).toBeInTheDocument();

    await user.click(screen.getByRole('switch', { name: 'Agents can leave notes and claim files' }));
    expect(await screen.findByText(/^Off\. /)).toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: 'Agents can leave notes and claim files' }));
    expect(await screen.findByText('Second note')).toBeInTheDocument();
  });

  it('says so when a note could not be deleted', async () => {
    const server = pitWall();
    const kept = note();
    server.state.notes.set(TEAM.id, [kept]);
    server.on(`DELETE /teams/${TEAM.id}/notes/${kept.id}`, () => 'network-error');
    renderApp(`/t/${TEAM.id}`);
    await userEvent.click(await screen.findByRole('button', { name: /^Delete/ }));
    expect(await within(await panel()).findByRole('alert')).toHaveTextContent("That didn't work");
  });

  it('lets a developer delete only their own, and not turn notes off', async () => {
    const server = pitWall({ role: 'developer' });
    server.state.notes.set(TEAM.id, [note(), note({ userId: USER.id, userName: null, userEmail: USER.email, text: 'Mine' })]);
    renderApp(`/t/${TEAM.id}`);

    const radio = await panel();
    expect(within(radio).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([`Delete ${USER.email}'s note: Mine`]);
    expect(within(radio).queryByRole('switch')).not.toBeInTheDocument();
  });

  it('stays out of the way with nothing to show', async () => {
    const server = pitWall({ role: 'developer' });
    server.state.notes.set(TEAM.id, [note({ expiresAt: new Date(Date.now() - 1000).toISOString() })]);
    renderApp(`/t/${TEAM.id}`);
    await screen.findByRole('region', { name: 'Timing tower' });
    await waitFor(() => expect(server.callsTo(`GET /teams/${TEAM.id}/notes`)).not.toHaveLength(0));
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(screen.queryByRole('region', { name: 'Team radio' })).not.toBeInTheDocument();
  });

  it('shows notes with no cars on track too', async () => {
    const server = pitWall({ onTrack: false });
    server.state.notes.set(TEAM.id, [note()]);
    renderApp(`/t/${TEAM.id}`);
    expect(await panel()).toHaveTextContent('Moving login to sessions.');
  });

  it('keeps the switch for a lead who turns notes off with no cars on track', async () => {
    const server = pitWall({ onTrack: false });
    server.state.notes.set(TEAM.id, [note()]);
    renderApp(`/t/${TEAM.id}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('switch', { name: 'Agents can leave notes and claim files' }));
    expect(await screen.findByText(/^Off\. /)).toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: 'Agents can leave notes and claim files' }));
    expect(await screen.findByText('Moving login to sessions.')).toBeInTheDocument();
  });

  it('plays a new note as a Team Radio card, and adds it to the list', async () => {
    const server = pitWall();
    renderApp(`/t/${TEAM.id}`);
    expect(await panel()).toHaveTextContent('Radio is quiet.');
    await waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0));
    const socket = FakeWebSocket.latest();
    act(() => socket.open());

    const fresh = note({ createdAt: new Date().toISOString() });
    server.state.notes.set(TEAM.id, [fresh]);
    act(() => socket.receive({ type: 'note', note: fresh }));

    const card = await screen.findByText(/NIM → all/);
    expect(card.closest('[role="status"]')).toHaveTextContent('“Moving login to sessions.”');
    expect(within(await panel()).getAllByRole('listitem')).toHaveLength(1);

    server.state.notes.set(TEAM.id, []);
    act(() => socket.receive({ type: 'notes_changed' }));
    await waitFor(() => expect(screen.queryByText(/NIM → all/)).not.toBeInTheDocument());
  });
});

describe('claims on the Pit wall', () => {
  it('shows who has what and for how long, above the notes', async () => {
    const server = pitWall();
    server.state.notes.set(TEAM.id, [note()]);
    server.state.claims.set(TEAM.id, [claim(), claim({ path: 'a.ts', agent: null, expiresAt: new Date(Date.now() - 1).toISOString() })]);
    renderApp(`/t/${TEAM.id}`);

    const rows = within(await panel()).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('NIMCDXsrc/authClaimed · 1 h 42 min left');
  });

  it('lets a lead end a claim, and a developer only their own', async () => {
    const lead = pitWall();
    lead.state.claims.set(TEAM.id, [claim()]);
    const view = renderApp(`/t/${TEAM.id}`);
    await userEvent.click(await screen.findByRole('button', { name: "End Nimal's claim on src/auth" }));
    expect(await screen.findByText('Radio is quiet.')).toBeInTheDocument();
    view.unmount();

    const developer = pitWall({ role: 'developer' });
    developer.state.claims.set(TEAM.id, [claim(), claim({ userId: USER.id, userName: 'Me', path: 'mine.ts' })]);
    renderApp(`/t/${TEAM.id}`);
    const buttons = within(await panel()).getAllByRole('button');
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(["End Me's claim on mine.ts"]);
  });

  it('plays a card when an agent opens a claimed file, and tags its timeline', async () => {
    const server = pitWall();
    const [session] = server.state.sessions.get(TEAM.id)!;
    const event = liveEvent({ sessionId: session!.id, summary: 'read src/auth/session.ts' });
    server.state.events.set(TEAM.id, [event]);
    const { router } = renderApp(`/t/${TEAM.id}`);
    await panel();
    await waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0));
    const socket = FakeWebSocket.latest();
    act(() => socket.open());
    const heard = { eventId: event.id, sessionId: session!.id, path: 'src/auth', name: 'Nimal', createdAt: new Date().toISOString() };
    act(() => socket.receive({ type: 'claim_heard', heard }));

    const card = await screen.findByText(/RC → LEA/);
    expect(card.closest('[role="status"]')).toHaveTextContent('“Nimal claimed src/auth”');
    await act(() => router.navigate(`/t/${TEAM.id}/sessions/${session!.id}`));
    expect(await screen.findByText('Heads-up: Nimal claimed this file')).toBeInTheDocument();
  });
});
