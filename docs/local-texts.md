# Local Parish Texts (`?local=true`) & Discovery

> **Status:** Specification & client integration ready (`canva-pieco-app`). Not yet implemented in `anno-api` routes — `?local=true` is currently ignored and returns official texts as a safe fallback.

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

`anno-api` instances register in the Tunnus Discovery catalog (`/api/v1/discovery`) using `type: "anno-api"` and capability `"church_year"`.

### Option A: Single Anno instance serving both Official and Local

Register one service advertising both capabilities:

```json
{
  "id": "anno-vuosi",
  "type": "anno-api",
  "url": "https://vuosi.riihimaenseurakunta.fi",
  "capabilities": ["church_year", "official_texts", "local_texts"],
  "metadata": {
    "source": "official"
  }
}
```

- **Official mode**: client calls `GET /api/v1/date/:date?cycles=false`
- **Local mode**: client calls `GET /api/v1/date/:date?cycles=false&local=true`

### Option B: Separate Local Parish Texts service

If local overrides are hosted in a dedicated service, register it with `local_texts` and `metadata.source: "local"`:

```json
{
  "id": "anno-local-riihimaki",
  "type": "anno-api",
  "url": "https://vuosi-local.riihimaenseurakunta.fi",
  "capabilities": ["church_year", "local_texts"],
  "metadata": {
    "source": "local",
    "venue": "keskuskirkko"
  }
}
```

Clients that discover a service with `capabilities` containing `"local_texts"` or `metadata.source === "local"` route `local=true` requests to that service URL, while keeping Official requests on the primary `anno-api` URL.
