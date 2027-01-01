import { AGENT_NAMES, type AgentSession, type Approval, type LiveEvent, type TeamNotes, type YellowFlag } from '@race-control/shared';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { ApprovalCard } from '@/components/approval-card';
import { Panel } from '@/components/panel';
import { NotesPanel, noteCode, type NotesViewer } from '@/components/notes-panel';
import { RaceControlBanner } from '@/components/race-control-banner';
import { StatusFlag } from '@/components/status-flag';
import { TeamRadioCard } from '@/components/team-radio-card';
import { TimingTower } from '@/components/timing-tower';
import { TrackMap } from '@/components/track-map';
import { useApprovals, waitingApprovals, type Decide } from '@/lib/approvals';
import { activeFlags, overlapKey, useFlags } from '@/lib/flags';
import { RADIO_SHOW_MS, changedQuote, radioQuote, useChangedHeard, useClaimsHeard, useTeamRadio } from '@/lib/radio';
import { useSessions, useTeamEvents } from '@/lib/sessions';
import { timeAgo } from '@/lib/time';
import { buildTrackModel, driverCodes, type TrackDriver, type TrackModel } from '@/lib/track-model';
import { cn } from '@/lib/utils';

const NONE: never[] = [];

function SessionRow({ session }: { session: AgentSession }) {
  const who = session.userName ?? session.userEmail;
  const status = session.status === 'active' ? 'working' : 'idle';
  return (
    <li className="flex items-center gap-3 border-t border-white/5 px-4 py-3 first:border-t-0">
      {session.status === 'ended' ? (
        <span className="w-[86px] shrink-0 text-sm text-muted-foreground">Ended</span>
      ) : (
        <StatusFlag status={status} className="w-[86px] shrink-0" />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">
          {who}
          {session.repoName && <span className="text-muted-foreground"> · {session.repoName}</span>}
        </span>
        {session.lastAction && (
          <span className="block truncate font-mono text-xs text-muted-foreground">{session.lastAction}</span>
        )}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground">{timeAgo(session.lastEventAt)}</span>
    </li>
  );
}

export function SessionsPanel({ sessions, title }: { sessions: AgentSession[]; title: string }) {
  return (
    <Panel title={title} aside={<span className="font-mono text-[11px] text-muted-foreground">{sessions.length}</span>}>
      <ul aria-label="Sessions">
        {sessions.map((session) => (
          <SessionRow key={session.id} session={session} />
        ))}
      </ul>
    </Panel>
  );
}

/** The selected driver's details and live command stream. */
function DriverPanel({
  driver,
  events,
  teamId,
  demo,
  onClose,
}: {
  driver: TrackDriver;
  events: LiveEvent[];
  teamId: string;
  demo: boolean;
  onClose: () => void;
}) {
  const stream = events.filter((e) => e.sessionId === driver.sessionId && e.type !== 'PostToolUse').slice(-24);
  return (
    <aside
      aria-label={`${driver.name}'s agent`}
      className="glass flex max-h-[calc(100dvh-7rem)] w-full flex-col gap-3 rounded-2xl p-4 md:w-[340px]"
    >
      <div className="flex items-center gap-3">
        <span className="broadcast grid size-10 place-items-center rounded-full bg-white/[0.06] text-sm tracking-normal">{driver.code}</span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-medium">{driver.name}</h2>
          <p className="truncate font-mono text-xs text-muted-foreground">
            {AGENT_NAMES[driver.agent]}
            {driver.repo && ` · ${driver.repo}`}
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg px-2 py-1 text-muted-foreground hover:text-foreground">
          ×
        </button>
      </div>
      <div className="rounded-xl border border-glass-line bg-white/[0.03] p-3 text-sm">
        <StatusFlag status={driver.status} />
        {driver.lastAction && <p className="mt-1.5 truncate font-mono text-xs">{driver.lastAction}</p>}
      </div>
      {!demo && (
        <Link to={`/t/${teamId}/sessions/${driver.sessionId}`} className="text-sm text-muted-foreground hover:text-foreground">
          Open full timeline →
        </Link>
      )}
      <ol aria-label="Live commands" className="min-h-0 flex-1 overflow-y-auto font-mono text-xs leading-relaxed text-muted-foreground">
        {stream.length === 0 && <li>Waiting for the next action…</li>}
        {stream.map((e) => (
          <li key={e.id} className={cn('truncate', e.type === 'PostToolUseFailure' && 'text-flag-red')}>
            <span className="mr-2 text-muted-foreground/60">{new Date(e.createdAt).toLocaleTimeString([], { hour12: false })}</span>
            {e.summary}
          </li>
        ))}
      </ol>
    </aside>
  );
}

const MAX_BANNERS = 3;
/** How long a Track limits banner stays up. */
const LIMITS_SHOW_MS = 30 * 60 * 1000;

/** "NIM & KAS", "NIM, KAS & AMA": tower codes for drivers on track, short names for the rest. */
function flagMessage(flag: YellowFlag, drivers: TrackDriver[]): string {
  const codes = flag.drivers.map(
    (d) => drivers.find((t) => t.sessionId === d.sessionId)?.code ?? driverCodes([d.userName ?? d.userEmail])[0]!,
  );
  const names = codes.length > 1 ? `${codes.slice(0, -1).join(', ')} & ${codes.at(-1)}` : codes.join('');
  return `${names} · ${flag.repoName}`;
}

type Banner = { key: string; status: 'yellow' | 'limits'; message: string; detail: string };

/** Rules that agents got past in the last half hour, newest first. */
function limitBanners(events: LiveEvent[], sessions: AgentSession[], drivers: TrackDriver[], now: number): Banner[] {
  return events
    .filter((e) => e.missed?.length && Date.parse(e.createdAt) + LIMITS_SHOW_MS > now)
    .reverse()
    .flatMap((e) => {
      const session = sessions.find((s) => s.id === e.sessionId);
      const code =
        drivers.find((d) => d.sessionId === e.sessionId)?.code ??
        (session ? driverCodes([session.userName ?? session.userEmail])[0]! : 'Agent');
      return e.missed!.map(({ rule, file }) => ({ key: `${e.id}:${rule}`, status: 'limits' as const, message: `${code} · ${rule}`, detail: file }));
    });
}

/** Race Control banners: rules an agent got past, then yellow flags. A dismissed flag returns on a new overlap. */
function Banners({ banners }: { banners: Banner[] }) {
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const shown = banners.filter((b) => !dismissed.has(b.key));
  if (shown.length === 0) return null;
  return (
    <div data-track-pass-through="" aria-label="Race Control" role="region" className="flex min-w-0 flex-1 flex-col items-center gap-2">
      {shown.slice(0, MAX_BANNERS).map(({ key, ...banner }) => (
        <RaceControlBanner key={key} {...banner} onDismiss={() => setDismissed((old) => new Set(old).add(key))} />
      ))}
      {shown.length > MAX_BANNERS && (
        <span className="glass rounded-md px-2 py-0.5 text-xs text-muted-foreground">+{shown.length - MAX_BANNERS} more</span>
      )}
    </div>
  );
}

type RadioCall = { id: string; at: number; from: string; to: string; quote: string };

/** Race Control to the agent in a session: the code it has on the tower, or would get. */
function listenerCode(sessionId: string, drivers: TrackDriver[], sessions: AgentSession[]): string {
  const session = sessions.find((s) => s.id === sessionId);
  return drivers.find((d) => d.sessionId === sessionId)?.code ?? (session ? driverCodes([session.userName ?? session.userEmail])[0]! : 'Agent');
}

/** The latest Team Radio message, a heads-up, a claimed or changed file or a note, for a few seconds. */
function RadioMessage({ call, className }: { call: RadioCall | undefined; className?: string }) {
  const [, setExpired] = useState<string>();
  const { id, at = 0 } = call ?? {};
  useEffect(() => {
    if (!id) return;
    // Re-render when it's due to go; the check below decides.
    const timer = setTimeout(() => setExpired(id), Math.max(0, at + RADIO_SHOW_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [id, at]);
  if (!call || call.at + RADIO_SHOW_MS <= Date.now()) return null;
  return (
    <TeamRadioCard
      from={call.from}
      to={call.to}
      quote={call.quote}
      className={cn('fixed inset-x-3 bottom-20 z-20 mx-auto max-w-[360px] md:bottom-6', className)}
    />
  );
}

/** The oldest waiting approval, bottom left. A decided one stays a moment, so the lead sees it land. */
export function PitLane({
  approvals,
  teamId,
  canDecide,
  demo,
}: {
  approvals: Approval[];
  teamId: string;
  canDecide: boolean;
  /** In the public demo: answers the approval there instead of on the server. */
  demo?: Decide;
}) {
  const waiting = waitingApprovals(approvals);
  const current = waiting[0];
  const currentId = current?.id;
  const [lastId, setLastId] = useState<string>();
  useEffect(() => {
    if (currentId) setLastId(currentId);
  }, [currentId]);
  const justSettled = !current && lastId ? approvals.find((a) => a.id === lastId && a.status !== 'pending') : undefined;
  useEffect(() => {
    if (!justSettled) return;
    const id = setTimeout(() => setLastId(undefined), 3000);
    return () => clearTimeout(id);
  }, [justSettled]);

  const shown = current ?? justSettled;
  if (!shown) return null;
  return (
    <ApprovalCard
      key={shown.id}
      approval={shown}
      teamId={teamId}
      canDecide={canDecide}
      moreWaiting={Math.max(0, waiting.length - 1)}
      demo={demo}
      className={cn(
        'fixed inset-x-3 bottom-20 z-30 mx-auto max-w-[360px] md:right-auto md:bottom-6 md:left-[84px] md:mx-0 md:w-[340px]',
        // The demo has no icon rail or tab bar to clear.
        demo && 'bottom-4 md:left-4',
      )}
    />
  );
}

/** Agents on track: the live map behind, the timing tower and the selected driver in front. */
export function LiveTrack({
  model,
  events,
  sessions,
  flags,
  now,
  approvalShown,
  teamId,
  connected,
  notes,
  viewer,
  demo = false,
}: {
  model: TrackModel;
  events: LiveEvent[];
  sessions: AgentSession[];
  flags: YellowFlag[];
  now: number;
  /** The pit lane card takes the bottom of the screen, so Team Radio steps aside on smaller screens. */
  approvalShown: boolean;
  teamId: string;
  /** Whether the person watching has an agent of their own. */
  connected: boolean;
  /** Notes between agents and what they claimed, and who's looking at them. The public demo has neither. */
  notes?: TeamNotes;
  viewer?: NotesViewer;
  /** In the public demo: no links to pages that need an account. */
  demo?: boolean;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  const selected = model.drivers.find((d) => d.id === selectedId);
  const [radio] = useTeamRadio(teamId);
  const [claimHeard] = useClaimsHeard(teamId);
  const [changedHeard] = useChangedHeard(teamId);
  const [note] = notes?.notes ?? [];
  const calls: RadioCall[] = [
    ...(radio
      ? [{ id: radio.eventId, at: Date.parse(radio.createdAt), from: 'RC', to: listenerCode(radio.sessionId, model.drivers, sessions), quote: radioQuote(radio) }]
      : []),
    ...(claimHeard
      ? [
          {
            id: claimHeard.eventId,
            at: Date.parse(claimHeard.createdAt),
            from: 'RC',
            to: listenerCode(claimHeard.sessionId, model.drivers, sessions),
            quote: `${claimHeard.name} claimed ${claimHeard.path}`,
          },
        ]
      : []),
    ...(changedHeard
      ? [
          {
            id: changedHeard.eventId,
            at: Date.parse(changedHeard.createdAt),
            from: 'RC',
            to: listenerCode(changedHeard.sessionId, model.drivers, sessions),
            quote: changedQuote(changedHeard, 'you'),
          },
        ]
      : []),
    ...(note ? [{ id: note.id, at: Date.parse(note.createdAt), from: noteCode(note), to: 'all', quote: note.text }] : []),
  ];
  const latestCall = calls.sort((a, b) => b.at - a.at)[0];
  const banners: Banner[] = [
    ...limitBanners(events, sessions, model.drivers, now),
    ...flags.map((flag) => ({
      key: overlapKey(flag),
      status: 'yellow' as const,
      message: flagMessage(flag, model.drivers),
      detail: flag.target,
    })),
  ];

  return (
    <div data-track-pass-through="" className="flex min-h-[calc(100dvh-7rem)] flex-col gap-4 md:flex-row md:items-start md:justify-between">
      <h1 className="sr-only">Pit wall</h1>
      {/* On phones its parts join the page, so notes come after the banners and the agents. */}
      <div className="flex shrink-0 flex-col gap-2 max-md:contents md:w-[268px]">
        <TimingTower
          drivers={model.drivers}
          selectedId={selectedId}
          onSelect={(d) => setSelectedId((id) => (id === d.id ? undefined : d.id))}
        />
        {!connected && (
          <Link
            to={`/t/${teamId}/settings#connect`}
            className="glass block rounded-xl px-3 py-2 text-sm text-muted-foreground hover:text-foreground"
          >
            Connect your own agent →
          </Link>
        )}
        {viewer && <NotesPanel teamId={teamId} data={notes} now={now} viewer={viewer} className="max-md:order-1" />}
      </div>
      <Banners banners={banners} />
      {selected && <DriverPanel driver={selected} events={events} teamId={teamId} demo={demo} onClose={() => setSelectedId(undefined)} />}
      <div className="md:hidden">
        <SessionsPanel sessions={sessions.filter((s) => s.status !== 'ended')} title="On track" />
      </div>
      <TrackMap model={model} selectedId={selectedId} onSelect={setSelectedId} />
      <RadioMessage call={latestCall} className={approvalShown ? 'max-xl:hidden' : undefined} />
    </div>
  );
}

/** Re-renders every 15 s, so drivers who've gone quiet leave the track without a new event. */
function useNow(intervalMs = 15_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

/** Everything the track draws for one team. `poll` refreshes it while the live channel is down. */
export function useTrack(teamId: string, { poll }: { poll: boolean }) {
  const sessions = useSessions(teamId, { poll }).data ?? NONE;
  const events = useTeamEvents(teamId).data ?? NONE;
  const flags = useFlags(teamId, { poll }).data ?? NONE;
  const approvals = useApprovals(teamId, { poll }).data ?? NONE;
  const now = useNow();
  const flying = useMemo(() => activeFlags(flags, now), [flags, now]);
  const model = useMemo(() => buildTrackModel(sessions, events, now, flying), [sessions, events, now, flying]);
  return { sessions, events, approvals, flags: flying, now, model };
}
