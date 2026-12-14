/**
 * Tunnus service discovery registration for anno-api.
 *
 * Registers the official church-year texts always, and a local-texts entry when
 * LOCAL_TEXTS_UPSTREAM_URL is set (anno then relays `?local=true` requests to that upstream).
 * Off unless DISCOVERY_ENABLED is true and the Tunnus client credentials are set.
 * A failed registration logs a warning and never stops the API from serving.
 *
 * Contract (see docs/local-texts.md):
 *   official: type "anno-api", capabilities ["church_year", "official_texts"], metadata.source "official"
 *   local:    type "anno-api", capabilities ["church_year", "church_year_local"], metadata.source "local"
 */
import { startServiceDiscovery } from '@tunnus/discovery';

const DEFAULT_TUNNUS_URL = 'https://tunnus.riihimaenseurakunta.fi';

function isTrue(value) {
  return ['1', 'true', 'yes', 'on'].includes((value ?? '').trim().toLowerCase());
}

function trimmed(value) {
  const v = (value ?? '').trim();
  return v === '' ? undefined : v;
}

/**
 * Build the service descriptors to register from the environment.
 * Returns [] when discovery is disabled or the configuration is incomplete.
 * Exported for tests.
 */
export function discoveryServices(env = process.env) {
  const publicUrl = trimmed(env.PUBLIC_URL)?.replace(/\/+$/, '');
  const venue = trimmed(env.DISCOVERY_VENUE) ?? 'parish-wide';
  const localUpstream = trimmed(env.LOCAL_TEXTS_UPSTREAM_URL);

  const services = [
    {
      id: 'anno-vuosi-official',
      name: 'Kirkkovuosi (virallinen)',
      type: 'anno-api',
      venue,
      endpointUrl: publicUrl,
      auth: { type: 'none' },
      capabilities: ['church_year', 'official_texts'],
      metadata: { source: 'official', api_version: 'v1' },
    },
  ];

  if (localUpstream) {
    services.push({
      id: 'anno-vuosi-local',
      name: 'Kirkkovuosi (paikalliset tekstit)',
      type: 'anno-api',
      venue,
      endpointUrl: publicUrl,
      auth: { type: 'none' },
      capabilities: ['church_year', 'church_year_local'],
      metadata: { source: 'local', api_version: 'v1', local_param: 'local=true' },
    });
  }
  return services;
}

/**
 * Start discovery registration. Returns a handle with stop(), or null when off.
 */
export async function startAnnoDiscovery(
  env = process.env,
  log = console,
) {
  if (!isTrue(env.DISCOVERY_ENABLED)) return null;

  const clientId = trimmed(env.TUNNUS_CLIENT_ID);
  const clientSecret = trimmed(env.TUNNUS_CLIENT_SECRET);
  const publicUrl = trimmed(env.PUBLIC_URL);
  if (!clientId || !clientSecret || !publicUrl) {
    log.warn('Discovery enabled but TUNNUS_CLIENT_ID, TUNNUS_CLIENT_SECRET or PUBLIC_URL is missing; skipping');
    return null;
  }

  const tunnusUrl = (trimmed(env.TUNNUS_URL) ?? DEFAULT_TUNNUS_URL).replace(/\/+$/, '');
  const clients = [];

  for (const service of discoveryServices(env)) {
    try {
      const client = await startServiceDiscovery({
        tunnusUrl,
        clientId,
        clientSecret,
        service,
        heartbeatIntervalSec: 60,
      });
      clients.push(client);
      log.info(`Registered ${service.id} with Tunnus discovery at ${publicUrl}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.warn(`Tunnus discovery registration failed for ${service.id}; anno-api keeps running without it: ${message}`);
    }
  }

  if (clients.length === 0) return null;
  return {
    stop: async () => {
      await Promise.allSettled(clients.map((c) => c.stop?.()));
    },
  };
}
