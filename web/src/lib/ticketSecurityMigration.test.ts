import { doesNotMatch, match } from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

const migrationUrl = new URL(
  '../../../supabase/migrations/20261219120000_harden_ticket_security.sql',
  import.meta.url,
)
const readPolicyUrl = new URL(
  '../../../supabase/migrations/20261127213000_fix_ticket_policy_recursion.sql',
  import.meta.url,
)
const assignmentMigrationUrl = new URL(
  '../../../supabase/migrations/20261209123100_secure_ticket_assignment_authorization.sql',
  import.meta.url,
)
const [migration, readPolicyMigration, assignmentMigration] = await Promise.all([
  readFile(migrationUrl, 'utf8'),
  readFile(readPolicyUrl, 'utf8'),
  readFile(assignmentMigrationUrl, 'utf8'),
])

function normalized(sql: string): string {
  return sql.replace(/\s+/g, ' ').toLowerCase()
}

function functionDefinition(name: string): string {
  const definition = migration.match(
    new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\$\\$;`, 'i'),
  )
  if (!definition) throw new Error(`Missing function definition: ${name}`)
  return normalized(definition[0])
}

function policyDefinition(name: string): string {
  const definition = normalized(migration).match(
    new RegExp(`create policy ${name}[\\s\\S]*?;`, 'i'),
  )
  if (!definition) throw new Error(`Missing policy definition: ${name}`)
  return definition[0]
}

test('chat access requires active staff and a current assignment or authorized lead', () => {
  const definition = functionDefinition('can_access_ticket_chat')

  match(definition, /or public\.is_staff\(\) \) and/)
  match(definition, /a\.assigned_to = auth\.uid\(\) and a\.is_current/)
  match(definition, /public\.is_lead\(\) and public\.has_project_access/)
  match(definition, /from public\.ticket_assignments/)
})

test('ticket submission requires active staff and preserves status and current-assignee checks', () => {
  const definition = functionDefinition('submit_ticket')

  match(definition, /if auth\.uid\(\) is null or not public\.is_staff\(\) then/)
  match(definition, /status in \('assigned', 'in progress', 'reopened'\)/)
  match(definition, /a\.assigned_to = auth\.uid\(\) and a\.is_current/)
})

test('project access preserves active staff self-access within an authorized project', () => {
  const definition = functionDefinition('has_project_access')

  match(definition, /coalesce\(auth\.role\(\) = 'service_role', false\)/)
  match(
    definition,
    /auth\.uid\(\) is not null and public\.is_staff\(\) and public\.profile_has_project_access_internal\(auth\.uid\(\), p_project\)/,
  )
  match(
    definition,
    /and public\.profile_has_project_access_internal\(p_profile, p_project\)/,
  )
})

test('internal project access helper is private, active-profile scoped, and defined first', () => {
  const sql = normalized(migration)
  const definition = functionDefinition('profile_has_project_access_internal')

  match(definition, /security definer set search_path = ''/)
  match(definition, /pr\.role = 'admin' and pr\.is_active/)
  match(
    definition,
    /pp\.profile_id = p_profile and pp\.project_id = p_project and pr\.is_active/,
  )
  match(
    sql,
    /revoke all on function public\.profile_has_project_access_internal\(uuid, uuid\) from public, anon, authenticated, service_role;/,
  )
  doesNotMatch(
    sql,
    /grant execute on function public\.profile_has_project_access_internal/,
  )
  match(
    sql,
    /create or replace function public\.profile_has_project_access_internal[\s\S]*?create or replace function public\.has_project_access/,
  )
})

test('authorized leads can check another employee against their project', () => {
  const definition = functionDefinition('has_project_access')
  const assignmentSql = normalized(assignmentMigration)

  match(assignmentSql, /if auth\.uid\(\) is null or not public\.is_lead\(\) then/)
  match(assignmentSql, /if not public\.has_project_access\(auth\.uid\(\), v_project\) then/)
  match(
    assignmentSql,
    /if not public\.profile_has_project_access_internal\(p_employee_id, v_project\) then/,
  )
  doesNotMatch(definition, /p_profile = auth\.uid\(\)/)
})

test('historical assignees retain ticket reads but gain no chat or lifecycle access', () => {
  const migrationSql = normalized(migration)
  const readPolicySql = normalized(readPolicyMigration)

  match(readPolicySql, /create policy tickets_read/)
  match(readPolicySql, /public\.is_current_user_assigned_to_ticket\(id\)/)
  match(readPolicySql, /where a\.ticket_id = p_ticket_id and a\.assigned_to = auth\.uid\(\)/)
  match(functionDefinition('can_access_ticket_chat'), /a\.is_current/)
  match(functionDefinition('submit_ticket'), /a\.is_current/)
  doesNotMatch(migrationSql, /(?:create|drop) policy tickets_read/)
  doesNotMatch(migrationSql, /create or replace function public\.is_current_user_assigned_to_ticket/)
  doesNotMatch(
    migrationSql,
    /create or replace function public\.(?:assign_ticket|close_ticket|reopen_ticket|cancel_ticket)/,
  )

  for (const table of ['ticket_comments', 'ticket_work_logs', 'ticket_attachments']) {
    const readPolicy = policyDefinition(`${table}_read`)
    match(readPolicy, /for select to authenticated using/)
    match(readPolicy, /a\.assigned_to = auth\.uid\(\)/)
    doesNotMatch(readPolicy, /a\.is_current/)
  }
})

test('UPDATE ownership takeover is denied on all legacy ticket record tables', () => {
  const sql = normalized(migration)
  const tables = [
    ['ticket_comments', 'author_id'],
    ['ticket_work_logs', 'author_id'],
    ['ticket_attachments', 'uploaded_by'],
  ] as const

  for (const [table, ownerColumn] of tables) {
    const insertPolicy = policyDefinition(`${table}_insert`)
    const deletePolicy = policyDefinition(`${table}_delete`)

    match(sql, new RegExp(`drop policy if exists ${table}_rw on public\\.${table};`))
    match(sql, new RegExp(`drop policy if exists ${table}_update on public\\.${table};`))
    doesNotMatch(sql, new RegExp(`create policy ${table}_[a-z_]+ on public\\.${table} for update`))
    match(sql, new RegExp(`'${table}'`))
    match(insertPolicy, /for insert to authenticated with check/)
    match(insertPolicy, /a\.assigned_to = auth\.uid\(\) and a\.is_current/)
    match(deletePolicy, new RegExp(`${ownerColumn} = auth\\.uid\\(\\)`))
    match(deletePolicy, /public\.is_lead\(\) and public\.has_project_access/)
    doesNotMatch(deletePolicy, /ticket_assignments/)
  }

  match(sql, /revoke update on table public\.%i from public, anon, authenticated/)
  match(sql, /revoke update \(%s\) on table public\.%i from public, anon, authenticated/)
})

test('helper execution is limited to authenticated and service roles', () => {
  const sql = normalized(migration)
  const helpers = [
    ['has_project_access', 'uuid, uuid'],
    ['ticket_project_id', 'uuid'],
    ['can_access_ticket_chat', 'uuid'],
  ] as const

  for (const [name, signature] of helpers) {
    match(
      sql,
      new RegExp(
        `revoke all on function public\\.${name}\\(${signature}\\) from public, anon;`,
      ),
    )
    match(
      sql,
      new RegExp(
        `grant execute on function public\\.${name}\\(${signature}\\) to authenticated, service_role;`,
      ),
    )
  }
})
