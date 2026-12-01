-- V83 (Section 133): CAD plan storage bucket.
-- The upload API route (app/api/cad-plans/route.ts) auto-creates this bucket
-- with "Prefer: resolution=ignore-duplicates", so running this script is
-- normally NOT required. It exists as documentation and as a manual fallback.
-- Idempotent: safe to run repeatedly.

insert into storage.buckets (id, name, public, file_size_limit)
values ('cad-plans', 'cad-plans', true, 26214400)
on conflict (id) do nothing;
