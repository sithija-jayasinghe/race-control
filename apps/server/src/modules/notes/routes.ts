import { errorResponseSchema, noteParamsSchema, teamNotesSchema, teamParamsSchema, updateNotesRequestSchema } from '@race-control/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.ts';
import { getTeamAuth, teamAccess } from '../../plugins/team-access.ts';
import { findNote } from './repo.ts';
import { changeNotesEnabled, getTeamNotes, removeNote } from './service.ts';

const errorResponses = { 401: errorResponseSchema, 403: errorResponseSchema, 404: errorResponseSchema };

export function noteRoutes(app: FastifyInstance, deps: AppDeps) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const member = teamAccess(deps);

  r.get(
    '/teams/:teamId/notes',
    { preHandler: member, schema: { params: teamParamsSchema, response: { 200: teamNotesSchema, ...errorResponses } } },
    async (request) => getTeamNotes(deps, getTeamAuth(request).teamId),
  );

  r.patch(
    '/teams/:teamId/notes',
    {
      preHandler: teamAccess(deps, { lead: true }),
      schema: { params: teamParamsSchema, body: updateNotesRequestSchema, response: { 204: z.null(), ...errorResponses } },
    },
    async (request, reply) => {
      await changeNotesEnabled(deps, getTeamAuth(request).teamId, request.body.enabled);
      return reply.code(204).send(null);
    },
  );

  // Leads remove any note, developers their own agents'.
  r.delete(
    '/teams/:teamId/notes/:noteId',
    { preHandler: member, schema: { params: noteParamsSchema, response: { 204: z.null(), ...errorResponses } } },
    async (request, reply) => {
      const auth = getTeamAuth(request);
      const note = await findNote(deps.db, auth.teamId, request.params.noteId);
      if (!note) return reply.code(404).send({ error: 'not_found' });
      if (auth.role !== 'lead' && note.userId !== auth.userId) return reply.code(403).send({ error: 'forbidden' });
      await removeNote(deps, auth.teamId, note.id);
      return reply.code(204).send(null);
    },
  );
}
