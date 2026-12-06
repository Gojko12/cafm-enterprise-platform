-- ============================================================================
-- V127 (MASTER_SPEC Section 176): admin sync control -> dedicated table
-- public.cafm_sync_control. One row per site plus one global row (site_id '*').
-- The control lives next to cafm_site_revision, OUTSIDE the strict state
-- schema, so freeze-editing / force-reload keep working even while state saves
-- are broken. Every /api/cafm-state response carries the effective
-- syncControl { mode, reloadEpoch, message } for the requesting site.
--
-- The state pipeline is deliberately untouched: cafm_blocks, the
-- security_invoker view, cafm_save_state and the revision table keep their
-- exact contracts. This file only ADDS one small table with the same
-- explicit-grant posture as every other CAFM table.
--
-- Safe to run twice (idempotent). One transaction = atomic cutover.
-- REHEARSED OFFLINE before the paste (2026-12-05, embedded local PostgreSQL
-- 18.7 on Windows, Supabase-style roles with service_role bypassrls): file
-- applied TWICE cleanly; 9a = 7 columns + PK + mode CHECK; 9b = RLS on, 0 policies,
-- service_role-only grants; 9c = service_role upsert+select+delete OK, anon and
-- authenticated blocked. Rehearsal result: ALL 11 PASS (/tmp/v97-rehearsal/v127c.cjs).
-- PENDING PASTE: until applied, the route uses an
-- in-memory per-instance control (default normal), which is always safe.
--
-- ROLLBACK (top, per house rules): see the bottom of this file.
-- ============================================================================

begin;

-- 1) The control table. PK site_id (one row per site, plus '*' for global).
create table if not exists public.cafm_sync_control (
  site_id      text        not null primary key,
  mode         text        not null check (mode in ('normal', 'readonly', 'reload')),
  reload_epoch bigint      not null default 0,
  message      text        not null default '',
  updated_at   timestamptz not null default now(),
  updated_by   text        not null default '',
  history      jsonb       not null default '[]'::jsonb
);

-- 2) Row Level Security stays on with no policies: anon/authenticated are fully
--    blocked; only the service role key used by the server reads and writes.
alter table public.cafm_sync_control enable row level security;

-- 3) Explicit grants to the service role only (same posture as cafm_sync_log).
grant select, insert, update, delete on public.cafm_sync_control to service_role;

commit;

-- ============================================================================
-- VERIFICATION QUERIES (run after the commit)
-- ============================================================================

-- 9a. The table exists with the expected columns and PK.
select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'cafm_sync_control'
order by ordinal_position;
-- expected: site_id text (PK), mode text, reload_epoch bigint, message text,
-- updated_at timestamptz, updated_by text, history jsonb = 7 columns.

-- 9b. RLS on, zero policies, service_role-only grants.
select relrowsecurity as rls_on, (select count(*) from pg_policies where schemaname = 'public' and tablename = 'cafm_sync_control') as policies
from pg_class where oid = 'public.cafm_sync_control'::regclass;
-- expected: rls_on = t, policies = 0.
select grantee, string_agg(privilege_type, ',' order by privilege_type) as privs
from information_schema.role_table_grants
where table_schema = 'public' and table_name = 'cafm_sync_control' and grantee in ('service_role', 'anon', 'authenticated')
group by grantee;
-- expected: only service_role, with DELETE,INSERT,SELECT,UPDATE.

-- 9c. Smoke write/read as service_role (delete afterwards):
-- insert into public.cafm_sync_control (site_id, mode, reload_epoch, message, updated_by, history)
--   values ('*', 'readonly', 0, 'Maintenance window', 'gregor', '[]')
--   on conflict (site_id) do update set mode = excluded.mode, message = excluded.message;
-- select site_id, mode, reload_epoch, message from public.cafm_sync_control where site_id = '*';
-- delete from public.cafm_sync_control where site_id = '*';
-- expected: one row visible to service_role, then gone.

-- EMERGENCY ROLLBACK (V127 -> no control table). The app degrades safely on
-- its own (in-memory default-normal control), so this is only for a real
-- emergency:
--   begin;
--   drop table if exists public.cafm_sync_control;
--   commit;
-- ============================================================================
