import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const SITE = 'https://rc.example';
const script = readFileSync(resolve(import.meta.dirname, '../public/sw.js'), 'utf8');

type Page = { url: string; focus: () => void };
let handlers: Record<string, (event: unknown) => void>;
let pages: Page[];
const showNotification = vi.fn(() => Promise.resolve());
const openWindow = vi.fn(() => Promise.resolve());

beforeEach(() => {
  handlers = {};
  pages = [];
  showNotification.mockClear();
  openWindow.mockClear();
  runInNewContext(script, {
    URL,
    self: {
      location: { origin: SITE },
      skipWaiting: () => undefined,
      addEventListener: (type: string, handler: (event: unknown) => void) => (handlers[type] = handler),
      registration: { showNotification },
      clients: { matchAll: () => Promise.resolve(pages), openWindow },
    },
  });
});

async function send(type: string, event: object) {
  const work: Array<Promise<unknown>> = [];
  handlers[type]!({ ...event, waitUntil: (p: Promise<unknown>) => work.push(p) });
  await Promise.all(work);
}
const click = (path?: string) => send('notificationclick', { notification: { close: () => undefined, data: path === undefined ? undefined : { path } } });

describe('the notification script', () => {
  it('shows what the server sent', async () => {
    const message = { title: "Amaya's agent needs your OK", body: 'write a.sql · api', path: '/t/1/approvals/2', tag: 'approval-2' };
    await send('push', { data: { json: () => message } });
    expect(showNotification).toHaveBeenCalledWith(message.title, {
      body: message.body,
      tag: 'approval-2',
      icon: '/icon-192.png',
      badge: '/badge.png',
      data: { path: message.path },
    });
  });

  it("still shows one when the message can't be read, as iPhones require", async () => {
    await send('push', { data: null });
    expect(showNotification).toHaveBeenCalledWith('An agent needs your OK', expect.objectContaining({ data: { path: '/' } }));
  });

  it('opens the approval, or goes to it if it is already open', async () => {
    await click('/t/1/approvals/2');
    expect(openWindow).toHaveBeenCalledWith(`${SITE}/t/1/approvals/2`);

    openWindow.mockClear();
    const focus = vi.fn();
    pages = [{ url: `${SITE}/t/1`, focus: vi.fn() }, { url: `${SITE}/t/1/approvals/2`, focus }];
    await click('/t/1/approvals/2');
    expect(focus).toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
  });

  it.each(['https://evil.test/x', '//evil.test/x', undefined])('never opens another site: %s', async (path) => {
    await click(path);
    expect(openWindow).toHaveBeenCalledWith(`${SITE}/`);
  });

  it('leaves page loads alone', () => {
    expect(Object.keys(handlers).sort()).toEqual(['install', 'notificationclick', 'push']);
  });
});
