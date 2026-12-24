import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEAM, fakeServer, renderApp } from './helpers.tsx';

const KEY = btoa(String.fromCharCode(...Array.from({ length: 65 }, (_, i) => i))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ENDPOINT = 'https://web.push.apple.com/this-phone';
const SETTINGS = `/t/${TEAM.id}/settings`;
const APPROVALS = `/t/${TEAM.id}/approvals`;

/** A browser that can show notifications. `answer` is what the person picks when asked. */
function fakeBrowser(options: { permission?: NotificationPermission; answer?: NotificationPermission; subscribed?: boolean; key?: number[] } = {}) {
  const subscription = (key: ArrayBuffer) => ({
    endpoint: ENDPOINT,
    options: { applicationServerKey: key },
    toJSON: () => ({ endpoint: ENDPOINT, expirationTime: null, keys: { p256dh: 'p', auth: 'a' } }),
    unsubscribe: vi.fn(() => {
      current = null;
      return Promise.resolve(true);
    }),
  });
  const savedKey = new Uint8Array(options.key ?? Array.from({ length: 65 }, (_, i) => i)).buffer;
  let current: ReturnType<typeof subscription> | null = options.subscribed ? subscription(savedKey) : null;
  const pushManager = {
    getSubscription: () => Promise.resolve(current),
    subscribe: vi.fn(({ applicationServerKey }: { applicationServerKey: Uint8Array<ArrayBuffer> }) => Promise.resolve((current = subscription(applicationServerKey.buffer)))),
  };
  const registration = { pushManager };
  const register = vi.fn(() => Promise.resolve(registration));
  const notification = {
    permission: options.permission ?? 'default',
    requestPermission: vi.fn(() => {
      notification.permission = options.answer ?? 'granted';
      return Promise.resolve(notification.permission);
    }),
  };
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', notification);
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register, ready: Promise.resolve(registration), getRegistration: () => Promise.resolve(registration) },
  });
  return { register, pushManager, notification, old: current, subscribed: () => current !== null };
}

/** A server that can send notifications, and remembers which devices are yours. */
function pushServer(options: { role?: 'lead' | 'developer'; mine?: string[]; publicKey?: string | null } = {}) {
  const server = fakeServer({ signedIn: true, role: options.role });
  let endpoints = options.mine ?? [];
  server.on('GET /push', () => ({ status: 200, body: { publicKey: options.publicKey === undefined ? KEY : options.publicKey, endpoints } }));
  server.on('POST /push/devices', (body) => {
    endpoints = [(body as { endpoint: string }).endpoint];
    return { status: 204 };
  });
  server.on('DELETE /push/devices', () => {
    endpoints = [];
    return { status: 204 };
  });
  return server;
}

const theSwitch = () => screen.findByRole('switch', { name: 'On this device' });

beforeEach(() => {
  Reflect.deleteProperty(navigator, 'serviceWorker');
});
afterEach(() => {
  Reflect.deleteProperty(navigator, 'serviceWorker');
  Reflect.deleteProperty(window, 'PushManager');
  Reflect.deleteProperty(window, 'Notification');
  vi.restoreAllMocks();
});

describe('turning notifications on and off', () => {
  it('asks, subscribes with the server key and registers the device; off undoes both', async () => {
    const browser = fakeBrowser();
    const server = pushServer();
    renderApp(SETTINGS);

    expect(await theSwitch()).not.toBeChecked();
    expect(browser.notification.requestPermission).not.toHaveBeenCalled();
    await userEvent.click(await theSwitch());

    await waitFor(async () => expect(await theSwitch()).toBeChecked());
    expect(browser.register).toHaveBeenCalledWith('/sw.js');
    expect(browser.pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: new Uint8Array(Array.from({ length: 65 }, (_, i) => i)) });
    expect(server.callsTo('POST /push/devices')[0]?.body).toEqual({ endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' } });

    await userEvent.click(await theSwitch());
    await waitFor(async () => expect(await theSwitch()).not.toBeChecked());
    expect(server.callsTo('DELETE /push/devices')[0]?.body).toEqual({ endpoint: ENDPOINT });
    expect(browser.subscribed()).toBe(false);
  });

  it('says how to unblock it when the person says no', async () => {
    fakeBrowser({ answer: 'denied' });
    const server = pushServer();
    renderApp(SETTINGS);
    await userEvent.click(await theSwitch());
    expect(await screen.findByText('Blocked by this browser')).toBeInTheDocument();
    expect(server.callsTo('POST /push/devices')).toEqual([]);
  });

  it("stays off, and says why, when the server won't take the device", async () => {
    fakeBrowser();
    pushServer().on('POST /push/devices', () => ({ status: 409, body: { error: 'too_many_devices' } }));
    renderApp(SETTINGS);
    await userEvent.click(await theSwitch());
    expect(await screen.findByRole('alert')).toHaveTextContent('You have 10 devices on already');
    expect(await theSwitch()).not.toBeChecked();
  });

  it('replaces a subscription made with an old server key', async () => {
    const browser = fakeBrowser({ permission: 'granted', subscribed: true, key: Array.from({ length: 65 }, () => 9) });
    pushServer({ mine: [ENDPOINT] });
    renderApp(SETTINGS);
    expect(await theSwitch()).not.toBeChecked();
    await userEvent.click(await theSwitch());
    await waitFor(async () => expect(await theSwitch()).toBeChecked());
    expect(browser.old!.unsubscribe).toHaveBeenCalled();
  });
});

describe('a device that is already on', () => {
  it('is renewed once per visit, so it follows the current login', async () => {
    fakeBrowser({ permission: 'granted', subscribed: true });
    const server = pushServer({ mine: [ENDPOINT] });
    renderApp(APPROVALS);
    await waitFor(() => expect(server.callsTo('POST /push/devices').length).toBeGreaterThan(0));
    expect(screen.queryByRole('button', { name: 'Notify me' })).not.toBeInTheDocument();
  });

  it('is off for the next person to sign in on this browser, and never handed to them', async () => {
    fakeBrowser({ permission: 'granted', subscribed: true });
    const server = pushServer({ mine: [] });
    renderApp(SETTINGS);
    expect(await theSwitch()).not.toBeChecked();
    expect(server.callsTo('POST /push/devices')).toEqual([]);
  });
});

describe('the strip on the Approvals page', () => {
  it('turns notifications on, then goes away', async () => {
    fakeBrowser();
    pushServer();
    renderApp(APPROVALS);
    await userEvent.click(await screen.findByRole('button', { name: 'Notify me' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Notifications' })).not.toBeInTheDocument());
  });

  it('tells iPhone users to add it to the Home Screen', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)');
    pushServer();
    renderApp(APPROVALS);
    expect(await screen.findByText(/tap Share, then Add to Home Screen/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Notify me' })).not.toBeInTheDocument();
  });
});

describe('when notifications make no sense', () => {
  it.each([
    ['for developers, who can not answer', () => (fakeBrowser(), pushServer({ role: 'developer' }))],
    ['when the server has no keys', () => (fakeBrowser(), pushServer({ publicKey: null }))],
    ['in a browser without them', () => pushServer()],
  ])('nothing is offered %s', async (_name, start) => {
    start();
    const { unmount } = renderApp(APPROVALS);
    await screen.findByText(/Nothing waiting|Couldn't load approvals/);
    expect(screen.queryByRole('button', { name: 'Notify me' })).not.toBeInTheDocument();
    unmount();
    renderApp(SETTINGS);
    await screen.findByRole('heading', { name: 'Appearance' });
    expect(screen.queryByRole('heading', { name: 'Notifications' })).not.toBeInTheDocument();
  });
});
