import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { McpUser, UserStore } from '../storage/interface.js';
import type { OidcClaims, OidcConfig } from './oidc.js';

/**
 * Identity → local user: linked identity, then verified e-mail, then (optionally) a new account.
 * Shared by the SSO sign-in and by provider access tokens on /mcp, so both let in the same people.
 */
export function findOrCreateOidcUser(users: UserStore, cfg: OidcConfig, claims: OidcClaims, log: FastifyBaseLogger): McpUser | undefined {
  const linkedId = users.getUserIdByOidcIdentity(cfg.issuer, claims.sub);
  if (linkedId) {
    const linked = users.getUser(linkedId);
    if (linked) {
      users.touchOidcIdentity(cfg.issuer, claims.sub);
      return linked;
    }
    users.unlinkOidcIdentity(cfg.issuer, claims.sub); // the user was deleted
  }

  const trustedEmail = claims.email && (claims.emailVerified || cfg.trustEmail) ? claims.email.toLowerCase() : undefined;
  if (trustedEmail) {
    const existing = users.getUserByEmail(trustedEmail);
    if (existing) {
      users.linkOidcIdentity(cfg.issuer, claims.sub, existing.id);
      log.info({ userId: existing.id }, 'oidc identity linked by e-mail');
      return existing;
    }
  }

  if (!cfg.createUsers) return undefined;
  const user: McpUser = {
    id: randomUUID(),
    name: (claims.name ?? claims.preferredUsername ?? claims.email ?? claims.sub).slice(0, 100),
    ...(trustedEmail ? { email: trustedEmail } : {}),
    createdAt: Date.now(),
  };
  try {
    users.createUser(user);
  } catch {
    return undefined; // a concurrent sign-in created the e-mail first
  }
  users.linkOidcIdentity(cfg.issuer, claims.sub, user.id);
  log.info({ userId: user.id }, 'user created from oidc sign-in');
  return user;
}
