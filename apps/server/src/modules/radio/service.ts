import { AGENT_NAMES, type TeamRadio } from '@race-control/shared';
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client.ts';
import { events } from '../../db/schema.ts';
import { recentEdits, toDriver } from '../flags/repo.ts';

type Driver = TeamRadio['about'][number];

const MAX_NAME = 40;
const MAX_PATH = 200;

/**
 * A person's name, safe to put in front of an agent. Names are typed by people, so anything that could
 * read as markup or an instruction is dropped: only letters, digits, spaces and . ' - _ are kept.
 */
export function radioName(person: Pick<Driver, 'userName' | 'userEmail'>): string {
  const raw = person.userName?.trim() || person.userEmail.split('@')[0] || '';
  const name = raw
    .replace(/\s+/g, ' ')
    .replace(/[^\p{L}\p{M}\p{N} .'_-]/gu, '')
    .replace(/ +/g, ' ')
    .trim()
    .slice(0, MAX_NAME)
    .trim();
  return name || 'A teammate';
}

/** A file path, safe to quote in backticks: no control characters, markup or backticks, and not too long. */
export function radioPath(path: string): string {
  const clean = path.replace(/[\p{Cc}<>`]/gu, '').trim();
  return clean.length > MAX_PATH ? `…${clean.slice(-(MAX_PATH - 1))}` : clean;
}

export function agentName(agent: Driver['agent']): string {
  return AGENT_NAMES[agent];
}

export function ago(fromIso: string, now: Date): string {
  const minutes = Math.floor((now.getTime() - Date.parse(fromIso)) / 60_000);
  if (minutes < 1) return 'less than a minute ago';
  if (minutes >= 120) return `${Math.floor(minutes / 60)} hours ago`;
  return minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`;
}

/**
 * How messages about someone else's change end. Agents in separate clones re-read their own, unchanged file
 * and stop there, so it says where the change can be seen. `git fetch`, as it leaves the agent's files alone.
 */
export function copyNote(change: 'That change' | 'Those changes' | 'They'): string {
  const where = change === 'That change' ? "If it isn't, `git fetch` shows it once it's pushed." : "If they aren't, `git fetch` shows them once they're pushed.";
  return `${change} may not be in your copy yet. ${where}`;
}

/**
 * The heads-up an agent reads, built only from stored metadata (who, which file, when). Factual on
 * purpose: Claude Code's docs advise against wording context as commands.
 */
export function radioMessage(about: Driver[], target: string, now: Date): string {
  const file = `\`${radioPath(target)}\``;
  const latest = ago(about[0]!.lastAt, now);
  let who: string;
  if (about.length === 1) {
    who = `${radioName(about[0]!)}'s ${agentName(about[0]!.agent)} agent edited ${file} ${latest} in another session.`;
  } else {
    const names = about.slice(0, 2).map((d) => `${radioName(d)}'s`);
    const others = about.length - 2;
    const list = others > 0 ? `${names.join(', ')} and ${others} ${others === 1 ? "other person's" : "other people's"}` : names.join(' and ');
    who = `${list} agents edited ${file} in other sessions, most recently ${latest}.`;
  }
  return `Race Control (team note): ${who} ${copyNote('Those changes')}`;
}

/**
 * The people a session should hear about before working on a file: others on the team whose agents edited
 * it in the same repo within the flag window, latest first. Each session hears about a file once, so
 * files an earlier call in the session already carried a heads-up for are left out. A shell command can
 * touch several files; the heads-up is about the first one that has news.
 */
export async function findTeamRadio(
  db: DbOrTx,
  call: { teamId: string; userId: string; sessionId: string; repoKey: string; targets: string[]; now: Date },
): Promise<{ target: string; about: Driver[] } | null> {
  if (call.targets.length === 0) return null;
  // Your own agents never get a heads-up about each other.
  const edits = (await recentEdits(db, call.teamId, call.now, call)).filter((edit) => edit.userId !== call.userId);
  if (edits.length === 0) return null;

  // Before `radio.target` was stored, the file was always the event's own target.
  const radioTarget = sql<string | null>`coalesce(${events.payloadRedacted} -> 'radio' ->> 'target', ${events.target})`;
  const rows = await db
    .select({ target: radioTarget })
    .from(events)
    .where(
      and(
        eq(events.teamId, call.teamId),
        eq(events.sessionId, call.sessionId),
        isNotNull(sql`${events.payloadRedacted} -> 'radio'`),
        inArray(radioTarget, call.targets),
      ),
    );
  const heard = new Set(rows.map((row) => row.target));

  for (const target of call.targets) {
    if (heard.has(target)) continue;
    const latest = new Map<string, Driver>();
    for (const edit of edits) {
      if (edit.target !== target) continue;
      const seen = latest.get(edit.userId);
      if (!seen || edit.createdAt.toISOString() > seen.lastAt) latest.set(edit.userId, toDriver(edit));
    }
    if (latest.size > 0) return { target, about: [...latest.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt)) };
  }
  return null;
}
