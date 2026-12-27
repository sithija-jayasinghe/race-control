import { claimParamsSchema, errorResponseSchema } from '@race-control/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.ts';
import { getTeamAuth, teamAccess } from '../../plugins/team-access.ts';
import { findClaimOwner } from './repo.ts';
import { endClaim } from './service.ts';

const errorResponses = { 401: errorResponseSchema, 403: errorResponseSchema, 404: errorResponseSchema };

export function claimRoutes(app: FastifyInstance, deps: AppDeps) {
  // Leads end any claim, developers their own agents'. `GET /teams/:teamId/notes` lists them.
  app.withTypeProvider<ZodTypeProvider>().delete(
    '/teams/:teamId/claims/:claimId',
    { preHandler: teamAccess(deps), schema: { params: claimParamsSchema, response: { 204: z.null(), ...errorResponses } } },
    async (request, reply) => {
      const auth = getTeamAuth(request);
      const owner = await findClaimOwner(deps.db, auth.teamId, request.params.claimId);
      if (!owner) return reply.code(404).send({ error: 'not_found' });
      if (auth.role !== 'lead' && owner !== auth.userId) return reply.code(403).send({ error: 'forbidden' });
      await endClaim(deps, auth.teamId, request.params.claimId);
      return reply.code(204).send(null);
    },
  );
}
