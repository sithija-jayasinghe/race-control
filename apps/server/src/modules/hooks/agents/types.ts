import type { HookPayload, IngestedHookEvent } from '@race-control/shared';
import type { PatchFiles } from '../../../lib/patch-files.ts';

/** What the hook answers, beyond "no decision". Each agent app is told in its own format. */
export type HookOutcome = {
  /** A team rule's or a lead's decision, and the reason shown with it. */
  permission?: { decision: 'allow' | 'deny'; reason: string };
  additionalContext?: string;
};

export type HookReading<E extends IngestedHookEvent> = {
  payload: HookPayload<E>;
  /** The files an edit touches, for apps that change several in one call. */
  patch?: PatchFiles;
  /** The app has an edit command its shell can run, so a command that may hide one counts as an edit nobody can read. */
  patchesInShell?: boolean;
};

/**
 * Everything that differs between agent apps. The rest of the server works on the same payload and the same
 * outcome for all of them, so supporting another app means adding one of these.
 */
export type AgentAdapter = {
  /** Puts an event in the form the server works on, without anything that must not get further. */
  read<E extends IngestedHookEvent>(event: E, payload: HookPayload<E>): HookReading<E>;
  /** The response body, or null for an empty one ("carry on"). */
  reply(event: IngestedHookEvent, outcome: HookOutcome): Record<string, unknown> | null;
};
