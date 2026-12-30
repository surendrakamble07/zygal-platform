import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

test('legacy availability mutation cannot close intervals or mark Free', () => {
  const layout = readFileSync(
    new URL('../components/Layout.tsx', import.meta.url),
    'utf8',
  )

  const legacyMutationStart = layout.indexOf('const updateAvailability = useMutation')
  const legacyMutationEnd = layout.indexOf(
    'const closeAvailabilityIntervals = useMutation',
    legacyMutationStart,
  )
  assert.notEqual(legacyMutationStart, -1)
  assert.notEqual(legacyMutationEnd, -1)

  const legacyMutation = layout.slice(legacyMutationStart, legacyMutationEnd)
  assert.doesNotMatch(legacyMutation, /status\s*===?\s*["']Free["']/)
  assert.doesNotMatch(legacyMutation, /close_availability_task_intervals/)
  assert.doesNotMatch(legacyMutation, /p_interval_ids/)
  assert.match(legacyMutation, /start_availability_busy/)
})
