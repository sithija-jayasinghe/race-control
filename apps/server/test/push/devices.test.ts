import type { PushDevice, PushSettings } from '@race-control/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PushSender } from '../../src/lib/push-sender.ts';
import { MAX_DEVICES } from '../../src/modules/push/routes.ts';
import { createTestApp, signInAs, type SignedInUser, type TestApp } from '../helpers/app.ts';
import { phone } from '../helpers/push.ts';

const push: PushSender = { publicKey: 'the-public-key', send: () => Promise.resolve('sent') };

let t: TestApp;
let lead: SignedInUser;
let dev: SignedInUser;

const add = (user: SignedInUser, device: PushDevice) => user.request('POST', '/push/devices', device);
const settings = async (user: SignedInUser) => (await user.request('GET', '/push')).json<PushSettings>();

beforeEach(async () => {
  t = await createTestApp({ push });
  lead = await signInAs(t, 'lead@example.test');
  dev = await signInAs(t, 'amaya@example.test');
});

afterEach(async () => {
  await t.close();
});

describe('your devices', () => {
  it('lists only your own, and removes only your own', async () => {
    const mine = phone('mine');
    expect((await add(lead, mine)).statusCode).toBe(204);
    expect(await settings(lead)).toEqual({ publicKey: 'the-public-key', endpoints: [mine.endpoint] });
    expect(await settings(dev)).toEqual({ publicKey: 'the-public-key', endpoints: [] });

    await dev.request('DELETE', '/push/devices', { endpoint: mine.endpoint });
    expect((await settings(lead)).endpoints).toEqual([mine.endpoint]);
    expect((await lead.request('DELETE', '/push/devices', { endpoint: mine.endpoint })).statusCode).toBe(204);
    expect((await settings(lead)).endpoints).toEqual([]);
  });

  it('moves a shared browser to whoever turned it on last', async () => {
    const shared = phone('shared');
    await add(dev, shared);
    await add(lead, shared);
    expect((await settings(dev)).endpoints).toEqual([]);
    expect((await settings(lead)).endpoints).toEqual([shared.endpoint]);
  });

  it('has a limit, which turning the same device on again does not use up', async () => {
    for (let i = 0; i < MAX_DEVICES; i++) await add(lead, phone(`p${i}`));
    expect((await add(lead, phone('p0'))).statusCode).toBe(204);
    const extra = await add(lead, phone('one-more'));
    expect(extra.statusCode).toBe(409);
    expect(extra.json()).toEqual({ error: 'too_many_devices' });
  });

  it.each([
    'http://web.push.apple.com/x',
    'https://localhost/x',
    'https://169.254.169.254/latest',
    'https://push.apple.com.evil.test/x',
    'https://evilpush.apple.com.test/x',
    'https://fcm.googleapis.com:8443/x',
    'https://user:pass@fcm.googleapis.com/x',
    'not a url',
  ])('refuses an address that is not a browser push service: %s', async (endpoint) => {
    expect((await add(lead, { ...phone('x'), endpoint })).statusCode).toBe(400);
  });

  it('says which push service it does not know, without the rest of the address', async () => {
    const logLines: string[] = [];
    await t.close();
    t = await createTestApp({ push, logLines });
    lead = await signInAs(t, 'lead@example.test');
    expect((await add(lead, phone('secret-part', 'push.new-browser.test'))).json()).toEqual({ error: 'unknown_push_service' });
    expect(logLines.join('')).toContain('push.new-browser.test');
    expect(logLines.join('')).not.toContain('secret-part');
  });

  it('needs a login', async () => {
    for (const method of ['GET', 'POST', 'DELETE'] as const) {
      const url = method === 'GET' ? '/push' : '/push/devices';
      expect((await t.app.inject({ method, url, payload: method === 'GET' ? undefined : phone('x') })).statusCode).toBe(401);
    }
  });
});

it('is simply off when the server has no keys', async () => {
  await t.close();
  t = await createTestApp();
  lead = await signInAs(t, 'lead@example.test');
  expect((await settings(lead)).publicKey).toBeNull();
  expect((await add(lead, phone('x'))).json()).toEqual({ error: 'push_not_configured' });
});
