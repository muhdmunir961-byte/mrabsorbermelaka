# Deploying Mr. Absorber HR (Turso + Google login)

The web app (`apps/web`) and API (`apps/api`) run as one origin behind nginx or
the Cloudflare Pages worker. The database is Turso/libSQL, and sign-in uses
Google OAuth/OIDC. Telegram login and phone OTP have been removed.

## Configuration

Never commit real credentials or `.env` files. Inject secrets at runtime.

### API

| Variable                                    | Purpose                                                                                 |
| ------------------------------------------- | --------------------------------------------------------------------------------------- |
| `TURSO_DATABASE_URL`                        | `libsql://...` for remote-only, or `file:/data/app.db` when using embedded replica sync |
| `TURSO_SYNC_URL`                            | Optional `libsql://...` remote URL for embedded replica sync                            |
| `TURSO_AUTH_TOKEN`                          | Turso database token (required for remote/sync in production)                           |
| `SESSION_SECRET`                            | 32+ random characters; signs the session cookie                                         |
| `FIELD_ENCRYPTION_KEY`                      | 32-byte base64 AES key for PII fields                                                   |
| `FIELD_INDEX_KEY`                           | 32+ character HMAC key for blind indexes                                                |
| `CORS_ORIGIN`                               | Exact web origin(s), comma separated                                                    |
| `APP_BASE_URL`                              | Public web URL to redirect to after Google login                                        |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth 2.0 Web Client credentials                                                 |
| `GOOGLE_REDIRECT_URI`                       | `https://<origin>/api/v1/auth/google/callback`                                          |
| `GOOGLE_ALLOWED_DOMAINS`                    | Optional comma-separated email domains allowed to sign in                               |
| `TRUST_PROXY`                               | `true` only behind Cloudflare/nginx so rate limits see the real client IP               |

### Embedded replica sync

Set `TURSO_DATABASE_URL=file:/data/app.db`, `TURSO_SYNC_URL=libsql://...`, and
`TURSO_AUTH_TOKEN`. The API syncs the local SQLite file with Turso on a 30-second
interval (`src/db.ts`). Keep exactly one API replica writing to that volume;
SQLite/libSQL embedded replicas are single-writer.

### Apply migrations

```bash
TURSO_DATABASE_URL=libsql://... TURSO_AUTH_TOKEN=... npm run db:migrate:deploy
TURSO_DATABASE_URL=libsql://... TURSO_AUTH_TOKEN=... npm run db:bootstrap --workspace @mr/api
```

`db:bootstrap` seeds only branches and service types. Do not run the demo seed
in production; it refuses to run when `NODE_ENV=production`.

### Provision the first employee / Google email

```bash
npx tsx apps/api/prisma/register-employee.ts \
  --phone +60... --name "Nama Penuh" --email owner@example.com --role OWNER
```

Then configure the Google OAuth consent screen and authorized redirect URI
(`/api/v1/auth/google/callback`) in Google Cloud.

### Health checks

- `GET /health` — process liveness
- `GET /health/ready` — database reachability (`SELECT 1`)

## Web

Set `VITE_API_BASE_URL` empty when nginx/worker proxies `/api` on the same
origin. Build with `npm run build:web --workspace @mr/web`. The worker/nginx
proxy keeps the session cookie first-party (`HttpOnly`, `SameSite=Lax`, `Secure`
in production) and applies CSP, HSTS, nosniff and frame-deny headers.
