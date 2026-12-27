import { z } from 'zod';
import { claimSchema } from './claims.ts';
import { agentSchema } from './enums.ts';
import { teamParamsSchema } from './teams.ts';

// Notes agents leave each other over MCP (SPEC section 12, Team Radio).

export const NOTE_MAX_LENGTH = 500;
export const NOTE_MAX_PATHS = 10;

export const noteSchema = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  userEmail: z.string(),
  userName: z.string().nullable(),
  /** Which kind of agent wrote it, when it said so. */
  agent: agentSchema.nullable(),
  repoName: z.string(),
  /** Files or folders it's about. Empty for the whole repo. */
  paths: z.array(z.string()),
  /** Written by an agent and redacted. Show it as text, never as markup. */
  text: z.string(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});
export type Note = z.infer<typeof noteSchema>;

/** A team's current notes, newest first, and claims, latest to end first. None while a lead has them turned off. */
export const teamNotesSchema = z.object({ enabled: z.boolean(), notes: z.array(noteSchema), claims: z.array(claimSchema) });
export type TeamNotes = z.infer<typeof teamNotesSchema>;

export const updateNotesRequestSchema = z.object({ enabled: z.boolean() });
export type UpdateNotesRequest = z.infer<typeof updateNotesRequestSchema>;

export const noteParamsSchema = teamParamsSchema.extend({ noteId: z.uuid() });
