/**
 * Anonymous discovery on /mcp: tools/list (and the handshake) work without a token so that an
 * aggregator can list the tools; everything else still needs a valid token.
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { SqliteAuthStore, SqliteUserStore } from '../src/storage/sqlite.js';

let app: FastifyInstance;
let base: string;
let dir: string;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'kirkkovuosi-anon-'));
  const store = new SqliteAuthStore(join(dir, 'test.sqlite'));
  const users = new SqliteUserStore(store.getDatabase());
  app = await buildApp({
    publicUrl: 'http://127.0.0.1',
    jwtSecret: randomBytes(32),
    store,
    users,
    logger: false,
    authorization: {
      registration: { enabled: true, allowedEmailDomains: ['seurakunta.fi', 'evl.fi'] },
      fetchClientMetadata: async (clientId: string) => ({ client_id: clientId, client_name: 'Testiasiakas', redirect_uris: ['https://client.example/callback'] }),
    },
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  base = typeof address === 'object' && address ? `http://127.0.0.1:${address.port}` : '';
});

after(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } };
const toolsList = { jsonrpc: '2.0', id: 2, method: 'tools/list' };
const toolsCall = { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'church_day', arguments: { date: '2026-12-27' } } };

async function post(body: unknown, authorization?: string) {
  return fetch(base + '/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(authorization === undefined ? {} : { authorization }),
    },
    body: JSON.stringify(body),
  });
}

async function readMessages(res: Response) {
  const text = await res.text();
  const data = text.split('\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6)));
  return data.length ? data : (text ? [JSON.parse(text)] : []);
}

describe('anonymous discovery on /mcp', () => {
  it('lists the tools without a token', async () => {
    const res = await post(toolsList);
    assert.equal(res.status, 200);
    const [message] = await readMessages(res);
    const names = message.result.tools.map((t: { name: string }) => t.name);
    assert.ok(names.includes('church_day'));
  });

  it('allows the handshake without a token', async () => {
    const res = await post(init);
    assert.equal(res.status, 200);
    const [message] = await readMessages(res);
    assert.match(message.result.instructions, /Evangelical-Lutheran Church of Finland/);
  });

  it('answers server/discover without 401 (method-not-found is fine)', async () => {
    const res = await post({ jsonrpc: '2.0', id: 4, method: 'server/discover' });
    assert.notEqual(res.status, 401);
  });

  it('answers ping and notifications/initialized without a token', async () => {
    assert.equal((await post({ jsonrpc: '2.0', id: 5, method: 'ping' })).status, 200);
    assert.notEqual((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 401);
  });

  it('lets a batch of discovery messages past the auth gate without a token', async () => {
    // The SDK itself rejects JSON-RPC batches for this protocol version (400); the point here is that auth does not block it.
    const res = await post([init, toolsList]);
    assert.notEqual(res.status, 401);
  });

  it('answers tools/call without a token with 401 and WWW-Authenticate', async () => {
    const res = await post(toolsCall);
    assert.equal(res.status, 401);
    assert.match(res.headers.get('www-authenticate') ?? '', /resource_metadata=.*scope="mcp"/);
  });

  it('answers resources/list, prompts/list and unknown methods without a token with 401', async () => {
    for (const method of ['resources/list', 'resources/read', 'prompts/list', 'prompts/get', 'unknown/method']) {
      const res = await post({ jsonrpc: '2.0', id: 6, method });
      assert.equal(res.status, 401, method);
      assert.match(res.headers.get('www-authenticate') ?? '', /resource_metadata=/, method);
    }
  });

  it('answers a mixed batch without a token with 401', async () => {
    const res = await post([toolsList, toolsCall]);
    assert.equal(res.status, 401);
    assert.match(res.headers.get('www-authenticate') ?? '', /resource_metadata=/);
  });

  it('answers an invalid token with 401 even for discovery methods', async () => {
    const res = await post(toolsList, 'Bearer not-a-real-token');
    assert.equal(res.status, 401);
    assert.match(res.headers.get('www-authenticate') ?? '', /error="invalid_token"/);
  });

  it('answers a non-Bearer Authorization header with 401 even for discovery methods', async () => {
    const res = await post(toolsList, 'Basic Zm9vOmJhcg==');
    assert.equal(res.status, 401);
  });
});
