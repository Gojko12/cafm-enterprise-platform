# DOCKER-START.md - clean-machine start (WP-4, V109 / MASTER_SPEC Section 158)

One machine, four containers: `nginx` (port 80) -> `app` (Next.js + mobile PWA) -> `postgrest` -> `db` (PostgreSQL 16). Plan/BIM files live on the `appdata` volume, the database on the `pgdata` volume. This is the LOCAL-POC profile from the ESA readiness report: no Supabase, no Render, nothing external.

## 1. Prerequisites (clean machine)

- Docker Engine 24+ (on Windows: Docker Desktop with the WSL2 backend), 4 GB free RAM, 10 GB free disk.
- git (to clone the repo), or a copy of the repo folder.
- Nothing else: no Node, no pnpm, no PostgreSQL. All of it runs inside the containers.

## 2. First start (5 commands)

```powershell
git clone https://github.com/Gojko12/cafm-enterprise-platform.git
cd cafm-enterprise-platform
copy env.example .env        # on Linux/macOS: cp env.example .env
notepad .env                  # fill in the 3 values (see below)
docker compose up -d --build
```

The 3 values in `.env`:

- `CAFM_SYNC_TOKEN` - shared API token, at least 32 characters. Generate a NEW random value for this stack (e.g. 43 chars like the live one); do NOT reuse the live Render token.
- `CAFM_SERVICE_KEY` - any value, at least 32 characters (PostgREST ignores key headers; the app requires the variable to exist).
- `POSTGRES_PASSWORD` - strong password for the POC database user `cafm`.

The first build takes ~10-15 minutes (full pnpm install + cloud build inside the image). Watch progress:

```powershell
docker compose logs -f app
```

## 3. Verify (all four must pass)

1. Open `http://localhost` - the portal loads and the sidebar shows the current platform version.
2. Open `http://localhost/mobile` - the mobile PWA loads and syncs.
3. Untokened API access is denied (deny-by-default, V103):
   `curl.exe http://localhost/api/cafm-state -H "X-CAFM-Site: 02-ESOC"`
   Expected: `401` with `{"error":"The CAFM sync API requires a valid token (CAFM_SYNC_TOKEN)."}`.
4. Tokened state read succeeds (insert your CAFM_SYNC_TOKEN):
   `curl.exe "http://localhost/api/cafm-state?siteId=02-ESOC" -H "Authorization: Bearer <CAFM_SYNC_TOKEN>"`
   A fresh database starts EMPTY (no sites) - that is correct. WP-5 is the migration rehearsal that copies the live Supabase data in.
5. Health endpoint (V112): `curl.exe http://localhost/api/health`
   Expected: HTTP 200 with `"status":"ok"`, `"version":"V112"` or later, uptime and the database/token checks. 503 = degraded: read `checks` for the reason.

## 4. Day-2 commands

- Logs: `docker compose logs -f app` (or `-f db`, `-f postgrest`, `-f nginx`)
- Stop (data survives): `docker compose down`
- Wipe everything, database included (dangerous): `docker compose down -v`
- Update to a new version: `git pull`, then `docker compose up -d --build`
- Plan/BIM files on the volume: `docker compose exec app ls apps/web-portal/.data`

## 5. Backups (run both before every update)

- Database: `docker compose exec db pg_dump -U cafm cafm > cafm-backup.sql`
- Files: the `appdata` volume (plan/BIM files). Copy it out with your preferred method; keep backups OUTSIDE the repo.
- Full state backup through the API (V112): the standard backup script also covers the local stack - point it here with the POC token: `$env:CAFM_STATE_API = "http://localhost/api/cafm-state"; $env:CAFM_SYNC_TOKEN = "<POC token>"; node scripts\backup-state.cjs` (clear `$env:CAFM_STATE_API` afterwards so backups hit the live API again).

## 6. TLS (ESA shape)

The nginx config ships HTTP-only so a clean machine starts without certificates. The TLS block (commented, bottom of `nginx/cafm.conf`) shows the production shape: terminate TLS at the edge, keep the same proxy body. ESA provides the certificates at deployment time; nothing else changes.

## 7. Scope notes

- The database init mounts exactly two scripts: `scripts/postgres-poc-roles.sql` (Supabase parity; PostgREST connects as the owner "cafm" and bypasses the V44 tables' RLS) and `scripts/supabase-v44-blocks.sql` (cafm_blocks, cafm_site_revision, cafm_save_state RPC). The legacy table-era scripts (v49-v97) are NOT mounted - the app writes the V44 blob layout directly.
- Data migration from the live Supabase is WP-5 (rehearsal + reconciliation), not part of this start.
- `CAFM_OBJECT_STORAGE=local` is set in docker-compose.yml: plan files go to the app volume and stream through the authorized `/api/files` route. Nothing is readable without a token.
- The live Render deployment keeps running unchanged; this stack is a separate POC environment.
