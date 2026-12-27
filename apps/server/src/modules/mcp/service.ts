import { posix } from 'node:path';
import type { AppDeps } from '../../app.ts';
import { displayPath } from '../../lib/redact.ts';
import { isIn, overlaps } from '../../lib/repo-paths.ts';
import { repoFromRemote } from '../../lib/repo.ts';
import { toPosixPath } from '../../lib/windows-paths.ts';
import type { DevTokenAuth } from '../tokens/service.ts';
import { recentEdits, YELLOW_FLAG_WINDOW_MS, type Edit } from '../flags/repo.ts';
import { listClaims } from '../claims/repo.ts';
import { claimLine } from '../claims/service.ts';
import { listNotes, notesEnabled } from '../notes/repo.ts';
import { ago, agentName, radioName, radioPath } from '../radio/service.ts';
import * as repo from './repo.ts';

type Deps = Pick<AppDeps, 'db' | 'now'>;

/** What a tool tells the agent. `isError` marks a question it can fix and ask again. */
export type ToolAnswer = { text: string; isError?: boolean };

/** Lines in one answer. An agent reads all of it, so a busy repo is cut short. */
const MAX_LINES = 20;
const WINDOW_MINUTES = YELLOW_FLAG_WINDOW_MS / 60_000;

/**
 * The repo an agent names: a git remote in any form, `github.com/org/api`, or just the folder name for a
 * repo without a remote. The same keys hooks give events, so both sides match.
 */
export function repoKeyFrom(value: string): string | null {
  const raw = value.trim();
  if (/^[\w.~ -]{1,200}$/.test(raw)) return `local:${raw}`;
  const url = /^[\w-]+(?:\.[\w-]+)+\//.test(raw) ? `https://${raw}` : raw;
  return repoFromRemote(url)?.key ?? null;
}

/**
 * A path as events store it: relative to the repo's top folder. `''` is the whole repo. Null when it's
 * outside the repo, or absolute and in no folder the person's agents have used for it.
 */
export function repoPath(path: string, roots: string[]): string | null {
  const raw = path.trim();
  // Agents on Windows write `src\app.ts`. With a `/` in it, a `\` is part of a name.
  const slashed = raw.includes('/') ? raw : toPosixPath(raw).replaceAll('\\', '/');
  const relative = [undefined, ...roots].map((root) => displayPath(toPosixPath(slashed), root)).find((p) => !/^[/~]/.test(p));
  if (relative === undefined) return null;
  const clean = posix.normalize(relative || '.').replace(/\/+$/, '');
  if (clean === '.') return '';
  return clean === '..' || clean.startsWith('../') ? null : clean;
}

/** The latest edit of each file by each person's kind of agent, newest first. */
function latestEdits(edits: Edit[]): (Edit & { target: string })[] {
  const latest = new Map<string, Edit & { target: string }>();
  for (const edit of edits) {
    if (edit.target === null) continue;
    const id = JSON.stringify([edit.userId, edit.agent, edit.target]);
    const seen = latest.get(id);
    if (!seen || edit.createdAt > seen.createdAt) latest.set(id, { ...edit, target: edit.target });
  }
  return [...latest.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

/** The repo a tool call is about: the one it names, or the caller's own if they're active in exactly one. */
export async function askedRepo(deps: Deps, auth: DevTokenAuth, named: string | undefined): Promise<string | ToolAnswer> {
  if (named?.trim()) {
    return repoKeyFrom(named) ?? { isError: true, text: '`repo` must be a git remote URL, or the folder name for a repo without a remote.' };
  }
  const active = await repo.activeRepoKeys(deps.db, auth.teamId, auth.userId, new Date(deps.now().getTime() - YELLOW_FLAG_WINDOW_MS));
  if (active.length === 1) return active[0]!;
  return { isError: true, text: "Which repo? Pass `repo`: the output of `git remote get-url upstream`, or `origin` if there's no upstream." };
}

export const BAD_PATH: ToolAnswer = { isError: true, text: "Paths must be relative to the repo's top folder, such as `src/auth`." };

/** A repo as agents read it. */
export const repoLabel = (repoKey: string) => `\`${radioPath(repoKey.replace(/^local:/, ''))}\``;

/** Whether a note about `paths` matters for `path`: the same file or folder, one inside it, or one around it. */
export const isAbout = (paths: string[], path: string) => paths.length === 0 || paths.some((p) => overlaps(p, path));

/** Says that there are notes, never what they say: agents read them only by asking. */
async function noteCount(deps: Deps, teamId: string, repoKey: string, path: string): Promise<number> {
  if (!(await notesEnabled(deps.db, teamId))) return 0;
  return (await listNotes(deps.db, teamId, deps.now(), repoKey)).filter((note) => isAbout(note.paths, path)).length;
}

/**
 * `who_is_working_on`: whose agents claimed a file or folder, or changed it inside the flag window. Built only from
 * stored metadata, like a Team Radio heads-up. The caller's own agents count too: one person can run
 * several, and an MCP call doesn't say which session it comes from.
 */
export async function whoIsWorkingOn(deps: Deps, auth: DevTokenAuth, ask: { path?: string; repo?: string }): Promise<ToolAnswer> {
  const now = deps.now();
  const repoKey = await askedRepo(deps, auth, ask.repo);
  if (typeof repoKey !== 'string') return repoKey;

  const path = repoPath(ask.path ?? '', ask.path ? await repo.repoRoots(deps.db, auth.teamId, auth.userId, repoKey) : []);
  if (path === null) return BAD_PATH;

  const name = repoLabel(repoKey);
  const place = path === '' ? name : `\`${radioPath(path)}\` in ${name}`;
  const notes = await noteCount(deps, auth.teamId, repoKey, path);
  const seeNotes = notes === 0 ? [] : [`There ${notes === 1 ? 'is 1 note' : `are ${notes} notes`} about it. Call read_notes to see ${notes === 1 ? 'it' : 'them'}.`];
  const held = (await listClaims(deps.db, auth.teamId, now, repoKey)).filter((claim) => overlaps(claim.path, path));
  const claims = held.slice(0, MAX_LINES).map((claim) => `- ${claimLine(claim, auth, now)}.`);
  if (held.length > MAX_LINES) claims.push(`- And ${held.length - MAX_LINES} more claims.`);
  const claimed = claims.length === 0 ? [] : ['Claimed for now, which asks others to leave it alone:', ...claims];
  const edits = latestEdits(await recentEdits(deps.db, auth.teamId, now, { repoKey })).filter((edit) => isIn(edit.target, path));

  if (edits.length === 0) {
    if (notes === 0 && held.length === 0 && !(await repo.isKnownRepo(deps.db, auth.teamId, repoKey))) {
      return { text: `Race Control has never seen an agent on this team in ${name}, so it can't tell. Check that \`repo\` is right.` };
    }
    return { text: [...claimed, `No agent Race Control can see changed ${place} in the last ${WINDOW_MINUTES} minutes.`, ...seeNotes].join('\n') };
  }

  const lines = edits.slice(0, MAX_LINES).map((edit) => {
    const own = edit.userId === auth.userId;
    const who = own ? `Your developer's ${agentName(edit.agent)} agent (maybe you)` : `${radioName(edit)}'s ${agentName(edit.agent)} agent`;
    return `- ${who} edited \`${radioPath(edit.target)}\` ${ago(edit.createdAt.toISOString(), now)}.`;
  });
  if (edits.length > MAX_LINES) lines.push(`- And ${edits.length - MAX_LINES} more. Ask about a smaller folder to see them.`);
  return { text: [...claimed, `Changes to ${place} in the last ${WINDOW_MINUTES} minutes, newest first:`, ...lines, 'They may not be in your copy yet.', ...seeNotes].join('\n') };
}
