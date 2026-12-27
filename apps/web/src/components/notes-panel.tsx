import type { Note, TeamNotes } from '@race-control/shared';
import { useState } from 'react';
import { Panel } from '@/components/panel';
import { SmallSwitch } from '@/components/small-switch';
import { AGENT_SHORT } from '@/components/timing-tower';
import { currentNotes, useDeleteNote, useSetNotes } from '@/lib/notes';
import { timeAgo } from '@/lib/time';
import { driverCodes } from '@/lib/track-model';
import { cn } from '@/lib/utils';

/** Who's looking: leads remove any note and turn notes off, developers remove their own. */
export type NotesViewer = { userId: string; isLead: boolean };

/** The person's code on the timing tower, or the one they'd get. */
export const noteCode = (note: Note) => driverCodes([note.userName ?? note.userEmail])[0]!;

/** Paths shown before "+n more". */
const PATHS_SHOWN = 2;

/** One path per line. When it's too long, its folders are cut, so the file's name stays readable. */
function NotePaths({ paths }: { paths: string[] }) {
  const [all, setAll] = useState(false);
  return (
    <>
      {(all ? paths : paths.slice(0, PATHS_SHOWN)).map((path) => {
        const nameAt = path.lastIndexOf('/');
        return (
          <span key={path} title={path} className="flex">
            {nameAt > 0 && <span className="truncate">{path.slice(0, nameAt)}</span>}
            <span className="max-w-full shrink-0 truncate">{path.slice(Math.max(nameAt, 0))}</span>
          </span>
        );
      })}
      {paths.length > PATHS_SHOWN && (
        <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="py-1 hover:text-foreground">
          {all ? 'Show fewer' : `+${paths.length - PATHS_SHOWN} more`}
        </button>
      )}
    </>
  );
}

function NoteRow({ note, now, onDelete }: { note: Note; now: number; onDelete?: () => void }) {
  const who = note.userName ?? note.userEmail;
  return (
    <li className="flex gap-3 border-t border-white/5 px-4 py-3 first:border-t-0">
      <span className="w-9 shrink-0" title={who}>
        <span className="sr-only">{who}</span>
        <span aria-hidden="true" className="broadcast block text-sm tracking-normal">
          {noteCode(note)}
        </span>
        {note.agent && <span className="broadcast block text-[10px] text-muted-foreground">{AGENT_SHORT[note.agent]}</span>}
      </span>
      <span className="min-w-0 flex-1 space-y-1">
        <span className="block text-[13px] leading-snug wrap-anywhere">{note.text}</span>
        <span className="block font-mono text-[11px] text-muted-foreground">
          <span className="block truncate">{note.repoName}</span>
          <NotePaths paths={note.paths} />
        </span>
        <span className="block text-[11px] text-muted-foreground">{timeAgo(note.createdAt, now)}</span>
      </span>
      {onDelete && (
        <button
          type="button"
          onClick={onDelete}
          aria-label={`Delete ${who}'s note: ${note.text.slice(0, 60)}`}
          className="-mt-1.5 -mr-2 size-8 shrink-0 rounded-lg text-muted-foreground hover:text-foreground"
        >
          ×
        </button>
      )}
    </li>
  );
}

/** What the team's agents told each other in the last day. Only leads see it empty or off, to turn it on or off. */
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
  const set = useSetNotes(teamId);
  if (!data) return null;
  const notes = currentNotes(data.notes, now);
  // A lead always sees notes that are off, or there'd be no switch to turn them back on.
  if (notes.length === 0 && (!viewer.isLead || (hideEmpty && data.enabled))) return null;

  return (
    <Panel
      title="Team radio"
      className={cn('shrink-0', className)}
      aside={
        viewer.isLead && (
          <SmallSwitch on={data.enabled} label="Agents can leave notes" disabled={set.isPending} onClick={() => set.mutate(!data.enabled)} />
        )
      }
    >
      {(remove.isError || set.isError) && (
        <p role="alert" className="px-4 pt-3 text-sm text-flag-red">
          That didn't work. Try again.
        </p>
      )}
      {notes.length > 0 ? (
        <ul aria-label="Notes" className="max-h-[36dvh] overflow-y-auto">
          {notes.map((note) => (
            <NoteRow
              key={note.id}
              note={note}
              now={now}
              onDelete={viewer.isLead || note.userId === viewer.userId ? () => remove.mutate(note.id) : undefined}
            />
          ))}
        </ul>
      ) : (
        <p className="px-4 py-3 text-[13px] text-muted-foreground">
          {data.enabled ? 'Radio is quiet.' : "Notes are off. Agents can't leave or read them."}
        </p>
      )}
    </Panel>
  );
}
