import type { PushDevice, PushMessage } from '@race-control/shared';
import { sendNotification } from 'web-push';

const TIMEOUT_MS = 10_000;

/** `gone` means the browser dropped the subscription, so the device should be forgotten. */
export type PushResult = 'sent' | 'gone' | 'failed';

/** Sends notifications to browsers. Swapped for a fake in tests. */
export type PushSender = {
  /** What browsers subscribe with. */
  publicKey: string;
  /** Never throws. `ttlMs` is how long the push service may keep trying to deliver it. */
  send: (device: PushDevice, message: PushMessage, ttlMs: number) => Promise<PushResult>;
};

export type WebPushOptions = {
  publicKey: string;
  privateKey: string;
  /** The dashboard's address, which push services see as who is sending. */
  webUrl: string;
  /** Gets a line about each failed send. Never includes the device's address, which works like a password. */
  log: (line: string) => void;
};

export function createWebPushSender({ publicKey, privateKey, webUrl, log }: WebPushOptions, post: typeof sendNotification = sendNotification): PushSender {
  // Push services want an https contact. Local development has none, so it uses the project's page.
  const subject = webUrl.startsWith('https://') ? webUrl : 'https://github.com/sithija-jayasinghe/race-control';
  return {
    publicKey,
    async send(device, message, ttlMs) {
      try {
        await post(device, JSON.stringify(message), {
          vapidDetails: { subject, publicKey, privateKey },
          TTL: Math.ceil(ttlMs / 1000),
          urgency: 'high',
          timeout: TIMEOUT_MS,
        });
        return 'sent';
      } catch (error) {
        const { statusCode, code, body } = (error ?? {}) as { statusCode?: unknown; code?: unknown; body?: unknown };
        if (statusCode === 404 || statusCode === 410) return 'gone';
        // Apple says why in one word, like {"reason":"BadJwtToken"}. Nothing else in an answer is logged.
        const why = typeof body === 'string' ? /"reason"\s*:\s*"([A-Za-z]{1,40})"/.exec(body)?.[1] : undefined;
        const reason = typeof statusCode === 'number' ? `status ${statusCode}${why ? `, ${why}` : ''}` : typeof code === 'string' ? code : 'no answer';
        log(`Couldn't send a notification to ${new URL(device.endpoint).hostname} (${reason})`);
        return 'failed';
      }
    },
  };
}
