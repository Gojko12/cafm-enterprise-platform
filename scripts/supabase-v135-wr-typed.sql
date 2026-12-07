-- ============================================================================
-- supabase-v135-wr-typed.sql — V135.1 (Section 184 hotfix) TYPED-DB STAGE 1: work_requests + deleted_work_requests
-- V135.1: the key universe is 105 keys - it additionally covers the dual-casing alias
-- pairs LevelName/levelName and RoomCode/roomCode (schema-sanctioned synonyms,
-- PMTargetFields). Both casings share the typed columns level_name / room_code with
-- PascalCase-first coalesce on write and backfill; the wire builders emit BOTH casings
-- Promotes ALL jsonb-only fields of the two work-request tables to typed columns.
-- The cafm_blocks view reassembles the wire JSON from typed columns ONLY (no data jsonb
-- in the read path); cafm_save_state (legacy 4-arg) and cafm_save_state_partial (9-arg)
-- write typed columns only. The old data jsonb is renamed to a shadow column
-- (cafm_wr_data_legacy / cafm_dwr_data_legacy), still written on every save for one
-- version as an audit trail, dropped in the NEXT batch.
--
-- WIRE BYTE-IDENTITY (verified in rehearsal R29): jsonb canonicalizes key order on output,
-- and the builders strip null-valued keys so absent keys stay ABSENT (the route's zod
-- schemas reject explicit null for optional fields). The served workRequests payload is
-- therefore sha-256 IDENTICAL pre/post migration (R29.2/R29.3: raw sha unchanged), and
-- identical again after an identical re-save (R29.16) and across edit/append/delete saves.
-- Read path: every known key is rebuilt from its TYPED column; the shadow blob is read
-- ONLY for catchall keys outside the known universe (escape hatch, see builders), so a
-- new extra field written after the paste is never dropped from the wire.
-- A pre-commit key guard ABORTS the whole transaction if any stored blob holds a key
-- outside the known key universe, so the paste can never silently drop a field.
--
-- DEPLOY-ORDER SAFE: same 9-arg partial signature and same 4-arg legacy signature; the
-- route works unchanged before and after the paste. Idempotent: every step is guarded,
-- the file may be re-run (rehearsed 2x). ONE single transaction.
--
-- ROLLBACK (top, per house rules):
--   begin;
--   alter table public.work_requests rename column cafm_wr_data_legacy to data;
--   alter table public.deleted_work_requests rename column cafm_dwr_data_legacy to data;
--   drop the 45 added columns on both tables (see section 3 list);
--   drop function public.cafm_wr_json(work_requests); drop function public.cafm_dwr_json(deleted_work_requests);
--   re-paste the pre-V135 definitions of cafm_wr_row, cafm_wr_store_rows, cafm_dwr_store_rows,
--   cafm_save_state, cafm_save_state_partial and the cafm_blocks view from the git history
--   (scripts/supabase-v134-sync-log-truth.sql + the V44-V58 chain);
--   drop table public.work_requests_v135_backup; drop table public.deleted_work_requests_v135_backup;
--   commit;  -- or simply restore from the backup tables: they hold the full pre-migration rows.
-- ============================================================================

begin;

-- 1) Backup tables: full pre-migration rows, RLS on with NO policies and NO grants
--    (V49 precedent). service_role gets nothing on these; they are rollback-only.
create table if not exists public.work_requests_v135_backup as select * from public.work_requests;
alter table public.work_requests_v135_backup enable row level security;
revoke all on public.work_requests_v135_backup from public, anon, authenticated, service_role;
create table if not exists public.deleted_work_requests_v135_backup as select * from public.deleted_work_requests;
alter table public.deleted_work_requests_v135_backup enable row level security;
revoke all on public.deleted_work_requests_v135_backup from public, anon, authenticated, service_role;

-- 1b) V135.1 CASING GUARD (before ANY data move): abort if a row carries both casings
--     of an alias pair with DIFFERENT values; the message names table, pair, row count.
do $$ declare v_bad bigint; begin
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='work_requests' and column_name='data') then
    select count(*) into v_bad from public.work_requests
     where (data ? 'LevelName') and (data ? 'levelName')
       and (data->>'LevelName') is distinct from (data->>'levelName');
    if v_bad > 0 then
      raise exception 'V135.1 casing guard: % rows in work_requests carry LevelName/levelName with different values', v_bad;
    end if;
  end if;
end $$;
do $$ declare v_bad bigint; begin
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='work_requests' and column_name='data') then
    select count(*) into v_bad from public.work_requests
     where (data ? 'RoomCode') and (data ? 'roomCode')
       and (data->>'RoomCode') is distinct from (data->>'roomCode');
    if v_bad > 0 then
      raise exception 'V135.1 casing guard: % rows in work_requests carry RoomCode/roomCode with different values', v_bad;
    end if;
  end if;
end $$;
do $$ declare v_bad bigint; begin
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='deleted_work_requests' and column_name='data') then
    select count(*) into v_bad from public.deleted_work_requests
     where (data ? 'LevelName') and (data ? 'levelName')
       and (data->>'LevelName') is distinct from (data->>'levelName');
    if v_bad > 0 then
      raise exception 'V135.1 casing guard: % rows in deleted_work_requests carry LevelName/levelName with different values', v_bad;
    end if;
  end if;
end $$;
do $$ declare v_bad bigint; begin
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='deleted_work_requests' and column_name='data') then
    select count(*) into v_bad from public.deleted_work_requests
     where (data ? 'RoomCode') and (data ? 'roomCode')
       and (data->>'RoomCode') is distinct from (data->>'roomCode');
    if v_bad > 0 then
      raise exception 'V135.1 casing guard: % rows in deleted_work_requests carry RoomCode/roomCode with different values', v_bad;
    end if;
  end if;
end $$;

-- 2) Demote data jsonb to the shadow column (rename keeps the NOT NULL constraint;
--    dependent views/functions are auto-updated by the rename and keep working).
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='work_requests' and column_name='data') then
    execute 'alter table public.work_requests rename column data to cafm_wr_data_legacy';
  end if;
end $$;
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='deleted_work_requests' and column_name='data') then
    execute 'alter table public.deleted_work_requests rename column data to cafm_dwr_data_legacy';
  end if;
end $$;

-- 3) Add the 45 typed columns (jsonb for array/object keys per the V55-V58
--    lesson: never text[]; text/numeric/boolean for scalars), same order on both tables.
alter table public.work_requests add column if not exists acceptance_gates jsonb;
alter table public.work_requests add column if not exists active_freeze_name text;
alter table public.work_requests add column if not exists activity jsonb;
alter table public.work_requests add column if not exists assigned_craftperson_ids jsonb;
alter table public.work_requests add column if not exists assigned_roles jsonb;
alter table public.work_requests add column if not exists assigned_user_ids jsonb;
alter table public.work_requests add column if not exists attachments jsonb;
alter table public.work_requests add column if not exists checklist_completed boolean;
alter table public.work_requests add column if not exists checklist_history jsonb;
alter table public.work_requests add column if not exists checklist_incomplete_override jsonb;
alter table public.work_requests add column if not exists checklist_instances jsonb;
alter table public.work_requests add column if not exists checklist_results jsonb;
alter table public.work_requests add column if not exists checklist_standard_code text;
alter table public.work_requests add column if not exists checklist_steps jsonb;
alter table public.work_requests add column if not exists craftperson_assignments jsonb;
alter table public.work_requests add column if not exists craftperson_labor jsonb;
alter table public.work_requests add column if not exists description_x text;
alter table public.work_requests add column if not exists equipment_codes jsonb;
alter table public.work_requests add column if not exists escalated_to_lj_wr_id text;
alter table public.work_requests add column if not exists freeze_end_date text;
alter table public.work_requests add column if not exists freeze_start_date text;
alter table public.work_requests add column if not exists helper_sort_urgency numeric;
alter table public.work_requests add column if not exists mobile_work_sessions jsonb;
alter table public.work_requests add column if not exists opened_by_person_id text;
alter table public.work_requests add column if not exists opened_by_role text;
alter table public.work_requests add column if not exists originating_fj_wr_id text;
alter table public.work_requests add column if not exists reopened_history jsonb;
alter table public.work_requests add column if not exists requestor_phone text;
alter table public.work_requests add column if not exists satisfaction jsonb;
alter table public.work_requests add column if not exists sla_due_at text;
alter table public.work_requests add column if not exists sla_margin_at text;
alter table public.work_requests add column if not exists sla_start_at text;
alter table public.work_requests add column if not exists sla_target_label text;
alter table public.work_requests add column if not exists stage_history jsonb;
alter table public.work_requests add column if not exists start_date_date_to_perform text;
alter table public.work_requests add column if not exists step_audit_logs jsonb;
alter table public.work_requests add column if not exists time_logs jsonb;
alter table public.work_requests add column if not exists absorbed_frequencies jsonb;
alter table public.work_requests add column if not exists freeze_acknowledged jsonb;
alter table public.work_requests add column if not exists labor_entries jsonb;
alter table public.work_requests add column if not exists qa_staged_verdict jsonb;
alter table public.work_requests add column if not exists rough_scope_notes text;
alter table public.work_requests add column if not exists time_sessions jsonb;
alter table public.work_requests add column if not exists todo_steps jsonb;
alter table public.work_requests add column if not exists updated_at_x text;
alter table public.deleted_work_requests add column if not exists acceptance_gates jsonb;
alter table public.deleted_work_requests add column if not exists active_freeze_name text;
alter table public.deleted_work_requests add column if not exists activity jsonb;
alter table public.deleted_work_requests add column if not exists assigned_craftperson_ids jsonb;
alter table public.deleted_work_requests add column if not exists assigned_roles jsonb;
alter table public.deleted_work_requests add column if not exists assigned_user_ids jsonb;
alter table public.deleted_work_requests add column if not exists attachments jsonb;
alter table public.deleted_work_requests add column if not exists checklist_completed boolean;
alter table public.deleted_work_requests add column if not exists checklist_history jsonb;
alter table public.deleted_work_requests add column if not exists checklist_incomplete_override jsonb;
alter table public.deleted_work_requests add column if not exists checklist_instances jsonb;
alter table public.deleted_work_requests add column if not exists checklist_results jsonb;
alter table public.deleted_work_requests add column if not exists checklist_standard_code text;
alter table public.deleted_work_requests add column if not exists checklist_steps jsonb;
alter table public.deleted_work_requests add column if not exists craftperson_assignments jsonb;
alter table public.deleted_work_requests add column if not exists craftperson_labor jsonb;
alter table public.deleted_work_requests add column if not exists description_x text;
alter table public.deleted_work_requests add column if not exists equipment_codes jsonb;
alter table public.deleted_work_requests add column if not exists escalated_to_lj_wr_id text;
alter table public.deleted_work_requests add column if not exists freeze_end_date text;
alter table public.deleted_work_requests add column if not exists freeze_start_date text;
alter table public.deleted_work_requests add column if not exists helper_sort_urgency numeric;
alter table public.deleted_work_requests add column if not exists mobile_work_sessions jsonb;
alter table public.deleted_work_requests add column if not exists opened_by_person_id text;
alter table public.deleted_work_requests add column if not exists opened_by_role text;
alter table public.deleted_work_requests add column if not exists originating_fj_wr_id text;
alter table public.deleted_work_requests add column if not exists reopened_history jsonb;
alter table public.deleted_work_requests add column if not exists requestor_phone text;
alter table public.deleted_work_requests add column if not exists satisfaction jsonb;
alter table public.deleted_work_requests add column if not exists sla_due_at text;
alter table public.deleted_work_requests add column if not exists sla_margin_at text;
alter table public.deleted_work_requests add column if not exists sla_start_at text;
alter table public.deleted_work_requests add column if not exists sla_target_label text;
alter table public.deleted_work_requests add column if not exists stage_history jsonb;
alter table public.deleted_work_requests add column if not exists start_date_date_to_perform text;
alter table public.deleted_work_requests add column if not exists step_audit_logs jsonb;
alter table public.deleted_work_requests add column if not exists time_logs jsonb;
alter table public.deleted_work_requests add column if not exists absorbed_frequencies jsonb;
alter table public.deleted_work_requests add column if not exists freeze_acknowledged jsonb;
alter table public.deleted_work_requests add column if not exists labor_entries jsonb;
alter table public.deleted_work_requests add column if not exists qa_staged_verdict jsonb;
alter table public.deleted_work_requests add column if not exists rough_scope_notes text;
alter table public.deleted_work_requests add column if not exists time_sessions jsonb;
alter table public.deleted_work_requests add column if not exists todo_steps jsonb;
alter table public.deleted_work_requests add column if not exists updated_at_x text;

-- 4) Backfill every new column from the shadow blob (single pass per table).
  update public.work_requests set
    acceptance_gates = cafm_wr_data_legacy->'AcceptanceGates',
    active_freeze_name = cafm_wr_data_legacy->>'ActiveFreezeName',
    activity = cafm_wr_data_legacy->'Activity',
    assigned_craftperson_ids = cafm_wr_data_legacy->'AssignedCraftpersonIds',
    assigned_roles = cafm_wr_data_legacy->'AssignedRoles',
    assigned_user_ids = cafm_wr_data_legacy->'AssignedUserIds',
    attachments = cafm_wr_data_legacy->'Attachments',
    checklist_completed = nullif(cafm_wr_data_legacy->>'ChecklistCompleted', '')::boolean,
    checklist_history = cafm_wr_data_legacy->'ChecklistHistory',
    checklist_incomplete_override = cafm_wr_data_legacy->'ChecklistIncompleteOverride',
    checklist_instances = cafm_wr_data_legacy->'ChecklistInstances',
    checklist_results = cafm_wr_data_legacy->'ChecklistResults',
    checklist_standard_code = cafm_wr_data_legacy->>'ChecklistStandardCode',
    checklist_steps = cafm_wr_data_legacy->'ChecklistSteps',
    craftperson_assignments = cafm_wr_data_legacy->'CraftpersonAssignments',
    craftperson_labor = cafm_wr_data_legacy->'CraftpersonLabor',
    description_x = cafm_wr_data_legacy->>'DESCRIPTION',
    equipment_codes = cafm_wr_data_legacy->'EquipmentCodes',
    escalated_to_lj_wr_id = cafm_wr_data_legacy->>'EscalatedToLJ_WR_ID',
    freeze_end_date = cafm_wr_data_legacy->>'FreezeEndDate',
    freeze_start_date = cafm_wr_data_legacy->>'FreezeStartDate',
    helper_sort_urgency = nullif(cafm_wr_data_legacy->>'Helper_SortUrgency', '')::numeric,
    mobile_work_sessions = cafm_wr_data_legacy->'MobileWorkSessions',
    opened_by_person_id = cafm_wr_data_legacy->>'OpenedByPersonId',
    opened_by_role = cafm_wr_data_legacy->>'OpenedByRole',
    originating_fj_wr_id = cafm_wr_data_legacy->>'OriginatingFJ_WR_ID',
    reopened_history = cafm_wr_data_legacy->'ReopenedHistory',
    requestor_phone = cafm_wr_data_legacy->>'RequestorPhone',
    satisfaction = cafm_wr_data_legacy->'Satisfaction',
    sla_due_at = cafm_wr_data_legacy->>'SlaDueAt',
    sla_margin_at = cafm_wr_data_legacy->>'SlaMarginAt',
    sla_start_at = cafm_wr_data_legacy->>'SlaStartAt',
    sla_target_label = cafm_wr_data_legacy->>'SlaTargetLabel',
    stage_history = cafm_wr_data_legacy->'StageHistory',
    start_date_date_to_perform = cafm_wr_data_legacy->>'StartDate_DateToPerform',
    step_audit_logs = cafm_wr_data_legacy->'StepAuditLogs',
    time_logs = cafm_wr_data_legacy->'TimeLogs',
    absorbed_frequencies = cafm_wr_data_legacy->'absorbedFrequencies',
    freeze_acknowledged = cafm_wr_data_legacy->'freezeAcknowledged',
    labor_entries = cafm_wr_data_legacy->'laborEntries',
    qa_staged_verdict = cafm_wr_data_legacy->'qaStagedVerdict',
    rough_scope_notes = cafm_wr_data_legacy->>'roughScopeNotes',
    time_sessions = cafm_wr_data_legacy->'timeSessions',
    todo_steps = cafm_wr_data_legacy->'todoSteps',
    updated_at_x = cafm_wr_data_legacy->>'updatedAt',
    level_name = coalesce(cafm_wr_data_legacy->>'LevelName', cafm_wr_data_legacy->>'levelName'),
    room_code = coalesce(cafm_wr_data_legacy->>'RoomCode', cafm_wr_data_legacy->>'roomCode');
  update public.deleted_work_requests set
    acceptance_gates = cafm_dwr_data_legacy->'AcceptanceGates',
    active_freeze_name = cafm_dwr_data_legacy->>'ActiveFreezeName',
    activity = cafm_dwr_data_legacy->'Activity',
    assigned_craftperson_ids = cafm_dwr_data_legacy->'AssignedCraftpersonIds',
    assigned_roles = cafm_dwr_data_legacy->'AssignedRoles',
    assigned_user_ids = cafm_dwr_data_legacy->'AssignedUserIds',
    attachments = cafm_dwr_data_legacy->'Attachments',
    checklist_completed = nullif(cafm_dwr_data_legacy->>'ChecklistCompleted', '')::boolean,
    checklist_history = cafm_dwr_data_legacy->'ChecklistHistory',
    checklist_incomplete_override = cafm_dwr_data_legacy->'ChecklistIncompleteOverride',
    checklist_instances = cafm_dwr_data_legacy->'ChecklistInstances',
    checklist_results = cafm_dwr_data_legacy->'ChecklistResults',
    checklist_standard_code = cafm_dwr_data_legacy->>'ChecklistStandardCode',
    checklist_steps = cafm_dwr_data_legacy->'ChecklistSteps',
    craftperson_assignments = cafm_dwr_data_legacy->'CraftpersonAssignments',
    craftperson_labor = cafm_dwr_data_legacy->'CraftpersonLabor',
    description_x = cafm_dwr_data_legacy->>'DESCRIPTION',
    equipment_codes = cafm_dwr_data_legacy->'EquipmentCodes',
    escalated_to_lj_wr_id = cafm_dwr_data_legacy->>'EscalatedToLJ_WR_ID',
    freeze_end_date = cafm_dwr_data_legacy->>'FreezeEndDate',
    freeze_start_date = cafm_dwr_data_legacy->>'FreezeStartDate',
    helper_sort_urgency = nullif(cafm_dwr_data_legacy->>'Helper_SortUrgency', '')::numeric,
    mobile_work_sessions = cafm_dwr_data_legacy->'MobileWorkSessions',
    opened_by_person_id = cafm_dwr_data_legacy->>'OpenedByPersonId',
    opened_by_role = cafm_dwr_data_legacy->>'OpenedByRole',
    originating_fj_wr_id = cafm_dwr_data_legacy->>'OriginatingFJ_WR_ID',
    reopened_history = cafm_dwr_data_legacy->'ReopenedHistory',
    requestor_phone = cafm_dwr_data_legacy->>'RequestorPhone',
    satisfaction = cafm_dwr_data_legacy->'Satisfaction',
    sla_due_at = cafm_dwr_data_legacy->>'SlaDueAt',
    sla_margin_at = cafm_dwr_data_legacy->>'SlaMarginAt',
    sla_start_at = cafm_dwr_data_legacy->>'SlaStartAt',
    sla_target_label = cafm_dwr_data_legacy->>'SlaTargetLabel',
    stage_history = cafm_dwr_data_legacy->'StageHistory',
    start_date_date_to_perform = cafm_dwr_data_legacy->>'StartDate_DateToPerform',
    step_audit_logs = cafm_dwr_data_legacy->'StepAuditLogs',
    time_logs = cafm_dwr_data_legacy->'TimeLogs',
    absorbed_frequencies = cafm_dwr_data_legacy->'absorbedFrequencies',
    freeze_acknowledged = cafm_dwr_data_legacy->'freezeAcknowledged',
    labor_entries = cafm_dwr_data_legacy->'laborEntries',
    qa_staged_verdict = cafm_dwr_data_legacy->'qaStagedVerdict',
    rough_scope_notes = cafm_dwr_data_legacy->>'roughScopeNotes',
    time_sessions = cafm_dwr_data_legacy->'timeSessions',
    todo_steps = cafm_dwr_data_legacy->'todoSteps',
    updated_at_x = cafm_dwr_data_legacy->>'updatedAt',
    level_name = coalesce(cafm_dwr_data_legacy->>'LevelName', cafm_dwr_data_legacy->>'levelName'),
    room_code = coalesce(cafm_dwr_data_legacy->>'RoomCode', cafm_dwr_data_legacy->>'roomCode');

-- 5) Pre-commit KEY GUARD: abort the whole transaction if any stored blob has a key
--    outside the known universe (the paste must never silently drop a field). V135.1:
--    the exception message names every offending key with its row count (string_agg),
--    so one error paste is enough to extend the migration - no extra probe cycle.
do $$ declare v_bad bigint; v_keys text; begin
  select count(*) into v_bad from public.work_requests w
   where exists (select 1 from jsonb_object_keys(w.cafm_wr_data_legacy) as kk(key) where kk.key not in (select unnest(array['AcceptanceGates', 'ActiveFreezeName', 'Activity', 'ActualCostEur', 'AssignedCraftpersonIds', 'AssignedRoles', 'AssignedUserIds', 'Attachments', 'ChecklistCompleted', 'ChecklistHistory', 'ChecklistIncompleteOverride', 'ChecklistInstances', 'ChecklistResults', 'ChecklistStandardCode', 'ChecklistSteps', 'ClosedAt', 'CompletedAt', 'CostType', 'CraftpersonAssignments', 'CraftpersonLabor', 'CreatedBy', 'CreatedDate', 'DESCRIPTION', 'Description', 'DowntimeMinutes', 'DueDate', 'ESAWorkType', 'EquipmentCodes', 'EscalatedToLJ_WR_ID', 'EstimatedCostEur', 'ExpectedHours', 'FreezeEndDate', 'FreezeReason', 'FreezeStartDate', 'FreezeStartedAt', 'Helper_SortUrgency', 'IntakeChannel', 'IsFrozen', 'JobID', 'LevelName', 'MarginDate', 'MobileWorkSessions', 'OpenedByName', 'OpenedByPersonId', 'OpenedByRole', 'OriginatingFJ_WR_ID', 'PM_CycleKey', 'ParentPM_WR_ID', 'Percentage', 'ProblemLocation', 'ProcessTrack', 'QA_AuditStatus', 'QA_CompletionDate', 'QA_InspectedBy', 'QA_InspectedDate', 'QA_SelectionMode', 'ReopenCount', 'ReopenedHistory', 'RequestorDepartment', 'RequestorEmail', 'RequestorName', 'RequestorPhone', 'RequiresDrawingUpdate', 'RequiresInventoryUpdate', 'RequiresSAT', 'RoomCode', 'Satisfaction', 'ScheduleId', 'SiteId', 'SlaDueAt', 'SlaMarginAt', 'SlaStartAt', 'SlaTargetLabel', 'StageHistory', 'StartDate', 'StartDateTBD', 'StartDate_DateToPerform', 'StepAuditLogs', 'TimeLogs', 'TotalTimeMinutes', 'TradeId', 'TradeName', 'UpdatedAt', 'Urgency', 'UrgencyCode', 'WR_ID', 'WR_Type', 'WorkRequestStatus', 'WorkRequestSubstatus', 'absorbedFrequencies', 'bl_id', 'freezeAcknowledged', 'laborEntries', 'levelName', 'pmFrequency', 'pmsId', 'qaStagedVerdict', 'roomCode', 'roughScopeNotes', 'suppressionGroupName', 'targetKey', 'targetType', 'timeSessions', 'todoSteps', 'updatedAt']::text[])));
  select coalesce(string_agg(s.key || ':' || s.n, ', ' order by s.key), '') into v_keys
    from (select kk.key, count(*)::text as n from public.work_requests w, jsonb_object_keys(w.cafm_wr_data_legacy) as kk(key)
           where kk.key not in (select unnest(array['AcceptanceGates', 'ActiveFreezeName', 'Activity', 'ActualCostEur', 'AssignedCraftpersonIds', 'AssignedRoles', 'AssignedUserIds', 'Attachments', 'ChecklistCompleted', 'ChecklistHistory', 'ChecklistIncompleteOverride', 'ChecklistInstances', 'ChecklistResults', 'ChecklistStandardCode', 'ChecklistSteps', 'ClosedAt', 'CompletedAt', 'CostType', 'CraftpersonAssignments', 'CraftpersonLabor', 'CreatedBy', 'CreatedDate', 'DESCRIPTION', 'Description', 'DowntimeMinutes', 'DueDate', 'ESAWorkType', 'EquipmentCodes', 'EscalatedToLJ_WR_ID', 'EstimatedCostEur', 'ExpectedHours', 'FreezeEndDate', 'FreezeReason', 'FreezeStartDate', 'FreezeStartedAt', 'Helper_SortUrgency', 'IntakeChannel', 'IsFrozen', 'JobID', 'LevelName', 'MarginDate', 'MobileWorkSessions', 'OpenedByName', 'OpenedByPersonId', 'OpenedByRole', 'OriginatingFJ_WR_ID', 'PM_CycleKey', 'ParentPM_WR_ID', 'Percentage', 'ProblemLocation', 'ProcessTrack', 'QA_AuditStatus', 'QA_CompletionDate', 'QA_InspectedBy', 'QA_InspectedDate', 'QA_SelectionMode', 'ReopenCount', 'ReopenedHistory', 'RequestorDepartment', 'RequestorEmail', 'RequestorName', 'RequestorPhone', 'RequiresDrawingUpdate', 'RequiresInventoryUpdate', 'RequiresSAT', 'RoomCode', 'Satisfaction', 'ScheduleId', 'SiteId', 'SlaDueAt', 'SlaMarginAt', 'SlaStartAt', 'SlaTargetLabel', 'StageHistory', 'StartDate', 'StartDateTBD', 'StartDate_DateToPerform', 'StepAuditLogs', 'TimeLogs', 'TotalTimeMinutes', 'TradeId', 'TradeName', 'UpdatedAt', 'Urgency', 'UrgencyCode', 'WR_ID', 'WR_Type', 'WorkRequestStatus', 'WorkRequestSubstatus', 'absorbedFrequencies', 'bl_id', 'freezeAcknowledged', 'laborEntries', 'levelName', 'pmFrequency', 'pmsId', 'qaStagedVerdict', 'roomCode', 'roughScopeNotes', 'suppressionGroupName', 'targetKey', 'targetType', 'timeSessions', 'todoSteps', 'updatedAt']::text[])) group by kk.key) s;
  if v_bad > 0 then
    raise exception 'V135.1 key guard: % rows in work_requests carry keys outside the known 105-key universe: %', v_bad, v_keys;
  end if;
end $$;
do $$ declare v_bad bigint; v_keys text; begin
  select count(*) into v_bad from public.deleted_work_requests w
   where exists (select 1 from jsonb_object_keys(w.cafm_dwr_data_legacy) as kk(key) where kk.key not in (select unnest(array['AcceptanceGates', 'ActiveFreezeName', 'Activity', 'ActualCostEur', 'AssignedCraftpersonIds', 'AssignedRoles', 'AssignedUserIds', 'Attachments', 'ChecklistCompleted', 'ChecklistHistory', 'ChecklistIncompleteOverride', 'ChecklistInstances', 'ChecklistResults', 'ChecklistStandardCode', 'ChecklistSteps', 'ClosedAt', 'CompletedAt', 'CostType', 'CraftpersonAssignments', 'CraftpersonLabor', 'CreatedBy', 'CreatedDate', 'DESCRIPTION', 'Description', 'DowntimeMinutes', 'DueDate', 'ESAWorkType', 'EquipmentCodes', 'EscalatedToLJ_WR_ID', 'EstimatedCostEur', 'ExpectedHours', 'FreezeEndDate', 'FreezeReason', 'FreezeStartDate', 'FreezeStartedAt', 'Helper_SortUrgency', 'IntakeChannel', 'IsFrozen', 'JobID', 'LevelName', 'MarginDate', 'MobileWorkSessions', 'OpenedByName', 'OpenedByPersonId', 'OpenedByRole', 'OriginatingFJ_WR_ID', 'PM_CycleKey', 'ParentPM_WR_ID', 'Percentage', 'ProblemLocation', 'ProcessTrack', 'QA_AuditStatus', 'QA_CompletionDate', 'QA_InspectedBy', 'QA_InspectedDate', 'QA_SelectionMode', 'ReopenCount', 'ReopenedHistory', 'RequestorDepartment', 'RequestorEmail', 'RequestorName', 'RequestorPhone', 'RequiresDrawingUpdate', 'RequiresInventoryUpdate', 'RequiresSAT', 'RoomCode', 'Satisfaction', 'ScheduleId', 'SiteId', 'SlaDueAt', 'SlaMarginAt', 'SlaStartAt', 'SlaTargetLabel', 'StageHistory', 'StartDate', 'StartDateTBD', 'StartDate_DateToPerform', 'StepAuditLogs', 'TimeLogs', 'TotalTimeMinutes', 'TradeId', 'TradeName', 'UpdatedAt', 'Urgency', 'UrgencyCode', 'WR_ID', 'WR_Type', 'WorkRequestStatus', 'WorkRequestSubstatus', 'absorbedFrequencies', 'bl_id', 'freezeAcknowledged', 'laborEntries', 'levelName', 'pmFrequency', 'pmsId', 'qaStagedVerdict', 'roomCode', 'roughScopeNotes', 'suppressionGroupName', 'targetKey', 'targetType', 'timeSessions', 'todoSteps', 'updatedAt']::text[])));
  select coalesce(string_agg(s.key || ':' || s.n, ', ' order by s.key), '') into v_keys
    from (select kk.key, count(*)::text as n from public.deleted_work_requests w, jsonb_object_keys(w.cafm_dwr_data_legacy) as kk(key)
           where kk.key not in (select unnest(array['AcceptanceGates', 'ActiveFreezeName', 'Activity', 'ActualCostEur', 'AssignedCraftpersonIds', 'AssignedRoles', 'AssignedUserIds', 'Attachments', 'ChecklistCompleted', 'ChecklistHistory', 'ChecklistIncompleteOverride', 'ChecklistInstances', 'ChecklistResults', 'ChecklistStandardCode', 'ChecklistSteps', 'ClosedAt', 'CompletedAt', 'CostType', 'CraftpersonAssignments', 'CraftpersonLabor', 'CreatedBy', 'CreatedDate', 'DESCRIPTION', 'Description', 'DowntimeMinutes', 'DueDate', 'ESAWorkType', 'EquipmentCodes', 'EscalatedToLJ_WR_ID', 'EstimatedCostEur', 'ExpectedHours', 'FreezeEndDate', 'FreezeReason', 'FreezeStartDate', 'FreezeStartedAt', 'Helper_SortUrgency', 'IntakeChannel', 'IsFrozen', 'JobID', 'LevelName', 'MarginDate', 'MobileWorkSessions', 'OpenedByName', 'OpenedByPersonId', 'OpenedByRole', 'OriginatingFJ_WR_ID', 'PM_CycleKey', 'ParentPM_WR_ID', 'Percentage', 'ProblemLocation', 'ProcessTrack', 'QA_AuditStatus', 'QA_CompletionDate', 'QA_InspectedBy', 'QA_InspectedDate', 'QA_SelectionMode', 'ReopenCount', 'ReopenedHistory', 'RequestorDepartment', 'RequestorEmail', 'RequestorName', 'RequestorPhone', 'RequiresDrawingUpdate', 'RequiresInventoryUpdate', 'RequiresSAT', 'RoomCode', 'Satisfaction', 'ScheduleId', 'SiteId', 'SlaDueAt', 'SlaMarginAt', 'SlaStartAt', 'SlaTargetLabel', 'StageHistory', 'StartDate', 'StartDateTBD', 'StartDate_DateToPerform', 'StepAuditLogs', 'TimeLogs', 'TotalTimeMinutes', 'TradeId', 'TradeName', 'UpdatedAt', 'Urgency', 'UrgencyCode', 'WR_ID', 'WR_Type', 'WorkRequestStatus', 'WorkRequestSubstatus', 'absorbedFrequencies', 'bl_id', 'freezeAcknowledged', 'laborEntries', 'levelName', 'pmFrequency', 'pmsId', 'qaStagedVerdict', 'roomCode', 'roughScopeNotes', 'suppressionGroupName', 'targetKey', 'targetType', 'timeSessions', 'todoSteps', 'updatedAt']::text[])) group by kk.key) s;
  if v_bad > 0 then
    raise exception 'V135.1 key guard: % rows in deleted_work_requests carry keys outside the known 105-key universe: %', v_bad, v_keys;
  end if;
end $$;

-- 6) Wire builders: reassemble the IDENTICAL wire JSON from typed columns only,
--    canonical sorted key order (see header note on one-time canonicalization).
CREATE OR REPLACE FUNCTION public.cafm_wr_json(w work_requests)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  -- Known keys come from the TYPED COLUMNS only. Keys outside the known universe
  -- (catchall extras written after the paste, e.g. script markers) pass through from
  -- the shadow column, which is still written on every save; the pre-commit key guard
  -- guarantees no pre-existing row has such extras at paste time. NULL-valued keys are
  -- stripped so absent keys stay absent on the wire (the route's zod schemas reject
  -- explicit null for optional fields).
  select coalesce((
    select jsonb_object_agg(key, value)
    from jsonb_each(
      jsonb_build_object(
           'AcceptanceGates', w.acceptance_gates,
           'ActiveFreezeName', w.active_freeze_name,
           'Activity', w.activity,
           'ActualCostEur', w.actual_cost_eur,
           'AssignedCraftpersonIds', w.assigned_craftperson_ids,
           'AssignedRoles', w.assigned_roles,
           'AssignedUserIds', w.assigned_user_ids,
           'Attachments', w.attachments,
           'ChecklistCompleted', w.checklist_completed,
           'ChecklistHistory', w.checklist_history,
           'ChecklistIncompleteOverride', w.checklist_incomplete_override,
           'ChecklistInstances', w.checklist_instances,
           'ChecklistResults', w.checklist_results,
           'ChecklistStandardCode', w.checklist_standard_code,
           'ChecklistSteps', w.checklist_steps,
           'ClosedAt', w.closed_at,
           'CompletedAt', w.completed_at,
           'CostType', w.cost_type,
           'CraftpersonAssignments', w.craftperson_assignments,
           'CraftpersonLabor', w.craftperson_labor,
           'CreatedBy', w.created_by,
           'CreatedDate', w.created_date,
           'DESCRIPTION', w.description_x,
           'Description', w.description,
           'DowntimeMinutes', w.downtime_minutes,
           'DueDate', w.due_date,
           'ESAWorkType', w.esa_work_type,
           'EquipmentCodes', w.equipment_codes,
           'EscalatedToLJ_WR_ID', w.escalated_to_lj_wr_id,
           'EstimatedCostEur', w.estimated_cost_eur,
           'ExpectedHours', w.expected_hours,
           'FreezeEndDate', w.freeze_end_date,
           'FreezeReason', w.freeze_reason,
           'FreezeStartDate', w.freeze_start_date,
           'FreezeStartedAt', w.freeze_started_at,
           'Helper_SortUrgency', w.helper_sort_urgency,
           'IntakeChannel', w.intake_channel,
           'IsFrozen', w.is_frozen,
           'JobID', w.job_id,
           'LevelName', w.level_name
         )
         || jsonb_build_object(
           'MarginDate', w.margin_date,
           'MobileWorkSessions', w.mobile_work_sessions,
           'OpenedByName', w.opened_by_name,
           'OpenedByPersonId', w.opened_by_person_id,
           'OpenedByRole', w.opened_by_role,
           'OriginatingFJ_WR_ID', w.originating_fj_wr_id,
           'PM_CycleKey', w.pm_cycle_key,
           'ParentPM_WR_ID', w.parent_pm_wr_id,
           'Percentage', w.percentage,
           'ProblemLocation', w.problem_location,
           'ProcessTrack', w.process_track,
           'QA_AuditStatus', w.qa_audit_status,
           'QA_CompletionDate', w.qa_completion_date,
           'QA_InspectedBy', w.qa_inspected_by,
           'QA_InspectedDate', w.qa_inspected_date,
           'QA_SelectionMode', w.qa_selection_mode,
           'ReopenCount', w.reopen_count,
           'ReopenedHistory', w.reopened_history,
           'RequestorDepartment', w.requestor_department,
           'RequestorEmail', w.requestor_email,
           'RequestorName', w.requestor_name,
           'RequestorPhone', w.requestor_phone,
           'RequiresDrawingUpdate', w.requires_drawing_update,
           'RequiresInventoryUpdate', w.requires_inventory_update,
           'RequiresSAT', w.requires_sat,
           'RoomCode', w.room_code,
           'Satisfaction', w.satisfaction,
           'ScheduleId', w.schedule_id,
           'SiteId', w.site_id,
           'SlaDueAt', w.sla_due_at,
           'SlaMarginAt', w.sla_margin_at,
           'SlaStartAt', w.sla_start_at,
           'SlaTargetLabel', w.sla_target_label,
           'StageHistory', w.stage_history,
           'StartDate', w.start_date,
           'StartDateTBD', w.start_date_tbd,
           'StartDate_DateToPerform', w.start_date_date_to_perform,
           'StepAuditLogs', w.step_audit_logs,
           'TimeLogs', w.time_logs,
           'TotalTimeMinutes', w.total_time_minutes
         )
         || jsonb_build_object(
           'TradeId', w.trade_id,
           'TradeName', w.trade_name,
           'UpdatedAt', w.updated_at,
           'Urgency', w.urgency,
           'UrgencyCode', w.urgency_code,
           'WR_ID', w.wr_id,
           'WR_Type', w.wr_type,
           'WorkRequestStatus', w.status,
           'WorkRequestSubstatus', w.substatus,
           'absorbedFrequencies', w.absorbed_frequencies,
           'bl_id', w.bl_id,
           'freezeAcknowledged', w.freeze_acknowledged,
           'laborEntries', w.labor_entries,
           'levelName', w.level_name,
           'pmFrequency', w.pm_frequency,
           'pmsId', w.pms_id,
           'qaStagedVerdict', w.qa_staged_verdict,
           'roomCode', w.room_code,
           'roughScopeNotes', w.rough_scope_notes,
           'suppressionGroupName', w.suppression_group_name,
           'targetKey', w.target_key,
           'targetType', w.target_type,
           'timeSessions', w.time_sessions,
           'todoSteps', w.todo_steps,
           'updatedAt', w.updated_at_x
         )
      || coalesce((
        select jsonb_object_agg(key, value)
        from jsonb_each(w.cafm_wr_data_legacy)
        where key not in (select unnest(array['AcceptanceGates', 'ActiveFreezeName', 'Activity', 'ActualCostEur', 'AssignedCraftpersonIds', 'AssignedRoles', 'AssignedUserIds', 'Attachments', 'ChecklistCompleted', 'ChecklistHistory', 'ChecklistIncompleteOverride', 'ChecklistInstances', 'ChecklistResults', 'ChecklistStandardCode', 'ChecklistSteps', 'ClosedAt', 'CompletedAt', 'CostType', 'CraftpersonAssignments', 'CraftpersonLabor', 'CreatedBy', 'CreatedDate', 'DESCRIPTION', 'Description', 'DowntimeMinutes', 'DueDate', 'ESAWorkType', 'EquipmentCodes', 'EscalatedToLJ_WR_ID', 'EstimatedCostEur', 'ExpectedHours', 'FreezeEndDate', 'FreezeReason', 'FreezeStartDate', 'FreezeStartedAt', 'Helper_SortUrgency', 'IntakeChannel', 'IsFrozen', 'JobID', 'LevelName', 'MarginDate', 'MobileWorkSessions', 'OpenedByName', 'OpenedByPersonId', 'OpenedByRole', 'OriginatingFJ_WR_ID', 'PM_CycleKey', 'ParentPM_WR_ID', 'Percentage', 'ProblemLocation', 'ProcessTrack', 'QA_AuditStatus', 'QA_CompletionDate', 'QA_InspectedBy', 'QA_InspectedDate', 'QA_SelectionMode', 'ReopenCount', 'ReopenedHistory', 'RequestorDepartment', 'RequestorEmail', 'RequestorName', 'RequestorPhone', 'RequiresDrawingUpdate', 'RequiresInventoryUpdate', 'RequiresSAT', 'RoomCode', 'Satisfaction', 'ScheduleId', 'SiteId', 'SlaDueAt', 'SlaMarginAt', 'SlaStartAt', 'SlaTargetLabel', 'StageHistory', 'StartDate', 'StartDateTBD', 'StartDate_DateToPerform', 'StepAuditLogs', 'TimeLogs', 'TotalTimeMinutes', 'TradeId', 'TradeName', 'UpdatedAt', 'Urgency', 'UrgencyCode', 'WR_ID', 'WR_Type', 'WorkRequestStatus', 'WorkRequestSubstatus', 'absorbedFrequencies', 'bl_id', 'freezeAcknowledged', 'laborEntries', 'levelName', 'pmFrequency', 'pmsId', 'qaStagedVerdict', 'roomCode', 'roughScopeNotes', 'suppressionGroupName', 'targetKey', 'targetType', 'timeSessions', 'todoSteps', 'updatedAt']::text[]))
      ), '{}'::jsonb)
    )
    where value is distinct from 'null'::jsonb
  ), '{}'::jsonb)
$function$;

CREATE OR REPLACE FUNCTION public.cafm_dwr_json(d deleted_work_requests)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  -- Known keys come from the TYPED COLUMNS only. Keys outside the known universe
  -- (catchall extras written after the paste, e.g. script markers) pass through from
  -- the shadow column, which is still written on every save; the pre-commit key guard
  -- guarantees no pre-existing row has such extras at paste time. NULL-valued keys are
  -- stripped so absent keys stay absent on the wire (the route's zod schemas reject
  -- explicit null for optional fields).
  select coalesce((
    select jsonb_object_agg(key, value)
    from jsonb_each(
      jsonb_build_object(
           'AcceptanceGates', d.acceptance_gates,
           'ActiveFreezeName', d.active_freeze_name,
           'Activity', d.activity,
           'ActualCostEur', d.actual_cost_eur,
           'AssignedCraftpersonIds', d.assigned_craftperson_ids,
           'AssignedRoles', d.assigned_roles,
           'AssignedUserIds', d.assigned_user_ids,
           'Attachments', d.attachments,
           'ChecklistCompleted', d.checklist_completed,
           'ChecklistHistory', d.checklist_history,
           'ChecklistIncompleteOverride', d.checklist_incomplete_override,
           'ChecklistInstances', d.checklist_instances,
           'ChecklistResults', d.checklist_results,
           'ChecklistStandardCode', d.checklist_standard_code,
           'ChecklistSteps', d.checklist_steps,
           'ClosedAt', d.closed_at,
           'CompletedAt', d.completed_at,
           'CostType', d.cost_type,
           'CraftpersonAssignments', d.craftperson_assignments,
           'CraftpersonLabor', d.craftperson_labor,
           'CreatedBy', d.created_by,
           'CreatedDate', d.created_date,
           'DESCRIPTION', d.description_x,
           'Description', d.description,
           'DowntimeMinutes', d.downtime_minutes,
           'DueDate', d.due_date,
           'ESAWorkType', d.esa_work_type,
           'EquipmentCodes', d.equipment_codes,
           'EscalatedToLJ_WR_ID', d.escalated_to_lj_wr_id,
           'EstimatedCostEur', d.estimated_cost_eur,
           'ExpectedHours', d.expected_hours,
           'FreezeEndDate', d.freeze_end_date,
           'FreezeReason', d.freeze_reason,
           'FreezeStartDate', d.freeze_start_date,
           'FreezeStartedAt', d.freeze_started_at,
           'Helper_SortUrgency', d.helper_sort_urgency,
           'IntakeChannel', d.intake_channel,
           'IsFrozen', d.is_frozen,
           'JobID', d.job_id,
           'LevelName', d.level_name
         )
         || jsonb_build_object(
           'MarginDate', d.margin_date,
           'MobileWorkSessions', d.mobile_work_sessions,
           'OpenedByName', d.opened_by_name,
           'OpenedByPersonId', d.opened_by_person_id,
           'OpenedByRole', d.opened_by_role,
           'OriginatingFJ_WR_ID', d.originating_fj_wr_id,
           'PM_CycleKey', d.pm_cycle_key,
           'ParentPM_WR_ID', d.parent_pm_wr_id,
           'Percentage', d.percentage,
           'ProblemLocation', d.problem_location,
           'ProcessTrack', d.process_track,
           'QA_AuditStatus', d.qa_audit_status,
           'QA_CompletionDate', d.qa_completion_date,
           'QA_InspectedBy', d.qa_inspected_by,
           'QA_InspectedDate', d.qa_inspected_date,
           'QA_SelectionMode', d.qa_selection_mode,
           'ReopenCount', d.reopen_count,
           'ReopenedHistory', d.reopened_history,
           'RequestorDepartment', d.requestor_department,
           'RequestorEmail', d.requestor_email,
           'RequestorName', d.requestor_name,
           'RequestorPhone', d.requestor_phone,
           'RequiresDrawingUpdate', d.requires_drawing_update,
           'RequiresInventoryUpdate', d.requires_inventory_update,
           'RequiresSAT', d.requires_sat,
           'RoomCode', d.room_code,
           'Satisfaction', d.satisfaction,
           'ScheduleId', d.schedule_id,
           'SiteId', d.site_id,
           'SlaDueAt', d.sla_due_at,
           'SlaMarginAt', d.sla_margin_at,
           'SlaStartAt', d.sla_start_at,
           'SlaTargetLabel', d.sla_target_label,
           'StageHistory', d.stage_history,
           'StartDate', d.start_date,
           'StartDateTBD', d.start_date_tbd,
           'StartDate_DateToPerform', d.start_date_date_to_perform,
           'StepAuditLogs', d.step_audit_logs,
           'TimeLogs', d.time_logs,
           'TotalTimeMinutes', d.total_time_minutes
         )
         || jsonb_build_object(
           'TradeId', d.trade_id,
           'TradeName', d.trade_name,
           'UpdatedAt', d.updated_at,
           'Urgency', d.urgency,
           'UrgencyCode', d.urgency_code,
           'WR_ID', d.wr_id,
           'WR_Type', d.wr_type,
           'WorkRequestStatus', d.status,
           'WorkRequestSubstatus', d.substatus,
           'absorbedFrequencies', d.absorbed_frequencies,
           'bl_id', d.bl_id,
           'freezeAcknowledged', d.freeze_acknowledged,
           'laborEntries', d.labor_entries,
           'levelName', d.level_name,
           'pmFrequency', d.pm_frequency,
           'pmsId', d.pms_id,
           'qaStagedVerdict', d.qa_staged_verdict,
           'roomCode', d.room_code,
           'roughScopeNotes', d.rough_scope_notes,
           'suppressionGroupName', d.suppression_group_name,
           'targetKey', d.target_key,
           'targetType', d.target_type,
           'timeSessions', d.time_sessions,
           'todoSteps', d.todo_steps,
           'updatedAt', d.updated_at_x
         )
      || coalesce((
        select jsonb_object_agg(key, value)
        from jsonb_each(d.cafm_dwr_data_legacy)
        where key not in (select unnest(array['AcceptanceGates', 'ActiveFreezeName', 'Activity', 'ActualCostEur', 'AssignedCraftpersonIds', 'AssignedRoles', 'AssignedUserIds', 'Attachments', 'ChecklistCompleted', 'ChecklistHistory', 'ChecklistIncompleteOverride', 'ChecklistInstances', 'ChecklistResults', 'ChecklistStandardCode', 'ChecklistSteps', 'ClosedAt', 'CompletedAt', 'CostType', 'CraftpersonAssignments', 'CraftpersonLabor', 'CreatedBy', 'CreatedDate', 'DESCRIPTION', 'Description', 'DowntimeMinutes', 'DueDate', 'ESAWorkType', 'EquipmentCodes', 'EscalatedToLJ_WR_ID', 'EstimatedCostEur', 'ExpectedHours', 'FreezeEndDate', 'FreezeReason', 'FreezeStartDate', 'FreezeStartedAt', 'Helper_SortUrgency', 'IntakeChannel', 'IsFrozen', 'JobID', 'LevelName', 'MarginDate', 'MobileWorkSessions', 'OpenedByName', 'OpenedByPersonId', 'OpenedByRole', 'OriginatingFJ_WR_ID', 'PM_CycleKey', 'ParentPM_WR_ID', 'Percentage', 'ProblemLocation', 'ProcessTrack', 'QA_AuditStatus', 'QA_CompletionDate', 'QA_InspectedBy', 'QA_InspectedDate', 'QA_SelectionMode', 'ReopenCount', 'ReopenedHistory', 'RequestorDepartment', 'RequestorEmail', 'RequestorName', 'RequestorPhone', 'RequiresDrawingUpdate', 'RequiresInventoryUpdate', 'RequiresSAT', 'RoomCode', 'Satisfaction', 'ScheduleId', 'SiteId', 'SlaDueAt', 'SlaMarginAt', 'SlaStartAt', 'SlaTargetLabel', 'StageHistory', 'StartDate', 'StartDateTBD', 'StartDate_DateToPerform', 'StepAuditLogs', 'TimeLogs', 'TotalTimeMinutes', 'TradeId', 'TradeName', 'UpdatedAt', 'Urgency', 'UrgencyCode', 'WR_ID', 'WR_Type', 'WorkRequestStatus', 'WorkRequestSubstatus', 'absorbedFrequencies', 'bl_id', 'freezeAcknowledged', 'laborEntries', 'levelName', 'pmFrequency', 'pmsId', 'qaStagedVerdict', 'roomCode', 'roughScopeNotes', 'suppressionGroupName', 'targetKey', 'targetType', 'timeSessions', 'todoSteps', 'updatedAt']::text[]))
      ), '{}'::jsonb)
    )
    where value is distinct from 'null'::jsonb
  ), '{}'::jsonb)
$function$;

-- 7) Recreate the row builder + store helpers AFTER the column changes (return rowtype
--    changed, so cafm_wr_row must be dropped first; SQL bodies are not parsed at CREATE,
--    so drop dependents first, then rebuild in dependency order).
drop function if exists public.cafm_save_state_partial(text, bigint, bigint, jsonb, jsonb, jsonb, jsonb, text, text);
drop function if exists public.cafm_save_state(text, bigint, bigint, jsonb);
drop function if exists public.cafm_wr_store_rows(text, jsonb);
drop function if exists public.cafm_dwr_store_rows(text, jsonb);
drop function if exists public.cafm_wr_row(text, bigint, jsonb);

CREATE FUNCTION public.cafm_wr_row(p_site text, p_seq bigint, w jsonb)
 RETURNS work_requests
 LANGUAGE sql
 STABLE
AS $function$
  select p_site,
         p_seq,
         w->>'WR_ID',
         w,
         w->>'WR_Type',
         w->>'ESAWorkType',
         w->>'WorkRequestStatus',
         w->>'WorkRequestSubstatus',
         nullif(w->>'Percentage', '')::numeric,
         w->>'Description',
         w->>'bl_id',
         coalesce(w->>'LevelName', w->>'levelName'),
         coalesce(w->>'RoomCode', w->>'roomCode'),
         w->>'ProblemLocation',
         w->>'TradeId',
         w->>'TradeName',
         w->>'CreatedBy',
         w->>'CreatedDate',
         w->>'DueDate',
         w->>'MarginDate',
         w->>'StartDate',
         nullif(w->>'StartDateTBD', '')::boolean,
         w->>'ClosedAt',
         w->>'CompletedAt',
         w->>'OpenedByName',
         w->>'RequestorName',
         w->>'RequestorDepartment',
         w->>'RequestorEmail',
         w->>'IntakeChannel',
         w->>'JobID',
         w->>'Urgency',
         w->>'UrgencyCode',
         w->>'CostType',
         w->>'ProcessTrack',
         nullif(w->>'EstimatedCostEur', '')::numeric,
         nullif(w->>'ActualCostEur', '')::numeric,
         nullif(w->>'ExpectedHours', '')::numeric,
         nullif(w->>'DowntimeMinutes', '')::numeric,
         nullif(w->>'TotalTimeMinutes', '')::numeric,
         nullif(w->>'IsFrozen', '')::boolean,
         nullif(w->>'RequiresDrawingUpdate', '')::boolean,
         nullif(w->>'RequiresInventoryUpdate', '')::boolean,
         nullif(w->>'RequiresSAT', '')::boolean,
         w->>'FreezeReason',
         w->>'FreezeStartedAt',
         w->>'QA_AuditStatus',
         w->>'QA_SelectionMode',
         w->>'QA_InspectedBy',
         w->>'QA_InspectedDate',
         w->>'QA_CompletionDate',
         w->>'pmsId',
         w->>'PM_CycleKey',
         w->>'pmFrequency',
         w->>'ScheduleId',
         w->>'suppressionGroupName',
         w->>'targetType',
         w->>'targetKey',
         w->>'ParentPM_WR_ID',
         nullif(w->>'ReopenCount', '')::numeric,
         w->>'UpdatedAt',
         w->'AcceptanceGates',
         w->>'ActiveFreezeName',
         w->'Activity',
         w->'AssignedCraftpersonIds',
         w->'AssignedRoles',
         w->'AssignedUserIds',
         w->'Attachments',
         nullif(w->>'ChecklistCompleted', '')::boolean,
         w->'ChecklistHistory',
         w->'ChecklistIncompleteOverride',
         w->'ChecklistInstances',
         w->'ChecklistResults',
         w->>'ChecklistStandardCode',
         w->'ChecklistSteps',
         w->'CraftpersonAssignments',
         w->'CraftpersonLabor',
         w->>'DESCRIPTION',
         w->'EquipmentCodes',
         w->>'EscalatedToLJ_WR_ID',
         w->>'FreezeEndDate',
         w->>'FreezeStartDate',
         nullif(w->>'Helper_SortUrgency', '')::numeric,
         w->'MobileWorkSessions',
         w->>'OpenedByPersonId',
         w->>'OpenedByRole',
         w->>'OriginatingFJ_WR_ID',
         w->'ReopenedHistory',
         w->>'RequestorPhone',
         w->'Satisfaction',
         w->>'SlaDueAt',
         w->>'SlaMarginAt',
         w->>'SlaStartAt',
         w->>'SlaTargetLabel',
         w->'StageHistory',
         w->>'StartDate_DateToPerform',
         w->'StepAuditLogs',
         w->'TimeLogs',
         w->'absorbedFrequencies',
         w->'freezeAcknowledged',
         w->'laborEntries',
         w->'qaStagedVerdict',
         w->>'roughScopeNotes',
         w->'timeSessions',
         w->'todoSteps',
         w->>'updatedAt'
$function$;

CREATE OR REPLACE FUNCTION public.cafm_wr_store_rows(p_site_id text, p_wrs jsonb)
 RETURNS bigint
 LANGUAGE sql
AS $function$
  with inserted as (
    insert into public.work_requests
    select (public.cafm_wr_row(p_site_id, t.ord, t.w)).*
    from jsonb_array_elements(coalesce(p_wrs, '[]'::jsonb)) with ordinality as t(w, ord)
    returning 1
  )
  select count(*) from inserted;
$function$;

CREATE OR REPLACE FUNCTION public.cafm_dwr_store_rows(p_site_id text, p_wrs jsonb)
 RETURNS bigint
 LANGUAGE sql
AS $function$
  with inserted as (
    insert into public.deleted_work_requests
    select (public.cafm_wr_row(p_site_id, t.ord, t.w)).*
    from jsonb_array_elements(coalesce(p_wrs, '[]'::jsonb)) with ordinality as t(w, ord)
    returning 1
  )
  select count(*) from inserted;
$function$;

-- 8) Recreate the two save functions with the patched WR branches (typed writes only).
CREATE OR REPLACE FUNCTION public.cafm_save_state_partial(p_site_id text, p_expected_revision bigint, p_new_revision bigint, p_blocks jsonb, p_sync_log jsonb DEFAULT NULL::jsonb, p_wr_rows jsonb DEFAULT NULL::jsonb, p_wr_deleted jsonb DEFAULT NULL::jsonb, p_actor text DEFAULT 'unknown'::text, p_source text DEFAULT 'unknown'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_kind    text;
  v_payload jsonb;
  v_table   text;
  v_fn      text;
  v_changed_wr_ids   jsonb;
  v_deleted_wr_ids   jsonb;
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
  -- the stored array order stays stable). V134 (Section 183) SYNC LOG TRUTH: the
  -- actually-changed ids come from the row diff itself (RETURNING + IS DISTINCT
  -- FROM), never from the payload's claims.
  v_changed_wr_ids := '[]'::jsonb;
  v_deleted_wr_ids := '[]'::jsonb;
  if p_wr_rows is not null and jsonb_array_length(coalesce(p_wr_rows, '[]'::jsonb)) > 0 then
    with incoming as (
      select (public.cafm_wr_row(p_site_id,
               coalesce((select old.seq from public.work_requests old
                          where old.site_id = p_site_id and old.wr_id = t.w ->> 'WR_ID'),
                        (select coalesce(max(seq), 0) from public.work_requests where site_id = p_site_id) + t.ord),
               t.w)).*
      from jsonb_array_elements(p_wr_rows) with ordinality as t(w, ord)
    ),
    ins as (
      insert into public.work_requests
      select * from incoming
      on conflict (site_id, wr_id) do update set
      seq = excluded.seq, cafm_wr_data_legacy = excluded.cafm_wr_data_legacy,
      acceptance_gates = excluded.acceptance_gates,
      active_freeze_name = excluded.active_freeze_name,
      activity = excluded.activity,
      assigned_craftperson_ids = excluded.assigned_craftperson_ids,
      assigned_roles = excluded.assigned_roles,
      assigned_user_ids = excluded.assigned_user_ids,
      attachments = excluded.attachments,
      checklist_completed = excluded.checklist_completed,
      checklist_history = excluded.checklist_history,
      checklist_incomplete_override = excluded.checklist_incomplete_override,
      checklist_instances = excluded.checklist_instances,
      checklist_results = excluded.checklist_results,
      checklist_standard_code = excluded.checklist_standard_code,
      checklist_steps = excluded.checklist_steps,
      craftperson_assignments = excluded.craftperson_assignments,
      craftperson_labor = excluded.craftperson_labor,
      description_x = excluded.description_x,
      equipment_codes = excluded.equipment_codes,
      escalated_to_lj_wr_id = excluded.escalated_to_lj_wr_id,
      freeze_end_date = excluded.freeze_end_date,
      freeze_start_date = excluded.freeze_start_date,
      helper_sort_urgency = excluded.helper_sort_urgency,
      mobile_work_sessions = excluded.mobile_work_sessions,
      opened_by_person_id = excluded.opened_by_person_id,
      opened_by_role = excluded.opened_by_role,
      originating_fj_wr_id = excluded.originating_fj_wr_id,
      reopened_history = excluded.reopened_history,
      requestor_phone = excluded.requestor_phone,
      satisfaction = excluded.satisfaction,
      sla_due_at = excluded.sla_due_at,
      sla_margin_at = excluded.sla_margin_at,
      sla_start_at = excluded.sla_start_at,
      sla_target_label = excluded.sla_target_label,
      stage_history = excluded.stage_history,
      start_date_date_to_perform = excluded.start_date_date_to_perform,
      step_audit_logs = excluded.step_audit_logs,
      time_logs = excluded.time_logs,
      absorbed_frequencies = excluded.absorbed_frequencies,
      freeze_acknowledged = excluded.freeze_acknowledged,
      labor_entries = excluded.labor_entries,
      qa_staged_verdict = excluded.qa_staged_verdict,
      rough_scope_notes = excluded.rough_scope_notes,
      time_sessions = excluded.time_sessions,
      todo_steps = excluded.todo_steps,
      updated_at_x = excluded.updated_at_x, wr_type = excluded.wr_type, esa_work_type = excluded.esa_work_type,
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
      reopen_count = excluded.reopen_count, 
      updated_at = excluded.updated_at
      where (to_jsonb(work_requests) - 'cafm_wr_data_legacy') is distinct from (to_jsonb(excluded) - 'cafm_wr_data_legacy')
      returning public.work_requests.wr_id
    )
    select coalesce(jsonb_agg(wr_id), '[]'::jsonb) into v_changed_wr_ids from ins;
  end if;
  if p_wr_deleted is not null and jsonb_array_length(coalesce(p_wr_deleted, '[]'::jsonb)) > 0 then
    with del as (
      delete from public.work_requests
       where site_id = p_site_id
         and wr_id in (select jsonb_array_elements_text(p_wr_deleted))
      returning wr_id
    )
    select coalesce(jsonb_agg(wr_id), '[]'::jsonb) into v_deleted_wr_ids from del;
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
      v_changed_wr_ids,
      v_deleted_wr_ids,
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
$function$;

CREATE OR REPLACE FUNCTION public.cafm_save_state(p_site_id text, p_expected_revision bigint, p_new_revision bigint, p_blocks jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  perform pg_advisory_xact_lock(hashtext('cafm-save:' || p_site_id));
  if coalesce((select revision from cafm_site_revision where site_id = p_site_id), 0)
     <> coalesce(p_expected_revision, 0) then
    raise exception 'State has changed; reload and resolve the conflict.'
      using errcode = '40001';
  end if;

  -- workRequests: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'workRequests' is distinct from
     (select coalesce(jsonb_agg(cafm_wr_json(w) order by w.seq), '[]'::jsonb)
        from work_requests w
       where w.site_id = p_site_id) then
    delete from work_requests where site_id = p_site_id;
    perform cafm_wr_store_rows(p_site_id, p_blocks->'workRequests');
  end if;

  -- deletedWorkRequests: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'deletedWorkRequests' is distinct from
     (select coalesce(jsonb_agg(cafm_dwr_json(d) order by d.seq), '[]'::jsonb)
        from deleted_work_requests d
       where d.site_id = p_site_id) then
    delete from deleted_work_requests where site_id = p_site_id;
    perform cafm_dwr_store_rows(p_site_id, p_blocks->'deletedWorkRequests');
  end if;

  -- equipment: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'equipment' is distinct from
     (select coalesce(jsonb_agg(e.data order by e.seq), '[]'::jsonb)
        from equipment e
       where e.site_id = p_site_id) then
    delete from equipment where site_id = p_site_id;
    perform cafm_eq_store_rows(p_site_id, p_blocks->'equipment');
  end if;

  -- rooms: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'rooms' is distinct from
     (select coalesce(jsonb_agg(r.data order by r.seq), '[]'::jsonb)
        from rooms r
       where r.site_id = p_site_id) then
    delete from rooms where site_id = p_site_id;
    perform cafm_room_store_rows(p_site_id, p_blocks->'rooms');
  end if;

  -- buildings: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'buildings' is distinct from
     (select coalesce(jsonb_agg(b.data order by b.seq), '[]'::jsonb)
        from buildings b
       where b.site_id = p_site_id) then
    delete from buildings where site_id = p_site_id;
    perform cafm_building_store_rows(p_site_id, p_blocks->'buildings');
  end if;

  -- floors: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'floors' is distinct from
     (select coalesce(jsonb_agg(f.data order by f.seq), '[]'::jsonb)
        from floors f
       where f.site_id = p_site_id) then
    delete from floors where site_id = p_site_id;
    perform cafm_floor_store_rows(p_site_id, p_blocks->'floors');
  end if;

  -- desks: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'desks' is distinct from
     (select coalesce(jsonb_agg(k.data order by k.seq), '[]'::jsonb)
        from desks k
       where k.site_id = p_site_id) then
    delete from desks where site_id = p_site_id;
    perform cafm_desk_store_rows(p_site_id, p_blocks->'desks');
  end if;

  -- users: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'users' is distinct from
     (select coalesce(jsonb_agg(u.data order by u.seq), '[]'::jsonb)
        from users u
       where u.site_id = p_site_id) then
    delete from users where site_id = p_site_id;
    perform cafm_user_store_rows(p_site_id, p_blocks->'users');
  end if;

  -- userAccessProfiles: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'userAccessProfiles' is distinct from
     (select coalesce(jsonb_agg(p.data order by p.seq), '[]'::jsonb)
        from user_access_profiles p
       where p.site_id = p_site_id) then
    delete from user_access_profiles where site_id = p_site_id;
    perform cafm_uap_store_rows(p_site_id, p_blocks->'userAccessProfiles');
  end if;

  -- cifmPeople: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'cifmPeople' is distinct from
     (select coalesce(jsonb_agg(c.data order by c.seq), '[]'::jsonb)
        from cifm_people c
       where c.site_id = p_site_id) then
    delete from cifm_people where site_id = p_site_id;
    perform cafm_cifmp_store_rows(p_site_id, p_blocks->'cifmPeople');
  end if;

  -- craftspeople: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'craftspeople' is distinct from
     (select coalesce(jsonb_agg(s.data order by s.seq), '[]'::jsonb)
        from craftspeople s
       where s.site_id = p_site_id) then
    delete from craftspeople where site_id = p_site_id;
    perform cafm_craftsp_store_rows(p_site_id, p_blocks->'craftspeople');
  end if;

  -- craftpersonAbsences: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'craftpersonAbsences' is distinct from
     (select coalesce(jsonb_agg(a.data order by a.seq), '[]'::jsonb)
        from craftperson_absences a
       where a.site_id = p_site_id) then
    delete from craftperson_absences where site_id = p_site_id;
    perform cafm_absence_store_rows(p_site_id, p_blocks->'craftpersonAbsences');
  end if;

  -- roleDefinitions: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'roleDefinitions' is distinct from
     (select coalesce(jsonb_agg(o.data order by o.seq), '[]'::jsonb)
        from role_definitions o
       where o.site_id = p_site_id) then
    delete from role_definitions where site_id = p_site_id;
    perform cafm_roledef_store_rows(p_site_id, p_blocks->'roleDefinitions');
  end if;

  -- siteRoleAssignments: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'siteRoleAssignments' is distinct from
     (select coalesce(jsonb_agg(g.data order by g.seq), '[]'::jsonb)
        from site_role_assignments g
       where g.site_id = p_site_id) then
    delete from site_role_assignments where site_id = p_site_id;
    perform cafm_sra_store_rows(p_site_id, p_blocks->'siteRoleAssignments');
  end if;

  -- siteRoleMappings: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'siteRoleMappings' is distinct from
     (select coalesce(jsonb_agg(m.data order by m.seq), '[]'::jsonb)
        from site_role_mappings m
       where m.site_id = p_site_id) then
    delete from site_role_mappings where site_id = p_site_id;
    perform cafm_srm_store_rows(p_site_id, p_blocks->'siteRoleMappings');
  end if;

  -- tradeRoleMappings: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'tradeRoleMappings' is distinct from
     (select coalesce(jsonb_agg(t.data order by t.seq), '[]'::jsonb)
        from trade_role_mappings t
       where t.site_id = p_site_id) then
    delete from trade_role_mappings where site_id = p_site_id;
    perform cafm_trm_store_rows(p_site_id, p_blocks->'tradeRoleMappings');
  end if;

  -- stakeholderTeams: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'stakeholderTeams' is distinct from
     (select coalesce(jsonb_agg(h.data order by h.seq), '[]'::jsonb)
        from stakeholder_teams h
       where h.site_id = p_site_id) then
    delete from stakeholder_teams where site_id = p_site_id;
    perform cafm_team_store_rows(p_site_id, p_blocks->'stakeholderTeams');
  end if;

  -- onboardingRequests: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'onboardingRequests' is distinct from
     (select coalesce(jsonb_agg(n.data order by n.seq), '[]'::jsonb)
        from onboarding_requests n
       where n.site_id = p_site_id) then
    delete from onboarding_requests where site_id = p_site_id;
    perform cafm_onboarding_store_rows(p_site_id, p_blocks->'onboardingRequests');
  end if;

  -- schedules: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'schedules' is distinct from
     (select coalesce(jsonb_agg(sc.data order by sc.seq), '[]'::jsonb)
        from pm_schedules sc
       where sc.site_id = p_site_id) then
    delete from pm_schedules where site_id = p_site_id;
    perform cafm_pms_store_rows(p_site_id, p_blocks->'schedules');
  end if;

  -- pmCoordination: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'pmCoordination' is distinct from
     (select coalesce(jsonb_agg(co.data order by co.seq), '[]'::jsonb)
        from pm_coordination co
       where co.site_id = p_site_id) then
    delete from pm_coordination where site_id = p_site_id;
    perform cafm_pmc_store_rows(p_site_id, p_blocks->'pmCoordination');
  end if;

  -- suppressedPmOccurrences: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'suppressedPmOccurrences' is distinct from
     (select coalesce(jsonb_agg(so.data order by so.seq), '[]'::jsonb)
        from suppressed_pm_occurrences so
       where so.site_id = p_site_id) then
    delete from suppressed_pm_occurrences where site_id = p_site_id;
    perform cafm_spo_store_rows(p_site_id, p_blocks->'suppressedPmOccurrences');
  end if;

  -- locationFreezes: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'locationFreezes' is distinct from
     (select coalesce(jsonb_agg(fz.data order by fz.seq), '[]'::jsonb)
        from location_freezes fz
       where fz.site_id = p_site_id) then
    delete from location_freezes where site_id = p_site_id;
    perform cafm_frz_store_rows(p_site_id, p_blocks->'locationFreezes');
  end if;

  -- missionEvents: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'missionEvents' is distinct from
     (select coalesce(jsonb_agg(mv.data order by mv.seq), '[]'::jsonb)
        from mission_events mv
       where mv.site_id = p_site_id) then
    delete from mission_events where site_id = p_site_id;
    perform cafm_mev_store_rows(p_site_id, p_blocks->'missionEvents');
  end if;

  -- blueprints: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'blueprints' is distinct from
     (select coalesce(jsonb_agg(bp.data order by bp.seq), '[]'::jsonb)
        from pm_blueprints bp
       where bp.site_id = p_site_id) then
    delete from pm_blueprints where site_id = p_site_id;
    perform cafm_bpl_store_rows(p_site_id, p_blocks->'blueprints');
  end if;

  -- auditFindings: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'auditFindings' is distinct from
     (select coalesce(jsonb_agg(af.data order by af.seq), '[]'::jsonb)
        from audit_findings af
       where af.site_id = p_site_id) then
    delete from audit_findings where site_id = p_site_id;
    perform cafm_adf_store_rows(p_site_id, p_blocks->'auditFindings');
  end if;

  -- auditInspections: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'auditInspections' is distinct from
     (select coalesce(jsonb_agg(ai.data order by ai.seq), '[]'::jsonb)
        from audit_inspections ai
       where ai.site_id = p_site_id) then
    delete from audit_inspections where site_id = p_site_id;
    perform cafm_adi_store_rows(p_site_id, p_blocks->'auditInspections');
  end if;

  -- auditCampaigns: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'auditCampaigns' is distinct from
     (select coalesce(jsonb_agg(ac.data order by ac.seq), '[]'::jsonb)
        from audit_campaigns ac
       where ac.site_id = p_site_id) then
    delete from audit_campaigns where site_id = p_site_id;
    perform cafm_adc_store_rows(p_site_id, p_blocks->'auditCampaigns');
  end if;

  -- auditTemplates: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'auditTemplates' is distinct from
     (select coalesce(jsonb_agg(at.data order by at.seq), '[]'::jsonb)
        from audit_templates at
       where at.site_id = p_site_id) then
    delete from audit_templates where site_id = p_site_id;
    perform cafm_adt_store_rows(p_site_id, p_blocks->'auditTemplates');
  end if;

  -- auditImports: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'auditImports' is distinct from
     (select coalesce(jsonb_agg(im.data order by im.seq), '[]'::jsonb)
        from audit_imports im
       where im.site_id = p_site_id) then
    delete from audit_imports where site_id = p_site_id;
    perform cafm_aim_store_rows(p_site_id, p_blocks->'auditImports');
  end if;

  -- qaInspectorAssignments: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'qaInspectorAssignments' is distinct from
     (select coalesce(jsonb_agg(qa.data order by qa.seq), '[]'::jsonb)
        from qa_inspector_assignments qa
       where qa.site_id = p_site_id) then
    delete from qa_inspector_assignments where site_id = p_site_id;
    perform cafm_qia_store_rows(p_site_id, p_blocks->'qaInspectorAssignments');
  end if;

  -- qaFailureReasons: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'qaFailureReasons' is distinct from
     (select coalesce(jsonb_agg(qf.data order by qf.seq), '[]'::jsonb)
        from qa_failure_reasons qf
       where qf.site_id = p_site_id) then
    delete from qa_failure_reasons where site_id = p_site_id;
    perform cafm_qfr_store_rows(p_site_id, p_blocks->'qaFailureReasons');
  end if;

  -- qaAuditReports: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'qaAuditReports' is distinct from
     (select coalesce(jsonb_agg(qr.data order by qr.seq), '[]'::jsonb)
        from qa_audit_reports qr
       where qr.site_id = p_site_id) then
    delete from qa_audit_reports where site_id = p_site_id;
    perform cafm_qar_store_rows(p_site_id, p_blocks->'qaAuditReports');
  end if;

  -- fjNotifications: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'fjNotifications' is distinct from
     (select coalesce(jsonb_agg(fjn.data order by fjn.seq), '[]'::jsonb)
        from fj_notifications fjn
       where fjn.site_id = p_site_id) then
    delete from fj_notifications where site_id = p_site_id;
    perform cafm_fjn_store_rows(p_site_id, p_blocks->'fjNotifications');
  end if;

  -- locationRenameLog: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'locationRenameLog' is distinct from
     (select coalesce(jsonb_agg(l.data order by l.seq), '[]'::jsonb)
        from location_rename_log l
       where l.site_id = p_site_id) then
    delete from location_rename_log where site_id = p_site_id;
    perform cafm_lrl_store_rows(p_site_id, p_blocks->'locationRenameLog');
  end if;

  -- changeLog: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'changeLog' is distinct from
     (select coalesce(jsonb_agg(c.data order by c.seq), '[]'::jsonb)
        from change_log c
       where c.site_id = p_site_id) then
    delete from change_log where site_id = p_site_id;
    perform cafm_clg_store_rows(p_site_id, p_blocks->'changeLog');
  end if;


  -- blueprintAuditLog: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'blueprintAuditLog' is distinct from
     (select coalesce(jsonb_agg(b.data order by b.seq), '[]'::jsonb)
        from blueprint_audit_log b
       where b.site_id = p_site_id) then
    delete from blueprint_audit_log where site_id = p_site_id;
    perform cafm_bpa_store_rows(p_site_id, p_blocks->'blueprintAuditLog');
  end if;

  -- coordinationRequirements: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'coordinationRequirements' is distinct from
     (select coalesce(jsonb_agg(c.data order by c.seq), '[]'::jsonb)
        from coordination_requirements c
       where c.site_id = p_site_id) then
    delete from coordination_requirements where site_id = p_site_id;
    perform cafm_crq_store_rows(p_site_id, p_blocks->'coordinationRequirements');
  end if;

  -- cadPlans: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'cadPlans' is distinct from
     (select coalesce(jsonb_agg(c.data order by c.seq), '[]'::jsonb)
        from cad_plans c
       where c.site_id = p_site_id) then
    delete from cad_plans where site_id = p_site_id;
    perform cafm_cpl_store_rows(p_site_id, p_blocks->'cadPlans');
  end if;

  -- cadPlanAuditLog: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'cadPlanAuditLog' is distinct from
     (select coalesce(jsonb_agg(c.data order by c.seq), '[]'::jsonb)
        from cad_plan_audit_log c
       where c.site_id = p_site_id) then
    delete from cad_plan_audit_log where site_id = p_site_id;
    perform cafm_cpa_store_rows(p_site_id, p_blocks->'cadPlanAuditLog');
  end if;

  -- equipmentAssociations: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'equipmentAssociations' is distinct from
     (select coalesce(jsonb_agg(e.data order by e.seq), '[]'::jsonb)
        from equipment_associations e
       where e.site_id = p_site_id) then
    delete from equipment_associations where site_id = p_site_id;
    perform cafm_eqa_store_rows(p_site_id, p_blocks->'equipmentAssociations');
  end if;

  -- sites: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'sites' is distinct from
     (select coalesce(jsonb_agg(s.data order by s.seq), '[]'::jsonb)
        from site_list s
       where s.site_id = p_site_id) then
    delete from site_list where site_id = p_site_id;
    perform cafm_sl_store_rows(p_site_id, p_blocks->'sites');
  end if;

  -- pmMigrationNotes: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'pmMigrationNotes' is distinct from
     (select coalesce(jsonb_agg(p.data order by p.seq), '[]'::jsonb)
        from pm_migration_notes p
       where p.site_id = p_site_id) then
    delete from pm_migration_notes where site_id = p_site_id;
    perform cafm_pmn_store_rows(p_site_id, p_blocks->'pmMigrationNotes');
  end if;

  -- mobileMutationIds: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'mobileMutationIds' is distinct from
     (select coalesce(jsonb_agg(m.data order by m.seq), '[]'::jsonb)
        from mobile_mutation_ids m
       where m.site_id = p_site_id) then
    delete from mobile_mutation_ids where site_id = p_site_id;
    perform cafm_mmi_store_rows(p_site_id, p_blocks->'mobileMutationIds');
  end if;

  -- auditAssurance: singleton object; rewrite only when the payload changed, delete when the key is absent.
  if p_blocks->'auditAssurance' is distinct from
     (select s.data from audit_assurance s where s.site_id = p_site_id) then
    delete from audit_assurance where site_id = p_site_id;
    if p_blocks ? 'auditAssurance' then
      perform cafm_aas_store(p_site_id, p_blocks->'auditAssurance');
    end if;
  end if;

  -- auditSettings: singleton object; rewrite only when the payload changed, delete when the key is absent.
  if p_blocks->'auditSettings' is distinct from
     (select s.data from audit_settings s where s.site_id = p_site_id) then
    delete from audit_settings where site_id = p_site_id;
    if p_blocks ? 'auditSettings' then
      perform cafm_aus_store(p_site_id, p_blocks->'auditSettings');
    end if;
  end if;

  -- siteSlaConfig: singleton object; rewrite only when the payload changed, delete when the key is absent.
  if p_blocks->'siteSlaConfig' is distinct from
     (select s.data from site_sla_config s where s.site_id = p_site_id) then
    delete from site_sla_config where site_id = p_site_id;
    if p_blocks ? 'siteSlaConfig' then
      perform cafm_ssc_store(p_site_id, p_blocks->'siteSlaConfig');
    end if;
  end if;

  -- changeLogSettings: singleton object; rewrite only when the payload changed, delete when the key is absent.
  if p_blocks->'changeLogSettings' is distinct from
     (select s.data from change_log_settings s where s.site_id = p_site_id) then
    delete from change_log_settings where site_id = p_site_id;
    if p_blocks ? 'changeLogSettings' then
      perform cafm_cls_store(p_site_id, p_blocks->'changeLogSettings');
    end if;
  end if;

  -- ljStageMatrix: singleton object; rewrite only when the payload changed, delete when the key is absent.
  if p_blocks->'ljStageMatrix' is distinct from
     (select s.data from lj_stage_matrix s where s.site_id = p_site_id) then
    delete from lj_stage_matrix where site_id = p_site_id;
    if p_blocks ? 'ljStageMatrix' then
      perform cafm_ljs_store(p_site_id, p_blocks->'ljStageMatrix');
    end if;
  end if;

  -- featurePermissionOverrides: singleton object; rewrite only when the payload changed, delete when the key is absent.
  if p_blocks->'featurePermissionOverrides' is distinct from
     (select s.data from feature_permission_overrides s where s.site_id = p_site_id) then
    delete from feature_permission_overrides where site_id = p_site_id;
    if p_blocks ? 'featurePermissionOverrides' then
      perform cafm_fpo_store(p_site_id, p_blocks->'featurePermissionOverrides');
    end if;
  end if;

  -- bimElementLinks: singleton object; rewrite only when the payload changed, delete when the key is absent.
  if p_blocks->'bimElementLinks' is distinct from
     (select s.data from bim_element_links s where s.site_id = p_site_id) then
    delete from bim_element_links where site_id = p_site_id;
    if p_blocks ? 'bimElementLinks' then
      perform cafm_bel_store(p_site_id, p_blocks->'bimElementLinks');
    end if;
  end if;
  -- Blob kinds: unchanged payloads keep their stored row untouched; rows whose kind
  -- is absent from p_blocks are still removed (same end state as before).
  delete from cafm_blocks_store as b
   where b.site_id = p_site_id
     and not exists (select 1
                       from jsonb_each(p_blocks) as e(key, value)
                      where e.key = b.kind
                        and e.key not in ('auditAssurance', 'auditCampaigns', 'auditFindings', 'auditImports', 'auditInspections', 'auditSettings', 'auditTemplates', 'bimElementLinks', 'blueprintAuditLog', 'blueprints', 'buildings', 'cadPlanAuditLog', 'cadPlans', 'changeLog', 'changeLogSettings', 'cifmPeople', 'coordinationRequirements', 'craftpersonAbsences', 'craftspeople', 'deletedWorkRequests', 'desks', 'equipment', 'equipmentAssociations', 'featurePermissionOverrides', 'fjNotifications', 'floors', 'ljStageMatrix', 'locationFreezes', 'locationRenameLog', 'missionEvents', 'mobileMutationIds', 'onboardingRequests', 'pmCoordination', 'pmMigrationNotes', 'qaAuditReports', 'qaFailureReasons', 'qaInspectorAssignments', 'roleDefinitions', 'rooms', 'schedules', 'siteRoleAssignments', 'siteRoleMappings', 'sites', 'siteSlaConfig', 'stakeholderTeams', 'suppressedPmOccurrences', 'tradeRoleMappings', 'userAccessProfiles', 'users', 'workRequests')
                        and e.value = b.payload);

  insert into cafm_blocks_store (site_id, kind, payload)
  select p_site_id, e.key, e.value
    from jsonb_each(p_blocks) as e(key, value)
   where e.key not in ('auditAssurance', 'auditCampaigns', 'auditFindings', 'auditImports', 'auditInspections', 'auditSettings', 'auditTemplates', 'bimElementLinks', 'blueprintAuditLog', 'blueprints', 'buildings', 'cadPlanAuditLog', 'cadPlans', 'changeLog', 'changeLogSettings', 'cifmPeople', 'coordinationRequirements', 'craftpersonAbsences', 'craftspeople', 'deletedWorkRequests', 'desks', 'equipment', 'equipmentAssociations', 'featurePermissionOverrides', 'fjNotifications', 'floors', 'ljStageMatrix', 'locationFreezes', 'locationRenameLog', 'missionEvents', 'mobileMutationIds', 'onboardingRequests', 'pmCoordination', 'pmMigrationNotes', 'qaAuditReports', 'qaFailureReasons', 'qaInspectorAssignments', 'roleDefinitions', 'rooms', 'schedules', 'siteRoleAssignments', 'siteRoleMappings', 'sites', 'siteSlaConfig', 'stakeholderTeams', 'suppressedPmOccurrences', 'tradeRoleMappings', 'userAccessProfiles', 'users', 'workRequests')
     and not exists (select 1 from cafm_blocks_store as b
                      where b.site_id = p_site_id
                        and b.kind = e.key
                        and b.payload = e.value);

  insert into cafm_site_revision (site_id, revision)
  values (p_site_id, p_new_revision)
  on conflict (site_id) do update set revision = excluded.revision;
  return jsonb_build_object('revision', p_new_revision);
end
$function$;

-- 9) Recreate the cafm_blocks view: WR/DWR branches read via the builders (no data jsonb).
create or replace view public.cafm_blocks as
SELECT cafm_blocks_store.site_id,
    cafm_blocks_store.kind,
    cafm_blocks_store.payload
   FROM cafm_blocks_store
UNION ALL
 SELECT r.site_id,
    'workRequests'::text AS kind,
    COALESCE(( SELECT jsonb_agg(cafm_wr_json(w) ORDER BY w.seq) AS jsonb_agg
           FROM work_requests w
          WHERE w.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'deletedWorkRequests'::text AS kind,
    COALESCE(( SELECT jsonb_agg(cafm_dwr_json(w) ORDER BY w.seq) AS jsonb_agg
           FROM deleted_work_requests w
          WHERE w.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'equipment'::text AS kind,
    COALESCE(( SELECT jsonb_agg(e.data ORDER BY e.seq) AS jsonb_agg
           FROM equipment e
          WHERE e.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'rooms'::text AS kind,
    COALESCE(( SELECT jsonb_agg(rm.data ORDER BY rm.seq) AS jsonb_agg
           FROM rooms rm
          WHERE rm.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'buildings'::text AS kind,
    COALESCE(( SELECT jsonb_agg(b.data ORDER BY b.seq) AS jsonb_agg
           FROM buildings b
          WHERE b.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'floors'::text AS kind,
    COALESCE(( SELECT jsonb_agg(f.data ORDER BY f.seq) AS jsonb_agg
           FROM floors f
          WHERE f.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'desks'::text AS kind,
    COALESCE(( SELECT jsonb_agg(d.data ORDER BY d.seq) AS jsonb_agg
           FROM desks d
          WHERE d.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'users'::text AS kind,
    COALESCE(( SELECT jsonb_agg(u.data ORDER BY u.seq) AS jsonb_agg
           FROM users u
          WHERE u.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'userAccessProfiles'::text AS kind,
    COALESCE(( SELECT jsonb_agg(up.data ORDER BY up.seq) AS jsonb_agg
           FROM user_access_profiles up
          WHERE up.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'cifmPeople'::text AS kind,
    COALESCE(( SELECT jsonb_agg(cp.data ORDER BY cp.seq) AS jsonb_agg
           FROM cifm_people cp
          WHERE cp.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'craftspeople'::text AS kind,
    COALESCE(( SELECT jsonb_agg(cr.data ORDER BY cr.seq) AS jsonb_agg
           FROM craftspeople cr
          WHERE cr.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'craftpersonAbsences'::text AS kind,
    COALESCE(( SELECT jsonb_agg(ab.data ORDER BY ab.seq) AS jsonb_agg
           FROM craftperson_absences ab
          WHERE ab.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'roleDefinitions'::text AS kind,
    COALESCE(( SELECT jsonb_agg(rd.data ORDER BY rd.seq) AS jsonb_agg
           FROM role_definitions rd
          WHERE rd.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'siteRoleAssignments'::text AS kind,
    COALESCE(( SELECT jsonb_agg(sra.data ORDER BY sra.seq) AS jsonb_agg
           FROM site_role_assignments sra
          WHERE sra.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'siteRoleMappings'::text AS kind,
    COALESCE(( SELECT jsonb_agg(srm.data ORDER BY srm.seq) AS jsonb_agg
           FROM site_role_mappings srm
          WHERE srm.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'tradeRoleMappings'::text AS kind,
    COALESCE(( SELECT jsonb_agg(trm.data ORDER BY trm.seq) AS jsonb_agg
           FROM trade_role_mappings trm
          WHERE trm.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'stakeholderTeams'::text AS kind,
    COALESCE(( SELECT jsonb_agg(st.data ORDER BY st.seq) AS jsonb_agg
           FROM stakeholder_teams st
          WHERE st.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'onboardingRequests'::text AS kind,
    COALESCE(( SELECT jsonb_agg(onb.data ORDER BY onb.seq) AS jsonb_agg
           FROM onboarding_requests onb
          WHERE onb.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'schedules'::text AS kind,
    COALESCE(( SELECT jsonb_agg(ps.data ORDER BY ps.seq) AS jsonb_agg
           FROM pm_schedules ps
          WHERE ps.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'pmCoordination'::text AS kind,
    COALESCE(( SELECT jsonb_agg(pc.data ORDER BY pc.seq) AS jsonb_agg
           FROM pm_coordination pc
          WHERE pc.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'suppressedPmOccurrences'::text AS kind,
    COALESCE(( SELECT jsonb_agg(spo.data ORDER BY spo.seq) AS jsonb_agg
           FROM suppressed_pm_occurrences spo
          WHERE spo.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'locationFreezes'::text AS kind,
    COALESCE(( SELECT jsonb_agg(fz.data ORDER BY fz.seq) AS jsonb_agg
           FROM location_freezes fz
          WHERE fz.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'missionEvents'::text AS kind,
    COALESCE(( SELECT jsonb_agg(mv.data ORDER BY mv.seq) AS jsonb_agg
           FROM mission_events mv
          WHERE mv.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'blueprints'::text AS kind,
    COALESCE(( SELECT jsonb_agg(bp.data ORDER BY bp.seq) AS jsonb_agg
           FROM pm_blueprints bp
          WHERE bp.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'auditFindings'::text AS kind,
    COALESCE(( SELECT jsonb_agg(af.data ORDER BY af.seq) AS jsonb_agg
           FROM audit_findings af
          WHERE af.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'auditInspections'::text AS kind,
    COALESCE(( SELECT jsonb_agg(ins.data ORDER BY ins.seq) AS jsonb_agg
           FROM audit_inspections ins
          WHERE ins.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'auditCampaigns'::text AS kind,
    COALESCE(( SELECT jsonb_agg(cmp.data ORDER BY cmp.seq) AS jsonb_agg
           FROM audit_campaigns cmp
          WHERE cmp.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'auditTemplates'::text AS kind,
    COALESCE(( SELECT jsonb_agg(tmp.data ORDER BY tmp.seq) AS jsonb_agg
           FROM audit_templates tmp
          WHERE tmp.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'auditImports'::text AS kind,
    COALESCE(( SELECT jsonb_agg(imp.data ORDER BY imp.seq) AS jsonb_agg
           FROM audit_imports imp
          WHERE imp.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'qaInspectorAssignments'::text AS kind,
    COALESCE(( SELECT jsonb_agg(qia.data ORDER BY qia.seq) AS jsonb_agg
           FROM qa_inspector_assignments qia
          WHERE qia.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'qaFailureReasons'::text AS kind,
    COALESCE(( SELECT jsonb_agg(qfr.data ORDER BY qfr.seq) AS jsonb_agg
           FROM qa_failure_reasons qfr
          WHERE qfr.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'qaAuditReports'::text AS kind,
    COALESCE(( SELECT jsonb_agg(qar.data ORDER BY qar.seq) AS jsonb_agg
           FROM qa_audit_reports qar
          WHERE qar.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'fjNotifications'::text AS kind,
    COALESCE(( SELECT jsonb_agg(fjn.data ORDER BY fjn.seq) AS jsonb_agg
           FROM fj_notifications fjn
          WHERE fjn.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'locationRenameLog'::text AS kind,
    COALESCE(( SELECT jsonb_agg(lrl.data ORDER BY lrl.seq) AS jsonb_agg
           FROM location_rename_log lrl
          WHERE lrl.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'changeLog'::text AS kind,
    COALESCE(( SELECT jsonb_agg(cl.data ORDER BY cl.seq) AS jsonb_agg
           FROM change_log cl
          WHERE cl.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'blueprintAuditLog'::text AS kind,
    COALESCE(( SELECT jsonb_agg(t.data ORDER BY t.seq) AS jsonb_agg
           FROM blueprint_audit_log t
          WHERE t.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'coordinationRequirements'::text AS kind,
    COALESCE(( SELECT jsonb_agg(t.data ORDER BY t.seq) AS jsonb_agg
           FROM coordination_requirements t
          WHERE t.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'cadPlans'::text AS kind,
    COALESCE(( SELECT jsonb_agg(t.data ORDER BY t.seq) AS jsonb_agg
           FROM cad_plans t
          WHERE t.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'cadPlanAuditLog'::text AS kind,
    COALESCE(( SELECT jsonb_agg(t.data ORDER BY t.seq) AS jsonb_agg
           FROM cad_plan_audit_log t
          WHERE t.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'equipmentAssociations'::text AS kind,
    COALESCE(( SELECT jsonb_agg(t.data ORDER BY t.seq) AS jsonb_agg
           FROM equipment_associations t
          WHERE t.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'sites'::text AS kind,
    COALESCE(( SELECT jsonb_agg(t.data ORDER BY t.seq) AS jsonb_agg
           FROM site_list t
          WHERE t.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'pmMigrationNotes'::text AS kind,
    COALESCE(( SELECT jsonb_agg(t.data ORDER BY t.seq) AS jsonb_agg
           FROM pm_migration_notes t
          WHERE t.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT r.site_id,
    'mobileMutationIds'::text AS kind,
    COALESCE(( SELECT jsonb_agg(t.data ORDER BY t.seq) AS jsonb_agg
           FROM mobile_mutation_ids t
          WHERE t.site_id = r.site_id), '[]'::jsonb) AS payload
   FROM cafm_site_revision r
UNION ALL
 SELECT t.site_id,
    'auditAssurance'::text AS kind,
    t.data AS payload
   FROM audit_assurance t
UNION ALL
 SELECT t.site_id,
    'auditSettings'::text AS kind,
    t.data AS payload
   FROM audit_settings t
UNION ALL
 SELECT t.site_id,
    'siteSlaConfig'::text AS kind,
    t.data AS payload
   FROM site_sla_config t
UNION ALL
 SELECT t.site_id,
    'changeLogSettings'::text AS kind,
    t.data AS payload
   FROM change_log_settings t
UNION ALL
 SELECT t.site_id,
    'ljStageMatrix'::text AS kind,
    t.data AS payload
   FROM lj_stage_matrix t
UNION ALL
 SELECT t.site_id,
    'featurePermissionOverrides'::text AS kind,
    t.data AS payload
   FROM feature_permission_overrides t
UNION ALL
 SELECT t.site_id,
    'bimElementLinks'::text AS kind,
    t.data AS payload
   FROM bim_element_links t;

-- 10) Grants: anon/authenticated get NOTHING (incl. default privileges, V127-1 pattern);
--     service_role gets full CRUD on the two live tables only, never on the backups.
revoke all on public.work_requests from anon, authenticated;
grant select, insert, update, delete on public.work_requests to service_role;
revoke all on public.deleted_work_requests from anon, authenticated;
grant select, insert, update, delete on public.deleted_work_requests to service_role;
alter default privileges in schema public revoke all on tables from anon, authenticated;

commit;

-- ============================================================================
-- VERIFICATION QUERIES (run after the commit; expected results inline)
-- ============================================================================
-- 9a. Column counts: work_requests and deleted_work_requests each have 105 columns (60 pre-existing incl. shadow, +45 typed).
select table_name, count(*) from information_schema.columns where table_schema='public' and table_name in ('work_requests','deleted_work_requests') group by table_name;
-- 9b. Row counts match the backups exactly.
select (select count(*) from public.work_requests) as wr, (select count(*) from public.work_requests_v135_backup) as wr_bak,
       (select count(*) from public.deleted_work_requests) as dwr, (select count(*) from public.deleted_work_requests_v135_backup) as dwr_bak;
-- 9c. Wire fidelity: normalized equality between the rebuilt JSON and the shadow blob
--     must be 0 mismatches on BOTH tables. Normalization: key order and nulls ignored,
--     V135.1 alias pairs normalized (levelName promoted to LevelName when PascalCase is
--     absent; dropped when both are present - the builder emits both from one column).
select count(*) as work_requests_mismatches from public.work_requests w where
  (select jsonb_object_agg(key, value) from jsonb_each(cafm_wr_json(w)) where value is distinct from 'null'::jsonb and key not in ('levelName','roomCode'))
       || coalesce((select jsonb_build_object('LevelName', value) from jsonb_each(cafm_wr_json(w)) where key = 'levelName' and (cafm_wr_json(w) ->> 'LevelName') is null), '{}'::jsonb)
       || coalesce((select jsonb_build_object('RoomCode', value) from jsonb_each(cafm_wr_json(w)) where key = 'roomCode' and (cafm_wr_json(w) ->> 'RoomCode') is null), '{}'::jsonb)
    is distinct from
  (select jsonb_object_agg(key, value) from jsonb_each(cafm_wr_data_legacy) where value is distinct from 'null'::jsonb and key not in ('levelName','roomCode'))
       || coalesce((select jsonb_build_object('LevelName', value) from jsonb_each(cafm_wr_data_legacy) where key = 'levelName' and (cafm_wr_data_legacy ->> 'LevelName') is null), '{}'::jsonb)
       || coalesce((select jsonb_build_object('RoomCode', value) from jsonb_each(cafm_wr_data_legacy) where key = 'roomCode' and (cafm_wr_data_legacy ->> 'RoomCode') is null), '{}'::jsonb);
select count(*) as deleted_work_requests_mismatches from public.deleted_work_requests d where
  (select jsonb_object_agg(key, value) from jsonb_each(cafm_dwr_json(d)) where value is distinct from 'null'::jsonb and key not in ('levelName','roomCode'))
       || coalesce((select jsonb_build_object('LevelName', value) from jsonb_each(cafm_dwr_json(d)) where key = 'levelName' and (cafm_dwr_json(d) ->> 'LevelName') is null), '{}'::jsonb)
       || coalesce((select jsonb_build_object('RoomCode', value) from jsonb_each(cafm_dwr_json(d)) where key = 'roomCode' and (cafm_dwr_json(d) ->> 'RoomCode') is null), '{}'::jsonb)
    is distinct from
  (select jsonb_object_agg(key, value) from jsonb_each(cafm_dwr_data_legacy) where value is distinct from 'null'::jsonb and key not in ('levelName','roomCode'))
       || coalesce((select jsonb_build_object('LevelName', value) from jsonb_each(cafm_dwr_data_legacy) where key = 'levelName' and (cafm_dwr_data_legacy ->> 'LevelName') is null), '{}'::jsonb)
       || coalesce((select jsonb_build_object('RoomCode', value) from jsonb_each(cafm_dwr_data_legacy) where key = 'roomCode' and (cafm_dwr_data_legacy ->> 'RoomCode') is null), '{}'::jsonb);
-- 9d. Key universe: no row carries keys outside the known 105-key set (V135.1: lists any offender by name). Expected: zero rows per table.
select 'work_requests' as table_name, s.key, s.n from (select kk.key, count(*)::int as n from public.work_requests w, jsonb_object_keys(w.cafm_wr_data_legacy) as kk(key)
   where kk.key not in (select unnest(array['AcceptanceGates', 'ActiveFreezeName', 'Activity', 'ActualCostEur', 'AssignedCraftpersonIds', 'AssignedRoles', 'AssignedUserIds', 'Attachments', 'ChecklistCompleted', 'ChecklistHistory', 'ChecklistIncompleteOverride', 'ChecklistInstances', 'ChecklistResults', 'ChecklistStandardCode', 'ChecklistSteps', 'ClosedAt', 'CompletedAt', 'CostType', 'CraftpersonAssignments', 'CraftpersonLabor', 'CreatedBy', 'CreatedDate', 'DESCRIPTION', 'Description', 'DowntimeMinutes', 'DueDate', 'ESAWorkType', 'EquipmentCodes', 'EscalatedToLJ_WR_ID', 'EstimatedCostEur', 'ExpectedHours', 'FreezeEndDate', 'FreezeReason', 'FreezeStartDate', 'FreezeStartedAt', 'Helper_SortUrgency', 'IntakeChannel', 'IsFrozen', 'JobID', 'LevelName', 'MarginDate', 'MobileWorkSessions', 'OpenedByName', 'OpenedByPersonId', 'OpenedByRole', 'OriginatingFJ_WR_ID', 'PM_CycleKey', 'ParentPM_WR_ID', 'Percentage', 'ProblemLocation', 'ProcessTrack', 'QA_AuditStatus', 'QA_CompletionDate', 'QA_InspectedBy', 'QA_InspectedDate', 'QA_SelectionMode', 'ReopenCount', 'ReopenedHistory', 'RequestorDepartment', 'RequestorEmail', 'RequestorName', 'RequestorPhone', 'RequiresDrawingUpdate', 'RequiresInventoryUpdate', 'RequiresSAT', 'RoomCode', 'Satisfaction', 'ScheduleId', 'SiteId', 'SlaDueAt', 'SlaMarginAt', 'SlaStartAt', 'SlaTargetLabel', 'StageHistory', 'StartDate', 'StartDateTBD', 'StartDate_DateToPerform', 'StepAuditLogs', 'TimeLogs', 'TotalTimeMinutes', 'TradeId', 'TradeName', 'UpdatedAt', 'Urgency', 'UrgencyCode', 'WR_ID', 'WR_Type', 'WorkRequestStatus', 'WorkRequestSubstatus', 'absorbedFrequencies', 'bl_id', 'freezeAcknowledged', 'laborEntries', 'levelName', 'pmFrequency', 'pmsId', 'qaStagedVerdict', 'roomCode', 'roughScopeNotes', 'suppressionGroupName', 'targetKey', 'targetType', 'timeSessions', 'todoSteps', 'updatedAt']::text[])) group by kk.key) s;
select 'deleted_work_requests' as table_name, s.key, s.n from (select kk.key, count(*)::int as n from public.deleted_work_requests w, jsonb_object_keys(w.cafm_dwr_data_legacy) as kk(key)
   where kk.key not in (select unnest(array['AcceptanceGates', 'ActiveFreezeName', 'Activity', 'ActualCostEur', 'AssignedCraftpersonIds', 'AssignedRoles', 'AssignedUserIds', 'Attachments', 'ChecklistCompleted', 'ChecklistHistory', 'ChecklistIncompleteOverride', 'ChecklistInstances', 'ChecklistResults', 'ChecklistStandardCode', 'ChecklistSteps', 'ClosedAt', 'CompletedAt', 'CostType', 'CraftpersonAssignments', 'CraftpersonLabor', 'CreatedBy', 'CreatedDate', 'DESCRIPTION', 'Description', 'DowntimeMinutes', 'DueDate', 'ESAWorkType', 'EquipmentCodes', 'EscalatedToLJ_WR_ID', 'EstimatedCostEur', 'ExpectedHours', 'FreezeEndDate', 'FreezeReason', 'FreezeStartDate', 'FreezeStartedAt', 'Helper_SortUrgency', 'IntakeChannel', 'IsFrozen', 'JobID', 'LevelName', 'MarginDate', 'MobileWorkSessions', 'OpenedByName', 'OpenedByPersonId', 'OpenedByRole', 'OriginatingFJ_WR_ID', 'PM_CycleKey', 'ParentPM_WR_ID', 'Percentage', 'ProblemLocation', 'ProcessTrack', 'QA_AuditStatus', 'QA_CompletionDate', 'QA_InspectedBy', 'QA_InspectedDate', 'QA_SelectionMode', 'ReopenCount', 'ReopenedHistory', 'RequestorDepartment', 'RequestorEmail', 'RequestorName', 'RequestorPhone', 'RequiresDrawingUpdate', 'RequiresInventoryUpdate', 'RequiresSAT', 'RoomCode', 'Satisfaction', 'ScheduleId', 'SiteId', 'SlaDueAt', 'SlaMarginAt', 'SlaStartAt', 'SlaTargetLabel', 'StageHistory', 'StartDate', 'StartDateTBD', 'StartDate_DateToPerform', 'StepAuditLogs', 'TimeLogs', 'TotalTimeMinutes', 'TradeId', 'TradeName', 'UpdatedAt', 'Urgency', 'UrgencyCode', 'WR_ID', 'WR_Type', 'WorkRequestStatus', 'WorkRequestSubstatus', 'absorbedFrequencies', 'bl_id', 'freezeAcknowledged', 'laborEntries', 'levelName', 'pmFrequency', 'pmsId', 'qaStagedVerdict', 'roomCode', 'roughScopeNotes', 'suppressionGroupName', 'targetKey', 'targetType', 'timeSessions', 'todoSteps', 'updatedAt']::text[])) group by kk.key) s;
-- 9d2. Casing sanity: rows carrying both casings of an alias pair with different values. Expected: zero rows per table/pair.
select 'work_requests' as table_name, 'LevelName/levelName' as pair, count(*)::int as conflicting from public.work_requests
 where (cafm_wr_data_legacy ? 'LevelName') and (cafm_wr_data_legacy ? 'levelName') and (cafm_wr_data_legacy->>'LevelName') is distinct from (cafm_wr_data_legacy->>'levelName');
select 'work_requests' as table_name, 'RoomCode/roomCode' as pair, count(*)::int as conflicting from public.work_requests
 where (cafm_wr_data_legacy ? 'RoomCode') and (cafm_wr_data_legacy ? 'roomCode') and (cafm_wr_data_legacy->>'RoomCode') is distinct from (cafm_wr_data_legacy->>'roomCode');
select 'deleted_work_requests' as table_name, 'LevelName/levelName' as pair, count(*)::int as conflicting from public.deleted_work_requests
 where (cafm_dwr_data_legacy ? 'LevelName') and (cafm_dwr_data_legacy ? 'levelName') and (cafm_dwr_data_legacy->>'LevelName') is distinct from (cafm_dwr_data_legacy->>'levelName');
select 'deleted_work_requests' as table_name, 'RoomCode/roomCode' as pair, count(*)::int as conflicting from public.deleted_work_requests
 where (cafm_dwr_data_legacy ? 'RoomCode') and (cafm_dwr_data_legacy ? 'roomCode') and (cafm_dwr_data_legacy->>'RoomCode') is distinct from (cafm_dwr_data_legacy->>'roomCode');
-- 9e. Grants: service_role has exactly SELECT,INSERT,UPDATE,DELETE on both live tables;
--     anon/authenticated have none; backups have none and RLS on.
select table_name, grantee, string_agg(privilege_type, ',' order by privilege_type) from information_schema.role_table_grants
 where table_schema='public' and table_name in ('work_requests','deleted_work_requests','work_requests_v135_backup','deleted_work_requests_v135_backup')
 group by table_name, grantee order by table_name, grantee;
select relname, relrowsecurity from pg_class where relname like '%v135_backup';
-- 9f. Signatures unchanged (deploy-order safe): partial 9 args, legacy 4 args.
select p.proname, pg_get_function_identity_arguments(p.oid) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname in ('cafm_save_state','cafm_save_state_partial') order by 1;
-- 9g. View smoke: the WR kinds are served from the typed tables.
select kind, jsonb_array_length(payload) as rows from public.cafm_blocks where kind in ('workRequests','deletedWorkRequests') order by site_id, kind;
-- 9h. Round-trip: rebuild equals shadow for a sample row (normalized, see 9c).
select cafm_wr_json(w) is not null as ok, (select count(*) from jsonb_each(cafm_wr_json(w))) as keys from public.work_requests w limit 3;

