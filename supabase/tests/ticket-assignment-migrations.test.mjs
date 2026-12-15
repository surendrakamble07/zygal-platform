import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const migration081730 = readFileSync(
  new URL('../migrations/20261208173000_harden_limited_ticket_access.sql', import.meta.url),
  'utf8',
)
const migration091231 = readFileSync(
  new URL('../migrations/20261209123100_secure_ticket_assignment_authorization.sql', import.meta.url),
  'utf8',
)
const migration110018 = readFileSync(
  new URL('../migrations/20261211001800_secure_ticket_contributions_authorization.sql', import.meta.url),
  'utf8',
)
const ticketsPage = readFileSync(
  new URL('../../web/src/pages/TicketsPage.tsx', import.meta.url),
  'utf8',
)

function assignmentFunction(migration) {
  const start = migration.indexOf('create or replace function public.assign_ticket(')
  assert.notEqual(start, -1, 'assign_ticket definition must exist')
  const end = migration.indexOf('\n$$;', start)
  assert.notEqual(end, -1, 'assign_ticket definition must be complete')
  return migration.slice(start, end)
}

test('both assignment RPCs authorize the caller independently from target eligibility', () => {
  for (const migration of [migration081730, migration091231]) {
    const body = assignmentFunction(migration)

    assert.match(body, /auth\.uid\(\)\s+is null or not public\.is_lead\(\)/i)
    assert.match(body, /public\.has_project_access\(auth\.uid\(\),\s*v_project\)/i)
    assert.match(body, /public\.profile_has_project_access_internal\(p_employee_id,\s*v_project\)/i)
    assert.doesNotMatch(body, /public\.has_project_access\(p_employee_id,/i)
  }
})

test('both assignment RPCs reject missing, inactive, or non-staff targets', () => {
  for (const migration of [migration081730, migration091231]) {
    const body = assignmentFunction(migration)

    assert.match(body, /select full_name,\s*is_active,\s*role::text/i)
    assert.match(body, /if not found then[\s\S]*?Employee not found/i)
    assert.match(body, /if not v_employee_is_active then[\s\S]*?Inactive employees cannot be assigned tickets/i)
    assert.match(body, /v_employee_role not in \('support', 'team_lead', 'admin'\)/i)
  }
})

test('assignment RPC execution remains limited to authenticated users', () => {
  assert.match(
    migration091231,
    /revoke all on function public\.assign_ticket\(uuid, uuid\)\s+from public, anon, service_role;\s+grant execute on function public\.assign_ticket\(uuid, uuid\) to authenticated;/i,
  )
})

test('contribution migration creates the RPC before restricting its grants', () => {
  const functionIndex = migration110018.indexOf('create or replace function public.set_ticket_contributions(')
  const grantIndex = migration110018.indexOf(
    'revoke execute on function public.set_ticket_contributions(uuid, jsonb, text)',
  )

  assert.notEqual(functionIndex, -1)
  assert.ok(grantIndex > functionIndex)
  assert.doesNotMatch(
    migration110018.slice(0, functionIndex),
    /to_regprocedure\('public\.set_ticket_contributions/i,
  )
})

test('assignment candidate query excludes inactive and non-staff profiles', () => {
  const start = ticketsPage.indexOf("queryKey: ['ticket-assignees', projectId]")
  const end = ticketsPage.indexOf('const authorizedProjects =', start)
  const query = ticketsPage.slice(start, end)

  assert.match(query, /\.eq\('is_active', true\)/)
  assert.match(query, /\.in\('role', \['support', 'team_lead', 'admin'\]\)/)
})
