# Public MCP server catalog

Chat AI shows this list in its **Add MCP server** dialog, grouped by what the
server needs to sign in. The app fetches the JSON files directly from
`raw.githubusercontent.com`, caches them for six hours and does not ship them in
the app bundle, so an entry can be added or corrected without an app release.

The folder starts with `_` on purpose: the persona browser hides such folders,
and the persona test suite ignores JSON without a `messages` array. Do not move
it into a visible category.

## Files

One file per authentication kind:

| File | Use it for |
| --- | --- |
| `no-login.json` | Works without an account. A key may still raise limits; say so in `authNote`. |
| `api-key.json` | The server requires an API key. The form asks for it and stores it in the browser. |
| `token.json` | The server requires a personal access token (GitHub and similar). |
| `oauth.json` | OAuth sign-in in a popup. Chat AI registers itself with the server's authorization server and stores the tokens in this browser. |

Categories are per entry, not per file: `research`, `teaching`, `development`.

## Entry format

```json
{
  "id": "wolfram",
  "name": "Wolfram",
  "url": "https://agenttools.wolfram.com/mcp",
  "description": {
    "en": "One or two sentences for the row.",
    "de": "Ein bis zwei Sätze für die Zeile."
  },
  "categories": ["research", "teaching"],
  "homepage": "https://www.wolfram.com/",
  "authNote": {
    "en": "Optional note, for example a free tier without a key.",
    "de": "Optionale Notiz, zum Beispiel ein kostenloses Kontingent ohne Key."
  },
  "verified": "2026-12-06"
}
```

`api-key.json` and `token.json` additionally require:

- `authHint` (`en`/`de`) — what to create and where to paste it;
- `authUrl` — the page that creates the key;
- `authValuePrefix` — the value pre-filled into the Authorization field,
  usually `"Bearer "`.

All URLs must be absolute `https://` addresses. `id` is lower-case with dashes
and unique across the whole catalog; `name` is at most 80 characters.

## What belongs here

Chat AI connects to MCP servers **from the browser** with the Streamable HTTP
transport. That rules out most of the ecosystem:

- no local `npx`/stdio servers;
- OAuth servers must support dynamic client registration and accept the
  deployment's `https://<origin>/oauth-callback.html` redirect URI (some
  providers allow only localhost or known origins);
- the server must answer this page's origin with CORS headers, including the
  `Authorization` header when a key is used;
- the endpoint must be the MCP URL, not the project website.

A server also has to be useful to researchers, teachers or developers, and it
should be maintained by an organisation users can recognise. A random hosted
wrapper around a public API is not enough.

OAuth entries are addable: the app discovers the authorization server from the
server's `WWW-Authenticate` challenge, registers a public client, runs PKCE in a
popup and stores the tokens in `localStorage`. Check that the redirect URI is
accepted, because a provider with its own connector directory may reject every
origin except its partners. `Alpha Vantage` was removed for that reason: its
registration endpoint accepted only localhost.

## Check and maintain

```bash
npm run test:catalog                     # offline schema and content checks
npm run mcp:check                        # live check: CORS, initialize, tools
npm run mcp:sync                         # live check + refresh "verified" dates
npm run mcp:discover -- --search arxiv   # candidates from the official registry
npm run mcp:discover -- --search pubmed --probe --limit 20
```

`mcp:check` writes `sync-report.json` and `sync-report.md` (both gitignored) and
exits non-zero when an entry fails. A `401`/`403` with CORS is the expected
result for `api-key`, `token` and `oauth` entries without a credential; a
`no CORS header` failure means a browser cannot use the server at all.
`verified` records the day the endpoint answered this browser-like check — it
does not prove that a credential works, only that the address, transport and CORS
headers do. The probe uses `https://chat-ai.academiccloud.de` as its `Origin` by
default; pass `--origin=https://your-deployment.example` when the catalog is
checked for another domain, because a few servers allow only known origins.

`mcp:discover` never merges anything. It prints registry candidates and their
declared auth, optionally probes them, and can write `candidates.json` (also
gitignored) for review. Copy the suitable entries into the right file by hand,
add a German description, and run the checks.

After changing a file, run `npm run test:catalog` and, with network access,
`npm run mcp:check`. Only then run `npm run mcp:sync` to move the `verified`
dates. Regenerating dates without a successful check is not a verification.

## Rules

- Never put a public key, a token, an API key or any other secret in these
  files. A catalog entry is a public advertisement.
- Do not rename this folder or the four file names without changing
  `front/src/utils/mcpCatalog.js` in the Chat AI repository in the same change.
- Keep descriptions honest and free of marketing claims: what the tools do,
  whether an account is needed, and any hard limit a user will hit.
- An OAuth entry is only useful when its authorization server supports dynamic
  client registration and the deployment's redirect URI. Test the live sign-in
  before adding one; a provider that only accepts its own connector origins
  cannot be used.
- Removing an entry is fine when a service is retired; note it in the change
  summary so the app's catalog and the repository stay understandable.
