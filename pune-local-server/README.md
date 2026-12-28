# Pune Local Server — Backend API

A professional Node.js + Express backend with a layered (MVC + services) architecture, MongoDB/Mongoose, JWT authentication, input validation, centralized error handling, logging, and security middleware.

## Folder Structure

```
src/
  config/        # env, database connection, logger
  controllers/    # request handlers (thin, call services)
  services/       # business logic
  models/         # Mongoose schemas
  routes/         # route definitions, mounted under /api/v1
  middlewares/     # auth, validation, error handling, 404
  validations/     # Joi schemas
  utils/          # ApiError, ApiResponse, catchAsync, token helper
  app.js          # Express app (middleware pipeline)
  server.js       # entry point, DB connect, graceful shutdown
logs/             # winston log files (error.log, combined.log)
```

## Setup

```bash
npm install
cp .env.example .env   # then edit values (JWT_SECRET, MONGO_URI, etc.)
npm run dev             # nodemon, development
npm start                # production
```

## Environment Variables (`.env`)

| Variable | Description |
|---|---|
| `NODE_ENV` | `development` / `production` |
| `PORT` | server port (default 5000) |
| `MONGO_URI` | MongoDB connection string |
| `JWT_SECRET` | secret used to sign JWTs — set a long random value |
| `JWT_EXPIRES_IN` | token lifetime, e.g. `7d` |
| `JWT_COOKIE_EXPIRES_IN` | cookie lifetime in days |
| `CLIENT_URL` | allowed CORS origin |

## API Endpoints

Base URL: `/api/v1`

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| GET | `/health` | public | health check |
| POST | `/auth/register` | public | register a new user |
| POST | `/auth/login` | public | login, returns JWT (body + httpOnly cookie) |
| POST | `/auth/logout` | public | clears auth cookie |
| GET | `/auth/me` | private | current authenticated user |
| GET | `/users` | admin | list all users |
| GET | `/users/:id` | private | get a user by id |
| PATCH | `/users/:id` | admin | update a user |
| DELETE | `/users/:id` | admin | delete a user |

Send the JWT either as `Authorization: Bearer <token>` or rely on the `token` httpOnly cookie set on login.

## Security & Middleware

- `helmet` — secure HTTP headers
- `cors` — restricted to `CLIENT_URL`, credentials enabled
- `express-rate-limit` — 300 requests / 15 min per IP on `/api`
- `express-mongo-sanitize` — strips Mongo operator injection
- `xss-clean` — sanitizes user input
- `hpp` — HTTP parameter pollution protection
- `compression` — gzip responses
- `bcryptjs` — password hashing (cost factor 12)
- centralized error handler normalizes Mongoose/JWT errors into clean JSON responses

## Notes

- All async controllers are wrapped with `catchAsync` so errors flow to the centralized `errorHandler`.
- Use `ApiError(statusCode, message)` to throw operational errors from services/controllers.
- Responses use the consistent shape `{ statusCode, success, message, data }` via `ApiResponse`.

## Stock Sync & Monitoring

Each store's SQL Server is synced into Supabase `stock_balance`. Every store/day result is recorded in Supabase `sync_ledger`, so it is always clear which days are synced and which are not.

### One-time setup
1. Supabase → SQL Editor → run `supabase/migrations/003_sync_ledger.sql`.
2. On the Windows machine (PowerShell **as Administrator**):
   `powershell -ExecutionPolicy Bypass -File scripts\windows\register-sync-tasks.ps1`
   - `PuneStockSync-Full`: nightly 01:00, re-verifies the last `SYNC_LOOKBACK_DAYS` days plus any gaps
   - `PuneStockSync-Heal`: every 2 h, syncs today plus failed or missing days only
3. Optional: set `MONITOR_ADMIN_KEY` in `.env` to protect the dashboard's re-sync and compare buttons.

### Dashboard
Start the server (`npm start`) and open **http://localhost:PORT/monitor**:
- a store × date matrix showing what each day's state is (synced / failed / old data / interrupted / missing …)
- store SQL Server reachability, coverage %, last success, and the latest error
- per day: a **live compare** of SQL Server vs Supabase (missing, extra, and changed rows) and a **Re-sync** button
- **Fix N gaps** per store, plus the recent-runs history

### Commands
| Command | What it does |
|---|---|
| `npm run sync:stock-balance` | full run |
| `npm run sync:heal` | today + failed/missing days |
| `node src/scripts/syncStockBalanceDaily.js --store="MADHURA" --from=2026-12-01` | one store, date range |
| `node src/scripts/syncStockBalanceDaily.js 2026-12-05` | one specific day |
| `npm run sync:status` | last run summary in the terminal |

### Running on Render (cloud, 24×7)
See **[DEPLOY_RENDER.md](DEPLOY_RENDER.md)**. With `SCHEDULER_ENABLED=true`, the server runs the full and heal syncs itself, so no Windows tasks are needed. Run `supabase/migrations/004_sync_runs_and_locks.sql` first.
