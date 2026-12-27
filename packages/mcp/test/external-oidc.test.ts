/**
 * The provider's access tokens on /mcp, and MCP_LOCAL_ACCOUNTS=false. Uses the fake OpenID provider.
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hash } from '@node-rs/argon2';
import { generateKeyPair, SignJWT, type CryptoKey, type JWTPayload } from 'jose';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { issueAccessToken } from '../src/oauth/jwt.js';
import type { AuthorizationServerOptions } from '../src/oauth/authorization-server.js';
import { parseOidcConfig, type OidcConfig } from '../src/oauth/oidc.js';
import { SqliteAuthStore, SqliteUserStore } from '../src/storage/sqlite.js';
import { startFakeOidcProvider, type FakeOidcProvider } from './fake-oidc-provider.js';

const CLIENT_ID = 'https://client.example/oauth/client.json';
const REDIRECT_URI = 'https://client.example/callback';

interface Running { app: FastifyInstance; base: string; users: SqliteUserStore; store: SqliteAuthStore; secret: Uint8Array }

let dir: string;
let idp: FakeOidcProvider;
let oidc: OidcConfig;
const running: Running[] = [];

async function start(authorization: AuthorizationServerOptions, publicUrl = 'http://127.0.0.1'): Promise<Running> {
  const store = new SqliteAuthStore(join(dir, running.length + '.sqlite'));
  const users = new SqliteUserStore(store.getDatabase());
  const secret = randomBytes(32);
  const app = await buildApp({
    publicUrl, jwtSecret: secret, store, users, logger: false,
    authorization: {
      fetchClientMetadata: async (clientId: string) => ({ client_id: clientId, redirect_uris: [REDIRECT_URI] }),
      ...authorization,
    },
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  const base = typeof address === 'object' && address ? `http://127.0.0.1:${address.port}` : '';
  const result = { app, base, users, store, secret };
  running.push(result);
  return result;
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'kirkkovuosi-external-'));
  idp = await startFakeOidcProvider();
  oidc = parseOidcConfig({ OIDC_ISSUER: idp.issuer, OIDC_CLIENT_ID: idp.clientId, OIDC_CLIENT_SECRET: idp.clientSecret })!;
});

after(async () => {
  for (const r of running) await r.app.close();
  await idp.close();
  rmSync(dir, { recursive: true, force: true });
});

function token(claims: JWTPayload = {}, options: { alg?: 'RS256' | 'ES256'; key?: CryptoKey; expires?: string | null } = {}) {
  const alg = options.alg ?? 'RS256';
  const jwt = new SignJWT({ iss: idp.issuer, aud: 'http://127.0.0.1/mcp', sub: 'ext-1', email: 'ext@seurakunta.fi', email_verified: true, ...claims })
    .setProtectedHeader({ alg, kid: alg === 'RS256' ? 'test-key' : 'test-key-ec' })
    .setIssuedAt();
  if (options.expires !== null) jwt.setExpirationTime(options.expires ?? '5m');
  return jwt.sign(options.key ?? idp.signingKeys[alg]);
}

async function mcpStatus(r: Running, bearer: string) {
  const res = await fetch(r.base + '/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + bearer },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  await res.text();
  return res.status;
}

const servers = async (r: Running) =>
  ((await (await fetch(r.base + '/.well-known/oauth-protected-resource/mcp')).json()) as { authorization_servers: string[] }).authorization_servers;

const authorizeQuery = () => new URLSearchParams({
  response_type: 'code', client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, code_challenge: 'c', code_challenge_method: 'S256',
});

const postForm = (r: Running, path: string, form: Record<string, string>) => fetch(r.base + path, {
  method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(form).toString(), redirect: 'manual',
});

const signInPage = async (r: Running) => (await fetch(r.base + '/oauth/authorize?' + authorizeQuery())).text();

describe('provider access tokens on /mcp', () => {
  let r: Running;
  before(async () => { r = await start({ oidc: { ...oidc, createUsers: true }, acceptOidcTokens: true }); });

  it('are refused unless the setting is on', async () => {
    const off = await start({ oidc: { ...oidc, createUsers: true } });
    assert.equal(await mcpStatus(off, await token()), 401);
    assert.deepEqual(await servers(off), ['http://127.0.0.1']);
  });

  it('are accepted for this audience (RS256 and ES256) and create the same account as sign-in', async () => {
    assert.equal(await mcpStatus(r, await token()), 200);
    assert.equal(await mcpStatus(r, await token({ aud: ['http://127.0.0.1/mcp'] }, { alg: 'ES256' })), 200);
    const user = r.users.getUserByEmail('ext@seurakunta.fi')!;
    assert.equal(r.users.getUserIdByOidcIdentity(idp.issuer, 'ext-1'), user.id);
    assert.equal(r.users.listUsers().length, 1);
  });

  it('are rejected for another audience, issuer, key or time', async () => {
    const { privateKey } = await generateKeyPair('RS256');
    for (const bad of [
      token({ aud: idp.clientId }),
      token({ aud: 'http://127.0.0.1' }),
      token({ aud: 'http://127.0.0.1/mcp/' }),
      token({ aud: ['http://127.0.0.1/mcp', 'other'] }),
      token({ iss: 'https://other.example/' }),
      token({}, { key: privateKey }),
      token({}, { expires: '-1m' }),
      token({}, { expires: null }),
    ]) assert.equal(await mcpStatus(r, await bad), 401);
  });

  it('give no access to a person without an account when OIDC_CREATE_USERS is off', async () => {
    const closed = await start({ oidc, acceptOidcTokens: true });
    assert.equal(await mcpStatus(closed, await token()), 403);
    assert.equal(closed.users.listUsers().length, 0);
    closed.users.createUser({ id: 'u1', name: 'Olemassa', email: 'ext@seurakunta.fi', createdAt: Date.now() });
    assert.equal(await mcpStatus(closed, await token({ email_verified: false })), 403);
    assert.equal(await mcpStatus(closed, await token()), 200);
  });

  it('are listed in the metadata after this server', async () => {
    assert.deepEqual(await servers(r), ['http://127.0.0.1', idp.issuer]);
  });
});

describe('local accounts off', () => {
  let r: Running;
  before(async () => {
    r = await start({ oidc, localAccounts: false, acceptOidcTokens: true });
    r.users.createUser({ id: 'old', name: 'Vanha', email: 'vanha@seurakunta.fi', passwordHash: await hash('pitkä-salasana-1', { algorithm: 2 }), createdAt: Date.now() });
  });

  it('shows only single sign-on', async () => {
    const html = await signInPage(r);
    assert.match(html, /\/oidc\/login/);
    assert.doesNotMatch(html, /name="password"|\/oauth\/register/);
  });

  it('refuses registration and password sign-in', async () => {
    const oauth = (await signInPage(r)).match(/oauth=([^"&]+)/)![1]!;
    const register = await postForm(r, '/oauth/register', { oauth, email: 'uusi@seurakunta.fi', password: 'pitkä-salasana-1', password2: 'pitkä-salasana-1' });
    assert.equal(register.status, 403);
    assert.equal(r.users.getUserByEmail('uusi@seurakunta.fi'), undefined);
    const login = await postForm(r, '/oauth/authorize', { oauth, email: 'vanha@seurakunta.fi', password: 'pitkä-salasana-1' });
    assert.equal(login.status, 403);
    assert.doesNotMatch(await login.text(), /name="ticket"/);
  });

  it('honours embedded tokens only for accounts linked to the provider', async () => {
    const access = await issueAccessToken(r.secret, 'http://127.0.0.1', 'http://127.0.0.1/mcp', 'old', CLIENT_ID, 'mcp');
    r.store.saveRefreshToken({ token: 'rt', clientId: CLIENT_ID, subject: 'old', scope: 'mcp', expires: Date.now() + 60_000 });
    const refresh = () => postForm(r, '/oauth/token', { grant_type: 'refresh_token', refresh_token: 'rt', client_id: CLIENT_ID });
    assert.equal(await mcpStatus(r, access), 401);
    assert.equal((await refresh()).status, 400);
    r.users.linkOidcIdentity(idp.issuer, 'old-sub', 'old');
    assert.equal(await mcpStatus(r, access), 200);
    assert.equal((await refresh()).status, 200);
  });

  it('lists only the provider in the metadata, or this server when provider tokens are not accepted', async () => {
    assert.deepEqual(await servers(r), [idp.issuer]);
    assert.deepEqual(await servers(await start({ oidc, localAccounts: false })), ['http://127.0.0.1']);
  });

  it('needs OIDC', async () => {
    await assert.rejects(start({ localAccounts: false }), /OIDC_ISSUER/);
    await assert.rejects(start({ acceptOidcTokens: true }), /OIDC_ISSUER/);
  });
});

describe('public URL with a path prefix', () => {
  it('keeps the page links and the cookie under the prefix', async () => {
    const r = await start({ oidc }, 'http://127.0.0.1/prefix');
    const html = await signInPage(r);
    assert.match(html, /action="\/prefix\/oauth\/authorize"/);
    assert.match(html, /action="\/prefix\/oauth\/register"/);
    const href = html.match(/href="\/prefix(\/oidc\/login\?oauth=[^"]+)"/)![1]!;
    const login = await fetch(r.base + href, { redirect: 'manual' });
    assert.match(login.headers.get('set-cookie')!, /Path=\/prefix\/oidc;/);
  });
});
