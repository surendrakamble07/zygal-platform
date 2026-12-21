import { deepEqual, doesNotMatch, match } from 'node:assert/strict'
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
const correctionMigrationUrl = new URL(
  '../../../supabase/migrations/20261221111800_harden_ticket_write_authorization.sql',
  import.meta.url,
)
const chatReadMigrationUrl = new URL(
  '../../../supabase/migrations/20261221113200_separate_ticket_chat_read_authorization.sql',
  import.meta.url,
)
const activeStaffFenceMigrationUrl = new URL(
  '../../../supabase/migrations/20261221115200_harden_ticket_active_staff_fences.sql',
  import.meta.url,
)
const storageMigrationUrl = new URL(
  '../../../supabase/migrations/20261215112000_create_ticket_chat_attachments_bucket.sql',
  import.meta.url,
)
const [
  migration,
  readPolicyMigration,
  assignmentMigration,
  correctionMigration,
  chatReadMigration,
  activeStaffFenceMigration,
  storageMigration,
] = await Promise.all([
  readFile(migrationUrl, 'utf8'),
  readFile(readPolicyUrl, 'utf8'),
  readFile(assignmentMigrationUrl, 'utf8'),
  readFile(correctionMigrationUrl, 'utf8'),
  readFile(chatReadMigrationUrl, 'utf8'),
  readFile(activeStaffFenceMigrationUrl, 'utf8'),
  readFile(storageMigrationUrl, 'utf8'),
])

function normalized(sql: string): string {
  return sql.replace(/\s+/g, ' ').toLowerCase()
}

function functionDefinition(name: string, sql = migration): string {
  const definition = sql.match(
    new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\$\\$;`, 'i'),
  )
  if (!definition) throw new Error(`Missing function definition: ${name}`)
  return normalized(definition[0])
}

function policyDefinition(name: string, sql = migration): string {
  const definition = normalized(sql).match(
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

test('historical assignees retain ticket reads while chat writes and lifecycle actions stay restricted', () => {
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

test('historical assignees retain reads but cannot insert or delete ticket records', () => {
  const sql = normalized(migration)
  const correctionSql = normalized(correctionMigration)
  const tables = [
    ['ticket_comments', 'author_id'],
    ['ticket_work_logs', 'author_id'],
    ['ticket_attachments', 'uploaded_by'],
  ] as const

  for (const [table, ownerColumn] of tables) {
    const insertPolicy = policyDefinition(`${table}_insert`)
    const deletePolicy = policyDefinition(`${table}_delete`, correctionMigration)

    match(sql, new RegExp(`drop policy if exists ${table}_rw on public\\.${table};`))
    match(sql, new RegExp(`drop policy if exists ${table}_update on public\\.${table};`))
    doesNotMatch(sql, new RegExp(`create policy ${table}_[a-z_]+ on public\\.${table} for update`))
    match(sql, new RegExp(`'${table}'`))
    match(insertPolicy, /for insert to authenticated with check/)
    match(insertPolicy, /a\.assigned_to = auth\.uid\(\) and a\.is_current/)
    match(
      deletePolicy,
      new RegExp(`${ownerColumn} = auth\\.uid\\(\\) and exists\\s*\\([\\s\\S]*a\\.is_current`),
    )
    match(deletePolicy, /public\.is_lead\(\) and public\.has_project_access/)
    doesNotMatch(
      deletePolicy,
      new RegExp(`${ownerColumn} = auth\\.uid\\(\\) or`),
    )
  }

  match(sql, /revoke update on table public\.%i from public, anon, authenticated/)
  match(sql, /revoke update \(%s\) on table public\.%i from public, anon, authenticated/)
  match(
    correctionSql,
    /grant insert, delete on table public\.ticket_comments, public\.ticket_work_logs, public\.ticket_attachments to authenticated;/,
  )
  match(
    correctionSql,
    /revoke delete on table public\.ticket_messages from public, anon, authenticated;/,
  )
  doesNotMatch(correctionSql, /(?:create|drop) policy .*_(?:read|insert) on public\./)
  doesNotMatch(correctionSql, /create or replace function public\.can_access_ticket_chat/)
})

test('ticket reassignment requires an active staff target and project access', () => {
  const sql = normalized(correctionMigration)
  const definition = functionDefinition('assign_ticket', correctionMigration)

  match(definition, /if auth\.uid\(\) is null or not public\.is_lead\(\) then/)
  match(definition, /if not public\.has_project_access\(auth\.uid\(\), v_project\) then/)
  match(definition, /select full_name, is_active, role::text/)
  match(definition, /if not coalesce\(v_target_active, false\) then/)
  match(definition, /v_target_role not in \('support', 'team_lead', 'admin'\)/)
  match(definition, /public\.profile_has_project_access_internal\(p_employee_id, v_project\)/)
  match(definition, /set is_current = false, unassigned_at = now\(\)/)
  match(definition, /insert into public\.ticket_assignments \(ticket_id, assigned_to\)/)
  match(
    sql,
    /revoke all on function public\.assign_ticket\(uuid, uuid\) from public, anon, service_role;/,
  )
  match(
    sql,
    /grant execute on function public\.assign_ticket\(uuid, uuid\) to authenticated;/,
  )
})

test('historical assignees can read chat but cannot send or change storage writes', () => {
  const sql = normalized(chatReadMigration)
  const readDefinition = functionDefinition('can_read_ticket_chat', chatReadMigration)
  const messageReadPolicy = policyDefinition('ticket_messages_read', chatReadMigration)
  const attachmentReadPolicy = policyDefinition(
    'ticket_chat_attachments_read',
    chatReadMigration,
  )
  const attachmentUploadPolicy = policyDefinition(
    'ticket_chat_attachments_upload',
    storageMigration,
  )
  const attachmentDeletePolicy = policyDefinition(
    'ticket_chat_attachments_delete',
    storageMigration,
  )

  match(readDefinition, /coalesce\(auth\.role\(\) = 'service_role', false\) or public\.is_staff\(\)/)
  match(readDefinition, /from public\.ticket_assignments/)
  match(readDefinition, /a\.assigned_to = auth\.uid\(\)/)
  doesNotMatch(readDefinition, /a\.is_current/)
  match(readDefinition, /public\.is_lead\(\) and public\.has_project_access/)
  match(messageReadPolicy, /for select to authenticated using \(public\.can_read_ticket_chat\(ticket_id\)\)/)
  match(attachmentReadPolicy, /public\.can_read_ticket_chat\(\(storage\.foldername\(name\)\)\[1\]::uuid\)/)
  match(
    sql,
    /grant execute on function public\.can_read_ticket_chat\(uuid\) to authenticated, service_role;/,
  )
  match(
    sql,
    /revoke all on function public\.can_read_ticket_chat\(uuid\) from public, anon;/,
  )
  match(attachmentUploadPolicy, /public\.can_access_ticket_chat/)
  match(attachmentDeletePolicy, /public\.can_access_ticket_chat/)
  doesNotMatch(sql, /(?:create|drop) policy ticket_messages_insert/)
  doesNotMatch(sql, /(?:create|drop) policy ticket_chat_attachments_(?:upload|delete)/)
  doesNotMatch(sql, /create or replace function public\.can_access_ticket_chat/)
})

test('active-staff fences restrict exactly the four remaining ticket tables', () => {
  const sql = normalized(activeStaffFenceMigration)
  const fencedTables = [...sql.matchAll(
    /create policy staff_only_ticket_access on public\.([a-z_]+) as restrictive for all to authenticated using \(public\.is_staff\(\)\) with check \(public\.is_staff\(\)\);/g,
  )].map((matchResult) => matchResult[1])

  deepEqual(fencedTables, [
    'ticket_assignments',
    'ticket_contributors',
    'ticket_reviews',
    'ticket_notifications',
  ])
  doesNotMatch(sql, /(?:drop|alter) policy|alter table|grant |revoke /)
  doesNotMatch(sql, /to service_role/)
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
