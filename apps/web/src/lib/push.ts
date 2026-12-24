import { pushSettingsSchema, type PushSettings } from '@race-control/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { api } from '@/lib/api';

export const pushKey = ['push'] as const;

/** Whether this browser can show notifications. iPhones and iPads only can from the Home Screen. */
export function pushSupport(): 'supported' | 'home-screen' | 'none' {
  if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) return 'supported';
  // iPads say they're Macs, but Macs have no touch screen.
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1);
  const installed = window.matchMedia('(display-mode: standalone)').matches;
  return apple && !installed ? 'home-screen' : 'none';
}

export type PushState = 'on' | 'off' | 'blocked' | 'home-screen';

/** The server's public key as the bytes browsers want. */
function keyBytes(publicKey: string): Uint8Array<ArrayBuffer> {
  const binary = atob(publicKey.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function usesKey(subscription: PushSubscription, publicKey: string): boolean {
  const current = subscription.options.applicationServerKey;
  if (!current) return true;
  const bytes = new Uint8Array(current);
  return keyBytes(publicKey).every((byte, i) => byte === bytes[i]);
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration('/');
  return (await registration?.pushManager.getSubscription()) ?? null;
}

const register = (subscription: PushSubscription) => {
  const { endpoint, keys } = subscription.toJSON();
  return api('/push/devices', { method: 'POST', body: { endpoint, keys } });
};

/** On only if the browser is subscribed with the server's current key, and the server lists it as yours. */
async function readState({ publicKey, endpoints }: PushSettings): Promise<PushState | null> {
  if (!publicKey) return null;
  if (pushSupport() === 'home-screen') return 'home-screen';
  if (Notification.permission === 'denied') return 'blocked';
  const subscription = await currentSubscription();
  return Notification.permission === 'granted' && subscription && usesKey(subscription, publicKey) && endpoints.includes(subscription.endpoint) ? 'on' : 'off';
}

/** Notifications on this device. Data is null when the server has them switched off. */
export function usePushDevice() {
  return useQuery({
    queryKey: pushKey,
    queryFn: async () => {
      const settings = await api('/push', { schema: pushSettingsSchema });
      return { publicKey: settings.publicKey, state: await readState(settings) };
    },
    enabled: pushSupport() !== 'none',
    // Someone may allow notifications in the browser's settings and come back.
    refetchOnWindowFocus: 'always',
  });
}

/**
 * Ties a device that's already on to the current login, once per visit: notifications stop when the
 * login they belong to runs out, so signing in again has to renew them.
 */
export function useRenewPushDevice() {
  const on = usePushDevice().data?.state === 'on';
  useEffect(() => {
    if (!on) return;
    currentSubscription()
      .then((subscription) => subscription && register(subscription))
      .catch(() => {
        // Tried again on the next visit. Until then the device stays on with the login it had.
      });
  }, [on]);
}

async function turnOn(publicKey: string, asked: Promise<NotificationPermission>) {
  // "default" means they closed the question; "denied" shows as blocked.
  if ((await asked) !== 'granted') return;
  await navigator.serviceWorker.register('/sw.js');
  const { pushManager } = await navigator.serviceWorker.ready;
  const old = await pushManager.getSubscription();
  // A browser keeps one subscription, tied to one key, so one for an old key has to go first.
  if (old && !usesKey(old, publicKey)) await old.unsubscribe();
  await register(await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
}

async function turnOff() {
  const subscription = await currentSubscription();
  if (!subscription) return;
  await api('/push/devices', { method: 'DELETE', body: { endpoint: subscription.endpoint } });
  await subscription.unsubscribe();
}

/** Turns notifications on or off. Call `set` straight from a click: iPhones only ask for permission during one. */
export function useSetPush() {
  const queryClient = useQueryClient();
  const { mutate, isPending, error } = useMutation({
    mutationFn: (change: () => Promise<void>) => change(),
    onSettled: () => queryClient.invalidateQueries({ queryKey: pushKey }),
  });
  const set = (on: boolean, publicKey: string) => {
    if (!on) return mutate(turnOff);
    const asked = Notification.requestPermission();
    mutate(() => turnOn(publicKey, asked));
  };
  return { set, isPending, error };
}
