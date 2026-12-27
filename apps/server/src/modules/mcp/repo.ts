import { and, eq, gte, isNotNull } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.ts';
import { events, sessions } from '../../db/schema.ts';

/** The repos a person's own agents have been active in since `since`. */
export async function activeRepoKeys(db: DbOrTx, teamId: string, userId: string, since: Date): Promise<string[]> {
  const rows = await db
    .selectDistinct({ repoKey: sessions.repoKey })
    .from(sessions)
    .where(and(eq(sessions.teamId, teamId), eq(sessions.userId, userId), isNotNull(sessions.repoKey), gte(sessions.lastEventAt, since)));
  return rows.flatMap((row) => row.repoKey ?? []);
}

/** The top folders (home hidden) a person's own agents have used for a repo. */
export async function repoRoots(db: DbOrTx, teamId: string, userId: string, repoKey: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ root: sessions.repoRoot })
    .from(sessions)
    .where(and(eq(sessions.teamId, teamId), eq(sessions.userId, userId), eq(sessions.repoKey, repoKey), isNotNull(sessions.repoRoot)));
  return rows.flatMap((row) => row.root ?? []);
}

/** Whether any agent on the team has ever reported activity in a repo. */
export async function isKnownRepo(db: DbOrTx, teamId: string, repoKey: string): Promise<boolean> {
  const inTeam = and(eq(sessions.teamId, teamId), eq(sessions.repoKey, repoKey));
  if ((await db.select({ id: sessions.id }).from(sessions).where(inTeam).limit(1)).length > 0) return true;
  // An agent can `cd` into a repo its session didn't start in.
  const found = await db
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.teamId, teamId), eq(events.repoKey, repoKey)))
    .limit(1);
  return found.length > 0;
}
