import { NOTE_MAX_LENGTH, type Agent, type Note, type TeamNotes } from '@race-control/shared';
import type { AppDeps } from '../../app.ts';
import { hideHomes, redactSecrets } from '../../lib/redact.ts';
import { repoNameFromKey } from '../../lib/repo.ts';
import { storable } from '../../lib/storable.ts';
import { listClaims } from '../claims/repo.ts';
import { serializeClaim } from '../claims/service.ts';
import * as repo from './repo.ts';
import type { NoteRow } from './repo.ts';

type Deps = Pick<AppDeps, 'db' | 'now' | 'bus'>;

/** Notes are about work going on now, so they don't outlive the day. */
export const NOTE_LIFETIME_MS = 24 * 60 * 60 * 1000;
/** Notes one person's agents may have up at once. */
export const MAX_NOTES_PER_PERSON = 20;

/**
 * Characters nobody can see. Joiners stay after a letter, mark or emoji outside ASCII: Sinhala and other
 * scripts spell with them, and secrets are ASCII.
 */
const UNSEEN =
  /(?![\u200C\u200D])\p{Cf}|(?<!(?![\0-\x7F])[\p{L}\p{M}\p{Extended_Pictographic}])[\u200C\u200D]|(?<=[\0-\x7F])[\uFE00-\uFE0F]|[\u{E0100}-\u{E01EF}]/gu;

/**
 * What may be stored of an agent's note: no secrets, no usernames in paths, on one line, and without
 * characters nobody can see (control, direction and tag characters), which could hide text from a lead.
 */
export function cleanNoteText(text: string): string {
  // Unseen characters go first, or one inside a secret would hide it from redaction. Line breaks go after:
  // a private key spans lines.
  const seen = text.replace(UNSEEN, '');
  const clean = hideHomes(redactSecrets(seen))
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/ +/g, ' ')
    .trim();
  // `[REDACTED]` can be longer than what it replaced.
  return storable(clean.slice(0, NOTE_MAX_LENGTH + 100).replace(/\p{Cs}$/u, ''));
}

export function serializeNote({ repoKey, ...row }: NoteRow): Note {
  return {
    ...row,
    repoName: repoNameFromKey(repoKey),
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  };
}

export async function getTeamNotes(deps: Deps, teamId: string): Promise<TeamNotes> {
  if (!(await repo.notesEnabled(deps.db, teamId))) return { enabled: false, notes: [], claims: [] };
  const now = deps.now();
  const [notes, claims] = await Promise.all([repo.listNotes(deps.db, teamId, now), listClaims(deps.db, teamId, now)]);
  return { enabled: true, notes: notes.map(serializeNote), claims: claims.map(serializeClaim) };
}

export async function changeNotesEnabled(deps: Deps, teamId: string, enabled: boolean) {
  await repo.setNotesEnabled(deps.db, teamId, enabled);
  deps.bus.publish(teamId, { type: 'notes_changed' });
}

/** Removes a note, only the person's own when `userId` is given. */
export async function removeNote(deps: Deps, teamId: string, noteId: string, userId?: string): Promise<boolean> {
  const removed = await repo.deleteNote(deps.db, teamId, noteId, userId);
  if (removed) deps.bus.publish(teamId, { type: 'notes_changed' });
  return removed;
}

/** Saves an agent's note, already placed in a repo, and shows it to the team. */
export async function postNote(
  deps: Deps,
  author: { teamId: string; userId: string; agent: Agent | null },
  note: { repoKey: string; paths: string[]; text: string },
): Promise<NoteRow | 'off' | 'empty' | 'too_many'> {
  const text = cleanNoteText(note.text);
  if (!text) return 'empty';
  const now = deps.now();
  const saved = await deps.db.transaction(async (tx) => {
    if (!(await repo.notesEnabled(tx, author.teamId))) return 'off';
    await repo.lockMember(tx, author.teamId, author.userId);
    if ((await repo.countNotes(tx, author.teamId, author.userId, now)) >= MAX_NOTES_PER_PERSON) return 'too_many';
    await repo.deleteExpiredNotes(tx, author.teamId, now);
    const id = await repo.insertNote(tx, { ...author, ...note, text, createdAt: now, expiresAt: new Date(now.getTime() + NOTE_LIFETIME_MS) });
    const row = await repo.findNote(tx, author.teamId, id);
    if (!row) throw new Error('note missing after insert');
    return row;
  });
  if (typeof saved !== 'string') deps.bus.publish(author.teamId, { type: 'note', note: serializeNote(saved) });
  return saved;
}
