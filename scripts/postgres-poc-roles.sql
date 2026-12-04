-- V109 (Section 158): plain-PostgreSQL roles for the WP-4 Docker POC stack.
-- PostgREST requires its anonymous role to exist; the app connects through
-- PostgREST as the database owner (POSTGRES_USER), which bypasses RLS - the
-- V44 tables enable RLS with no policies, so only the app may touch them,
-- the same posture as the Supabase deployment. Mounted as 00-roles.sql before
-- supabase-v44-blocks.sql (01) by docker-compose.yml.
create role authenticator nologin;
