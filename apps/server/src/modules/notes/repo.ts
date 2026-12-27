import type { Agent } from '@race-control/shared';
import { and, count, desc, eq, gt, lte } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.ts';
import { memberships, notes, teams, users } from '../../db/schema.ts';

/** Safety cap on one read. The limit per person keeps teams far below it. */
const MAX_NOTES = 1000;

const columns = {
  id: notes.id,
  userId: notes.userId,
  userEmail: users.email,
  userName: users.name,
  agent: notes.agent,
  repoKey: notes.repoKey,
  paths: notes.paths,
  text: notes.text,
  createdAt: notes.createdAt,
  expiresAt: notes.expiresAt,
};

export async function notesEnabled(db: DbOrTx, teamId: string): Promise<boolean> {
  const [row] = await db.select({ enabled: teams.notesEnabled }).from(teams).where(eq(teams.id, teamId));
  return row?.enabled ?? false;
}

export async function setNotesEnabled(db: DbOrTx, teamId: string, enabled: boolean) {
  await db.update(teams).set({ notesEnabled: enabled }).where(eq(teams.id, teamId));
}

/** A team's notes that haven't expired, newest first, optionally in one repo. */
export async function listNotes(db: DbOrTx, teamId: string, now: Date, repoKey?: string) {
  return db
    .select(columns)
    .from(notes)
    .innerJoin(users, eq(users.id, notes.userId))
    .where(and(eq(notes.teamId, teamId), gt(notes.expiresAt, now), repoKey === undefined ? undefined : eq(notes.repoKey, repoKey)))
    .orderBy(desc(notes.createdAt), desc(notes.id))
    .limit(MAX_NOTES);
}
export type NoteRow = Awaited<ReturnType<typeof listNotes>>[number];

export async function findNote(db: DbOrTx, teamId: string, noteId: string): Promise<NoteRow | null> {
  const [row] = await db
    .select(columns)
    .from(notes)
    .innerJoin(users, eq(users.id, notes.userId))
    .where(and(eq(notes.teamId, teamId), eq(notes.id, noteId)));
  return row ?? null;
}

/** Holds the person's membership until the transaction ends, so two agents can't both take the last place. */
export async function lockMember(db: DbOrTx, teamId: string, userId: string) {
  await db
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(and(eq(memberships.teamId, teamId), eq(memberships.userId, userId)))
    .for('update');
}

export async function countNotes(db: DbOrTx, teamId: string, userId: string, now: Date): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(notes)
    .where(and(eq(notes.teamId, teamId), eq(notes.userId, userId), gt(notes.expiresAt, now)));
  return row?.n ?? 0;
}

export async function insertNote(
  db: DbOrTx,
  values: { teamId: string; userId: string; agent: Agent | null; repoKey: string; paths: string[]; text: string; createdAt: Date; expiresAt: Date },
): Promise<string> {
  const [row] = await db.insert(notes).values(values).returning({ id: notes.id });
  if (!row) throw new Error('note insert returned nothing');
  return row.id;
}

/** Deletes one note, only the person's own when `userId` is given. */
export async function deleteNote(db: DbOrTx, teamId: string, noteId: string, userId?: string): Promise<boolean> {
  const rows = await db
    .delete(notes)
    .where(and(eq(notes.teamId, teamId), eq(notes.id, noteId), userId === undefined ? undefined : eq(notes.userId, userId)))
    .returning({ id: notes.id });
  return rows.length > 0;
}

export async function deleteExpiredNotes(db: DbOrTx, teamId: string, now: Date) {
  await db.delete(notes).where(and(eq(notes.teamId, teamId), lte(notes.expiresAt, now)));
}
