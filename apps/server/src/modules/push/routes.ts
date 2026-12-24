import { errorResponseSchema, isPushEndpoint, pushDeviceSchema, pushSettingsSchema, removePushDeviceSchema } from '@race-control/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AppDeps } from '../../app.ts';
import { requireUser } from '../../plugins/auth.ts';
import * as repo from './repo.ts';

export const MAX_DEVICES = 10;

const errorResponses = { 401: errorResponseSchema };
const rateLimit = { max: 30, timeWindow: '1 minute' };

/** A person's own devices for approval notifications. They belong to the person, not to a team. */
export function pushRoutes(app: FastifyInstance, deps: AppDeps) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get('/push', { preHandler: requireUser, schema: { response: { 200: pushSettingsSchema, ...errorResponses } } }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    return { publicKey: deps.push?.publicKey ?? null, endpoints: await repo.listEndpoints(deps.db, request.user!.id) };
  });

  r.post(
    '/push/devices',
    {
      preHandler: requireUser,
      config: { rateLimit },
      schema: { body: pushDeviceSchema, response: { 204: z.null(), 400: errorResponseSchema, 409: errorResponseSchema, ...errorResponses } },
    },
    async (request, reply) => {
      if (!deps.push) return reply.code(409).send({ error: 'push_not_configured' });
      if (!isPushEndpoint(request.body.endpoint)) {
        // Only the host: the full address works like a password. If a real browser shows up here, add its service.
        request.log.warn({ host: new URL(request.body.endpoint).hostname }, 'not a known push service');
        return reply.code(400).send({ error: 'unknown_push_service' });
      }
      const userId = request.user!.id;
      if ((await repo.countOtherDevices(deps.db, userId, request.body.endpoint)) >= MAX_DEVICES) {
        return reply.code(409).send({ error: 'too_many_devices' });
      }
      await repo.saveDevice(deps.db, { userId, authSessionId: request.authSessionId! }, request.body, deps.now());
      return reply.code(204).send(null);
    },
  );

  r.delete(
    '/push/devices',
    { preHandler: requireUser, config: { rateLimit }, schema: { body: removePushDeviceSchema, response: { 204: z.null(), ...errorResponses } } },
    async (request, reply) => {
      await repo.deleteOwnDevice(deps.db, request.user!.id, request.body.endpoint);
      return reply.code(204).send(null);
    },
  );
}
