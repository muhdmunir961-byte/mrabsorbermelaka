# Mr. Absorber Melaka — HR System

Internal HR and workshop operations system for Mr. Absorber Melaka:
React + Vite web app (`apps/web`), Fastify + Prisma API (`apps/api`),
shared Zod contracts (`packages/shared`), and a Turso/libSQL database.

## Features

- Google OAuth/OIDC sign-in with active-employee checks (no Telegram/phone OTP)
- Employee directory, create, profile edit, Google email management, status changes
- Attendance clock-in/out with PIN + geofence, manual corrections for foremen/HR
- Leave requests, MC document upload, approvals, team leave calendar, balances
- Payroll preview, editing, approval, paid status, employee payslips, CSV export
- Workshop job board, transitions, commissions, branch filtering
- Dashboard and executive analytics using Asia/Kuala_Lumpur business dates
- In-app notifications and announcements
- Audit trail for sensitive and administrative actions
- CSV exports for employees, attendance, leave and payroll

## Local setup

```bash
cp .env.example .env   # local only; never commit .env
npm ci
npm run db:generate --workspace @mr/api
TURSO_DATABASE_URL=file:./apps/api/prisma/dev.db npm run db:migrate:deploy
TURSO_DATABASE_URL=file:./apps/api/prisma/dev.db npm run db:bootstrap --workspace @mr/api
npm run dev:api
npm run dev:web
```

Google login requires `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
`GOOGLE_REDIRECT_URI` and `APP_BASE_URL`. Register the first employee with:

```bash
npx tsx apps/api/prisma/register-employee.ts \
  --phone +60... --name "Nama Penuh" --email owner@example.com --role OWNER
```

## Verification

```bash
npm run typecheck
npm run lint
npm run format:check
npm run test:unit
npm run build
npm run build:web
```

CI runs the same checks on push and pull request (`.github/workflows/ci.yml`).

## Turso deployment notes

- Remote-only: `TURSO_DATABASE_URL=libsql://...` + `TURSO_AUTH_TOKEN`
- Embedded replica sync: `TURSO_DATABASE_URL=file:/data/app.db`,
  `TURSO_SYNC_URL=libsql://...`, `TURSO_AUTH_TOKEN`; keep a single API writer
- Apply migrations: `npm run db:migrate:deploy`
- Keep secrets in the platform secret manager, never in Git
