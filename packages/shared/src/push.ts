import { z } from 'zod';

/**
 * The browsers' push services: Chrome and Android, Safari and iPhone, Firefox, and Edge. The server sends
 * requests to the address a browser registers, so it must be one of these and never, say, an address
 * inside our own network.
 */
const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com'];
const PUSH_HOST_SUFFIXES = ['.push.apple.com', '.notify.windows.com'];

export function isPushEndpoint(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
  return PUSH_HOSTS.includes(url.hostname) || PUSH_HOST_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix));
}

/** Its shape only. Adding a device also requires `isPushEndpoint`. */
export const pushEndpointSchema = z.url({ protocol: /^https$/ }).max(1000);

/** What a browser's `PushSubscription.toJSON()` gives, reduced to what sending needs. */
export const pushDeviceSchema = z.object({
  endpoint: pushEndpointSchema,
  keys: z.object({
    /** The device's public key (65 bytes) and shared secret (16 bytes), as base64url. */
    p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}=?$/),
    auth: z.string().regex(/^[A-Za-z0-9_-]{22}(==)?$/),
  }),
});
export type PushDevice = z.infer<typeof pushDeviceSchema>;

export const removePushDeviceSchema = z.object({ endpoint: pushEndpointSchema });

export const pushSettingsSchema = z.object({
  /** The server's public key, which browsers need to subscribe. Null when notifications aren't set up. */
  publicKey: z.string().nullable(),
  /** The signed-in person's own registered devices. */
  endpoints: z.array(z.string()),
});
export type PushSettings = z.infer<typeof pushSettingsSchema>;

/** What a notification carries. Pushes are encrypted for the device, and hold only redacted metadata. */
export const pushMessageSchema = z.object({
  title: z.string(),
  body: z.string(),
  /** The dashboard page to open, for example `/t/<team>/approvals/<id>`. */
  path: z.string(),
  /** A repeat with the same tag replaces the notification instead of adding one. */
  tag: z.string(),
});
export type PushMessage = z.infer<typeof pushMessageSchema>;
