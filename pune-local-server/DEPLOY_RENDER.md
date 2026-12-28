# Deploying to Render

The server runs 24×7 on Render. It serves the `/monitor` dashboard and runs the stock sync on its own built-in schedule. No PC at the client's office has to stay on.

## What runs where

| | Before (Windows PC) | On Render |
|---|---|---|
| Sync schedule | Windows Task Scheduler | Built into the server (`SCHEDULER_ENABLED=true`) |
| Nightly full run | 01:00 task | 01:00 IST (`SYNC_FULL_AT`); runs on startup if 01:00 was missed |
| Heal run | every 2 h task | every 2 h (`SYNC_HEAL_EVERY_HOURS`) |
| Run history, locks | local `logs/` files | Supabase `sync_runs`, `sync_locks` |
| Store list (`stores.json`) | `src/config/stores.json` | Render **Secret File** `stores.json` |

## 1. Supabase (once)
In the SQL Editor, run `supabase/migrations/004_sync_runs_and_locks.sql`. If `003_sync_ledger.sql` hasn't been run yet, run that first.

## 2. Push the code to a **private** GitHub repo
`.env`, `src/config/stores.json` and `logs/` are git-ignored, so passwords are not committed. Keep it that way.
```bash
git init
git add .
git commit -m "Stock sync server"
git remote add origin git@github.com:<org>/pune-local-server.git   # private repo
git push -u origin main
```

## 3. Create the service on Render
1. Render dashboard → **New → Blueprint** → choose the repo. It reads `render.yaml` and sets up a Singapore **Starter** web service.
   - Don't use the Free plan. Free instances sleep after 15 minutes idle, and the scheduler stops with them.
   - Keep exactly **1 instance**.
2. Fill in the secret values it asks for, using the values from the current `.env`:
   - `SUPABASE_URL`, `SUPABASE_SECRET_KEY`
   - `DB_SERVER`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`
   - `MONITOR_PASSWORD`: the dashboard login password; choose a strong one
   - `MONITOR_ADMIN_KEY`: an extra key for the Re-sync and Compare buttons (optional)
   - `CLIENT_URL`: the frontend URL, if one calls this API
3. Service → **Environment → Secret Files → Add**: filename `stores.json`, content = the full current `src/config/stores.json`.
4. Deploy.

## 4. Check it
- Open `https://<service>.onrender.com/monitor` and log in as `admin` with `MONITOR_PASSWORD`.
- **Store servers reachable** card: if a store shows unreachable here but works from the office, its SQL Server firewall or router only allows certain IPs. Add Render's outbound IPs (service → **Connect → Outbound**) to that store's allow-list for port 1433.
- **Auto-sync** card should say **On**, with the next heal time.
- Logs: service → **Logs**. Lines such as `Sync scheduler on …` and `Sync started …` should appear.

## 5. Switch off the old Windows tasks
After Render is confirmed working, turn off the Windows tasks so the sync isn't done twice. The Supabase locks already stop both machines from syncing the same store at the same moment, but double runs waste time.
```powershell
Get-ScheduledTask PuneStockSync-* | Disable-ScheduledTask
```

## Notes
- Every deploy or restart wipes the local `logs/` folder. That's fine: everything important (ledger, run history, locks) is in Supabase. Logs live in Render's **Logs** tab.
- `/api/v1/reports/*` requires the same login on Render (`REPORTS_REQUIRE_AUTH=true`). Anything calling it must send Basic auth.
- If the main `DB_SERVER` is down, the server keeps running and retries every minute. Only login/user APIs are affected.
- Security: the store SQL Servers are exposed on the internet on port 1433 and use the `sa` account. Strongly recommended: create a read-only SQL login per store for the sync, and limit port 1433 to Render's outbound IPs.
