-- ============================================================================
-- V127.1 (addendum to Section 176): revoke the Supabase DEFAULT PRIVILEGES
-- that anon and authenticated received on public.cafm_sync_log and
-- public.cafm_sync_control at table-creation time. The V126/V127 scripts
-- granted CRUD to service_role but did not revoke the schema's defaults, so
-- the 9b verification run live on 06-12-2026 showed anon and authenticated
-- holding REFERENCES, TRIGGER and TRUNCATE on both tables. RLS with no
-- policies blocks row access, but TRUNCATE is a table-level operation that
-- BYPASSES RLS, so the posture must be service_role only, exactly like every
-- other CAFM table (the V45-era revoke precedent).
--
-- LESSON for every future migration script: after `create table`, ALWAYS
-- include `revoke all on <table> from anon, authenticated;` because Supabase's
-- schema default privileges grant the three table-level rights to anon and
-- authenticated on every new table.
--
-- Safe to run twice (idempotent). One transaction.
--
-- ROLLBACK (restores the observed 06-12 state if ever wanted; harmless):
--   begin;
--   grant select, insert, update, delete, references, trigger, truncate
--     on public.cafm_sync_log to service_role;
--   grant references, trigger, truncate on public.cafm_sync_log
--     to anon, authenticated;
--   grant select, insert, update, delete, references, trigger, truncate
--     on public.cafm_sync_control to service_role;
--   grant references, trigger, truncate on public.cafm_sync_control
--     to anon, authenticated;
--   commit;
-- ============================================================================

begin;

-- 1) anon and authenticated get nothing on either table.
revoke all on public.cafm_sync_log from anon, authenticated;
revoke all on public.cafm_sync_control from anon, authenticated;

-- 2) service_role keeps exactly the CRUD the app needs; the default
--    privileges had also given it REFERENCES/TRIGGER/TRUNCATE, trim them.
revoke all on public.cafm_sync_log from service_role;
grant select, insert, update, delete on public.cafm_sync_log to service_role;

revoke all on public.cafm_sync_control from service_role;
grant select, insert, update, delete on public.cafm_sync_control to service_role;

commit;

-- ============================================================================
-- VERIFICATION (run after the commit)
-- ============================================================================

-- 9b-1. Exactly one row for the three API roles, service_role CRUD only.
-- (distinct: the IN list spans both tables, so each privilege appears once per table;
--  the live ACL itself holds a single grant per table - relacl shows service_role=arwd/postgres.)
select grantee, string_agg(distinct privilege_type, ',' order by privilege_type) as privs
from information_schema.role_table_grants
where table_schema = 'public'
  and table_name in ('cafm_sync_log', 'cafm_sync_control')
  and grantee in ('service_role', 'anon', 'authenticated')
group by grantee;
-- expected: exactly one row: service_role with DELETE,INSERT,SELECT,UPDATE.
-- (The table owner postgres keeps its owner rights; that is normal.)

-- 9b-2. The app still works: hard refresh the web app, make one small edit
-- (e.g. a comment on any work request) and confirm the revision bumps and
-- the edit survives a reload. That proves service_role CRUD is intact.
