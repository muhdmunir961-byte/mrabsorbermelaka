# Deploying to Coolify

Two applications (API and web) and one Turso/libSQL database. Google OAuth
replaces the old Telegram/OTP login.

## Required secrets

Generate session/field keys once and keep them in Coolify (never in Git):

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64'))" # SESSION_SECRET
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))" # FIELD_ENCRYPTION_KEY
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))" # FIELD_INDEX_KEY
```

Set the Turso values (`TURSO_DATABASE_URL`, optional `TURSO_SYNC_URL`,
`TURSO_AUTH_TOKEN`), Google OAuth values (`GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, optional `GOOGLE_ALLOWED_DOMAINS`,
`APP_BASE_URL`), `CORS_ORIGIN`, and `TRUST_PROXY=true`.

## Deploy order

1. Create the Turso database and apply migrations (`npm run db:migrate:deploy`)
   and bootstrap branches/services.
2. Register an employee with their Google email using
   `apps/api/prisma/register-employee.ts`.
3. Deploy the API with persistent volume `/data` for uploads and the optional
   embedded replica DB file (`/data/app.db`).
4. Deploy the web app with `API_UPSTREAM` pointing to the API and
   `VITE_API_BASE_URL` empty.
5. Verify `GET /health/ready`, then sign in with Google and confirm logout.

Do not run the demo seed in production. Back up the Turso database regularly
and test restore before go-live.
