import { randomUUID } from 'node:crypto';
import { CLAIM_LIFETIME_MS, type Agent, type Claim } from '@race-control/shared';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { AppDeps } from '../../app.ts';
import type { DbOrTx } from '../../db/client.ts';
import { events } from '../../db/schema.ts';
import { repoNameFromKey } from '../../lib/repo.ts';
import { isIn, overlaps } from '../../lib/repo-paths.ts';
import { ago, agentName, radioName, radioPath } from '../radio/service.ts';
import * as repo from './repo.ts';
import type { ClaimRow } from './repo.ts';

type Deps = Pick<AppDeps, 'db' | 'now' | 'bus'>;

/** Files and folders one person's agents may hold at once. */
export const MAX_CLAIMS_PER_PERSON = 10;

export function serializeClaim({ repoKey, sessionId: _, ...row }: ClaimRow): Claim {
  return { ...row, repoName: repoNameFromKey(repoKey), createdAt: row.createdAt.toISOString(), expiresAt: row.expiresAt.toISOString() };
}

export type ClaimResult =
  | { state: 'off' | 'too_many' }
  /** Someone else holds these, so nothing was claimed. */
  | { state: 'taken'; by: ClaimRow[] }
  /** `renewed` were the person's own already. */
  | { state: 'claimed'; callId: string; renewed: string[] };

/** Claims all the paths, or none when someone else holds one, something in it or something around it. */
export async function claimPaths(
  deps: Deps,
  claimer: { teamId: string; userId: string; agent: Agent | null },
  repoKey: string,
  paths: string[],
): Promise<ClaimResult> {
  const { teamId, userId, agent } = claimer;
  const now = deps.now();
  const result = await deps.db.transaction(async (tx): Promise<ClaimResult> => {
    if (!(await repo.lockClaims(tx, teamId))) return { state: 'off' };
    await repo.deleteEndedClaims(tx, teamId, now);
    const current = await repo.listClaims(tx, teamId, now, repoKey);
    const taken = current.filter((claim) => claim.userId !== userId && paths.some((path) => overlaps(claim.path, path)));
    if (taken.length > 0) return { state: 'taken', by: taken };

    const own = current.filter((claim) => claim.userId === userId && paths.includes(claim.path));
    const renewed = own.map((claim) => claim.path);
    const added = paths.filter((path) => !renewed.includes(path));
    if (added.length > 0 && (await repo.countClaims(tx, teamId, userId)) + added.length > MAX_CLAIMS_PER_PERSON) return { state: 'too_many' };

    const values = { agent, callId: randomUUID(), expiresAt: new Date(now.getTime() + CLAIM_LIFETIME_MS) };
    await repo.renewClaims(tx, teamId, own.map((claim) => claim.id), values);
    await repo.insertClaims(tx, added.map((path) => ({ ...values, teamId, userId, repoKey, path, createdAt: now })));
    return { state: 'claimed', callId: values.callId, renewed };
  });
  if (result.state === 'claimed') deps.bus.publish(teamId, { type: 'notes_changed' });
  return result;
}

export async function releasePaths(deps: Deps, owner: { teamId: string; userId: string }, repoKey: string, paths: string[]): Promise<string[]> {
  const released = await repo.deleteOwnClaims(deps.db, owner.teamId, owner.userId, repoKey, paths, deps.now());
  if (released.length > 0) deps.bus.publish(owner.teamId, { type: 'notes_changed' });
  return released;
}

/** Ends one claim from the dashboard. The route checks who may. */
export async function endClaim(deps: Deps, teamId: string, claimId: string) {
  if (await repo.deleteClaim(deps.db, teamId, claimId)) deps.bus.publish(teamId, { type: 'notes_changed' });
}

/** "2 hours", "45 minutes". */
function timeLeft(until: Date, now: Date): string {
  const minutes = Math.max(1, Math.round((until.getTime() - now.getTime()) / 60_000));
  if (minutes >= 120) return `${Math.floor(minutes / 60)} hours`;
  return minutes === 1 ? '1 minute' : `${minutes} minutes`;
}

/**
 * "Kasun's Codex agent claimed `src/auth` 3 minutes ago, for another 117 minutes". `asker` is who reads it:
 * their own agents are named as such, and as "maybe you" unless it's known to be another session.
 */
export function claimLine(claim: ClaimRow, asker: { userId: string; sessionId?: string }, now: Date): string {
  const kind = claim.agent ? `${agentName(claim.agent)} agent` : 'agent';
  let who = `${radioName(claim)}'s ${kind}`;
  if (claim.userId === asker.userId) {
    const another = asker.sessionId !== undefined && claim.sessionId !== null && claim.sessionId !== asker.sessionId;
    who = another ? `Another ${kind} of your developer's` : `Your developer's ${kind} (maybe you)`;
  }
  return `${who} claimed \`${radioPath(claim.path)}\` ${ago(claim.createdAt.toISOString(), now)}, for another ${timeLeft(claim.expiresAt, now)}`;
}

/** What an agent reads when it opens a claimed file. No agent wrote any of it; the path is one it's working in. */
export function claimMessage(claim: ClaimRow, asker: { userId: string; sessionId: string }, now: Date): string {
  return `Race Control (team note): ${claimLine(claim, asker, now)}. A claim asks others to leave it alone for now; it doesn't lock anything.`;
}

/**
 * A claim a session should hear about before working on its files: any but its own, and each one once. The
 * person's own other agents count, because one person can run several.
 */
export async function findClaimToHear(
  db: DbOrTx,
  call: { teamId: string; sessionId: string; repoKey: string; targets: string[]; now: Date },
): Promise<ClaimRow | null> {
  if (call.targets.length === 0) return null;
  const about = (await repo.listClaims(db, call.teamId, call.now, call.repoKey)).filter(
    (claim) => claim.sessionId !== call.sessionId && call.targets.some((target) => isIn(target, claim.path)),
  );
  if (about.length === 0) return null;

  const claimId = sql<string>`${events.payloadRedacted} -> 'claim' ->> 'id'`;
  const rows = await db
    .select({ id: claimId })
    .from(events)
    .where(and(eq(events.teamId, call.teamId), eq(events.sessionId, call.sessionId), inArray(claimId, about.map((claim) => claim.id))));
  const heard = new Set(rows.map((row) => row.id));
  return about.find((claim) => !heard.has(claim.id)) ?? null;
}

const CLAIM_ID = /claim id ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/;

/** How `claim`'s answer names the call, for `claimCallFrom` to find. */
export const claimIdText = (callId: string) => `claim id ${callId}`;

/** The `claim` call a hook reports the answer of. The answer is only searched, never stored. */
export function claimCallFrom(toolName: string | undefined, toolResponse: unknown): string | null {
  if (!toolName || !/^mcp__.+__claim$/.test(toolName)) return null;
  return CLAIM_ID.exec(JSON.stringify(toolResponse) ?? '')?.[1] ?? null;
}
