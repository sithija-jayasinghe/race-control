import type { Agent } from '@race-control/shared';
import { and, count, desc, eq, gt, inArray, lte } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.ts';
import { claims, teams, users } from '../../db/schema.ts';

/** Safety cap on one read. The limit per person keeps teams far below it. */
const MAX_CLAIMS = 1000;

const columns = {
  id: claims.id,
  userId: claims.userId,
  userEmail: users.email,
  userName: users.name,
  agent: claims.agent,
  sessionId: claims.sessionId,
  repoKey: claims.repoKey,
  path: claims.path,
  createdAt: claims.createdAt,
  expiresAt: claims.expiresAt,
};

/** A team's claims that haven't ended, latest to end first, optionally in one repo. None while they're turned off. */
export async function listClaims(db: DbOrTx, teamId: string, now: Date, repoKey?: string) {
  return db
    .select(columns)
    .from(claims)
    .innerJoin(users, eq(users.id, claims.userId))
    .innerJoin(teams, eq(teams.id, claims.teamId))
    .where(
      and(
        eq(claims.teamId, teamId),
        eq(teams.notesEnabled, true),
        gt(claims.expiresAt, now),
        repoKey === undefined ? undefined : eq(claims.repoKey, repoKey),
      ),
    )
    .orderBy(desc(claims.expiresAt), claims.path)
    .limit(MAX_CLAIMS);
}
export type ClaimRow = Awaited<ReturnType<typeof listClaims>>[number];

/** Lets one claim through at a time per team, so two agents can't both get a file. Null while they're turned off. */
export async function lockClaims(db: DbOrTx, teamId: string): Promise<boolean> {
  const [row] = await db.select({ enabled: teams.notesEnabled }).from(teams).where(eq(teams.id, teamId)).for('no key update');
  return row?.enabled ?? false;
}

export async function countClaims(db: DbOrTx, teamId: string, userId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(claims)
    .where(and(eq(claims.teamId, teamId), eq(claims.userId, userId)));
  return row?.n ?? 0;
}

type Claimed = { agent: Agent | null; callId: string; expiresAt: Date };

export async function insertClaims(db: DbOrTx, rows: Array<Claimed & { teamId: string; userId: string; repoKey: string; path: string; createdAt: Date }>) {
  if (rows.length > 0) await db.insert(claims).values(rows);
}

/** Starts claims again from now. Whoever asked holds them, so the session is unknown until its hook says. */
export async function renewClaims(db: DbOrTx, teamId: string, ids: string[], values: Claimed) {
  if (ids.length === 0) return;
  await db.update(claims).set({ ...values, sessionId: null }).where(and(eq(claims.teamId, teamId), inArray(claims.id, ids)));
}

export async function deleteEndedClaims(db: DbOrTx, teamId: string, now: Date) {
  await db.delete(claims).where(and(eq(claims.teamId, teamId), lte(claims.expiresAt, now)));
}

export async function findClaimOwner(db: DbOrTx, teamId: string, claimId: string): Promise<string | null> {
  const [row] = await db.select({ userId: claims.userId }).from(claims).where(and(eq(claims.teamId, teamId), eq(claims.id, claimId)));
  return row?.userId ?? null;
}

export async function deleteClaim(db: DbOrTx, teamId: string, claimId: string): Promise<boolean> {
  const rows = await db.delete(claims).where(and(eq(claims.teamId, teamId), eq(claims.id, claimId))).returning({ id: claims.id });
  return rows.length > 0;
}

/** Ends a person's own claims on exactly these paths. Returns the paths that were claimed. */
export async function deleteOwnClaims(db: DbOrTx, teamId: string, userId: string, repoKey: string, paths: string[], now: Date): Promise<string[]> {
  if (paths.length === 0) return [];
  const rows = await db
    .delete(claims)
    .where(and(eq(claims.teamId, teamId), eq(claims.userId, userId), eq(claims.repoKey, repoKey), inArray(claims.path, paths), gt(claims.expiresAt, now)))
    .returning({ path: claims.path });
  return rows.map((row) => row.path);
}

/** Notes which session made a person's claims. */
export async function linkClaims(db: DbOrTx, teamId: string, userId: string, callId: string, sessionId: string) {
  await db
    .update(claims)
    .set({ sessionId })
    .where(and(eq(claims.teamId, teamId), eq(claims.userId, userId), eq(claims.callId, callId)));
}
