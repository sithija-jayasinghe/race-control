import type { AgentSession, TeamNotes } from '@race-control/shared';
import { Check, Lock } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { AppShell } from '@/components/app-shell';
import { LightsOut } from '@/components/lights-out';
import { LiveBadge } from '@/components/live-badge';
import { LiveTrack, PitLane, SessionsPanel, useTrack } from '@/components/live-track';
import { NotesPanel, type NotesViewer } from '@/components/notes-panel';
import { countByStatus } from '@/components/status-counts';
import { useNotes } from '@/lib/notes';
import { waitingApprovals } from '@/lib/approvals';
import { useTokens } from '@/lib/tokens';
import { cn } from '@/lib/utils';
import { useTeamContext } from '@/routes';

function Step({
  number,
  done,
  locked,
  title,
  children,
}: {
  number: number;
  done?: boolean;
  locked?: boolean;
  title: string;
  children: ReactNode;
}) {
  return (
    <li className={cn('flex gap-4 border-t border-white/5 px-5 py-4 first:border-t-0', locked && 'opacity-60')}>
      <span
        className={cn(
          'broadcast grid size-8 shrink-0 place-items-center rounded-full border border-glass-line text-sm tracking-normal',
          done && 'border-flag-green bg-flag-green/15 text-flag-green',
        )}
      >
        {done ? <Check className="size-4" aria-label="Done" /> : locked ? <Lock className="size-3.5" aria-hidden="true" /> : number}
      </span>
      <span className="min-w-0 flex-1 space-y-1">
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-sm text-muted-foreground">{children}</span>
      </span>
    </li>
  );
}

/** Before any agent is on track: the steps to connect, and the team's notes and past sessions. */
function EmptyTrack({ sessions, notes, now, viewer }: { sessions: AgentSession[]; notes?: TeamNotes; now: number; viewer: NotesViewer }) {
  const { me, team } = useTeamContext();
  const tokens = useTokens(team.id);
  const hasToken = (tokens.data ?? []).some((t) => t.userId === me.user.id);
  const connected = sessions.some((s) => s.userId === me.user.id);

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-10rem)] max-w-xl flex-col justify-center gap-6 py-6">
      <div className="space-y-2 text-center">
        <p className="broadcast text-sm text-f1">Pit wall</p>
        <h1 className="broadcast text-4xl sm:text-5xl">No cars on track</h1>
        <p className="text-muted-foreground">
          {sessions.length > 0 ? 'Agents appear here the moment they start working.' : 'Connect an agent and it shows up here, live.'}
        </p>
      </div>

      {!connected && <ConnectSteps hasToken={hasToken} teamId={team.id} />}

      <NotesPanel teamId={team.id} data={notes} now={now} viewer={viewer} hideEmpty />

      {sessions.length > 0 && <SessionsPanel sessions={sessions} title="Recent sessions" />}

      <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm">
        <Link to="/demo" className="text-foreground underline underline-offset-4">
          Watch a demo race
        </Link>
        {team.role === 'lead' && (
          <Link to={`/t/${team.id}/team`} className="text-muted-foreground hover:text-foreground">
            Invite your team
          </Link>
        )}
      </div>
    </div>
  );
}

function ConnectSteps({ hasToken, teamId }: { hasToken: boolean; teamId: string }) {
  return (
    <ol aria-label="Connect your agent" className="glass overflow-hidden rounded-xl">
      <Step number={1} done={hasToken} title="Create an agent token">
        {hasToken ? (
          'Done. Make one for each machine you use.'
        ) : (
          <>
            One per machine, in{' '}
            <Link to={`/t/${teamId}/settings`} className="text-foreground underline underline-offset-2">
              Settings
            </Link>
            .
          </>
        )}
      </Step>
      <Step number={2} title="Add Race Control to your agent">
        Copy the settings for Claude Code, Codex or OpenCode from{' '}
        <Link to={`/t/${teamId}/settings#connect`} className="text-foreground underline underline-offset-2">
          Connect your agent
        </Link>{' '}
        into your project.
      </Step>
      <Step number={3} title="Start a coding session">
        Your agent appears here within seconds of its first action.
      </Step>
    </ol>
  );
}

export function PitWallPage() {
  const { me, team, live } = useTeamContext();
  const { sessions, events, approvals, flags, now, model } = useTrack(team.id, { poll: live !== 'live' });
  const notes = useNotes(team.id, { poll: live !== 'live' }).data;
  const viewer = { userId: me.user.id, isLead: team.role === 'lead' };
  const onTrack = model.drivers.length > 0;

  return (
    <>
      <LightsOut />
      <AppShell
        team={team}
        teams={me.teams}
        active="pit-wall"
        userEmail={me.user.email}
        counts={onTrack ? countByStatus(model.drivers) : undefined}
        scene={onTrack ? null : undefined}
        actions={<LiveBadge status={live} className="hidden sm:inline-flex" />}
      >
        {onTrack ? (
          <LiveTrack
            model={model}
            events={events}
            sessions={sessions}
            flags={flags}
            now={now}
            approvalShown={waitingApprovals(approvals).length > 0}
            teamId={team.id}
            notes={notes}
            viewer={viewer}
            connected={sessions.some((s) => s.userId === me.user.id)}
          />
        ) : (
          <EmptyTrack sessions={sessions} notes={notes} now={now} viewer={viewer} />
        )}
        <PitLane approvals={approvals} teamId={team.id} canDecide={team.role === 'lead'} />
      </AppShell>
    </>
  );
}
