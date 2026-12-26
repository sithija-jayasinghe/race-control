import { demoRecordingSchema, type Approval } from '@race-control/shared';
import { QueryClient, QueryClientProvider, useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { LiveTrack, PitLane, useTrack } from '@/components/live-track';
import { StatusCounts, countByStatus } from '@/components/status-counts';
import { Wordmark } from '@/components/wordmark';
import { DEMO_TEAM_ID, DemoRace } from '@/demo/race';
import recording from '@/demo/race.json';
import { approvalsKey, waitingApprovals, type Decide } from '@/lib/approvals';

const TICK_MS = 200;

/** Plays the race, and answers the waiting migration here instead of on the server. */
function useDemoRace(): Decide {
  const queryClient = useQueryClient();
  const [race] = useState(() => new DemoRace(demoRecordingSchema.parse(recording), queryClient));
  useEffect(() => {
    race.start();
    const id = setInterval(() => race.tick(), TICK_MS);
    return () => clearInterval(id);
  }, [race]);

  return useMutation({
    networkMode: 'always',
    mutationFn: ({ approvalId, decision }) => {
      race.answer(decision === 'approve' ? 'approved' : 'denied');
      const approval = queryClient.getQueryData<Approval[]>(approvalsKey(DEMO_TEAM_ID))?.find((a) => a.id === approvalId);
      return approval ? Promise.resolve({ approval, allowRule: null }) : Promise.reject(new Error('the race started again'));
    },
  });
}

function Race() {
  const decide = useDemoRace();
  const { sessions, events, approvals, flags, now, model } = useTrack(DEMO_TEAM_ID, { poll: false });

  return (
    <div className="relative isolate min-h-dvh">
      <header className="fixed inset-x-4 top-4 z-20 flex items-center justify-between gap-3">
        <div className="glass flex h-[38px] items-center gap-3 rounded-xl px-2">
          <Wordmark />
          <span className="broadcast rounded bg-f1 px-1.5 text-xs text-white">Demo</span>
        </div>
        <StatusCounts counts={countByStatus(model.drivers)} className="hidden lg:flex" />
        <Link
          to="/sign-in"
          className="grid h-[38px] shrink-0 place-items-center rounded-xl bg-foreground px-3.5 text-sm font-medium text-background hover:opacity-90"
        >
          <span>
            Set up <span className="max-sm:sr-only">your own</span>
          </span>
        </Link>
      </header>
      <main data-track-pass-through="" className="relative z-10 px-4 pt-20 pb-60 md:pt-[72px] md:pb-6">
        <LiveTrack
          model={model}
          events={events}
          sessions={sessions}
          flags={flags}
          now={now}
          approvalShown={waitingApprovals(approvals).length > 0}
          teamId={DEMO_TEAM_ID}
          connected
          demo
        />
        <PitLane approvals={approvals} teamId={DEMO_TEAM_ID} canDecide demo={decide} />
        <p className="mt-4 text-center text-xs text-muted-foreground md:fixed md:right-4 md:bottom-4 md:mt-0">
          Recorded race, made-up drivers
        </p>
      </main>
    </div>
  );
}

/**
 * The public demo: the simulator's race, replayed in the visitor's browser with the real Pit wall. It has
 * its own cache with fetching switched off, so it needs no account and never asks the server for data.
 */
export function DemoPage() {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { enabled: false } } }));
  return (
    <QueryClientProvider client={queryClient}>
      <Race />
    </QueryClientProvider>
  );
}
