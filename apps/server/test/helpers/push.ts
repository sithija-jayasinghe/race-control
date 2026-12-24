import { randomBytes } from 'node:crypto';
import type { PushDevice } from '@race-control/shared';

/** What a browser registers for notifications, with random keys. */
export function phone(name: string, host = 'web.push.apple.com'): PushDevice {
  return { endpoint: `https://${host}/${name}`, keys: { p256dh: randomBytes(65).toString('base64url'), auth: randomBytes(16).toString('base64url') } };
}
