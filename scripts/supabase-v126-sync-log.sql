-- ============================================================================
-- V126 (MASTER_SPEC Section 175): delta-read change log -> dedicated table
-- public.cafm_sync_log. One row per site revision: which state kinds changed
-- and which work-request ids changed/deleted. The route reads it for
-- GET /api/cafm-state?since=N and appends one row per successful save
-- (pruning to the last 200 revisions per site on write). The log lives next to
-- cafm_site_revision, OUTSIDE the strict state schema, so delta reads keep
-- working even while the state itself is being repaired.
--
-- The application's state pipeline is deliberately untouched: cafm_blocks, the
-- security_invoker view, cafm_save_state and the revision table keep their
-- exact contracts. This file only ADDS one small table with the same
-- explicit-grant posture as every other CAFM table.
--
-- Safe to run twice (idempotent). One transaction = atomic cutover.
-- REHEARSED OFFLINE before the paste (2026-12-05, embedded local PostgreSQL
-- 18.7 on Windows, Supabase-style roles created with service_role bypassrls):
-- file applied TWICE cleanly; 9a = 6 columns; 9b = RLS on, 0 policies,
-- service_role-only grants (SELECT/INSERT/UPDATE/DELETE); 9c = service_role
-- upsert+select+delete OK, anon and authenticated blocked by RLS. Rehearsal
-- result: ALL 10 PASS (/tmp/v97-rehearsal/v126c.cjs).
-- PENDING PASTE: until applied, the route falls back to an in-memory
-- per-instance log and full-state GETs (always safe).
--
-- ROLLBACK (top, per house rules): see the bottom of this file.
-- ============================================================================

begin;

-- 1) The change-log table. PK (site_id, revision): one row per revision,
--    upserted with ON CONFLICT by the route's PostgREST write.
create table if not exists public.cafm_sync_log (
  site_id        text        not null,
  revision       bigint      not null,
  changed_kinds  jsonb       not null default '[]'::jsonb,
  changed_wr_ids jsonb       not null default '[]'::jsonb,
  deleted_wr_ids jsonb       not null default '[]'::jsonb,
  created_at     timestamptz not null default now(),
  primary key (site_id, revision)
);

-- 2) Index for the per-site read (revision window scan).
create index if not exists cafm_sync_log_site_revision_idx
  on public.cafm_sync_log (site_id, revision);

-- 3) Row Level Security stays on with no policies: anon/authenticated are fully
--    blocked; only the service role key used by the server reads and writes.
alter table public.cafm_sync_log enable row level security;

-- 4) Explicit grants to the service role only (same posture as cafm_blocks /
--    cafm_site_revision).
grant select, insert, update, delete on public.cafm_sync_log to service_role;

commit;

-- ============================================================================
-- VERIFICATION QUERIES (run after the commit; expected results noted inline)
-- ============================================================================

-- 9a. The table exists with the expected columns and PK.
select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'cafm_sync_log'
order by ordinal_position;
-- expected: site_id text, revision bigint, changed_kinds jsonb,
-- deleted_wr_ids jsonb, changed_wr_ids jsonb, created_at timestamptz (order may
-- vary by creation path); PK on (site_id, revision).

-- 9b. RLS on, zero policies, service_role granted. Run as service_role:
--      insert/select/upsert/delete all work (rehearsed: yes).
--    Run as anon or authenticated: 0 rows / permission denied (rehearsed: yes).
select relrowsecurity as rls_on, (select count(*) from pg_policies where schemaname = 'public' and tablename = 'cafm_sync_log') as policies
from pg_class where oid = 'public.cafm_sync_log'::regclass;
-- expected: rls_on = t, policies = 0.
select grantee, privilege_type
from information_schema.role_table_grants
where table_schema = 'public' and table_name = 'cafm_sync_log'
order by grantee, privilege_type;
-- expected: service_role with SELECT/INSERT/UPDATE/DELETE only.

-- 9c. Smoke write/read as service_role (delete it again afterwards):
-- insert into public.cafm_sync_log (site_id, revision, changed_kinds, changed_wr_ids, deleted_wr_ids)
--   values ('02-ESOC', 999999, '["workRequests"]', '["2026000001"]', '[]')
--   on conflict (site_id, revision) do update set changed_kinds = excluded.changed_kinds;
-- select site_id, revision, changed_kinds, changed_wr_ids from public.cafm_sync_log where site_id = '02-ESOC' and revision = 999999;
-- delete from public.cafm_sync_log where site_id = '02-ESOC' and revision = 999999;
-- expected: one row visible to service_role, then gone.

-- EMERGENCY ROLLBACK (V126 -> no change-log table). The app degrades safely on
-- its own (in-memory log + full-state GET fallback), so this is only for a real
-- emergency:
--   begin;
--   drop table if exists public.cafm_sync_log;
--   commit;
-- ============================================================================
