import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeServer, renderApp } from './helpers.tsx';
import { FakeWebSocket } from './setup.ts';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Opens the demo signed out, and moves its clock to when the migration is waiting. */
async function openDemo() {
  const fetchSpy = vi.fn(() => Promise.reject(new Error('the demo must not ask the server for anything')));
  vi.stubGlobal('fetch', fetchSpy);
  // Load the page first, on the real clock.
  await import('@/pages/demo');
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const view = renderApp('/demo');
  await screen.findByRole('region', { name: 'Timing tower' });
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  await wait(14_500);
  return { ...view, fetchSpy, wait };
}

const card = () => screen.getByRole('region', { name: /^Pit lane: Amaya/ });

describe('public demo', () => {
  it('runs without an account and without asking the server for anything', async () => {
    const { router, fetchSpy, wait } = await openDemo();

    expect(router.state.location.pathname).toBe('/demo');
    expect(within(screen.getByRole('region', { name: 'Timing tower' })).getAllByRole('button')).toHaveLength(5);
    expect(screen.getByRole('region', { name: 'Race Control' })).toHaveTextContent(/NIM & KAS|KAS & NIM/);
    expect(screen.getByText('Demo')).toBeInTheDocument();
    expect(screen.getByText('Recorded race, made-up drivers')).toBeInTheDocument();

    fireEvent.click(within(card()).getByRole('button', { name: 'Approve' }));
    await wait(70_000);
    window.dispatchEvent(new Event('focus'));
    await wait(1000);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it.each([
    ['Approve', 'Approved. Amaya’s agent carries on.'],
    ['Deny', 'Denied. Amaya’s agent is told why.'],
  ])('lets the visitor %s the migration', async (button, outcome) => {
    const { wait } = await openDemo();

    fireEvent.click(within(card()).getByRole('button', { name: button }));
    await wait(500);
    expect(card()).toHaveTextContent(outcome);

    await wait(4000);
    expect(screen.queryByRole('region', { name: /^Pit lane/ })).not.toBeInTheDocument();
  });

  it('offers nothing that needs an account, except setting up your own', async () => {
    await openDemo();
    fireEvent.click(screen.getByRole('button', { name: /Nimal/ }));

    expect(screen.getByRole('complementary', { name: 'Nimal\'s agent' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/sign-in']);
    expect(screen.getByRole('link', { name: 'Set up your own' })).toBeInTheDocument();
  });

  it('is linked from the sign-in page', async () => {
    fakeServer();
    renderApp('/sign-in');

    expect(await screen.findByRole('link', { name: 'Watch a demo race' })).toHaveAttribute('href', '/demo');
  });
});
