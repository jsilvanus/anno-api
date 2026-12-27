import Fastify, { type FastifyInstance } from 'fastify';
import formbody from '@fastify/formbody';
import { KirkkovuosiConnector } from './connector.js';
import { mountMcpHttp } from './mcp/http.js';
import { mountOAuthMetadata } from './oauth-metadata.js';
import { mayUseAccount, mountAuthorizationServer, type AuthorizationServerOptions } from './oauth/authorization-server.js';
import { OidcRelyingParty } from './oauth/oidc.js';
import { findOrCreateOidcUser } from './oauth/oidc-accounts.js';
import type { AuthStore, UserStore } from './storage/interface.js';

export interface AppOptions {
  publicUrl: string;
  jwtSecret: Uint8Array;
  store: AuthStore;
  users: UserStore;
  authorization?: AuthorizationServerOptions;
  logger?: boolean;
  /** Fastify trustProxy: set to the reverse proxy's address so request.ip is the client's. */
  trustProxy?: boolean | string | string[];
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger ?? true, trustProxy: options.trustProxy ?? false });
  await app.register(formbody);

  const resource = options.publicUrl + '/mcp';
  const auth = options.authorization ?? {};
  const localAccounts = auth.localAccounts ?? true;
  const { oidc } = auth;
  if (!oidc && !localAccounts) throw new Error('MCP_LOCAL_ACCOUNTS=false requires OIDC_ISSUER');
  if (!oidc && auth.acceptOidcTokens) throw new Error('MCP_ACCEPT_OIDC_TOKENS=true requires OIDC_ISSUER');
  const external = oidc && auth.acceptOidcTokens ? new OidcRelyingParty(oidc, options.publicUrl + '/oidc/callback') : undefined;

  // With the provider's tokens accepted and local accounts off, clients are sent to the provider only.
  await mountOAuthMetadata(app, options.publicUrl, external
    ? [...(localAccounts ? [options.publicUrl] : []), oidc!.issuer]
    : [options.publicUrl]);
  await mountAuthorizationServer(app, options.publicUrl, resource, options.jwtSecret, options.store, options.users, auth);
  await mountMcpHttp(app, {
    connector: new KirkkovuosiConnector(),
    publicUrl: options.publicUrl,
    jwtSecret: options.jwtSecret,
    resource,
    ...(localAccounts ? {} : { isAllowed: (userId: string) => mayUseAccount(options.users, userId, auth) }),
    ...(external ? {
      verifyExternalToken: async (token: string) => {
        const payload = await external.verifyAccessToken(token, resource);
        // A linked identity needs no userinfo round trip on every request
        const linkedId = options.users.getUserIdByOidcIdentity(oidc!.issuer, payload.sub);
        const claims = linkedId && options.users.getUser(linkedId)
          ? { sub: payload.sub, emailVerified: false }
          : await external.accessTokenClaims(token, payload);
        const user = findOrCreateOidcUser(options.users, oidc!, claims, app.log);
        if (!user) return undefined;
        const clientId = payload.client_id ?? payload.azp;
        return {
          token,
          clientId: typeof clientId === 'string' ? clientId : 'oauth-client',
          scopes: ['mcp'],
          extra: { userId: user.id },
        };
      },
    } : {}),
  });

  app.get('/health', async () => ({ ok: true }));
  return app;
}
