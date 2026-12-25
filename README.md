# Birava

> Strava for beer. Log a drink, and Birava groups your check-ins into sessions you can share with the people you follow and your crews.

Birava is a mobile-first PWA built with Next.js, Prisma, PostgreSQL and Tailwind CSS.

## What it does

- **Log** a drink in a couple of taps, with an optional name, venue and photo. It works offline and syncs later.
- **Sessions** form by themselves: check-ins less than four hours apart belong together. Share your own as a recap image.
- **Feed**, cheers and comments for the people you follow.
- **Crews**: private groups with a leaderboard that counts from the moment each member joined.
- **Stats and achievements** that celebrate variety, never volume.
- **Push notifications**, and an installable app for iOS and Android.

## Tech stack

| Layer | Tech |
|---|---|
| Framework | Next.js 15.5 (App Router), React 19, TypeScript |
| Styling | Tailwind CSS v4, custom shadcn-style components |
| Data | PostgreSQL, Prisma 6 |
| Public API | Hono with zod-openapi, under `/api/v1` |
| Service worker | Own TypeScript worker in `sw/`, bundled to `public/sw.js` |
| Photos | sharp, Vercel Blob (local disk in development) |
| Hosting | Vercel, with scheduled jobs on GitHub Actions |

## Run it locally

You need Docker. The app, its dependencies and the database all run in containers.

```bash
git clone https://github.com/nielsvantslot/Birava.git
cd Birava
cp .env.example .env
npm run docker:up
```

Then open [http://localhost:3000](http://localhost:3000). The first start takes longer, because it installs the dependencies. Migrations run on every start, and code changes reload by themselves.

| Command | What it does |
|---|---|
| `npm run docker:logs` | Follow the app and database logs |
| `npm run docker:down` | Stop everything |
| `docker exec birava-app npm run db:migrate:dev` | Create and apply a migration |
| `docker exec -e SEED_DEMO=true birava-app npm run db:seed` | Fill an empty database with demo data |

Postgres is published on host port **5433**.

## Check your work

```bash
docker exec birava-app npm run lint
docker exec birava-app npx tsc --noEmit
docker exec birava-app npm run depcruise
docker exec birava-app npm run test:unit

# Integration tests use their own database
npm run db:test:up
docker exec birava-app npm run test:integration
```

Never run a bare `vitest` in the container: the integration tests would truncate your development database.

## Deploy

Vercel builds `staging` and `main`. Work goes through a pull request into `dev`, then `staging`, then `main`.

| Variable | Needed for |
|---|---|
| `DATABASE_URL` | Always |
| `CRON_SECRET` | Every Vercel deployment: guards the scheduled jobs |
| `BLOB_READ_WRITE_TOKEN` | Every Vercel deployment: photo storage |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | Push notifications (all or none) |

The app validates these at startup (`lib/env/ServerEnvParser.ts`) and refuses to start when a required one is missing. GitHub Actions needs its own secrets for the jobs and backups, listed in `docs/database-backups.md`.

## Find your way around

| Path | Contents |
|---|---|
| `app/` | Pages, route handlers and the v1 API |
| `modules/` | Features, each split into domain, application, server, actions and client |
| `components/` | UI |
| `lib/` | Shared platform code |
| `prisma/` | Schema, migrations and the demo seed |
| `docs/architecture.md` | How the backend fits together |
| `docs/adr/` | Decisions and the rules between modules |
| `CLAUDE.md` | Product rules and known pitfalls |
