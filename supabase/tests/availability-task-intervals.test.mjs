import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const migration = readFileSync(
  new URL('../migrations/20261230163000_availability_task_intervals.sql', import.meta.url),
  'utf8',
)
const layout = readFileSync(
  new URL('../../web/src/components/Layout.tsx', import.meta.url),
  'utf8',
)

test('availability interval migration has independent concurrent task constraints', () => {
  assert.match(migration, /create table public\.availability_task_intervals/)
  assert.match(migration, /task_kind text not null/)
  assert.match(migration, /project_id uuid references public\.projects/)
  assert.match(migration, /site_id uuid references public\.sites/)
  assert.match(migration, /job_id uuid references public\.jobs/)
  assert.match(migration, /ticket_id uuid references public\.tickets/)
  assert.match(migration, /engineer_id uuid references public\.engineers/)
  assert.match(migration, /availability_open_profile_job_idx/)
  assert.match(migration, /availability_open_profile_ticket_idx/)
  assert.match(migration, /availability_open_profile_site_idx/)
})

test('start RPC derives identity and server-side task attribution', () => {
  assert.match(
    migration,
    /create or replace function public\.start_availability_busy\(\s*p_task_kind text,\s*p_task_id uuid default null,\s*p_project_id uuid default null,\s*p_engineer_id uuid default null,\s*p_remark text default null\s*\)/,
  )
  assert.match(migration, /v_profile_id uuid := auth\.uid\(\)/)
  assert.match(migration, /select s\.project_id[\s\S]*from public\.sites as s/)
  assert.match(migration, /select s\.project_id, j\.site_id[\s\S]*from public\.jobs as j/)
  assert.match(migration, /from public\.tickets as t[\s\S]*from public\.ticket_assignments as a/)
  assert.match(migration, /set status = 'Busy'/)
})

test('close RPC closes only owned selected intervals and recalculates snapshot', () => {
  assert.match(
    migration,
    /create or replace function public\.close_availability_task_intervals\(\s*p_interval_ids uuid\[\]\s*\)/,
  )
  assert.match(migration, /where i\.profile_id = v_profile_id[\s\S]*and i\.ended_at is null[\s\S]*and i\.id = any\(p_interval_ids\)/)
  assert.match(migration, /status = 'Busy'/)
  assert.match(migration, /status = 'Free'/)
  assert.match(migration, /return jsonb_build_object/)
})

test('interval RLS is own-row or authorized lead/admin', () => {
  assert.match(migration, /alter table public\.availability_task_intervals enable row level security/)
  assert.match(migration, /create policy availability_intervals_read/)
  assert.match(migration, /profile_id = auth\.uid\(\)/)
  assert.match(migration, /public\.is_admin\(\)/)
  assert.match(migration, /public\.is_lead\(\)[\s\S]*public\.has_project_access/)
  assert.match(migration, /revoke all on table public\.availability_task_intervals[\s\S]*authenticated, service_role/)
  assert.match(migration, /grant select on table public\.availability_task_intervals/)
})

test('frontend Mark Free uses interval selection and Busy starts through RPC', () => {
  assert.match(layout, /availability_task_intervals/)
  assert.match(layout, /close_availability_task_intervals/)
  assert.match(layout, /start_availability_busy/)
  assert.match(layout, /closeAvailabilityModalOpen/)
  assert.match(layout, /selectedAvailabilityIntervalIds/)
  assert.doesNotMatch(layout, /\.from\(["']availability_status["']\)[\s\S]*?\.upsert/)
})

test('migration guards required production dependencies safely', () => {
  assert.match(migration, /Required table public\.% is missing/)
  assert.match(migration, /Required availability task attribution columns are missing/)
  assert.match(migration, /public\.availability_status does not have the required Busy\/Free snapshot columns/)
  assert.doesNotMatch(migration, /create table public\.availability_status/)
  assert.doesNotMatch(migration, /create table public\.tickets/)
  assert.doesNotMatch(migration, /create table public\.ticket_assignments/)
  assert.doesNotMatch(migration, /create table public\.profile_projects/)
})

test('snapshot and interval rows are locked before mutations', () => {
  const startStart = migration.indexOf('create or replace function public.start_availability_busy')
  const startEnd = migration.indexOf('create or replace function public.close_availability_task_intervals', startStart)
  const startSection = migration.slice(startStart, startEnd)
  assert.match(
    startSection,
    /perform 1[\s\S]*from public\.availability_status as s[\s\S]*for update[\s\S]*insert into public\.availability_status/,
  )

  const closeSection = migration.slice(migration.indexOf('create or replace function public.close_availability_task_intervals'))
  assert.match(
    closeSection,
    /perform 1[\s\S]*from public\.availability_status as s[\s\S]*for update[\s\S]*if pg_catalog\.array_length/,
  )
  assert.match(
    closeSection,
    /perform 1[\s\S]*from public\.availability_task_intervals as i[\s\S]*for update[\s\S]*update public\.availability_task_intervals/,
  )
})

test('open count is explicitly cast and RPCs are authenticated-only with owner postgres', () => {
  assert.match(migration, /select pg_catalog\.count\(\*\)::integer/)
  assert.match(
    migration,
    /alter function public\.start_availability_busy\(text, uuid, uuid, uuid, text\) owner to postgres/,
  )
  assert.match(
    migration,
    /alter function public\.close_availability_task_intervals\(uuid\[\]\) owner to postgres/,
  )
  assert.match(
    migration,
    /revoke all on function public\.start_availability_busy[\s\S]*to authenticated/,
  )
  assert.match(
    migration,
    /revoke all on function public\.close_availability_task_intervals[\s\S]*to authenticated/,
  )
})

test('job ownership remains tied to the existing call_taken_by rule', () => {
  assert.match(migration, /j\.call_taken_by = v_profile_id/)
  assert.match(migration, /Job is unavailable or not owned by employee/)
})
