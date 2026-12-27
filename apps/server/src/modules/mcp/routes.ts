import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../../app.ts';
import { safeErrorForLog } from '../../lib/errors.ts';
import { requireDevToken, tokenRateLimitKey } from '../../plugins/dev-token-auth.ts';
import { agentFrom } from './notes.ts';
import { answerMcp } from './server.ts';

/** Questions and answers are short. */
const BODY_LIMIT = 64 * 1024;

/** The MCP library works with web-standard requests. It gets the protocol's own headers, never the token. */
function toWebRequest(request: FastifyRequest): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (typeof value === 'string' && (name === 'accept' || name === 'content-type' || name.startsWith('mcp-'))) headers.set(name, value);
  }
  return new Request('http://race-control/mcp', { method: 'POST', headers, body: JSON.stringify(request.body) });
}

const clientSchema = z.object({
  params: z.object({ _meta: z.object({ 'io.modelcontextprotocol/clientInfo': z.object({ name: z.string().max(200) }) }) }),
});

/** What the client calls itself: in every message on the current protocol, else in its User-Agent. */
function clientName(request: FastifyRequest): string | undefined {
  const parsed = clientSchema.safeParse(request.body);
  return parsed.success ? parsed.data.params._meta['io.modelcontextprotocol/clientInfo'].name : request.headers['user-agent'];
}

/**
 * `POST /mcp`: Team Radio over MCP (SPEC section 12). Any agent that supports remote MCP servers asks
 * Race Control about its team here, with the same developer token as the hooks.
 */
export function mcpRoutes(app: FastifyInstance, deps: AppDeps) {
  const webOrigin = new URL(deps.webUrl).origin;

  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/mcp',
    bodyLimit: BODY_LIMIT,
    config: { rateLimit: { max: 300, timeWindow: '1 minute', keyGenerator: tokenRateLimitKey } },
    preHandler: [
      // Agents send no Origin. A browser does, and the protocol says to refuse pages from other sites.
      async (request, reply) => {
        if (request.headers.origin !== undefined && request.headers.origin !== webOrigin) {
          return reply.code(403).send({ error: 'forbidden' });
        }
      },
      requireDevToken(deps),
    ],
    handler: async (request, reply) => {
      // Older clients try GET for a stream and DELETE to end a session. Race Control has neither.
      if (request.method !== 'POST') return reply.code(405).header('allow', 'POST').send({ error: 'method_not_allowed' });

      const answer = await answerMcp(deps, { auth: request.devAuth!, agent: agentFrom(clientName(request)) }, toWebRequest(request), (error) => {
        request.log.warn({ err: safeErrorForLog(error) }, 'mcp request failed');
      });
      const type = answer.headers.get('content-type');
      if (type) reply.header('content-type', type);
      return reply.code(answer.status).send(await answer.text());
    },
  });
}
