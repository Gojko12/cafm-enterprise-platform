# REHEARSAL.md - WP-5 migration rehearsal + reconciliation (V110 / MASTER_SPEC Section 159)

Goal: prove the live data moves into the WP-4 LOCAL-POC stack with zero loss, and produce a per-collection reconciliation report as evidence. The live deployment is NEVER written: the export is the same read-only GET as `backup-state.cjs`, and the import goes through the same `cafm_save_state` rpc the app uses, preserving each site's source revision.

## 0. Prerequisites

1. The repo at V110 state (this commit) - the compose changes below must be in effect.
2. The local stack running per `docs/DOCKER-START.md`: `docker compose up -d --build`, verification steps 1-4 pass. The compose maps nginx's Supabase-shaped `/rest/v1` gateway to `127.0.0.1:3100` (loopback only) for the rehearsal scripts.
3. Both tokens: the LIVE `CAFM_SYNC_TOKEN` (Render) and the POC token you generated into `.env`.
4. GOTCHA (found the hard way): docker compose gives the SHELL's environment variables precedence over `.env`. If `$env:CAFM_SYNC_TOKEN` is set in the PowerShell session (e.g. for migrate), every `docker compose up` builds the app with THAT token instead of the `.env` POC token. Before any compose command, clear it: `Remove-Item Env:\CAFM_SYNC_TOKEN`. Set it again afterwards for the rehearsal scripts - scripts and compose are separate processes.

## 1. Fresh-database check

The rehearsal expects an EMPTY local database. Check:

```powershell
docker compose exec db psql -U cafm -c "select site_id, revision from cafm_site_revision order by site_id"
```

Empty (0 rows) = ready. WP-5 deliberately does not wipe anything; `docker compose down -v` resets the whole stack if needed.

## 2. Import

```powershell
$env:CAFM_SYNC_TOKEN = "<live Render token>"
node scripts\migrate-rehearsal.cjs
```

Expected: five `OK <site>: revision N, 56 blocks, ... state bytes` lines (02-ESOC the largest). Already-present sites are skipped; `--force` re-imports them against their current revision. The script refuses non-loopback destinations.

## 3. Reconcile

```powershell
$env:CAFM_SYNC_TOKEN = "<live Render token>"
$env:CAFM_POC_TOKEN = "<the POC token from .env>"
node scripts\reconcile-report.cjs
```

Expected: every site `OK ... revision X -> X  collections 56  state identical`, one line per collection with matching counts. The destination read goes through the local app (nginx -> app -> PostgREST), so passing reconcile also proves the migrated state passes the app's full state schema.

Save the evidence for the ESA package (WP-10):

```powershell
node scripts\reconcile-report.cjs > C:\Projects\cafm-prep-backups\wp5-rehearsal\rehearsal-report.txt
```

## 4. Reading failures

- `FAIL <site>: destination GET HTTP 401` - the app's token does not match `CAFM_POC_TOKEN`. Check which token the app actually holds: `docker compose exec app printenv CAFM_SYNC_TOKEN`. If it is the LIVE Render token, the compose gotcha above fired: clear the shell variable and re-run `docker compose up -d --build`.
- `FAIL <site>: destination GET HTTP 500` - the migrated state did not pass the local app's schema. This is exactly the class of issue the rehearsal exists to catch (example: the IsInstallation string/boolean drift that broke mobile sync). Check `docker compose logs app` for the zod error, fix the data at the source, re-run with `--force`.
- `!! revision: source N vs destination M` - something wrote to the local stack after the import, or a stale `--force`. Re-run migrate `--force`, then reconcile again.
- `!! <collection>: source X vs destination Y` - data loss in one collection. Re-run migrate `--force`, then reconcile again; if it persists, the rpc import is dropping that collection - investigate before proceeding.
- `state DIFFERS` with every count equal - informational only: something wrote to the destination after the import, or the live site moved between the migrate and reconcile runs. Counts and revisions are the gate.

## 5. What this proves - and does not

Proves: the V44 blob layout moves losslessly; the local PostgreSQL 16 accepts and serves the full live dataset through the app; revision parity; every collection count.

Does not prove: CAD/BIM plan FILES (they live in object storage, not the database - the `cadPlans` collection is metadata only; the file export/import path is part of WP-10's package), performance under load (WP-6 health endpoint), user acceptance (WP-7 tests).

## 6. After the rehearsal

- Keep the local stack for WP-6+ work, or wipe it (`docker compose down -v`). The live deployment was never touched.
- Store the reconcile output (step 3) in `C:\Projects\cafm-prep-backups\wp5-rehearsal\` - it is the WP-5 evidence item for the ESA package (WP-10).
