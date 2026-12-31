import { AGENT_HEADER, agentHeaderSchema, hookPayloadSchemas, isIngestedHookEvent, REPO_REMOTE_HEADER, REPO_ROOT_HEADER, repoHeadersSchema } from '@race-control/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../../app.ts';
import { requireDevToken, tokenRateLimitKey } from '../../plugins/dev-token-auth.ts';
import { ingestHookEvent } from './service.ts';

const paramsSchema = z.object({ event: z.string().min(1).max(100) });

/** Tool results (file reads, command output) can be large. We discard them, but must accept them. */
const BODY_LIMIT = 5 * 1024 * 1024;

/**
 * `POST /hooks/:event`: where Claude Code's HTTP hooks send events (SPEC section 4).
 *
 * Answers fast with an empty 200, which Claude Code reads as "no decision", so agents carry on, unless a
 * team rule decides or there's a Team Radio heads-up for `additionalContext`. A block answers `deny`; a
 * rule that needs a lead holds the request until one answers (`allow` or `deny`) or the wait runs out
 * (`deny`). Events Race Control doesn't record are accepted and ignored.
 */
export function hookRoutes(app: FastifyInstance, deps: AppDeps) {
  app.post(
    '/hooks/:event',
    {
      bodyLimit: BODY_LIMIT,
      preHandler: requireDevToken(deps),
      config: { rateLimit: { max: 1200, timeWindow: '1 minute', keyGenerator: tokenRateLimitKey } },
      // The server's own time, from receiving the request to answering it, in the standard Server-Timing
      // header. The round trip an agent sees adds the network, so this is what the 50 ms target is checked
      // against (SPEC section 9). A held request's time includes the lead's.
      onSend: async (_request, reply) => {
        reply.header('server-timing', `app;dur=${reply.elapsedTime.toFixed(1)}`);
      },
    },
    async (request, reply) => {
      const { event } = paramsSchema.parse(request.params);
      if (!isIngestedHookEvent(event)) {
        return reply.code(200).send();
      }

      // Guessing would mix up two apps' sessions, so an unknown name is an error.
      const agent = agentHeaderSchema.safeParse(request.headers[AGENT_HEADER]);
      if (!agent.success) return reply.code(400).send({ error: 'unknown_agent' });

      const parsed = hookPayloadSchemas[event].safeParse(request.body);
      if (!parsed.success || parsed.data.hook_event_name !== event) {
        return reply.code(400).send({ error: 'invalid_payload' });
      }

      // An agent that gives up on a held request (the developer pressed Esc) closes the connection.
      const hungUp = new AbortController();
      reply.raw.on('close', () => {
        if (!reply.raw.writableFinished) hungUp.abort();
      });
      // Only the session hook sends these; a bad value is dropped, never an error.
      const headers = repoHeadersSchema.parse(request.headers);
      const { permission, additionalContext } = await ingestHookEvent(deps, request.devAuth!, event, parsed.data, {
        agent: agent.data,
        signal: hungUp.signal,
        repoHeaders: { root: headers[REPO_ROOT_HEADER], remote: headers[REPO_REMOTE_HEADER] },
      });
      if (!permission && !additionalContext) return reply.code(200).send();
      return reply.code(200).send({
        hookSpecificOutput: {
          hookEventName: event,
          ...(permission ? { permissionDecision: permission.decision, permissionDecisionReason: permission.reason } : {}),
          ...(additionalContext ? { additionalContext } : {}),
        },
      });
    },
  );
}
