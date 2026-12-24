import { generateVAPIDKeys, type sendNotification } from 'web-push';
import { describe, expect, it, vi } from 'vitest';
import { createWebPushSender } from '../../src/lib/push-sender.ts';

const device = { endpoint: 'https://web.push.apple.com/secret-address', keys: { p256dh: 'p', auth: 'a' } };
const message = { title: "Amaya's agent needs your OK", body: 'edit a.sql · api', path: '/t/1/approvals/2', tag: 'approval-2' };

function sender(post: typeof sendNotification, webUrl = 'https://rc.example') {
  const lines: string[] = [];
  return { lines, push: createWebPushSender({ publicKey: 'pub', privateKey: 'priv', webUrl, log: (line) => lines.push(line) }, post) };
}

describe('createWebPushSender', () => {
  it('sends the message as urgent, for only as long as the agent waits', async () => {
    const post = vi.fn<typeof sendNotification>().mockResolvedValue({ statusCode: 201 });
    expect(await sender(post).push.send(device, message, 240_000)).toBe('sent');
    expect(post).toHaveBeenCalledWith(device, JSON.stringify(message), {
      vapidDetails: { subject: 'https://rc.example', publicKey: 'pub', privateKey: 'priv' },
      TTL: 240,
      urgency: 'high',
      timeout: 10_000,
    });
  });

  it.each([404, 410])('says the device is gone on a %i', async (statusCode) => {
    const { push, lines } = sender(vi.fn().mockRejectedValue(Object.assign(new Error('x'), { statusCode })));
    expect(await push.send(device, message, 1000)).toBe('gone');
    expect(lines).toEqual([]);
  });

  it("reports other failures without the device's address", async () => {
    const { push, lines } = sender(vi.fn().mockRejectedValue(Object.assign(new Error('secret-address'), { statusCode: 403, endpoint: device.endpoint })));
    expect(await push.send(device, message, 1000)).toBe('failed');
    expect(lines).toEqual(["Couldn't send a notification to web.push.apple.com (status 403)"]);
  });

  it("passes on Apple's one-word reason, and nothing else from the answer", async () => {
    const answer = (body: string) => sender(vi.fn().mockRejectedValue(Object.assign(new Error('x'), { statusCode: 403, body })));
    const apple = answer('{"reason":"BadJwtToken"}');
    await apple.push.send(device, message, 1000);
    expect(apple.lines[0]).toContain('(status 403, BadJwtToken)');
    const other = answer(`no such device: ${device.endpoint}`);
    await other.push.send(device, message, 1000);
    expect(other.lines[0]).toContain('(status 403)');
  });

  it('never throws, even for keys that are not real', async () => {
    const lines: string[] = [];
    const push = createWebPushSender({ ...generateVAPIDKeys(), webUrl: 'https://rc.example', log: (line) => lines.push(line) });
    expect(await push.send(device, message, 1000)).toBe('failed');
    expect(lines).toEqual(["Couldn't send a notification to web.push.apple.com (no answer)"]);
  });

  it('uses an https contact when the dashboard runs locally', async () => {
    const post = vi.fn<typeof sendNotification>().mockResolvedValue({ statusCode: 201 });
    await sender(post, 'http://localhost:5173').push.send(device, message, 1000);
    expect(post.mock.calls[0]![2].vapidDetails.subject).toMatch(/^https:/);
  });
});
