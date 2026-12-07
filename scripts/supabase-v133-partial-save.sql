-- ============================================================================
-- V133 (MASTER_SPEC Section 182): TRUE partial save + attribution + lock discipline.
--
-- Problem (live 07-12): the V132 cafm_save_state_partial shrank only the HTTP
-- payload - it still CARRIED OVER every absent kind and DELEGATED to the 4-arg
-- cafm_save_state with the COMPLETE ~3 MB state, so the database still read and
-- wrote the full state per save (gateway 504 blips on the RPC, 07:40/07:42).
--
-- This version writes ONLY the kinds present in p_blocks, itself, in ONE
-- transaction: try-lock (a hung save can no longer queue the site forever -
-- 55P03 "cafm save lock busy" instead of pg_advisory_xact_lock), revision guard,
-- per-kind writes (typed tables via their cafm_*_store_rows helpers, blob kinds
-- upserted into cafm_blocks_store; absent kinds are left byte-identical),
-- per-WR typed rows via p_wr_rows/p_wr_deleted, the cafm_sync_log row (now with
-- actor/source attribution), and the revision bump. NO delegation on the
-- partial path; the legacy 4-arg cafm_save_state stays untouched for old clients.
--
-- Attribution: cafm_sync_log gains actor/source columns (existing rows backfill
-- to 'unknown'/'legacy' via the column defaults); the partial RPC takes
-- p_actor/p_source WITH DEFAULTS 'unknown', so a pre-V133 route calling with
-- the old 7 arguments still resolves and works after this paste (deploy-order
-- safe both ways; on a pre-paste DB the unknown args 404 and the route falls
-- back to the classic full save).
--
-- Safe to run twice (idempotent). One transaction.
-- REHEARSED OFFLINE (embedded local PostgreSQL, full V44..V132 chain + this file,
-- applied twice): R9 partial save touches ONLY changed kinds (absent kinds
-- byte-identical), WR rows applied, rev +1, exactly one sync_log row with
-- actor/source, revision conflict rolls everything back, try-lock busy raises
-- 55P03, 7-arg call (V132 route compat) resolves via defaults.
-- PENDING PASTE: Gregor pastes after the V133 push.
--
-- ROLLBACK (top, per house rules; the route then falls back to the full save):
--   begin;
--   drop function if exists public.cafm_save_state_partial(text, bigint, bigint, jsonb, jsonb, jsonb, jsonb, text, text);
--   alter table public.cafm_sync_log drop column if exists actor, drop column if exists source;
--   commit;
--   (then re-paste scripts/supabase-v132-partial-save.sql to restore the V132 RPC)
-- ============================================================================

begin;

-- 1) Attribution columns on the sync log. add-column-with-default backfills
--    existing rows in one fast metadata-only step (PG 11+): actor='unknown',
--    source='legacy'.
alter table public.cafm_sync_log add column if not exists actor  text not null default 'unknown';
alter table public.cafm_sync_log add column if not exists source text not null default 'legacy';

-- 2) The true partial-save RPC (9 args; the last two defaulted for V132-route
--    compatibility). drop the V132 7-arg overload first (create or replace
--    cannot change an argument list).
drop function if exists public.cafm_save_state_partial(text, bigint, bigint, jsonb, jsonb, jsonb, jsonb);
create or replace function public.cafm_save_state_partial(
  p_site_id           text,
  p_expected_revision bigint,
  p_new_revision      bigint,
  p_blocks            jsonb,
  p_sync_log          jsonb default null,
  p_wr_rows           jsonb default null,
  p_wr_deleted        jsonb default null,
  p_actor             text  default 'unknown',
  p_source            text  default 'unknown'
) returns jsonb
language plpgsql
security definer
set search_path = public
as $partial$
declare
  v_kind    text;
  v_payload jsonb;
  v_table   text;
  v_fn      text;
begin
  if jsonb_typeof(p_blocks) is distinct from 'object' then
    raise exception 'p_blocks must be a jsonb object' using errcode = '22023';
  end if;

  -- Lock discipline: try-lock, never queue behind a hung save. 55P03 maps to a
  -- retryable 503 on the route ('cafm save lock busy' body match).
  if not pg_try_advisory_xact_lock(hashtext('cafm-save:' || p_site_id)) then
    raise exception 'cafm save lock busy for site %', p_site_id using errcode = '55P03';
  end if;

  -- Per-site revision guard (unchanged contract).
  if coalesce((select revision from cafm_site_revision where site_id = p_site_id), 0)
     <> coalesce(p_expected_revision, 0) then
    raise exception 'State has changed; reload and resolve the conflict.'
      using errcode = '40001';
  end if;

  -- Write ONLY the kinds present in p_blocks. Typed kinds go through their
  -- cafm_*_store_rows helpers (delete + re-store); blob kinds are upserted into
  -- cafm_blocks_store. Absent kinds are never touched.
  for v_kind, v_payload in select key, value from jsonb_each(p_blocks) loop
    if v_kind = 'workRequests' and p_wr_rows is not null then
      continue; -- applied row-by-row below
    end if;
    select t.table_name, t.store_fn
      into v_table, v_fn
      from (values
    ('workRequests', 'work_requests', 'cafm_wr_store_rows'),
    ('deletedWorkRequests', 'deleted_work_requests', 'cafm_dwr_store_rows'),
    ('equipment', 'equipment', 'cafm_eq_store_rows'),
    ('rooms', 'rooms', 'cafm_room_store_rows'),
    ('buildings', 'buildings', 'cafm_building_store_rows'),
    ('floors', 'floors', 'cafm_floor_store_rows'),
    ('desks', 'desks', 'cafm_desk_store_rows'),
    ('users', 'users', 'cafm_user_store_rows'),
    ('userAccessProfiles', 'user_access_profiles', 'cafm_uap_store_rows'),
    ('cifmPeople', 'cifm_people', 'cafm_cifmp_store_rows'),
    ('craftspeople', 'craftspeople', 'cafm_craftsp_store_rows'),
    ('craftpersonAbsences', 'craftperson_absences', 'cafm_absence_store_rows'),
    ('roleDefinitions', 'role_definitions', 'cafm_roledef_store_rows'),
    ('siteRoleAssignments', 'site_role_assignments', 'cafm_sra_store_rows'),
    ('siteRoleMappings', 'site_role_mappings', 'cafm_srm_store_rows'),
    ('tradeRoleMappings', 'trade_role_mappings', 'cafm_trm_store_rows'),
    ('stakeholderTeams', 'stakeholder_teams', 'cafm_team_store_rows'),
    ('onboardingRequests', 'onboarding_requests', 'cafm_onboarding_store_rows'),
    ('schedules', 'pm_schedules', 'cafm_pms_store_rows'),
    ('pmCoordination', 'pm_coordination', 'cafm_pmc_store_rows'),
    ('suppressedPmOccurrences', 'suppressed_pm_occurrences', 'cafm_spo_store_rows'),
    ('locationFreezes', 'location_freezes', 'cafm_frz_store_rows'),
    ('missionEvents', 'mission_events', 'cafm_mev_store_rows'),
    ('blueprints', 'pm_blueprints', 'cafm_bpl_store_rows'),
    ('auditFindings', 'audit_findings', 'cafm_adf_store_rows'),
    ('auditInspections', 'audit_inspections', 'cafm_adi_store_rows'),
    ('auditCampaigns', 'audit_campaigns', 'cafm_adc_store_rows'),
    ('auditTemplates', 'audit_templates', 'cafm_adt_store_rows'),
    ('auditImports', 'audit_imports', 'cafm_aim_store_rows'),
    ('qaInspectorAssignments', 'qa_inspector_assignments', 'cafm_qia_store_rows'),
    ('qaFailureReasons', 'qa_failure_reasons', 'cafm_qfr_store_rows'),
    ('qaAuditReports', 'qa_audit_reports', 'cafm_qar_store_rows'),
    ('fjNotifications', 'fj_notifications', 'cafm_fjn_store_rows'),
    ('locationRenameLog', 'location_rename_log', 'cafm_lrl_store_rows'),
    ('changeLog', 'change_log', 'cafm_clg_store_rows'),
    ('blueprintAuditLog', 'blueprint_audit_log', 'cafm_bpa_store_rows'),
    ('coordinationRequirements', 'coordination_requirements', 'cafm_crq_store_rows'),
    ('cadPlans', 'cad_plans', 'cafm_cpl_store_rows'),
    ('cadPlanAuditLog', 'cad_plan_audit_log', 'cafm_cpa_store_rows'),
    ('equipmentAssociations', 'equipment_associations', 'cafm_eqa_store_rows'),
    ('sites', 'site_list', 'cafm_sl_store_rows'),
    ('pmMigrationNotes', 'pm_migration_notes', 'cafm_pmn_store_rows'),
    ('mobileMutationIds', 'mobile_mutation_ids', 'cafm_mmi_store_rows'),
    ('auditAssurance', 'audit_assurance', 'cafm_aas_store'),
    ('auditSettings', 'audit_settings', 'cafm_aus_store'),
    ('siteSlaConfig', 'site_sla_config', 'cafm_ssc_store'),
    ('changeLogSettings', 'change_log_settings', 'cafm_cls_store'),
    ('ljStageMatrix', 'lj_stage_matrix', 'cafm_ljs_store'),
    ('featurePermissionOverrides', 'feature_permission_overrides', 'cafm_fpo_store'),
    ('bimElementLinks', 'bim_element_links', 'cafm_bel_store')
      ) as t(kind, table_name, store_fn)
     where t.kind = v_kind;
    if v_table is not null then
      execute format('delete from public.%I where site_id = $1', v_table) using p_site_id;
      if v_payload is not null then
        execute format('select public.%I($1, $2)', v_fn) using p_site_id, v_payload;
      end if;
    else
      delete from public.cafm_blocks_store where site_id = p_site_id and kind = v_kind;
      insert into public.cafm_blocks_store (site_id, kind, payload)
      values (p_site_id, v_kind, v_payload);
    end if;
  end loop;

  -- Per-WR typed rows (upsert by (site_id, wr_id), replaced row keeps its seq so
  -- the stored array order stays stable), then the deleted ids.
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

  -- The sync_log row lands in the SAME transaction as the writes, now with
  -- attribution. ON CONFLICT DO NOTHING keeps the gateway-blip retry and the
  -- route's separate best-effort append idempotent.
  if p_sync_log is not null and to_regclass('public.cafm_sync_log') is not null then
    insert into public.cafm_sync_log (site_id, revision, changed_kinds, changed_wr_ids, deleted_wr_ids, actor, source)
    values (
      p_site_id,
      (p_sync_log ->> 'revision')::bigint,
      coalesce(p_sync_log -> 'changedKinds', '[]'::jsonb),
      coalesce(p_sync_log -> 'changedWrIds', '[]'::jsonb),
      coalesce(p_sync_log -> 'deletedWrIds', '[]'::jsonb),
      coalesce(nullif(p_actor, ''), 'unknown'),
      coalesce(nullif(p_source, ''), 'unknown')
    )
    on conflict (site_id, revision) do nothing;
    delete from public.cafm_sync_log
     where site_id = p_site_id
       and revision < (p_sync_log ->> 'revision')::bigint - 200;
  end if;

  insert into public.cafm_site_revision (site_id, revision)
  values (p_site_id, p_new_revision)
  on conflict (site_id) do update set revision = excluded.revision;

  return jsonb_build_object('revision', p_new_revision);
end
$partial$;

-- 3) Privileges: service_role only (functions get EXECUTE from PUBLIC and from
--    anon/authenticated via Supabase default privileges - revoke all three).
revoke execute on function public.cafm_save_state_partial(text, bigint, bigint, jsonb, jsonb, jsonb, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.cafm_save_state_partial(text, bigint, bigint, jsonb, jsonb, jsonb, jsonb, text, text) to service_role;

commit;

-- ============================================================================
-- VERIFICATION QUERIES (run after the commit; expected results noted inline)
-- ============================================================================

-- 9a. The partial RPC exists, security definer, nine args (last two defaulted).
select proname, pg_get_function_identity_arguments(oid) as args, prosecdef
from pg_proc
where pronamespace = 'public'::regnamespace and proname = 'cafm_save_state_partial';

-- 9b. Privileges: service_role EXECUTE only (postgres is the owner).
select grantee, privilege_type
from information_schema.routine_privileges
where routine_schema = 'public' and routine_name = 'cafm_save_state_partial'
order by grantee, privilege_type;

-- 9c. Attribution columns exist; pre-V133 rows backfilled.
select column_name, column_default from information_schema.columns
where table_schema = 'public' and table_name = 'cafm_sync_log' and column_name in ('actor', 'source')
order by column_name;

-- 9d. The legacy 4-arg cafm_save_state is untouched.
select pg_get_function_identity_arguments(oid) as args
from pg_proc
where pronamespace = 'public'::regnamespace and proname = 'cafm_save_state';
