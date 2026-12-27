import { z } from 'zod';
import { agentSchema } from './enums.ts';
import { teamParamsSchema } from './teams.ts';

// Files and folders agents mark as theirs for now, over MCP (SPEC section 12, Team Radio).

export const CLAIM_LIFETIME_MS = 2 * 60 * 60 * 1000;
export const CLAIM_MAX_PATHS = 10;

export const claimSchema = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  userEmail: z.string(),
  userName: z.string().nullable(),
  /** Which kind of agent made it, when it said so. */
  agent: agentSchema.nullable(),
  repoName: z.string(),
  path: z.string(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});
export type Claim = z.infer<typeof claimSchema>;

export const claimParamsSchema = teamParamsSchema.extend({ claimId: z.uuid() });

/** Race Control told an agent that a file it opened is claimed. */
export const claimHeardSchema = z.object({
  /** The tool call that carried the warning. */
  eventId: z.uuid(),
  /** The session that heard it. */
  sessionId: z.uuid(),
  /** What was claimed: the file, or a folder around it. */
  path: z.string(),
  /** Who claimed it. */
  name: z.string(),
  createdAt: z.iso.datetime(),
});
export type ClaimHeard = z.infer<typeof claimHeardSchema>;
