import { AGENT_HEADER, agentHeaderSchema, decodeEnvelope, hookPayloadSchemas, looksEncoded, MAX_ENVELOPE_BYTES, isIngestedHookEvent, REPO_REMOTE_HEADER, REPO_ROOT_HEADER, repoHeadersSchema } from '@race-control/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../../app.ts';
import { requireDevToken, tokenRateLimitKey } from '../../plugins/dev-token-auth.ts';
import { AGENT_ADAPTERS } from './agents/index.ts';
import { ingestHookEvent } from './service.ts';

const paramsSchema = z.object({ event: z.string().min(1).max(100) });

/**
 * Tool results (file reads, command output) can be large. We discard them, but must accept them: up to
 * 5 MB once decoded, and the base64 form is a third larger.
 */
const BODY_LIMIT = MAX_ENVELOPE_BYTES;

/**
 * `POST /hooks/:event`: where the agent apps' hooks send events (SPEC section 4). What differs
 * between the apps is in `agents/`.
 *
 * The body is the event's JSON, or the same JSON base64 encoded inside an envelope (`decodeEnvelope`).
 *
 * Answers fast with an empty 200, which the agent reads as "no decision", so agents carry on, unless a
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

      // The token was checked before this, so nobody unauthenticated makes the server decode anything.
      let body = request.body;
      if (looksEncoded(body)) {
        const decoded = decodeEnvelope(body);
        if (!decoded.ok) return reply.code(decoded.error === 'payload_too_large' ? 413 : 400).send({ error: decoded.error });
        body = decoded.body;
      }

      const parsed = hookPayloadSchemas[event].safeParse(body);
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
      const app = AGENT_ADAPTERS[agent.data];
      const { payload, patch, patchesInShell } = app.read(event, parsed.data);
      const outcome = await ingestHookEvent(deps, request.devAuth!, event, payload, {
        agent: agent.data,
        patch,
        patchesInShell,
        signal: hungUp.signal,
        repoHeaders: { root: headers[REPO_ROOT_HEADER], remote: headers[REPO_REMOTE_HEADER] },
      });
      return reply.code(200).send(app.reply(event, outcome) ?? undefined);
    },
  );
}
