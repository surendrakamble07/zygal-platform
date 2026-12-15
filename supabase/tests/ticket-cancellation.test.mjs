import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const migration = readFileSync(
  new URL('../migrations/20261215111500_add_atomic_ticket_cancellation.sql', import.meta.url),
  'utf8',
)
const ticketDetailPage = readFileSync(
  new URL('../../web/src/pages/TicketDetailPage.tsx', import.meta.url),
  'utf8',
)

function cancellationFunction() {
  const start = migration.indexOf('CREATE OR REPLACE FUNCTION public.cancel_ticket(')
  assert.notEqual(start, -1, 'cancel_ticket definition must exist')
  const end = migration.indexOf('\n$function$;', start)
  assert.notEqual(end, -1, 'cancel_ticket definition must be complete')
  return migration.slice(start, end)
}

test('cancellation RPC is security-definer with a fixed search path and restricted grants', () => {
  assert.match(cancellationFunction(), /SECURITY DEFINER\s+SET search_path = ''/i)
  assert.match(migration, /ALTER FUNCTION public\.cancel_ticket\(uuid, text\) OWNER TO postgres;/i)
  assert.match(
    migration,
    /REVOKE ALL ON FUNCTION public\.cancel_ticket\(uuid, text\) FROM PUBLIC, anon, service_role;/i,
  )
  assert.match(
    migration,
    /GRANT EXECUTE ON FUNCTION public\.cancel_ticket\(uuid, text\) TO authenticated;/i,
  )
  assert.doesNotMatch(migration, /CREATE\s+POLICY|ALTER\s+POLICY|tickets_update/i)
})

test('cancellation requires an authorized lead and rejects invalid requests or states', () => {
  const body = cancellationFunction()

  assert.match(body, /IF auth\.uid\(\) IS NULL THEN\s+RAISE EXCEPTION/i)
  assert.match(body, /IF NOT public\.is_lead\(\) THEN\s+RAISE EXCEPTION/i)
  assert.match(body, /public\.has_project_access\(auth\.uid\(\), v_project_id\)/i)
  assert.match(body, /pg_catalog\.btrim\(p_reason\)\s*=\s*''[\s\S]*?RAISE EXCEPTION/i)
  assert.match(
    body,
    /IF NOT FOUND THEN\s+RAISE EXCEPTION 'Ticket not found or not authorized to cancel'/i,
  )
  assert.match(body, /v_status = 'Approved'::public\.ticket_status[\s\S]*?RAISE EXCEPTION/i)
  assert.match(body, /v_status = 'Cancelled'::public\.ticket_status[\s\S]*?RAISE EXCEPTION/i)
  assert.match(body, /WHERE t\.id = p_ticket_id\s+FOR UPDATE/i)
})

test('ticket update and cancellation review are performed in one exception-propagating RPC', () => {
  const body = cancellationFunction()

  assert.match(
    body,
    /UPDATE public\.tickets[\s\S]*?INSERT INTO public\.ticket_reviews[\s\S]*?VALUES \(p_ticket_id, auth\.uid\(\), 'Cancelled', v_reason\)/i,
  )
  assert.doesNotMatch(body, /\bEXCEPTION\s+WHEN\b/i)
})

test('frontend cancellation uses only the atomic RPC and preserves mutation feedback', () => {
  const start = ticketDetailPage.indexOf('const statusAction = useMutation({')
  const end = ticketDetailPage.indexOf('\n  })', start)
  assert.notEqual(start, -1, 'statusAction mutation must exist')
  assert.notEqual(end, -1, 'statusAction mutation must be complete')
  const mutation = ticketDetailPage.slice(start, end)

  assert.match(mutation, /supabase\.rpc\('cancel_ticket',\s*\{[\s\S]*?p_ticket_id:[\s\S]*?p_reason:/)
  assert.doesNotMatch(mutation, /\.from\(['"](?:ticket_reviews|tickets)['"]\)|\.update\(/)
  assert.match(mutation, /onSuccess:[\s\S]*?toast\.success\('Ticket cancelled\.'\)[\s\S]*?refreshTicket\(\)/)
  assert.match(mutation, /onError:[\s\S]*?toast\.error\(error\.message\)/)
  assert.match(mutation, /onSettled:[\s\S]*?refreshMyTicketNotifications\(\)/)
})
