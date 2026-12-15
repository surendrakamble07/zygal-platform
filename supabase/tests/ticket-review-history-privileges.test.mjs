import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const migration = readFileSync(
  new URL('../migrations/20261215120500_restrict_ticket_review_writes.sql', import.meta.url),
  'utf8',
)

test('authenticated review history writes are restricted to the review RPCs', () => {
  assert.match(
    migration,
    /REVOKE INSERT ON TABLE public\.ticket_reviews FROM authenticated;/i,
  )
  assert.match(
    migration,
    /DROP POLICY IF EXISTS ticket_reviews_insert ON public\.ticket_reviews;/i,
  )
  assert.doesNotMatch(
    migration,
    /(?:INSERT INTO|UPDATE|DELETE FROM)\s+public\.ticket_reviews/i,
  )
})

test('anonymous execution is removed from the other ticket review RPCs', () => {
  for (const signature of [
    'submit_ticket(uuid)',
    'close_ticket(uuid)',
    'reopen_ticket(uuid, text)',
  ]) {
    const escapedSignature = signature.replace(/[()]/g, '\\$&')
    assert.match(
      migration,
      new RegExp(
        `REVOKE EXECUTE ON FUNCTION public\\.${escapedSignature} FROM PUBLIC, anon;`,
        'i',
      ),
    )
  }
})
