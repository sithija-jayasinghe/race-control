import type { Agent, EventDecision, SessionStatus } from '@race-control/shared';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.ts';
import { events, sessions } from '../../db/schema.ts';
import type { RepoContext } from '../../lib/repo.ts';
import { storable } from '../../lib/storable.ts';

/** The agent's own name for a session. Two agent apps may use the same id. */
export type AgentSession = { agent: Agent; agentSessionId: string };

/** The repo a session last said it was in, if it has started. */
export async function findSessionRepo(db: DbOrTx, teamId: string, { agent, agentSessionId }: AgentSession): Promise<RepoContext | null> {
  const [row] = await db
    .select({ key: sessions.repoKey, name: sessions.repoName, root: sessions.repoRoot })
    .from(sessions)
    .where(and(eq(sessions.teamId, teamId), eq(sessions.agent, agent), eq(sessions.agentSessionId, agentSessionId)))
    .limit(1);
  return row?.key && row.name ? { key: row.key, name: row.name, root: row.root } : null;
}

/**
 * Creates the session on its first event, or updates it. Sessions are keyed by the agent app and
 * its own session id within the token's team, so the same id in another team or app is a different session.
 *
 * `repoUpdate` events (session start, changing folder) say which repo the session is in now. Other events
 * only fill it in when the session has none.
 */
export async function upsertSession(
  db: DbOrTx,
  values: AgentSession & {
    teamId: string;
    userId: string;
    cwd: string | null;
    repo: RepoContext | null;
    repoUpdate: boolean;
    status: SessionStatus;
    ended: boolean;
    now: Date;
  },
): Promise<string> {
  const [row] = await db
    .insert(sessions)
    .values({
      teamId: values.teamId,
      userId: values.userId,
      agent: values.agent,
      agentSessionId: values.agentSessionId,
      cwd: values.cwd,
      repoName: values.repo?.name ?? null,
      repoKey: values.repo?.key ?? null,
      repoRoot: values.repo?.root ?? null,
      status: values.status,
      startedAt: values.now,
      endedAt: values.ended ? values.now : null,
      lastEventAt: values.now,
    })
    .onConflictDoUpdate({
      target: [sessions.teamId, sessions.agent, sessions.agentSessionId],
      set: {
        status: values.status,
        lastEventAt: values.now,
        endedAt: values.ended ? values.now : null,
        cwd: sql`coalesce(${values.cwd}, ${sessions.cwd})`,
        ...(values.repoUpdate && values.repo
          ? { repoName: values.repo.name, repoKey: values.repo.key, repoRoot: values.repo.root }
          : {
              repoName: sql`coalesce(${sessions.repoName}, ${values.repo?.name ?? null})`,
              repoKey: sql`coalesce(${sessions.repoKey}, ${values.repo?.key ?? null})`,
            }),
      },
    })
    .returning({ id: sessions.id });
  if (!row) throw new Error('session upsert returned nothing');
  return row.id;
}

/** What was decided about a tool call before it ran, and the files it was expected to write. */
export async function findToolCall(db: DbOrTx, teamId: string, { agent, agentSessionId }: AgentSession, toolUseId: string) {
  const [row] = await db
    .select({ decision: events.decision, writes: sql<string[] | null>`${events.payloadRedacted} -> 'writes'` })
    .from(events)
    .innerJoin(sessions, and(eq(sessions.teamId, events.teamId), eq(sessions.id, events.sessionId)))
    .where(
      and(
        eq(events.teamId, teamId),
        eq(sessions.teamId, teamId),
        eq(sessions.agent, agent),
        eq(sessions.agentSessionId, agentSessionId),
        eq(events.type, 'PreToolUse'),
        sql`${events.payloadRedacted} ->> 'tool_use_id' = ${toolUseId}`,
      ),
    )
    .orderBy(desc(events.createdAt))
    .limit(1);
  return row;
}

export async function insertEvent(
  db: DbOrTx,
  values: {
    teamId: string;
    sessionId: string;
    type: string;
    toolName: string | null;
    target: string | null;
    repoKey: string | null;
    summary: string;
    payloadRedacted: Record<string, unknown>;
    decision: EventDecision;
    createdAt: Date;
  },
) {
  // Shortening text may have cut an emoji in half.
  const payloadRedacted = storable(values.payloadRedacted);
  const [row] = await db.insert(events).values({ ...values, payloadRedacted }).returning({ id: events.id });
  if (!row) throw new Error('event insert returned nothing');
  return row.id;
}
