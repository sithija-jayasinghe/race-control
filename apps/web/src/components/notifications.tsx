import type { CSSProperties } from 'react';
import { Panel } from '@/components/panel';
import { ApiError } from '@/lib/api';
import { usePushDevice, useSetPush, type PushState } from '@/lib/push';
import { cn } from '@/lib/utils';
import { primaryButton } from '@/pages/sign-in';

const BLUE_KERB = { '--kerb': 'var(--flag-blue)' } as CSSProperties;

function errorText(error: unknown): string {
  if (error instanceof ApiError && error.code === 'too_many_devices') return 'You have 10 devices on already. Turn one off first.';
  if (error instanceof ApiError && error.code === 'unknown_push_service') return "Race Control doesn't know this browser's notification service yet.";
  return "That didn't work. Try again.";
}

/** What to do first, when this browser won't ask for permission. */
const BLOCKERS: Partial<Record<PushState, { title: string; steps: string }>> = {
  'home-screen': {
    title: 'Add Race Control to your Home Screen first',
    steps: 'iPhone and iPad only allow notifications from there. In Safari, tap Share, then Add to Home Screen, and open it from the new icon.',
  },
  blocked: {
    title: 'Blocked by this browser',
    steps: "Allow notifications for this site in the browser's settings, then come back.",
  },
};

/** The switch on the Settings page. Nothing is shown when the server or the browser can't send any. */
export function NotificationsPanel() {
  const device = usePushDevice();
  const { set, isPending, error } = useSetPush();
  const { publicKey, state } = device.data ?? {};
  if (!publicKey || !state) return null;

  const blocker = BLOCKERS[state];
  const on = state === 'on';
  return (
    <Panel title="Notifications">
      {blocker ? (
        <div className="space-y-1 p-4">
          <p className={cn('text-sm', state === 'blocked' && 'text-flag-yellow')}>{blocker.title}</p>
          <p className="text-xs text-muted-foreground">{blocker.steps}</p>
        </div>
      ) : (
        <div className="space-y-2 p-4">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p id="push-label" className="text-sm">
                On this device
              </p>
              <p id="push-note" className="text-xs text-muted-foreground">
                {on ? "You'll hear when an agent needs your OK." : 'You only see approvals with Race Control open.'}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={on}
              aria-labelledby="push-label"
              aria-describedby="push-note"
              disabled={isPending}
              onClick={() => set(!on, publicKey)}
              className={cn(
                'relative h-7 w-12 shrink-0 rounded-full bg-muted-foreground/40 transition-colors disabled:opacity-60',
                on && 'bg-flag-green',
              )}
            >
              <span
                aria-hidden="true"
                className={cn('absolute top-1 left-1 size-5 rounded-full bg-white shadow transition-transform', on && 'translate-x-5')}
              />
            </button>
          </div>
          {error && (
            <p role="alert" className="text-sm text-flag-red">
              {errorText(error)}
            </p>
          )}
        </div>
      )}
    </Panel>
  );
}

/** Offers notifications on the Approvals page, until they're on. */
export function NotifyStrip() {
  const device = usePushDevice();
  const { set, isPending, error } = useSetPush();
  const { publicKey, state } = device.data ?? {};
  if (!publicKey || !state || state === 'on' || state === 'blocked') return null;

  return (
    <section aria-label="Notifications" className="glass overflow-hidden rounded-xl">
      <div className="kerb" style={BLUE_KERB} aria-hidden="true" />
      <div className="flex items-center gap-3 px-4 py-3">
        <p className="min-w-0 flex-1 text-sm">
          Hear from the pit lane when this page is closed
          {state === 'home-screen' && <span className="mt-1 block text-xs text-muted-foreground">{BLOCKERS['home-screen']!.steps}</span>}
          {error && (
            <span role="alert" className="mt-1 block text-flag-red">
              {errorText(error)}
            </span>
          )}
        </p>
        {state === 'off' && (
          <button
            type="button"
            className={cn(primaryButton, 'h-10 w-auto shrink-0 px-4')}
            disabled={isPending}
            onClick={() => set(true, publicKey)}
          >
            Notify me
          </button>
        )}
      </div>
    </section>
  );
}
