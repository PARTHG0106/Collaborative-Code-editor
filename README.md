---
title: My App Space
emoji: 🚀
colorFrom: blue
colorTo: indigo
sdk: docker
app_port: 7860
---

# SyncScript - Collaborative Real-Time Code Editor

SyncScript is a high-performance, production-grade collaborative real-time code editor built on a modern TypeScript monorepo using React, Express, PostgreSQL, Prisma, and Turborepo. It features a stunning glassmorphic interface, state-of-the-art secure token rotation, and modular components.

## 🚀 Features & Milestones

### Phase 1: Foundational Monorepo Setup
- **Monorepo Structure**: Orchestrated with Turborepo and npm workspaces for fast parallel building and caching.
- **Backend Service**: Express API server in TypeScript featuring modular routing, operational errors, and global exception handlers.
- **Frontend Client**: React + Vite + TypeScript single-page application styled with premium dark-mode glassmorphic components.
- **Prisma Integration**: PostgreSQL database integration via Prisma ORM including schema model, health check routines, and automatic seeding.
- **Containerization**: Out-of-the-box local developer service configurations using Docker Compose.
- **Testing Suite**: In-memory unit and integration tests configured with Vitest, React Testing Library, and Supertest.

### Phase 2: Secure JWT Authentication (Current)
- **Token Rotation Engine**: Implements short-lived Access Tokens (JWT) and long-lived Refresh Tokens (stored in secure HTTP-Only, SameSite cookies).
- **Replay Attack Mitigation**: Stores and verifies refresh tokens in the database, matching them on reuse, and rotating them during transparent token renewals.
- **Silent Refresh Interceptor**: Standardizes API calls via a dedicated Axios client that hooks into `401 Unauthorized` errors and fetches a new session automatically without disrupting the client state.
- **Secure Route Guards**: Redirects unauthenticated traffic away from private views like `/dashboard` back to `/login` using React Router.
- **Responsive Auth Views**: Beautiful, interactive login and registration forms featuring responsive input layouts, status spinners, and error banners.

---

## 📁 Project Architecture

```text
Collaborative-Code-editor/
├── apps/
│   ├── server/           # Express API Server (Node.js, TypeScript, Prisma)
│   └── web/              # React Frontend client (Vite, TypeScript, React Router)
├── packages/
│   ├── eslint-config/    # Shared linting configs
│   └── typescript-config/# Shared TS compilations configurations
├── docker-compose.yml    # Database containers
├── package.json          # Workspace package settings
├── turbo.json            # Turborepo task dependencies
└── CHANGELOG.md          # Project version updates
```

---

## 🛠️ Tech Stack

- **Monorepo**: Turborepo, npm Workspaces
- **Frontend**: React 18, Vite, TypeScript, React Router 6, Lucide Icons, Vanilla CSS Glassmorphism
- **Backend**: Node.js, Express, TypeScript, Zod, BcryptJS, JsonWebToken, Cookie Parser
- **Database & ORM**: PostgreSQL, Prisma ORM
- **Testing**: Vitest, React Testing Library, Supertest, JSDOM
- **Code Quality**: ESLint, Prettier

---

## ⚙️ Quick Start

### 1. Prerequisites
- Node.js 20.19+, 22.12+, or 24+. The repository's pinned development version is in `.nvmrc`.
- npm 10 or newer (the lockfile was generated with npm 11)
- Docker Desktop (Optional, for database)

### 2. Configure the environment
Copy the root example file and replace the two JWT placeholders with independent secrets of at least 32 characters:

```bash
cp .env.example .env
openssl rand -base64 48
```

On PowerShell, use `Copy-Item .env.example .env` instead of `cp`.

The local PostgreSQL database is named `collab_editor` in both `.env.example` and Docker Compose. Start PostgreSQL with:

```bash
docker compose up -d postgres
```

Prisma commands load the root `.env`. They prefer `DIRECT_URL` when set and otherwise use `DATABASE_URL`. Before running a migration, check the database name in the selected URL so it points to the intended database. The local example targets `collab_editor`. Prisma validates the PostgreSQL URL, database name, and supported `public` schema before CLI commands run.

### 3. Install dependencies
Install the locked workspace dependencies from the repository root:
```bash
npm ci
```

### 4. Prepare the database
Generate Prisma Client:
```bash
npm run db:generate --workspace=apps/server
```
Apply the committed migrations to the selected local database:
```bash
npm run db:migrate --workspace=apps/server
```
`db:migrate` uses Prisma's development migration workflow. For deployment, use the guarded `db:deploy` command documented in [database deployment](docs/database-deployment.md).

### 5. Running the Project Locally
Start both the React client and the Express backend simultaneously in development mode:
```bash
npm run dev
```

- **Frontend client**: http://localhost:5173
- **Backend API**: http://localhost:3000

---

## 🚀 Deployment Notes

Vite reads frontend settings from `apps/web/.env.local` or the build environment.
The repository root `.env` is for the API and Prisma. Development uses port 3000
by default. Only use public values in `VITE_*` settings.

On Vercel set `VITE_WS_URL=https://parthg0106-syncscript-api.hf.space` for both
Production and Preview. Vercel builds require this setting because the HTTP
rewrite does not host WebSockets. `VITE_API_URL` defaults to `/api` through
the rewrite. Rebuild after changing these settings. Other production hosts
default to same-origin `/api` and Socket.IO and must proxy both or provide
their own URLs.

The API is deployed as a Docker Space on Hugging Face. Two values must agree or the
Space will start successfully and still be killed as unhealthy, because Hugging Face
routes all traffic to `app_port`:

- `app_port` in this file's front matter
- `ENV PORT` / `EXPOSE` in the `Dockerfile`

Both are currently `7860`.

Required Space configuration:

- **Secrets**: `DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `HF_TOKEN`, `SMTP_PASS`
- **Variables**: `CORS_ORIGINS`, and `ENABLE_TERMINAL` only if the interactive terminal is wanted

For the current terminal sandbox, Cloudflare D1 settings and migration steps,
see [the existing Space deployment guide](docs/existing-space-deployment.md).
Keep the existing Space on the Docker SDK; the Static SDK cannot run this backend.

---

## 🧪 Testing

Both workspaces contain full unit and integration test suites. Run tests globally with:
```bash
npm test
```
To run the project linter:
```bash
npm run lint
```
To build all projects:
```bash
npm run build
```

Project Live at: https://parthg0106.dev
