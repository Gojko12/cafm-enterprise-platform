-- ============================================================================
-- V132 (MASTER_SPEC Section 181): per-collection save split.
--
-- Problem (live evidence 06-12, all UTC): every save POSTed the FULL ~3 MB site
-- state as p_blocks through /rpc/cafm_save_state. Phone delta pushes of 11 KB took
-- 26-37 s, a web comment push ran ~50 s then 500 (Supabase 520), gateway 504s and a
-- DB lock-timeout (55P03) came from concurrent full-state saves serializing on the
-- same rows.
--
-- Fix: new RPC public.cafm_save_state_partial(p_site_id, p_expected_revision,
-- p_new_revision, p_blocks, p_sync_log, p_wr_rows, p_wr_deleted). The route sends ONLY
-- the state kinds that changed since the stored revision (it already computes that
-- diff for the sync log), so the request body stays small. workRequests is special:
-- it is by far the largest kind (~2 MB), so instead of the whole array the route sends
-- only the changed/added WR records as p_wr_rows and the removed ids as p_wr_deleted -
-- the function upserts those rows by (site_id, wr_id) after the delegated save, so one
-- comment push moves a few KB, not 2 MB. The function carries over every stored kind
-- that p_blocks does not mention (absent key = unchanged here), appends the sync_log
-- row in the SAME transaction, and delegates to the UNCHANGED cafm_save_state 4-arg
-- function, whose V57.1 per-kind skip-unchanged guards then avoid rewriting untouched
-- collections. Atomicity, the per-site revision guard and mutation-id dedup
-- (mobileMutationIds rides as an ordinary changed kind) are all preserved; the
-- gateway-blip retry stays double-apply safe because the revision check lives inside
-- the delegated call.
--
-- Deploy safety: until this script is pasted, PostgREST answers the unknown RPC with
-- 404/PGRST202 and the route (lib/server/partial-save.ts) falls back to the classic
-- full-state /rpc/cafm_save_state - so push+deploy BEFORE the paste is safe, and the
-- old 4-arg function keeps its exact contract for old clients.
--
-- Safe to run twice (idempotent). One transaction.
-- REHEARSED OFFLINE before the paste (embedded local PostgreSQL on Windows, full
-- V44..V127 script chain applied, service_role/anon/authenticated roles present):
-- applied TWICE cleanly; partial save writes only changed kinds and leaves untouched
-- rows byte-identical; sync_log row appears in the same transaction and rolls back
-- with it on a revision conflict; privileges = service_role EXECUTE only.
-- PENDING PASTE: Gregor pastes after the V132 push (save order per AGENTS.md).
--
-- ROLLBACK (top, per house rules; the route automatically falls back to the full
-- save the moment the function is gone):
--   begin;
--   drop function if exists public.cafm_save_state_partial(text, bigint, bigint, jsonb, jsonb, jsonb, jsonb);
--   commit;
-- ============================================================================

begin;

-- 1) The partial-save RPC. security definer (owner postgres) so it can read the
--    security_invoker cafm_blocks view and write through the delegated save.
--    (drop first: create or replace cannot change an argument list.)
drop function if exists public.cafm_save_state_partial(text, bigint, bigint, jsonb, jsonb);
create or replace function public.cafm_save_state_partial(
  p_site_id           text,
  p_expected_revision bigint,
  p_new_revision      bigint,
  p_blocks            jsonb,
  p_sync_log          jsonb default null,
  p_wr_rows           jsonb default null,
  p_wr_deleted        jsonb default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $partial$
declare
  v_full jsonb;
begin
  if jsonb_typeof(p_blocks) is distinct from 'object' then
    raise exception 'p_blocks must be a jsonb object'
      using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('cafm-save:' || p_site_id));

  -- Carry over every stored kind that p_blocks does not mention: the delegated
  -- cafm_save_state then sees the complete next state and its per-kind
  -- skip-unchanged guards leave untouched collections alone. workRequests is NOT
  -- carried in p_blocks on incremental saves - it is applied row-by-row below.
  select coalesce(jsonb_object_agg(kind, payload), '{}'::jsonb)
    into v_full
    from public.cafm_blocks b
   where b.site_id = p_site_id
     and not (p_blocks ? b.kind);
  v_full := coalesce(v_full, '{}'::jsonb) || p_blocks;

  -- V132: the sync_log row lands in the SAME transaction as the block writes.
  -- ON CONFLICT DO NOTHING keeps the gateway-blip retry and the route's separate
  -- best-effort append idempotent (PK is (site_id, revision)).
  if p_sync_log is not null and to_regclass('public.cafm_sync_log') is not null then
    insert into public.cafm_sync_log (site_id, revision, changed_kinds, changed_wr_ids, deleted_wr_ids)
    values (
      p_site_id,
      (p_sync_log ->> 'revision')::bigint,
      coalesce(p_sync_log -> 'changedKinds', '[]'::jsonb),
      coalesce(p_sync_log -> 'changedWrIds', '[]'::jsonb),
      coalesce(p_sync_log -> 'deletedWrIds', '[]'::jsonb)
    )
    on conflict (site_id, revision) do nothing;
    -- prune to the last 200 revisions per site (SYNC_LOG_CAP in lib/server/sync-log.ts)
    delete from public.cafm_sync_log
     where site_id = p_site_id
       and revision < (p_sync_log ->> 'revision')::bigint - 200;
  end if;

  -- Delegated atomic save: advisory lock (taken above), revision check, block
  -- replacement and revision bump in this one transaction. When p_wr_rows is set,
  -- p_blocks deliberately omits workRequests, so the delegated call carries the
  -- stored array over unchanged and its skip-unchanged guard skips the table rewrite.
  perform public.cafm_save_state(p_site_id, p_expected_revision, p_new_revision, v_full);

  -- Per-WR row split: upsert the changed/added records by (site_id, wr_id), keeping
  -- the replaced row's seq so the stored array order stays stable, then remove the
  -- deleted ids. Same transaction -> atomic with the revision bump.
  if p_wr_rows is not null and jsonb_array_length(coalesce(p_wr_rows, '[]'::jsonb)) > 0 then
    insert into public.work_requests
    select (public.cafm_wr_row(p_site_id,
             coalesce((select old.seq from public.work_requests old
                        where old.site_id = p_site_id and old.wr_id = t.w ->> 'WR_ID'),
                      (select coalesce(max(seq), 0) from public.work_requests where site_id = p_site_id) + t.ord),
             t.w)).*
    from jsonb_array_elements(p_wr_rows) with ordinality as t(w, ord)
    on conflict (site_id, wr_id) do update set
      seq = excluded.seq, data = excluded.data, wr_type = excluded.wr_type, esa_work_type = excluded.esa_work_type,
      status = excluded.status, substatus = excluded.substatus, percentage = excluded.percentage,
      description = excluded.description, bl_id = excluded.bl_id, level_name = excluded.level_name,
      room_code = excluded.room_code, problem_location = excluded.problem_location, trade_id = excluded.trade_id,
      trade_name = excluded.trade_name, created_by = excluded.created_by, created_date = excluded.created_date,
      due_date = excluded.due_date, margin_date = excluded.margin_date, start_date = excluded.start_date,
      start_date_tbd = excluded.start_date_tbd, closed_at = excluded.closed_at, completed_at = excluded.completed_at,
      opened_by_name = excluded.opened_by_name, requestor_name = excluded.requestor_name,
      requestor_department = excluded.requestor_department, requestor_email = excluded.requestor_email,
      intake_channel = excluded.intake_channel, job_id = excluded.job_id, urgency = excluded.urgency,
      urgency_code = excluded.urgency_code, cost_type = excluded.cost_type, process_track = excluded.process_track,
      estimated_cost_eur = excluded.estimated_cost_eur, actual_cost_eur = excluded.actual_cost_eur,
      expected_hours = excluded.expected_hours, downtime_minutes = excluded.downtime_minutes,
      total_time_minutes = excluded.total_time_minutes, is_frozen = excluded.is_frozen,
      requires_drawing_update = excluded.requires_drawing_update, requires_inventory_update = excluded.requires_inventory_update,
      requires_sat = excluded.requires_sat, freeze_reason = excluded.freeze_reason, freeze_started_at = excluded.freeze_started_at,
      qa_audit_status = excluded.qa_audit_status, qa_selection_mode = excluded.qa_selection_mode,
      qa_inspected_by = excluded.qa_inspected_by, qa_inspected_date = excluded.qa_inspected_date,
      qa_completion_date = excluded.qa_completion_date, pms_id = excluded.pms_id, pm_cycle_key = excluded.pm_cycle_key,
      pm_frequency = excluded.pm_frequency, schedule_id = excluded.schedule_id,
      suppression_group_name = excluded.suppression_group_name, target_type = excluded.target_type,
      target_key = excluded.target_key, parent_pm_wr_id = excluded.parent_pm_wr_id,
      reopen_count = excluded.reopen_count, updated_at = excluded.updated_at;
  end if;
  if p_wr_deleted is not null and jsonb_array_length(coalesce(p_wr_deleted, '[]'::jsonb)) > 0 then
    delete from public.work_requests
     where site_id = p_site_id
       and wr_id in (select jsonb_array_elements_text(p_wr_deleted));
  end if;

  return jsonb_build_object('revision', p_new_revision);
end
$partial$;

-- 2) Privileges: service_role only. Functions get EXECUTE from PUBLIC by default in
--    Postgres and Supabase grants it to anon/authenticated via default privileges,
--    so revoke from all three explicitly (the V127.1 lesson, applied to functions).
revoke execute on function public.cafm_save_state_partial(text, bigint, bigint, jsonb, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.cafm_save_state_partial(text, bigint, bigint, jsonb, jsonb, jsonb, jsonb) to service_role;

commit;

-- ============================================================================
-- VERIFICATION QUERIES (run after the commit; expected results noted inline)
-- ============================================================================

-- 9a. The partial RPC exists, security definer, with the seven arguments.
--     expected: 1 row, prosecdef = t,
--     args = p_site_id text, p_expected_revision bigint, p_new_revision bigint, p_blocks jsonb, p_sync_log jsonb, p_wr_rows jsonb, p_wr_deleted jsonb
select proname, pg_get_function_identity_arguments(oid) as args, prosecdef
from pg_proc
where pronamespace = 'public'::regnamespace and proname = 'cafm_save_state_partial';

-- 9b. Privileges: exactly one grantee, service_role, EXECUTE only.
--     expected: 1 row: service_role | EXECUTE
select grantee, privilege_type
from information_schema.routine_privileges
where routine_schema = 'public' and routine_name = 'cafm_save_state_partial'
order by grantee, privilege_type;

-- 9c. The legacy 4-arg cafm_save_state is untouched (old clients keep working).
--     expected: args = p_site_id text, p_expected_revision bigint, p_new_revision bigint, p_blocks jsonb
select pg_get_function_identity_arguments(oid) as args
from pg_proc
where pronamespace = 'public'::regnamespace and proname = 'cafm_save_state';
