# Local Parish Texts (`?local=true`) & Discovery

> **Status:** Relay implemented (v2.1.0). With `LOCAL_TEXTS_UPSTREAM_URL` set, `?local=true` requests are forwarded to that upstream. Without it, `local=true` is ignored and returns official texts. A failing upstream answers `502`; it never returns official texts in place of local ones.

## Query Parameter

All per-date and today endpoints accept an optional `local` boolean query parameter:

```
GET /api/v1/today?local=true
GET /api/v1/date/:date?local=true
GET /api/v1/date/:date/lectionary?local=true
```

| Parameter | Default | Description |
|---|---|---|
| `local` | `false` | When `true`, returns local parish text overrides merged over the official Evankeliumikirja / Jumalanpalvelusten kirja response, falling back to official texts for any field without a local override. |

The response schema (`Day`, `Propers`, `DailyLectionary`) remains identical so clients (such as the Canva Bridge app) can switch between **Official** and **Local** with a single toggle.

---

## Tunnus Service Discovery

`anno-api` registers itself in the Tunnus Discovery catalog (`/api/v1/discovery`) when `DISCOVERY_ENABLED=true` and the Tunnus client credentials are set (see `.env.example`). Registration is best-effort and never stops the API.

Two entries can be registered. Both use type `anno-api` and the same `endpointUrl` (`PUBLIC_URL`):

| Entry | Registered when | `capabilities` | `metadata.source` |
|---|---|---|---|
| Official | always | `["church_year", "official_texts"]` | `"official"` |
| Local | `LOCAL_TEXTS_UPSTREAM_URL` is set | `["church_year", "church_year_local"]` | `"local"` |

Local entries use `metadata.local_param: "local=true"`. A client asks the same instance with `?local=true` to get local texts.

### Contract for other local text providers

Any service can register as a local text provider, not only anno-api. It must:

- answer the same paths and response schema as anno-api (`/api/v1/date/:date`, `/api/v1/today`, ...);
- register with `type: "anno-api"` (or its own type), `capabilities` containing `"church_year_local"`, and `metadata.source: "local"`;
- include `metadata.venue` when the texts belong to one parish venue.

Clients should route `local=true` requests to the registered local entry, and keep official requests on the `official` entry.

### Consumers

`canva-pieco-app` currently uses a fixed `localAnnoUrl` for local texts. It should list official and local sources separately and take local sources from discovery instead.
