import { CLAIM_LIFETIME_MS, type Claim, type Note, type TeamNotes } from '@race-control/shared';
import { useState } from 'react';
import { Panel } from '@/components/panel';
import { SmallSwitch } from '@/components/small-switch';
import { AGENT_SHORT } from '@/components/timing-tower';
import { current, useDeleteNote, useEndClaim, useSetNotes } from '@/lib/notes';
import { timeAgo, timeLeft } from '@/lib/time';
import { driverCodes } from '@/lib/track-model';
import { cn } from '@/lib/utils';

/** Who's looking: leads remove any note or claim and turn them off, developers remove their own. */
export type NotesViewer = { userId: string; isLead: boolean };

/** The person's code on the timing tower, or the one they'd get. */
export const noteCode = (by: Pick<Note, 'userName' | 'userEmail'>) => driverCodes([by.userName ?? by.userEmail])[0]!;

function Author({ by }: { by: Pick<Note, 'userName' | 'userEmail' | 'agent'> }) {
  const who = by.userName ?? by.userEmail;
  return (
    <span className="w-9 shrink-0" title={who}>
      <span className="sr-only">{who}</span>
      <span aria-hidden="true" className="broadcast block text-sm tracking-normal">
        {noteCode(by)}
      </span>
      {by.agent && <span className="broadcast block text-[10px] text-muted-foreground">{AGENT_SHORT[by.agent]}</span>}
    </span>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="-mt-1.5 -mr-2 size-8 shrink-0 rounded-lg text-muted-foreground hover:text-foreground"
    >
      ×
    </button>
  );
}

/** One path on one line. When it's too long, its folders are cut, so the file's name stays readable. */
function PathLine({ path }: { path: string }) {
  const nameAt = path.lastIndexOf('/');
  return (
    <span title={path} className="flex">
      {nameAt > 0 && <span className="truncate">{path.slice(0, nameAt)}</span>}
      <span className="max-w-full shrink-0 truncate">{path.slice(Math.max(nameAt, 0))}</span>
    </span>
  );
}

/** Paths shown before "+n more". */
const PATHS_SHOWN = 2;

function NotePaths({ paths }: { paths: string[] }) {
  const [all, setAll] = useState(false);
  return (
    <>
      {(all ? paths : paths.slice(0, PATHS_SHOWN)).map((path) => (
        <PathLine key={path} path={path} />
      ))}
      {paths.length > PATHS_SHOWN && (
        <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="py-1 hover:text-foreground">
          {all ? 'Show fewer' : `+${paths.length - PATHS_SHOWN} more`}
        </button>
      )}
    </>
  );
}

function NoteRow({ note, now, onDelete }: { note: Note; now: number; onDelete?: () => void }) {
  return (
    <li className="flex gap-3 border-t border-white/5 px-4 py-3 first:border-t-0">
      <Author by={note} />
      <span className="min-w-0 flex-1 space-y-1">
        <span className="block text-[13px] leading-snug wrap-anywhere">{note.text}</span>
        <span className="block font-mono text-[11px] text-muted-foreground">
          <span className="block truncate">{note.repoName}</span>
          <NotePaths paths={note.paths} />
        </span>
        <span className="block text-[11px] text-muted-foreground">{timeAgo(note.createdAt, now)}</span>
      </span>
      {onDelete && <RemoveButton label={`Delete ${note.userName ?? note.userEmail}'s note: ${note.text.slice(0, 60)}`} onClick={onDelete} />}
    </li>
  );
}

function ClaimRow({ claim, now, onEnd }: { claim: Claim; now: number; onEnd?: () => void }) {
  const left = Math.min(1, (Date.parse(claim.expiresAt) - now) / CLAIM_LIFETIME_MS);
  return (
    <li className="flex gap-3 border-t border-white/5 px-4 py-3 first:border-t-0">
      <Author by={claim} />
      <span className="min-w-0 flex-1">
        <span className="block font-mono text-[11px]">
          <PathLine path={claim.path} />
        </span>
        <span aria-hidden="true" className="mt-2 mb-1 block h-[3px] rounded-full bg-white/10">
          <span className="block h-full rounded-full bg-foreground" style={{ width: `${left * 100}%` }} />
        </span>
        <span className="block truncate text-[11px] text-muted-foreground" title={claim.repoName}>
          Claimed · {timeLeft(claim.expiresAt, now)}
        </span>
      </span>
      {onEnd && <RemoveButton label={`End ${claim.userName ?? claim.userEmail}'s claim on ${claim.path}`} onClick={onEnd} />}
    </li>
  );
}

/** Files the team's agents claimed, and what they told each other in the last day. Only leads see it empty or off, to turn it on or off. */
export function NotesPanel({
  teamId,
  data,
  now,
  viewer,
  hideEmpty = false,
  className,
}: {
  teamId: string;
  data: TeamNotes | undefined;
  now: number;
  viewer: NotesViewer;
  hideEmpty?: boolean;
  className?: string;
}) {
  const remove = useDeleteNote(teamId);
  const end = useEndClaim(teamId);
  const set = useSetNotes(teamId);
  if (!data) return null;
  const notes = current(data.notes, now);
  const claims = current(data.claims, now);
  const empty = notes.length === 0 && claims.length === 0;
  const canRemove = (by: { userId: string }) => viewer.isLead || by.userId === viewer.userId;
  // A lead always sees notes that are off, or there'd be no switch to turn them back on.
  if (empty && (!viewer.isLead || (hideEmpty && data.enabled))) return null;

  return (
    <Panel
      title="Team radio"
      className={cn('shrink-0', className)}
      aside={
        viewer.isLead && (
          <SmallSwitch on={data.enabled} label="Agents can leave notes and claim files" disabled={set.isPending} onClick={() => set.mutate(!data.enabled)} />
        )
      }
    >
      {(remove.isError || end.isError || set.isError) && (
        <p role="alert" className="px-4 pt-3 text-sm text-flag-red">
          That didn't work. Try again.
        </p>
      )}
      {!empty ? (
        <div className="max-h-[36dvh] divide-y divide-white/5 overflow-y-auto">
          {claims.length > 0 && (
            <ul aria-label="Claims">
              {claims.map((claim) => (
                <ClaimRow key={claim.id} claim={claim} now={now} onEnd={canRemove(claim) ? () => end.mutate(claim.id) : undefined} />
              ))}
            </ul>
          )}
          {notes.length > 0 && (
            <ul aria-label="Notes">
              {notes.map((note) => (
                <NoteRow key={note.id} note={note} now={now} onDelete={canRemove(note) ? () => remove.mutate(note.id) : undefined} />
              ))}
            </ul>
          )}
        </div>
      ) : (
        <p className="px-4 py-3 text-[13px] text-muted-foreground">
          {data.enabled ? 'Radio is quiet.' : "Off. Agents can't leave notes or claim files."}
        </p>
      )}
    </Panel>
  );
}
