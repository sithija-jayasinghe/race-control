// web-push 4 ships no types, and the community ones are for version 3. Only what lib/push-sender.ts uses.
declare module 'web-push' {
  export type RequestOptions = {
    vapidDetails: { subject: string; publicKey: string; privateKey: string };
    /** Seconds the push service keeps trying to reach the device. */
    TTL: number;
    urgency: 'very-low' | 'low' | 'normal' | 'high';
    /** Milliseconds without an answer before giving up. */
    timeout: number;
  };
  export function sendNotification(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: RequestOptions,
  ): Promise<{ statusCode: number }>;
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };
}
