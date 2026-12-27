import cookie from '@fastify/cookie';
import websocket from '@fastify/websocket';
import rateLimit from '@fastify/rate-limit';
import { APPROVAL_WAIT_MS } from '@race-control/shared';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import type { Database } from './db/client.ts';
import { registerErrorHandler, requestForLog } from './lib/errors.ts';
import { TeamBus } from './lib/team-bus.ts';
import type { Mailer } from './lib/mailer.ts';
import type { PushSender } from './lib/push-sender.ts';
import { ApprovalHub } from './modules/approvals/hub.ts';
import { approvalRoutes } from './modules/approvals/routes.ts';
import type { OAuthConfig } from './modules/auth/oauth.ts';
import { authRoutes } from './modules/auth/routes.ts';
import { flagRoutes } from './modules/flags/routes.ts';
import { hookRoutes } from './modules/hooks/routes.ts';
import { liveRoutes } from './modules/sessions/live.ts';
import { sessionRoutes } from './modules/sessions/routes.ts';
import { inviteRoutes } from './modules/invites/routes.ts';
import { mcpRoutes } from './modules/mcp/routes.ts';
import { claimRoutes } from './modules/claims/routes.ts';
import { noteRoutes } from './modules/notes/routes.ts';
import { RuleCache } from './modules/rules/cache.ts';
import { pushRoutes } from './modules/push/routes.ts';
import { ruleRoutes } from './modules/rules/routes.ts';
import { teamRoutes } from './modules/teams/routes.ts';
import { tokenRoutes } from './modules/tokens/routes.ts';
import { registerAuth } from './plugins/auth.ts';
import { registerDevTokenAuth } from './plugins/dev-token-auth.ts';
import { registerTeamAccess } from './plugins/team-access.ts';
import { registerWeb, routeUrl } from './plugins/web.ts';

export type AppDeps = {
  db: Database;
  mailer: Mailer;
  /** Base URL of the dashboard, used in magic links. */
  webUrl: string;
  /** Base URL agents use to reach this server, used in the hook settings. */
  publicUrl: string;
  /** Send cookies only over HTTPS. True in production. */
  cookieSecure: boolean;
  /** The current time. Tests pass a fake clock. */
  now: () => Date;
  /** Live messages for each team's dashboards. */
  bus: TeamBus;
  /** Each team's enabled rules, for the hook endpoint. */
  rules: RuleCache;
  /** Hook requests held for a lead's approval. */
  approvals: ApprovalHub;
  /** How long a held request waits for a lead. Tests shorten it. */
  approvalWaitMs: number;
  /** GitHub and Google sign-in, when configured. */
  oauth: OAuthConfig;
  /** Notifications on phones and browsers, when configured. */
  push?: PushSender;
};

export type BuildAppOptions = Omit<AppDeps, 'now' | 'bus' | 'rules' | 'approvals' | 'approvalWaitMs' | 'oauth'> & {
  oauth?: OAuthConfig;
  now?: () => Date;
  bus?: TeamBus;
  approvalWaitMs?: number;
  logger?: FastifyServerOptions['logger'];
  /** How many proxies in front of the server to trust for the client's IP. 0 trusts none. */
  trustProxy?: number;
  /** The built web app (`apps/web/dist`). When set, this server also serves the dashboard. */
  webDist?: string;
};

export async function buildApp({
  logger,
  now = () => new Date(),
  bus = new TeamBus(),
  approvalWaitMs = APPROVAL_WAIT_MS,
  oauth = {},
  trustProxy = 0,
  webDist,
  ...rest
}: BuildAppOptions): Promise<FastifyInstance> {
  const approvals = new ApprovalHub();
  const deps: AppDeps = { ...rest, now, bus, rules: new RuleCache(now), approvals, approvalWaitMs, oauth };
  const app = Fastify({
    // Fastify ignores a bare hop count, because it can't tell whether the request really came through a
    // proxy. On Render it always does (the app isn't reachable any other way), so trust the nearest
    // `trustProxy` addresses: the client's IP is the entry the outermost trusted proxy added.
    trustProxy: trustProxy > 0 ? (_address: string, hop: number) => hop < trustProxy : false,
    rewriteUrl: (request) => routeUrl(request.url ?? '/', Boolean(webDist)),
    // Callers can add a stream or level, but never drop the rules about what may be logged.
    logger:
      logger === false
        ? false
        : { ...(typeof logger === 'object' ? logger : {}), serializers: { req: requestForLog }, redact: ['req.headers.authorization', 'req.headers.cookie'] },
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandler(app);
  // Before the server waits for open requests to finish, so held ones can.
  app.addHook('preClose', (done) => {
    approvals.close();
    done();
  });

  // Awaited so their hooks are in place before ours and before any route is added.
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(websocket);
  registerAuth(app, deps);
  registerTeamAccess(app);
  registerDevTokenAuth(app);

  app.get('/health', () => ({ status: 'ok' }));
  authRoutes(app, deps);
  teamRoutes(app, deps);
  inviteRoutes(app, deps);
  tokenRoutes(app, deps);
  hookRoutes(app, deps);
  mcpRoutes(app, deps);
  sessionRoutes(app, deps);
  flagRoutes(app, deps);
  noteRoutes(app, deps);
  claimRoutes(app, deps);
  ruleRoutes(app, deps);
  approvalRoutes(app, deps);
  pushRoutes(app, deps);
  liveRoutes(app, deps);
  if (webDist) await registerWeb(app, webDist);

  return app;
}
