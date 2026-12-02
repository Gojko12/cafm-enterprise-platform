-- ============================================================================
-- V97 (MASTER_SPEC Section 147): normalize the last JSON blob kinds into typed
-- record tables - the "real DB" cutover that completes the V49-V62 pattern.
--
-- Moves 15 kinds out of public.cafm_blocks_store into dedicated tables:
--   array-of-record kinds (site_id, seq, record_id, data jsonb + typed columns,
--     PK (site_id, seq), revision-driven view parts like the existing 35):
--     blueprintAuditLog, coordinationRequirements, cadPlans, cadPlanAuditLog,
--     equipmentAssociations
--   scalar-list kinds (site_id, seq, value, data jsonb): sites, pmMigrationNotes,
--     mobileMutationIds
--   singleton object kinds (site_id PK, data jsonb, table-driven view parts, so
--     presence semantics match the old store exactly): auditAssurance,
--     auditSettings, siteSlaConfig, changeLogSettings, ljStageMatrix,
--     featurePermissionOverrides, bimElementLinks
--   The 4 scalar counters stay as store rows on purpose (atomic kv values, not
--   records): pmModelVersion, pmsOrderHighWatermark, blueprintHighWatermark,
--   featureMatrixVersion.
--
-- As in V49-V62, every row keeps the complete record in data jsonb as the
-- load-side source of truth, so the cafm_blocks API view keeps serving identical
-- {site_id, kind, payload} rows and NO application code changes. The view grows
-- from 36 parts to 51 (store passthrough + 35 record + 8 array/list + 7 object).
-- cafm_save_state keeps its exact signature/contract and diff-saves all 50 kinds;
-- cafm_migrate_v44 is repointed at the new tables for fresh installs.
--
-- PREREQUISITE: scripts/supabase-v62-change-log-table.sql (Section 112) applied.
-- Safe to run twice (idempotent). One transaction = atomic cutover.
-- REHEARSED OFFLINE before the paste (2026-12-02, embedded local PostgreSQL 18.7
-- on Windows, Supabase-style roles created, full V44-V62 chain replayed in order,
-- drift seeded: 02-ESOC rev 104 with 19 store rows + 2 record rows, 01-ESTEC rev 12
-- with 3 store rows): file applied TWICE cleanly (idempotent); round-trip per moved
-- kind byte-identical via cafm_v97_backup (9b all identical); store afterwards holds
-- only the 4 scalar counters; backup = 17 rows; live cafm_save_state tests: unchanged
-- payload bumped revision 104->105 skipping rewrites, changed cadPlans bumped
-- 105->106 and rewrote only that table, singleton key absent deleted the row and
-- removed the kind from the view, stale revision raised SQLSTATE 40001; view = 51
-- parts, save fn = 50 diff guards, cafm_migrate_v44 no-op, cafm_integrity_report
-- still 42 checks / 0 errors. Known accepted delta (same semantics V51 introduced
-- for its kinds): sites that never had an array kind now see "kind": [] instead of
-- the key being absent; singleton object kinds keep exact presence semantics.
-- Rehearsal runner: /tmp/v97-rehearsal/run.cjs, results: rehearsal-results.json
-- (17/17 PASS).
--
-- ROLLBACK (top, per house rules): see the bottom of this file. Emergency path:
-- re-merge cafm_v97_backup into the store, drop the 15 new tables + their
-- cafm_*_row / cafm_*_store_rows / cafm_*_store functions, then re-paste
-- scripts/supabase-v62-change-log-table.sql (idempotent; restores the 36-part
-- view and the 35-kind save/migrate bodies). Verify with its 9b/9c queries.
-- ============================================================================

begin;


-- 0) Pre-migration snapshot of every kind being moved: permanent rollback
--    source (RLS-blocked).
do $snapshot$
begin
  if exists (select 1 from pg_tables where schemaname = 'public' and tablename = 'cafm_blocks_store')
     and not exists (select 1 from pg_tables where schemaname = 'public' and tablename = 'cafm_v97_backup') then
    create table public.cafm_v97_backup (like public.cafm_blocks_store including indexes);
    insert into public.cafm_v97_backup
    select * from public.cafm_blocks_store where kind in ('blueprintAuditLog', 'coordinationRequirements', 'cadPlans', 'cadPlanAuditLog', 'equipmentAssociations', 'sites', 'pmMigrationNotes', 'mobileMutationIds', 'auditAssurance', 'auditSettings', 'siteSlaConfig', 'changeLogSettings', 'ljStageMatrix', 'featurePermissionOverrides', 'bimElementLinks');
  end if;
  if exists (select 1 from pg_tables where schemaname = 'public' and tablename = 'cafm_v97_backup') then
    alter table public.cafm_v97_backup enable row level security;
  end if;
end
$snapshot$;



-- 1) blueprintAuditLog
-- blueprintAuditLog -> public.blueprint_audit_log (array kind)
create table if not exists public.blueprint_audit_log (
  site_id        text    not null,
  seq            bigint  not null,  -- array order within the collection; PK half (unique by construction)
  record_id      text    not null,  -- the record id (id); indexed, NOT the key
  data           jsonb   not null,  -- the complete element; guaranteed source for loads
  blueprint_code text    ,          -- extracted from data
  action         text    ,          -- extracted from data
  actor          text    ,          -- extracted from data
  happened_at    text    ,          -- extracted from data
  primary key (site_id, seq)
);

create index if not exists bpa_site_rec on public.blueprint_audit_log (site_id, record_id);
create index if not exists bpa_site_bp on public.blueprint_audit_log (site_id, blueprint_code);
create index if not exists bpa_site_at on public.blueprint_audit_log (site_id, happened_at);

-- RLS stays on with no policies: only the service role key used by the server.
alter table public.blueprint_audit_log enable row level security;

-- Single source of truth for extracting one element into typed columns.
create or replace function public.cafm_bpa_row(p_site text, p_seq bigint, b jsonb)
returns public.blueprint_audit_log
language sql
stable
as $bpa$
  select p_site, p_seq, b->>'id', b,
         b->>'blueprintCode',
         b->>'action',
         b->>'actor',
         b->>'timestamp'
$bpa$;

-- Insert helper used by saves and by the one-time data move below.
create or replace function public.cafm_bpa_store_rows(p_site_id text, p_items jsonb) returns bigint
language sql volatile as $store_bpa$
  with inserted as (
    insert into public.blueprint_audit_log
    select (public.cafm_bpa_row(p_site_id, t.ord, t.i)).*
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) with ordinality as t(i, ord)
    returning 1
  )
  select count(*) from inserted;
$store_bpa$;

-- One-time data move: existing blob rows become record rows, then the blob rows
-- are removed. (Idempotent: after the first run the store holds none of this kind.)
insert into public.blueprint_audit_log
select (public.cafm_bpa_row(b.site_id, t.ord, t.i)).*
from public.cafm_blocks_store b,
     lateral jsonb_array_elements(b.payload) with ordinality as t(i, ord)
where b.kind = 'blueprintAuditLog';

delete from public.cafm_blocks_store where kind = 'blueprintAuditLog';


-- 2) coordinationRequirements
-- coordinationRequirements -> public.coordination_requirements (array kind)
create table if not exists public.coordination_requirements (
  site_id        text    not null,
  seq            bigint  not null,  -- array order within the collection; PK half (unique by construction)
  record_id      text    not null,  -- the record id (id); indexed, NOT the key
  data           jsonb   not null,  -- the complete element; guaranteed source for loads
  code           text    ,          -- extracted from data
  name           text    ,          -- extracted from data
  category       text    ,          -- extracted from data
  active         boolean ,          -- extracted from data
  updated_at     text    ,          -- extracted from data
  primary key (site_id, seq)
);

create index if not exists crq_site_rec on public.coordination_requirements (site_id, record_id);
create index if not exists crq_site_code on public.coordination_requirements (site_id, code);
create index if not exists crq_site_active on public.coordination_requirements (site_id, active);

-- RLS stays on with no policies: only the service role key used by the server.
alter table public.coordination_requirements enable row level security;

-- Single source of truth for extracting one element into typed columns.
create or replace function public.cafm_crq_row(p_site text, p_seq bigint, b jsonb)
returns public.coordination_requirements
language sql
stable
as $crq$
  select p_site, p_seq, b->>'id', b,
         b->>'code',
         b->>'name',
         b->>'category',
         coalesce((b->>'active')::boolean, true),
         b->>'updatedAt'
$crq$;

-- Insert helper used by saves and by the one-time data move below.
create or replace function public.cafm_crq_store_rows(p_site_id text, p_items jsonb) returns bigint
language sql volatile as $store_crq$
  with inserted as (
    insert into public.coordination_requirements
    select (public.cafm_crq_row(p_site_id, t.ord, t.i)).*
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) with ordinality as t(i, ord)
    returning 1
  )
  select count(*) from inserted;
$store_crq$;

-- One-time data move: existing blob rows become record rows, then the blob rows
-- are removed. (Idempotent: after the first run the store holds none of this kind.)
insert into public.coordination_requirements
select (public.cafm_crq_row(b.site_id, t.ord, t.i)).*
from public.cafm_blocks_store b,
     lateral jsonb_array_elements(b.payload) with ordinality as t(i, ord)
where b.kind = 'coordinationRequirements';

delete from public.cafm_blocks_store where kind = 'coordinationRequirements';


-- 3) cadPlans
-- cadPlans -> public.cad_plans (array kind)
create table if not exists public.cad_plans (
  site_id        text    not null,
  seq            bigint  not null,  -- array order within the collection; PK half (unique by construction)
  record_id      text    not null,  -- the record id (id); indexed, NOT the key
  data           jsonb   not null,  -- the complete element; guaranteed source for loads
  building_id    text    ,          -- extracted from data
  level_name     text    ,          -- extracted from data
  format         text    ,          -- extracted from data
  file_name      text    ,          -- extracted from data
  storage_path   text    ,          -- extracted from data
  public_url     text    ,          -- extracted from data
  size_bytes     bigint  ,          -- extracted from data
  uploaded_by    text    ,          -- extracted from data
  uploaded_at    text    ,          -- extracted from data
  status         text    ,          -- extracted from data
  primary key (site_id, seq)
);

create index if not exists cpl_site_rec on public.cad_plans (site_id, record_id);
create index if not exists cpl_site_loc on public.cad_plans (site_id, building_id, level_name);
create index if not exists cpl_site_status on public.cad_plans (site_id, status);

-- RLS stays on with no policies: only the service role key used by the server.
alter table public.cad_plans enable row level security;

-- Single source of truth for extracting one element into typed columns.
create or replace function public.cafm_cpl_row(p_site text, p_seq bigint, b jsonb)
returns public.cad_plans
language sql
stable
as $cpl$
  select p_site, p_seq, b->>'id', b,
         b->>'buildingId',
         b->>'levelName',
         b->>'format',
         b->>'fileName',
         b->>'storagePath',
         b->>'publicUrl',
         (b->>'sizeBytes')::bigint,
         b->>'uploadedBy',
         b->>'uploadedAt',
         b->>'status'
$cpl$;

-- Insert helper used by saves and by the one-time data move below.
create or replace function public.cafm_cpl_store_rows(p_site_id text, p_items jsonb) returns bigint
language sql volatile as $store_cpl$
  with inserted as (
    insert into public.cad_plans
    select (public.cafm_cpl_row(p_site_id, t.ord, t.i)).*
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) with ordinality as t(i, ord)
    returning 1
  )
  select count(*) from inserted;
$store_cpl$;

-- One-time data move: existing blob rows become record rows, then the blob rows
-- are removed. (Idempotent: after the first run the store holds none of this kind.)
insert into public.cad_plans
select (public.cafm_cpl_row(b.site_id, t.ord, t.i)).*
from public.cafm_blocks_store b,
     lateral jsonb_array_elements(b.payload) with ordinality as t(i, ord)
where b.kind = 'cadPlans';

delete from public.cafm_blocks_store where kind = 'cadPlans';


-- 4) cadPlanAuditLog
-- cadPlanAuditLog -> public.cad_plan_audit_log (array kind)
create table if not exists public.cad_plan_audit_log (
  site_id        text    not null,
  seq            bigint  not null,  -- array order within the collection; PK half (unique by construction)
  record_id      text    not null,  -- the record id (id); indexed, NOT the key
  data           jsonb   not null,  -- the complete element; guaranteed source for loads
  plan_id        text    ,          -- extracted from data
  action         text    ,          -- extracted from data
  file_name      text    ,          -- extracted from data
  actor          text    ,          -- extracted from data
  at             text    ,          -- extracted from data
  primary key (site_id, seq)
);

create index if not exists cpa_site_rec on public.cad_plan_audit_log (site_id, record_id);
create index if not exists cpa_site_plan on public.cad_plan_audit_log (site_id, plan_id);
create index if not exists cpa_site_at on public.cad_plan_audit_log (site_id, at);

-- RLS stays on with no policies: only the service role key used by the server.
alter table public.cad_plan_audit_log enable row level security;

-- Single source of truth for extracting one element into typed columns.
create or replace function public.cafm_cpa_row(p_site text, p_seq bigint, b jsonb)
returns public.cad_plan_audit_log
language sql
stable
as $cpa$
  select p_site, p_seq, b->>'id', b,
         b->>'planId',
         b->>'action',
         b->>'fileName',
         b->>'actor',
         b->>'at'
$cpa$;

-- Insert helper used by saves and by the one-time data move below.
create or replace function public.cafm_cpa_store_rows(p_site_id text, p_items jsonb) returns bigint
language sql volatile as $store_cpa$
  with inserted as (
    insert into public.cad_plan_audit_log
    select (public.cafm_cpa_row(p_site_id, t.ord, t.i)).*
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) with ordinality as t(i, ord)
    returning 1
  )
  select count(*) from inserted;
$store_cpa$;

-- One-time data move: existing blob rows become record rows, then the blob rows
-- are removed. (Idempotent: after the first run the store holds none of this kind.)
insert into public.cad_plan_audit_log
select (public.cafm_cpa_row(b.site_id, t.ord, t.i)).*
from public.cafm_blocks_store b,
     lateral jsonb_array_elements(b.payload) with ordinality as t(i, ord)
where b.kind = 'cadPlanAuditLog';

delete from public.cafm_blocks_store where kind = 'cadPlanAuditLog';


-- 5) equipmentAssociations
-- equipmentAssociations -> public.equipment_associations (array kind)
create table if not exists public.equipment_associations (
  site_id        text    not null,
  seq            bigint  not null,  -- array order within the collection; PK half (unique by construction)
  record_id      text    not null,  -- the record id (id); indexed, NOT the key
  data           jsonb   not null,  -- the complete element; guaranteed source for loads
  from_code      text    ,          -- extracted from data
  to_code        text    ,          -- extracted from data
  assoc_kind     text    ,          -- extracted from data
  note           text    ,          -- extracted from data
  created_by     text    ,          -- extracted from data
  created_at     text    ,          -- extracted from data
  primary key (site_id, seq)
);

create index if not exists eqa_site_rec on public.equipment_associations (site_id, record_id);
create index if not exists eqa_site_from on public.equipment_associations (site_id, from_code);
create index if not exists eqa_site_to on public.equipment_associations (site_id, to_code);

-- RLS stays on with no policies: only the service role key used by the server.
alter table public.equipment_associations enable row level security;

-- Single source of truth for extracting one element into typed columns.
create or replace function public.cafm_eqa_row(p_site text, p_seq bigint, b jsonb)
returns public.equipment_associations
language sql
stable
as $eqa$
  select p_site, p_seq, b->>'id', b,
         b->>'fromCode',
         b->>'toCode',
         b->>'kind',
         b->>'note',
         b->>'createdBy',
         b->>'createdAt'
$eqa$;

-- Insert helper used by saves and by the one-time data move below.
create or replace function public.cafm_eqa_store_rows(p_site_id text, p_items jsonb) returns bigint
language sql volatile as $store_eqa$
  with inserted as (
    insert into public.equipment_associations
    select (public.cafm_eqa_row(p_site_id, t.ord, t.i)).*
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) with ordinality as t(i, ord)
    returning 1
  )
  select count(*) from inserted;
$store_eqa$;

-- One-time data move: existing blob rows become record rows, then the blob rows
-- are removed. (Idempotent: after the first run the store holds none of this kind.)
insert into public.equipment_associations
select (public.cafm_eqa_row(b.site_id, t.ord, t.i)).*
from public.cafm_blocks_store b,
     lateral jsonb_array_elements(b.payload) with ordinality as t(i, ord)
where b.kind = 'equipmentAssociations';

delete from public.cafm_blocks_store where kind = 'equipmentAssociations';


-- 6) sites
-- sites -> public.site_list (list kind)
create table if not exists public.site_list (
  site_id        text    not null,
  seq            bigint  not null,  -- array order within the collection; PK half (unique by construction)
  value          text    not null,  -- the scalar array element (site code, note, mutation id)
  data           jsonb   not null,  -- the complete element; guaranteed source for loads
  primary key (site_id, seq)
);

create index if not exists sl_site_val on public.site_list (site_id, value);

-- RLS stays on with no policies: only the service role key used by the server.
alter table public.site_list enable row level security;

-- Single source of truth for extracting one element into typed columns.
create or replace function public.cafm_sl_row(p_site text, p_seq bigint, b jsonb)
returns public.site_list
language sql
stable
as $sl$
  select p_site, p_seq, b #>> '{}', b
$sl$;

-- Insert helper used by saves and by the one-time data move below.
create or replace function public.cafm_sl_store_rows(p_site_id text, p_items jsonb) returns bigint
language sql volatile as $store_sl$
  with inserted as (
    insert into public.site_list
    select (public.cafm_sl_row(p_site_id, t.ord, t.i)).*
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) with ordinality as t(i, ord)
    returning 1
  )
  select count(*) from inserted;
$store_sl$;

-- One-time data move: existing blob rows become record rows, then the blob rows
-- are removed. (Idempotent: after the first run the store holds none of this kind.)
insert into public.site_list
select (public.cafm_sl_row(b.site_id, t.ord, t.i)).*
from public.cafm_blocks_store b,
     lateral jsonb_array_elements(b.payload) with ordinality as t(i, ord)
where b.kind = 'sites';

delete from public.cafm_blocks_store where kind = 'sites';


-- 7) pmMigrationNotes
-- pmMigrationNotes -> public.pm_migration_notes (list kind)
create table if not exists public.pm_migration_notes (
  site_id        text    not null,
  seq            bigint  not null,  -- array order within the collection; PK half (unique by construction)
  value          text    not null,  -- the scalar array element (site code, note, mutation id)
  data           jsonb   not null,  -- the complete element; guaranteed source for loads
  primary key (site_id, seq)
);

create index if not exists pmn_site_val on public.pm_migration_notes (site_id, value);

-- RLS stays on with no policies: only the service role key used by the server.
alter table public.pm_migration_notes enable row level security;

-- Single source of truth for extracting one element into typed columns.
create or replace function public.cafm_pmn_row(p_site text, p_seq bigint, b jsonb)
returns public.pm_migration_notes
language sql
stable
as $pmn$
  select p_site, p_seq, b #>> '{}', b
$pmn$;

-- Insert helper used by saves and by the one-time data move below.
create or replace function public.cafm_pmn_store_rows(p_site_id text, p_items jsonb) returns bigint
language sql volatile as $store_pmn$
  with inserted as (
    insert into public.pm_migration_notes
    select (public.cafm_pmn_row(p_site_id, t.ord, t.i)).*
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) with ordinality as t(i, ord)
    returning 1
  )
  select count(*) from inserted;
$store_pmn$;

-- One-time data move: existing blob rows become record rows, then the blob rows
-- are removed. (Idempotent: after the first run the store holds none of this kind.)
insert into public.pm_migration_notes
select (public.cafm_pmn_row(b.site_id, t.ord, t.i)).*
from public.cafm_blocks_store b,
     lateral jsonb_array_elements(b.payload) with ordinality as t(i, ord)
where b.kind = 'pmMigrationNotes';

delete from public.cafm_blocks_store where kind = 'pmMigrationNotes';


-- 8) mobileMutationIds
-- mobileMutationIds -> public.mobile_mutation_ids (list kind)
create table if not exists public.mobile_mutation_ids (
  site_id        text    not null,
  seq            bigint  not null,  -- array order within the collection; PK half (unique by construction)
  value          text    not null,  -- the scalar array element (site code, note, mutation id)
  data           jsonb   not null,  -- the complete element; guaranteed source for loads
  primary key (site_id, seq)
);

create index if not exists mmi_site_val on public.mobile_mutation_ids (site_id, value);

-- RLS stays on with no policies: only the service role key used by the server.
alter table public.mobile_mutation_ids enable row level security;

-- Single source of truth for extracting one element into typed columns.
create or replace function public.cafm_mmi_row(p_site text, p_seq bigint, b jsonb)
returns public.mobile_mutation_ids
language sql
stable
as $mmi$
  select p_site, p_seq, b #>> '{}', b
$mmi$;

-- Insert helper used by saves and by the one-time data move below.
create or replace function public.cafm_mmi_store_rows(p_site_id text, p_items jsonb) returns bigint
language sql volatile as $store_mmi$
  with inserted as (
    insert into public.mobile_mutation_ids
    select (public.cafm_mmi_row(p_site_id, t.ord, t.i)).*
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) with ordinality as t(i, ord)
    returning 1
  )
  select count(*) from inserted;
$store_mmi$;

-- One-time data move: existing blob rows become record rows, then the blob rows
-- are removed. (Idempotent: after the first run the store holds none of this kind.)
insert into public.mobile_mutation_ids
select (public.cafm_mmi_row(b.site_id, t.ord, t.i)).*
from public.cafm_blocks_store b,
     lateral jsonb_array_elements(b.payload) with ordinality as t(i, ord)
where b.kind = 'mobileMutationIds';

delete from public.cafm_blocks_store where kind = 'mobileMutationIds';


-- 9) auditAssurance
-- auditAssurance -> public.audit_assurance (singleton object kind, one row per site)
create table if not exists public.audit_assurance (
  site_id        text    not null primary key,
  data           jsonb   not null   -- the complete object; guaranteed source for loads
);

-- RLS stays on with no policies: only the service role key used by the server.
alter table public.audit_assurance enable row level security;

-- Upsert helper used by saves and by the one-time data move below.
create or replace function public.cafm_aas_store(p_site_id text, p_value jsonb) returns void
language sql volatile as $store_aas$
  insert into public.audit_assurance (site_id, data)
  values (p_site_id, p_value)
  on conflict (site_id) do update set data = excluded.data
$store_aas$;

-- One-time data move: existing blob row becomes the singleton row, then the blob
-- row is removed. (Idempotent.)
insert into public.audit_assurance (site_id, data)
select site_id, payload from public.cafm_blocks_store where kind = 'auditAssurance';

delete from public.cafm_blocks_store where kind = 'auditAssurance';


-- 10) auditSettings
-- auditSettings -> public.audit_settings (singleton object kind, one row per site)
create table if not exists public.audit_settings (
  site_id        text    not null primary key,
  data           jsonb   not null   -- the complete object; guaranteed source for loads
);

-- RLS stays on with no policies: only the service role key used by the server.
alter table public.audit_settings enable row level security;

-- Upsert helper used by saves and by the one-time data move below.
create or replace function public.cafm_aus_store(p_site_id text, p_value jsonb) returns void
language sql volatile as $store_aus$
  insert into public.audit_settings (site_id, data)
  values (p_site_id, p_value)
  on conflict (site_id) do update set data = excluded.data
$store_aus$;

-- One-time data move: existing blob row becomes the singleton row, then the blob
-- row is removed. (Idempotent.)
insert into public.audit_settings (site_id, data)
select site_id, payload from public.cafm_blocks_store where kind = 'auditSettings';

delete from public.cafm_blocks_store where kind = 'auditSettings';


-- 11) siteSlaConfig
-- siteSlaConfig -> public.site_sla_config (singleton object kind, one row per site)
create table if not exists public.site_sla_config (
  site_id        text    not null primary key,
  data           jsonb   not null   -- the complete object; guaranteed source for loads
);

-- RLS stays on with no policies: only the service role key used by the server.
alter table public.site_sla_config enable row level security;

-- Upsert helper used by saves and by the one-time data move below.
create or replace function public.cafm_ssc_store(p_site_id text, p_value jsonb) returns void
language sql volatile as $store_ssc$
  insert into public.site_sla_config (site_id, data)
  values (p_site_id, p_value)
  on conflict (site_id) do update set data = excluded.data
$store_ssc$;

-- One-time data move: existing blob row becomes the singleton row, then the blob
-- row is removed. (Idempotent.)
insert into public.site_sla_config (site_id, data)
select site_id, payload from public.cafm_blocks_store where kind = 'siteSlaConfig';

delete from public.cafm_blocks_store where kind = 'siteSlaConfig';


-- 12) changeLogSettings
-- changeLogSettings -> public.change_log_settings (singleton object kind, one row per site)
create table if not exists public.change_log_settings (
  site_id        text    not null primary key,
  data           jsonb   not null   -- the complete object; guaranteed source for loads
);

-- RLS stays on with no policies: only the service role key used by the server.
alter table public.change_log_settings enable row level security;

-- Upsert helper used by saves and by the one-time data move below.
create or replace function public.cafm_cls_store(p_site_id text, p_value jsonb) returns void
language sql volatile as $store_cls$
  insert into public.change_log_settings (site_id, data)
  values (p_site_id, p_value)
  on conflict (site_id) do update set data = excluded.data
$store_cls$;

-- One-time data move: existing blob row becomes the singleton row, then the blob
-- row is removed. (Idempotent.)
insert into public.change_log_settings (site_id, data)
select site_id, payload from public.cafm_blocks_store where kind = 'changeLogSettings';

delete from public.cafm_blocks_store where kind = 'changeLogSettings';


-- 13) ljStageMatrix
-- ljStageMatrix -> public.lj_stage_matrix (singleton object kind, one row per site)
create table if not exists public.lj_stage_matrix (
  site_id        text    not null primary key,
  data           jsonb   not null   -- the complete object; guaranteed source for loads
);

-- RLS stays on with no policies: only the service role key used by the server.
alter table public.lj_stage_matrix enable row level security;

-- Upsert helper used by saves and by the one-time data move below.
create or replace function public.cafm_ljs_store(p_site_id text, p_value jsonb) returns void
language sql volatile as $store_ljs$
  insert into public.lj_stage_matrix (site_id, data)
  values (p_site_id, p_value)
  on conflict (site_id) do update set data = excluded.data
$store_ljs$;

-- One-time data move: existing blob row becomes the singleton row, then the blob
-- row is removed. (Idempotent.)
insert into public.lj_stage_matrix (site_id, data)
select site_id, payload from public.cafm_blocks_store where kind = 'ljStageMatrix';

delete from public.cafm_blocks_store where kind = 'ljStageMatrix';


-- 14) featurePermissionOverrides
-- featurePermissionOverrides -> public.feature_permission_overrides (singleton object kind, one row per site)
create table if not exists public.feature_permission_overrides (
  site_id        text    not null primary key,
  data           jsonb   not null   -- the complete object; guaranteed source for loads
);

-- RLS stays on with no policies: only the service role key used by the server.
alter table public.feature_permission_overrides enable row level security;

-- Upsert helper used by saves and by the one-time data move below.
create or replace function public.cafm_fpo_store(p_site_id text, p_value jsonb) returns void
language sql volatile as $store_fpo$
  insert into public.feature_permission_overrides (site_id, data)
  values (p_site_id, p_value)
  on conflict (site_id) do update set data = excluded.data
$store_fpo$;

-- One-time data move: existing blob row becomes the singleton row, then the blob
-- row is removed. (Idempotent.)
insert into public.feature_permission_overrides (site_id, data)
select site_id, payload from public.cafm_blocks_store where kind = 'featurePermissionOverrides';

delete from public.cafm_blocks_store where kind = 'featurePermissionOverrides';


-- 15) bimElementLinks
-- bimElementLinks -> public.bim_element_links (singleton object kind, one row per site)
create table if not exists public.bim_element_links (
  site_id        text    not null primary key,
  data           jsonb   not null   -- the complete object; guaranteed source for loads
);

-- RLS stays on with no policies: only the service role key used by the server.
alter table public.bim_element_links enable row level security;

-- Upsert helper used by saves and by the one-time data move below.
create or replace function public.cafm_bel_store(p_site_id text, p_value jsonb) returns void
language sql volatile as $store_bel$
  insert into public.bim_element_links (site_id, data)
  values (p_site_id, p_value)
  on conflict (site_id) do update set data = excluded.data
$store_bel$;

-- One-time data move: existing blob row becomes the singleton row, then the blob
-- row is removed. (Idempotent.)
insert into public.bim_element_links (site_id, data)
select site_id, payload from public.cafm_blocks_store where kind = 'bimElementLinks';

delete from public.cafm_blocks_store where kind = 'bimElementLinks';


-- The API view: now a 51-part union. The 35 record kinds plus the 8 new
-- array/list kinds are driven by cafm_site_revision so every known site always
-- emits them ([] when empty); the 7 singleton object kinds are table-driven so
-- a kind is emitted exactly when it was present in the store before.
create or replace view public.cafm_blocks with (security_invoker = true) as
  select site_id, kind, payload
  from public.cafm_blocks_store

  union all
  select r.site_id, 'workRequests',
         coalesce((select jsonb_agg(w.data order by w.seq)
                   from public.work_requests w
                   where w.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'deletedWorkRequests',
         coalesce((select jsonb_agg(w.data order by w.seq)
                   from public.deleted_work_requests w
                   where w.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'equipment',
         coalesce((select jsonb_agg(e.data order by e.seq)
                   from public.equipment e
                   where e.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'rooms',
         coalesce((select jsonb_agg(rm.data order by rm.seq)
                   from public.rooms rm
                   where rm.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'buildings',
         coalesce((select jsonb_agg(b.data order by b.seq)
                   from public.buildings b
                   where b.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'floors',
         coalesce((select jsonb_agg(f.data order by f.seq)
                   from public.floors f
                   where f.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'desks',
         coalesce((select jsonb_agg(d.data order by d.seq)
                   from public.desks d
                   where d.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'users',
         coalesce((select jsonb_agg(u.data order by u.seq)
                   from public.users u
                   where u.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'userAccessProfiles',
         coalesce((select jsonb_agg(up.data order by up.seq)
                   from public.user_access_profiles up
                   where up.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'cifmPeople',
         coalesce((select jsonb_agg(cp.data order by cp.seq)
                   from public.cifm_people cp
                   where cp.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'craftspeople',
         coalesce((select jsonb_agg(cr.data order by cr.seq)
                   from public.craftspeople cr
                   where cr.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'craftpersonAbsences',
         coalesce((select jsonb_agg(ab.data order by ab.seq)
                   from public.craftperson_absences ab
                   where ab.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'roleDefinitions',
         coalesce((select jsonb_agg(rd.data order by rd.seq)
                   from public.role_definitions rd
                   where rd.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'siteRoleAssignments',
         coalesce((select jsonb_agg(sra.data order by sra.seq)
                   from public.site_role_assignments sra
                   where sra.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'siteRoleMappings',
         coalesce((select jsonb_agg(srm.data order by srm.seq)
                   from public.site_role_mappings srm
                   where srm.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'tradeRoleMappings',
         coalesce((select jsonb_agg(trm.data order by trm.seq)
                   from public.trade_role_mappings trm
                   where trm.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'stakeholderTeams',
         coalesce((select jsonb_agg(st.data order by st.seq)
                   from public.stakeholder_teams st
                   where st.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'onboardingRequests',
         coalesce((select jsonb_agg(onb.data order by onb.seq)
                   from public.onboarding_requests onb
                   where onb.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'schedules',
         coalesce((select jsonb_agg(ps.data order by ps.seq)
                   from public.pm_schedules ps
                   where ps.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'pmCoordination',
         coalesce((select jsonb_agg(pc.data order by pc.seq)
                   from public.pm_coordination pc
                   where pc.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'suppressedPmOccurrences',
         coalesce((select jsonb_agg(spo.data order by spo.seq)
                   from public.suppressed_pm_occurrences spo
                   where spo.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'locationFreezes',
         coalesce((select jsonb_agg(fz.data order by fz.seq)
                   from public.location_freezes fz
                   where fz.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'missionEvents',
         coalesce((select jsonb_agg(mv.data order by mv.seq)
                   from public.mission_events mv
                   where mv.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'blueprints',
         coalesce((select jsonb_agg(bp.data order by bp.seq)
                   from public.pm_blueprints bp
                   where bp.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'auditFindings',
         coalesce((select jsonb_agg(af.data order by af.seq)
                   from public.audit_findings af
                   where af.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'auditInspections',
         coalesce((select jsonb_agg(ins.data order by ins.seq)
                   from public.audit_inspections ins
                   where ins.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'auditCampaigns',
         coalesce((select jsonb_agg(cmp.data order by cmp.seq)
                   from public.audit_campaigns cmp
                   where cmp.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'auditTemplates',
         coalesce((select jsonb_agg(tmp.data order by tmp.seq)
                   from public.audit_templates tmp
                   where tmp.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'auditImports',
         coalesce((select jsonb_agg(imp.data order by imp.seq)
                   from public.audit_imports imp
                   where imp.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'qaInspectorAssignments',
         coalesce((select jsonb_agg(qia.data order by qia.seq)
                   from public.qa_inspector_assignments qia
                   where qia.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'qaFailureReasons',
         coalesce((select jsonb_agg(qfr.data order by qfr.seq)
                   from public.qa_failure_reasons qfr
                   where qfr.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'qaAuditReports',
         coalesce((select jsonb_agg(qar.data order by qar.seq)
                   from public.qa_audit_reports qar
                   where qar.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'fjNotifications',
         coalesce((select jsonb_agg(fjn.data order by fjn.seq)
                   from public.fj_notifications fjn
                   where fjn.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'locationRenameLog',
         coalesce((select jsonb_agg(lrl.data order by lrl.seq)
                   from public.location_rename_log lrl
                   where lrl.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'changeLog',
         coalesce((select jsonb_agg(cl.data order by cl.seq)
                   from public.change_log cl
                   where cl.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'blueprintAuditLog',
         coalesce((select jsonb_agg(t.data order by t.seq)
                   from public.blueprint_audit_log t
                   where t.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'coordinationRequirements',
         coalesce((select jsonb_agg(t.data order by t.seq)
                   from public.coordination_requirements t
                   where t.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'cadPlans',
         coalesce((select jsonb_agg(t.data order by t.seq)
                   from public.cad_plans t
                   where t.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'cadPlanAuditLog',
         coalesce((select jsonb_agg(t.data order by t.seq)
                   from public.cad_plan_audit_log t
                   where t.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'equipmentAssociations',
         coalesce((select jsonb_agg(t.data order by t.seq)
                   from public.equipment_associations t
                   where t.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'sites',
         coalesce((select jsonb_agg(t.data order by t.seq)
                   from public.site_list t
                   where t.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'pmMigrationNotes',
         coalesce((select jsonb_agg(t.data order by t.seq)
                   from public.pm_migration_notes t
                   where t.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select r.site_id, 'mobileMutationIds',
         coalesce((select jsonb_agg(t.data order by t.seq)
                   from public.mobile_mutation_ids t
                   where t.site_id = r.site_id), '[]'::jsonb)
  from public.cafm_site_revision r

  union all
  select t.site_id, 'auditAssurance', t.data
  from public.audit_assurance t

  union all
  select t.site_id, 'auditSettings', t.data
  from public.audit_settings t

  union all
  select t.site_id, 'siteSlaConfig', t.data
  from public.site_sla_config t

  union all
  select t.site_id, 'changeLogSettings', t.data
  from public.change_log_settings t

  union all
  select t.site_id, 'ljStageMatrix', t.data
  from public.lj_stage_matrix t

  union all
  select t.site_id, 'featurePermissionOverrides', t.data
  from public.feature_permission_overrides t

  union all
  select t.site_id, 'bimElementLinks', t.data
  from public.bim_element_links t

;


-- Grants (the V49 production lesson, baked in): security_invoker views run
-- with the INVOKER's table grants and this project has no default privileges.
-- Skipped in vanilla local Postgres without Supabase roles.
do $grant$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant select on public.cafm_blocks to service_role';
    execute 'grant select on public.work_requests, deleted_work_requests, equipment, rooms, buildings, floors, desks, users, user_access_profiles, cifm_people, craftspeople, craftperson_absences, role_definitions, site_role_assignments, site_role_mappings, trade_role_mappings, stakeholder_teams, onboarding_requests, pm_schedules, pm_coordination, suppressed_pm_occurrences, location_freezes, mission_events, pm_blueprints, audit_findings, audit_inspections, audit_campaigns, audit_templates, audit_imports, qa_inspector_assignments, qa_failure_reasons, qa_audit_reports, fj_notifications, location_rename_log, change_log, public.blueprint_audit_log, public.coordination_requirements, public.cad_plans, public.cad_plan_audit_log, public.equipment_associations, public.site_list, public.pm_migration_notes, public.mobile_mutation_ids, public.audit_assurance, public.audit_settings, public.site_sla_config, public.change_log_settings, public.lj_stage_matrix, public.feature_permission_overrides, public.bim_element_links to service_role';
  end if;
end
$grant$;

-- cafm_save_state: same signature and contract as V49-V62, now diff-saving all
-- fifty kinds (the V57.1 per-kind skip-unchanged guards are kept).
create or replace function public.cafm_save_state(
  p_site_id           text,
  p_expected_revision bigint,
  p_new_revision      bigint,
  p_blocks            jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $save$
begin
  perform pg_advisory_xact_lock(hashtext('cafm-save:' || p_site_id));
  if coalesce((select revision from cafm_site_revision where site_id = p_site_id), 0)
     <> coalesce(p_expected_revision, 0) then
    raise exception 'State has changed; reload and resolve the conflict.'
      using errcode = '40001';
  end if;

  -- workRequests: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'workRequests' is distinct from
     (select coalesce(jsonb_agg(w.data order by w.seq), '[]'::jsonb)
        from work_requests w
       where w.site_id = p_site_id) then
    delete from work_requests where site_id = p_site_id;
    perform cafm_wr_store_rows(p_site_id, p_blocks->'workRequests');
  end if;

  -- deletedWorkRequests: skip the rewrite when the table already holds this exact payload.
  if p_blocks->'deletedWorkRequests' is distinct from
     (select coalesce(jsonb_agg(d.data order by d.seq), '[]'::jsonb)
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
$save$;

-- The V57.1 statement_timeout headroom for the API role (30s). Re-applying is
-- harmless; kept so fresh installs get it too.
do $tmo$
begin
  begin
    execute 'alter role service_role set statement_timeout = ''30s''';
  exception when others then
    raise notice 'statement_timeout alter skipped: %', sqlerrm;
  end;
end
$tmo$;


-- Legacy-blob migration path (fresh installs only): repoint the V44 one-time
-- migration at the store + all fifty record tables.
create or replace function public.cafm_migrate_v44() returns jsonb
language plpgsql
security definer
set search_path = public
as $mig$
declare
  v_legacy jsonb;
  v_site   text;
  v_state  jsonb;
  v_sites  int := 0;
begin
  perform pg_advisory_xact_lock(hashtext('cafm-migrate'));
  if exists (select 1 from cafm_blocks_store limit 1)
     or exists (select 1 from work_requests limit 1)
     or exists (select 1 from deleted_work_requests limit 1)
     or exists (select 1 from equipment limit 1)
     or exists (select 1 from rooms limit 1)
     or exists (select 1 from buildings limit 1)
     or exists (select 1 from floors limit 1)
     or exists (select 1 from desks limit 1)
     or exists (select 1 from users limit 1)
     or exists (select 1 from user_access_profiles limit 1)
     or exists (select 1 from cifm_people limit 1)
     or exists (select 1 from craftspeople limit 1)
     or exists (select 1 from craftperson_absences limit 1)
     or exists (select 1 from role_definitions limit 1)
     or exists (select 1 from site_role_assignments limit 1)
     or exists (select 1 from site_role_mappings limit 1)
     or exists (select 1 from trade_role_mappings limit 1)
     or exists (select 1 from stakeholder_teams limit 1)
     or exists (select 1 from onboarding_requests limit 1)
     or exists (select 1 from pm_schedules limit 1)
     or exists (select 1 from pm_coordination limit 1)
     or exists (select 1 from suppressed_pm_occurrences limit 1)
     or exists (select 1 from location_freezes limit 1)
     or exists (select 1 from mission_events limit 1)
     or exists (select 1 from pm_blueprints limit 1)
     or exists (select 1 from audit_findings limit 1)
     or exists (select 1 from audit_inspections limit 1)
     or exists (select 1 from audit_campaigns limit 1)
     or exists (select 1 from audit_templates limit 1)
     or exists (select 1 from audit_imports limit 1)
     or exists (select 1 from qa_inspector_assignments limit 1)
     or exists (select 1 from qa_failure_reasons limit 1)
     or exists (select 1 from qa_audit_reports limit 1)
     or exists (select 1 from fj_notifications limit 1)
     or exists (select 1 from location_rename_log limit 1)
     or exists (select 1 from change_log limit 1)
     or exists (select 1 from blueprint_audit_log limit 1)
     or exists (select 1 from coordination_requirements limit 1)
     or exists (select 1 from cad_plans limit 1)
     or exists (select 1 from cad_plan_audit_log limit 1)
     or exists (select 1 from equipment_associations limit 1)
     or exists (select 1 from site_list limit 1)
     or exists (select 1 from pm_migration_notes limit 1)
     or exists (select 1 from mobile_mutation_ids limit 1)
     or exists (select 1 from audit_assurance limit 1)
     or exists (select 1 from audit_settings limit 1)
     or exists (select 1 from site_sla_config limit 1)
     or exists (select 1 from change_log_settings limit 1)
     or exists (select 1 from lj_stage_matrix limit 1)
     or exists (select 1 from feature_permission_overrides limit 1)
     or exists (select 1 from bim_element_links limit 1)
     or exists (select 1 from cafm_site_revision limit 1) then
    return jsonb_build_object('migratedSites', 0, 'reason', 'already migrated');
  end if;
  if to_regclass('public.cafm_state') is null then
    return jsonb_build_object('migratedSites', 0, 'reason', 'no legacy state table');
  end if;
  select payload into v_legacy from public.cafm_state where id = 'default' limit 1;
  if v_legacy is null then
    return jsonb_build_object('migratedSites', 0, 'reason', 'legacy state empty');
  end if;
  for v_site, v_state in
    select key, value from jsonb_each(v_legacy -> 'sites')
  loop
    delete from cafm_blocks_store where site_id = v_site;
    perform cafm_wr_store_rows(v_site, v_state -> 'state' -> 'workRequests');
    perform cafm_dwr_store_rows(v_site, v_state -> 'state' -> 'deletedWorkRequests');
    perform cafm_eq_store_rows(v_site, v_state -> 'state' -> 'equipment');
    perform cafm_room_store_rows(v_site, v_state -> 'state' -> 'rooms');
    perform cafm_building_store_rows(v_site, v_state -> 'state' -> 'buildings');
    perform cafm_floor_store_rows(v_site, v_state -> 'state' -> 'floors');
    perform cafm_desk_store_rows(v_site, v_state -> 'state' -> 'desks');
    perform cafm_user_store_rows(v_site, v_state -> 'state' -> 'users');
    perform cafm_uap_store_rows(v_site, v_state -> 'state' -> 'userAccessProfiles');
    perform cafm_cifmp_store_rows(v_site, v_state -> 'state' -> 'cifmPeople');
    perform cafm_craftsp_store_rows(v_site, v_state -> 'state' -> 'craftspeople');
    perform cafm_absence_store_rows(v_site, v_state -> 'state' -> 'craftpersonAbsences');
    perform cafm_roledef_store_rows(v_site, v_state -> 'state' -> 'roleDefinitions');
    perform cafm_sra_store_rows(v_site, v_state -> 'state' -> 'siteRoleAssignments');
    perform cafm_srm_store_rows(v_site, v_state -> 'state' -> 'siteRoleMappings');
    perform cafm_trm_store_rows(v_site, v_state -> 'state' -> 'tradeRoleMappings');
    perform cafm_team_store_rows(v_site, v_state -> 'state' -> 'stakeholderTeams');
    perform cafm_onboarding_store_rows(v_site, v_state -> 'state' -> 'onboardingRequests');
    perform cafm_pms_store_rows(v_site, v_state -> 'state' -> 'schedules');
    perform cafm_pmc_store_rows(v_site, v_state -> 'state' -> 'pmCoordination');
    perform cafm_spo_store_rows(v_site, v_state -> 'state' -> 'suppressedPmOccurrences');
    perform cafm_frz_store_rows(v_site, v_state -> 'state' -> 'locationFreezes');
    perform cafm_mev_store_rows(v_site, v_state -> 'state' -> 'missionEvents');
    perform cafm_bpl_store_rows(v_site, v_state -> 'state' -> 'blueprints');
    perform cafm_adf_store_rows(v_site, v_state -> 'state' -> 'auditFindings');
    perform cafm_adi_store_rows(v_site, v_state -> 'state' -> 'auditInspections');
    perform cafm_adc_store_rows(v_site, v_state -> 'state' -> 'auditCampaigns');
    perform cafm_adt_store_rows(v_site, v_state -> 'state' -> 'auditTemplates');
    perform cafm_aim_store_rows(v_site, v_state -> 'state' -> 'auditImports');
    perform cafm_qia_store_rows(v_site, v_state -> 'state' -> 'qaInspectorAssignments');
    perform cafm_qfr_store_rows(v_site, v_state -> 'state' -> 'qaFailureReasons');
    perform cafm_qar_store_rows(v_site, v_state -> 'state' -> 'qaAuditReports');
    perform cafm_fjn_store_rows(v_site, v_state -> 'state' -> 'fjNotifications');
    perform cafm_lrl_store_rows(v_site, v_state -> 'state' -> 'locationRenameLog');
    perform cafm_clg_store_rows(v_site, v_state -> 'state' -> 'changeLog');
    perform cafm_bpa_store_rows(v_site, v_state -> 'state' -> 'blueprintAuditLog');
    perform cafm_crq_store_rows(v_site, v_state -> 'state' -> 'coordinationRequirements');
    perform cafm_cpl_store_rows(v_site, v_state -> 'state' -> 'cadPlans');
    perform cafm_cpa_store_rows(v_site, v_state -> 'state' -> 'cadPlanAuditLog');
    perform cafm_eqa_store_rows(v_site, v_state -> 'state' -> 'equipmentAssociations');
    perform cafm_sl_store_rows(v_site, v_state -> 'state' -> 'sites');
    perform cafm_pmn_store_rows(v_site, v_state -> 'state' -> 'pmMigrationNotes');
    perform cafm_mmi_store_rows(v_site, v_state -> 'state' -> 'mobileMutationIds');
    if v_state -> 'state' -> 'auditAssurance' is not null then
      perform cafm_aas_store(v_site, v_state -> 'state' -> 'auditAssurance');
    end if;
    if v_state -> 'state' -> 'auditSettings' is not null then
      perform cafm_aus_store(v_site, v_state -> 'state' -> 'auditSettings');
    end if;
    if v_state -> 'state' -> 'siteSlaConfig' is not null then
      perform cafm_ssc_store(v_site, v_state -> 'state' -> 'siteSlaConfig');
    end if;
    if v_state -> 'state' -> 'changeLogSettings' is not null then
      perform cafm_cls_store(v_site, v_state -> 'state' -> 'changeLogSettings');
    end if;
    if v_state -> 'state' -> 'ljStageMatrix' is not null then
      perform cafm_ljs_store(v_site, v_state -> 'state' -> 'ljStageMatrix');
    end if;
    if v_state -> 'state' -> 'featurePermissionOverrides' is not null then
      perform cafm_fpo_store(v_site, v_state -> 'state' -> 'featurePermissionOverrides');
    end if;
    if v_state -> 'state' -> 'bimElementLinks' is not null then
      perform cafm_bel_store(v_site, v_state -> 'state' -> 'bimElementLinks');
    end if;


    insert into cafm_blocks_store (site_id, kind, payload)
    select v_site, key, value from jsonb_each(coalesce(v_state -> 'state', '{}'::jsonb))
    where key not in ('auditAssurance', 'auditCampaigns', 'auditFindings', 'auditImports', 'auditInspections', 'auditSettings', 'auditTemplates', 'bimElementLinks', 'blueprintAuditLog', 'blueprints', 'buildings', 'cadPlanAuditLog', 'cadPlans', 'changeLog', 'changeLogSettings', 'cifmPeople', 'coordinationRequirements', 'craftpersonAbsences', 'craftspeople', 'deletedWorkRequests', 'desks', 'equipment', 'equipmentAssociations', 'featurePermissionOverrides', 'fjNotifications', 'floors', 'ljStageMatrix', 'locationFreezes', 'locationRenameLog', 'missionEvents', 'mobileMutationIds', 'onboardingRequests', 'pmCoordination', 'pmMigrationNotes', 'qaAuditReports', 'qaFailureReasons', 'qaInspectorAssignments', 'roleDefinitions', 'rooms', 'schedules', 'siteRoleAssignments', 'siteRoleMappings', 'sites', 'siteSlaConfig', 'stakeholderTeams', 'suppressedPmOccurrences', 'tradeRoleMappings', 'userAccessProfiles', 'users', 'workRequests');
    insert into cafm_site_revision (site_id, revision)
    values (v_site, coalesce((v_state ->> 'revision')::bigint, 0))
    on conflict (site_id) do update set revision = excluded.revision;
    v_sites := v_sites + 1;
  end loop;
  return jsonb_build_object('migratedSites', v_sites);
end
$mig$;

commit;

-- 9) Verification (eyeball the results in the SQL editor; read-only):
--
-- 9a. Row counts and storage sizes for the new tables, the store and the backup:
select 'cafm_v97_backup' as table_name, count(*) as rows, pg_total_relation_size('public.cafm_v97_backup') as bytes_on_disk
from public.cafm_v97_backup
union all
select 'cafm_blocks_store', count(*), pg_total_relation_size('public.cafm_blocks_store')
from public.cafm_blocks_store
union all
select 'blueprint_audit_log', count(*), pg_total_relation_size('public.blueprint_audit_log')
from public.blueprint_audit_log
union all
select 'coordination_requirements', count(*), pg_total_relation_size('public.coordination_requirements')
from public.coordination_requirements
union all
select 'cad_plans', count(*), pg_total_relation_size('public.cad_plans')
from public.cad_plans
union all
select 'cad_plan_audit_log', count(*), pg_total_relation_size('public.cad_plan_audit_log')
from public.cad_plan_audit_log
union all
select 'equipment_associations', count(*), pg_total_relation_size('public.equipment_associations')
from public.equipment_associations
union all
select 'site_list', count(*), pg_total_relation_size('public.site_list')
from public.site_list
union all
select 'pm_migration_notes', count(*), pg_total_relation_size('public.pm_migration_notes')
from public.pm_migration_notes
union all
select 'mobile_mutation_ids', count(*), pg_total_relation_size('public.mobile_mutation_ids')
from public.mobile_mutation_ids
union all
select 'audit_assurance', count(*), pg_total_relation_size('public.audit_assurance')
from public.audit_assurance
union all
select 'audit_settings', count(*), pg_total_relation_size('public.audit_settings')
from public.audit_settings
union all
select 'site_sla_config', count(*), pg_total_relation_size('public.site_sla_config')
from public.site_sla_config
union all
select 'change_log_settings', count(*), pg_total_relation_size('public.change_log_settings')
from public.change_log_settings
union all
select 'lj_stage_matrix', count(*), pg_total_relation_size('public.lj_stage_matrix')
from public.lj_stage_matrix
union all
select 'feature_permission_overrides', count(*), pg_total_relation_size('public.feature_permission_overrides')
from public.feature_permission_overrides
union all
select 'bim_element_links', count(*), pg_total_relation_size('public.bim_element_links')
from public.bim_element_links;

-- 9b. Round-trip fidelity per moved kind: the API view must reproduce the
--     pre-migration payloads exactly (one row per backup row; identical = true).
select o.site_id, o.kind, (n.payload = o.payload) as identical,
       pg_column_size(o.payload) as old_bytes, pg_column_size(n.payload) as new_bytes
from public.cafm_v97_backup o
left join public.cafm_blocks n on n.site_id = o.site_id and n.kind = o.kind
order by o.site_id, o.kind;

-- 9c. Kind census on 02-ESOC (store passthrough now only the 4 scalar counters):
select count(*) as kind_rows, count(distinct kind) as distinct_kinds
from public.cafm_blocks where site_id = '02-ESOC';

-- 9d. Blob census: store rows left (expect only the 4 scalar counter kinds):
select kind, count(*) as rows
from public.cafm_blocks_store
group by kind
order by kind;

-- 9e. Sample rows from a record table and a singleton table:
select site_id, seq, record_id, data from public.cad_plans order by site_id, seq limit 10;
select site_id, data from public.audit_settings limit 5;

-- 9f. The deployed save function now contains the 50 per-kind diff guards.
select array_length(string_to_array(pg_get_functiondef('public.cafm_save_state'::regproc),
       'is distinct from'), 1) - 1 as diff_guards_expected_50;

-- 9g. View part count via the view definition (expect 50 'union all' = 51 parts):
select array_length(string_to_array(pg_get_viewdef('public.cafm_blocks'::regclass), 'union all'), 1) - 1 as union_parts_expected_50;

-- EMERGENCY ROLLBACK (V97 -> V62 layout). Only for a real emergency:
--   begin;
--   insert into public.cafm_blocks_store (site_id, kind, payload)
--     select site_id, kind, payload from public.cafm_v97_backup
--   on conflict (site_id, kind) do update set payload = excluded.payload;
--   drop table if exists public.blueprint_audit_log, public.coordination_requirements,
--     public.cad_plans, public.cad_plan_audit_log, public.equipment_associations,
--     public.site_list, public.pm_migration_notes, public.mobile_mutation_ids,
--     public.audit_assurance, public.audit_settings, public.site_sla_config,
--     public.change_log_settings, public.lj_stage_matrix,
--     public.feature_permission_overrides, public.bim_element_links cascade;
--   commit;
--   then re-paste scripts/supabase-v62-change-log-table.sql (idempotent) to
--   restore the 36-part view and the 35-kind cafm_save_state / cafm_migrate_v44.
-- ============================================================================
