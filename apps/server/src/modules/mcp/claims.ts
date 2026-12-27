import type { Agent } from '@race-control/shared';
import type { AppDeps } from '../../app.ts';
import { claimIdText, claimLine, claimPaths, MAX_CLAIMS_PER_PERSON, releasePaths } from '../claims/service.ts';
import { radioPath } from '../radio/service.ts';
import type { DevTokenAuth } from '../tokens/service.ts';
import { notePaths, OFF } from './notes.ts';
import { isKnownRepo } from './repo.ts';
import { askedRepo, BAD_PATH, repoLabel, type ToolAnswer } from './service.ts';

type Deps = Pick<AppDeps, 'db' | 'now' | 'bus'>;
type Ask = { paths: string[]; repo?: string };

const list = (paths: string[]) => paths.map((path) => `\`${radioPath(path)}\``).join(', ');

/** `claim` */
export async function claimTool(deps: Deps, auth: DevTokenAuth, agent: Agent | null, ask: Ask): Promise<ToolAnswer> {
  const repoKey = await askedRepo(deps, auth, ask.repo);
  if (typeof repoKey !== 'string') return repoKey;
  const paths = await notePaths(deps, auth, repoKey, ask.paths);
  if (paths === null) return BAD_PATH;
  if (paths.length === 0) return { isError: true, text: "You can't claim a whole repo. Name the files or folders you'll change." };

  // Shortened or cleaned up to be shown, so it would never match the file.
  if (paths.some((path) => path.startsWith('…')) || ask.paths.some((path) => /[\p{Cc}<>`]/u.test(path))) {
    return { isError: true, text: 'That path is too long, or has characters a claim can\'t hold. Claim the folder around it.' };
  }

  const result = await claimPaths(deps, { teamId: auth.teamId, userId: auth.userId, agent }, repoKey, paths);
  switch (result.state) {
    case 'off':
      return OFF;
    case 'too_many':
      return { isError: true, text: `Your developer's agents can hold ${MAX_CLAIMS_PER_PERSON} files or folders at a time. Release some, or claim the folder around them.` };
    case 'taken':
      return {
        isError: true,
        text: ['Nothing was claimed, because a teammate has it:', ...result.by.map((claim) => `- ${claimLine(claim, auth, deps.now())}.`), 'Tell your developer before you change it.'].join('\n'),
      };
    case 'claimed': {
      const lines = [`Claimed ${list(paths)} in ${repoLabel(repoKey)} for 2 hours (${claimIdText(result.callId)}). Call release with the same paths when you're done.`];
      if (result.renewed.length > 0) lines.push(`Your developer's agents already had ${list(result.renewed)}. If that wasn't you, another one may be working there.`);
      if (!(await isKnownRepo(deps.db, auth.teamId, repoKey))) {
        lines.push("Race Control hasn't seen an agent on this team in that repo yet, so check that `repo` is right.");
      }
      return { text: lines.join('\n') };
    }
  }
}

/** `release`: only the developer's own agents' claims. */
export async function releaseTool(deps: Deps, auth: DevTokenAuth, ask: Ask): Promise<ToolAnswer> {
  const repoKey = await askedRepo(deps, auth, ask.repo);
  if (typeof repoKey !== 'string') return repoKey;
  const paths = await notePaths(deps, auth, repoKey, ask.paths);
  if (paths === null) return BAD_PATH;
  const released = await releasePaths(deps, auth, repoKey, paths);
  if (released.length === 0) return { isError: true, text: "None of your developer's agents has a claim on that. It may have ended, or it was made on another path." };
  return { text: `Released ${list(released)}.` };
}
