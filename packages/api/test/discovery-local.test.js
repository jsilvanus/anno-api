import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from '../src/index.js';
import { discoveryServices, startAnnoDiscovery } from '../src/discovery.js';

const silentLog = { info() {}, warn() {} };

describe('discovery registration', () => {
  test('official entry only when no local upstream is set', () => {
    const services = discoveryServices({ PUBLIC_URL: 'https://vuosi.example.fi/' });
    assert.equal(services.length, 1);
    const [official] = services;
    assert.equal(official.type, 'anno-api');
    assert.equal(official.endpointUrl, 'https://vuosi.example.fi');
    assert.deepEqual(official.capabilities, ['church_year', 'official_texts']);
    assert.equal(official.metadata.source, 'official');
  });

  test('adds a local entry when LOCAL_TEXTS_UPSTREAM_URL is set', () => {
    const services = discoveryServices({
      PUBLIC_URL: 'https://vuosi.example.fi',
      LOCAL_TEXTS_UPSTREAM_URL: 'https://paikallinen.example.fi',
      DISCOVERY_VENUE: 'keskuskirkko',
    });
    assert.equal(services.length, 2);
    const local = services[1];
    assert.equal(local.id, 'anno-vuosi-local');
    assert.equal(local.type, 'anno-api');
    assert.equal(local.venue, 'keskuskirkko');
    assert.deepEqual(local.capabilities, ['church_year', 'church_year_local']);
    assert.equal(local.metadata.source, 'local');
  });

  test('returns null when discovery is disabled', async () => {
    const handle = await startAnnoDiscovery({ DISCOVERY_ENABLED: '' }, silentLog);
    assert.equal(handle, null);
  });

  test('returns null and warns when credentials are missing', async () => {
    const warnings = [];
    const log = { info() {}, warn: (m) => warnings.push(m) };
    const handle = await startAnnoDiscovery(
      { DISCOVERY_ENABLED: 'true', PUBLIC_URL: 'https://vuosi.example.fi' },
      log,
    );
    assert.equal(handle, null);
    assert.equal(warnings.length, 1);
  });
});

describe('local texts relay', () => {
  let upstream;
  let upstreamUrl;
  let api;
  let apiUrl;
  const previous = process.env.LOCAL_TEXTS_UPSTREAM_URL;

  before(async () => {
    upstream = createHttpServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ source: 'local', path: req.url }));
    });
    await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;

    process.env.LOCAL_TEXTS_UPSTREAM_URL = upstreamUrl;
    api = createServer();
    await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
    apiUrl = `http://127.0.0.1:${api.address().port}`;
  });

  after(async () => {
    if (previous === undefined) delete process.env.LOCAL_TEXTS_UPSTREAM_URL;
    else process.env.LOCAL_TEXTS_UPSTREAM_URL = previous;
    await new Promise((resolve) => api.close(resolve));
    await new Promise((resolve) => upstream.close(resolve));
  });

  test('local=true is relayed to the upstream with the same path and query', async () => {
    const res = await fetch(`${apiUrl}/api/v1/date/2026-12-24?cycles=false&local=true`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.source, 'local');
    assert.equal(body.path, '/api/v1/date/2026-12-24?cycles=false&local=true');
  });

  test('requests without local=true still use the official data', async () => {
    const res = await fetch(`${apiUrl}/api/v1/today`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.notEqual(body.source, 'local');
  });
});

describe('local texts relay with an unreachable upstream', () => {
  test('answers 502 instead of official texts', async () => {
    const previous = process.env.LOCAL_TEXTS_UPSTREAM_URL;
    process.env.LOCAL_TEXTS_UPSTREAM_URL = 'http://127.0.0.1:1';
    const api = createServer();
    await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${api.address().port}/api/v1/today?local=true`);
      assert.equal(res.status, 502);
    } finally {
      await new Promise((resolve) => api.close(resolve));
      if (previous === undefined) delete process.env.LOCAL_TEXTS_UPSTREAM_URL;
      else process.env.LOCAL_TEXTS_UPSTREAM_URL = previous;
    }
  });
});
