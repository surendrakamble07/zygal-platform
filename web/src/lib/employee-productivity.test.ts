import { deepEqual, rejects, strictEqual } from 'node:assert/strict'
import { test } from 'node:test'
import {
  calculateEmployeeProductivity,
  calculateProjectAverageCallTime,
  employeeProductivityDateBoundary,
  fetchAllPages,
  type EmployeeProductivityJob,
  type EmployeeProductivityProfile,
  type EmployeeProductivitySession,
  type EmployeeProductivityStatusChange,
  type EmployeeProductivityAvailabilityInterval,
} from './employee-productivity.ts'

const profiles: EmployeeProductivityProfile[] = [
  { id: 'creator', full_name: 'Creator', role: 'support', is_active: true },
  { id: 'caller', full_name: 'Caller', role: 'support', is_active: true },
  { id: 'changer', full_name: 'Changer', role: 'team_lead', is_active: true },
]

function job(overrides: Partial<EmployeeProductivityJob> = {}): EmployeeProductivityJob {
  return {
    id: 'job-1',
    created_by: 'creator',
    created_at: '2026-12-10T18:30:00.000Z',
    deleted_at: null,
    is_dummy: false,
    site: { is_dummy: false },
    ...overrides,
  }
}

function statusChange(
  overrides: Partial<EmployeeProductivityStatusChange> = {},
): EmployeeProductivityStatusChange {
  return {
    id: 1,
    job_id: 'job-1',
    field_name: 'final_status',
    new_value: 'Completed',
    changed_by: 'changer',
    changed_at: '2026-12-10T18:30:00.000Z',
    job: { deleted_at: null, is_dummy: false, site: { is_dummy: false } },
    ...overrides,
  }
}

function session(overrides: Partial<EmployeeProductivitySession> = {}): EmployeeProductivitySession {
  return {
    id: 'session-1',
    user_id: 'creator',
    started_at: '2026-12-10T18:30:00.000Z',
    ended_at: '2026-12-10T19:30:00.000Z',
    ...overrides,
  }
}

test('attributes Jobs Created to created_by and filters by created_at within Kolkata date boundaries', () => {
  const rows = calculateEmployeeProductivity(
    profiles,
    [
      job({ id: 'included', created_at: '2026-12-10T18:30:00.000Z' }),
      job({ id: 'before', created_at: '2026-12-10T18:29:59.999Z' }),
      job({ id: 'after', created_at: '2026-12-11T18:30:00.000Z' }),
    ],
    [],
    [],
    '2026-12-11',
    '2026-12-11',
  )

  strictEqual(rows.find((row) => row.profile_id === 'creator')?.jobs_created, 1)
  strictEqual(rows.find((row) => row.profile_id === 'caller')?.jobs_created, 0)
})

test('uses the latest final status and attributes Completed / Live to its changer once', () => {
  const rows = calculateEmployeeProductivity(
    profiles,
    [],
    [
      statusChange({ id: 1, new_value: 'WIP', changed_by: 'creator' }),
      statusChange({ id: 2, new_value: 'Live', changed_by: 'changer' }),
      statusChange({ id: 3, new_value: 'Completed', changed_by: 'caller' }),
    ],
    [],
    '',
    '',
  )

  strictEqual(rows.find((row) => row.profile_id === 'caller')?.completed_jobs, 1)
  strictEqual(rows.find((row) => row.profile_id === 'changer')?.completed_jobs, 0)
})

test('does not count an earlier completion when the latest status event is outside the selected period', () => {
  const rows = calculateEmployeeProductivity(
    profiles,
    [],
    [
      statusChange({ id: 1, new_value: 'Completed', changed_by: 'changer', changed_at: '2026-12-11T01:00:00.000Z' }),
      statusChange({ id: 2, new_value: 'WIP', changed_by: 'caller', changed_at: '2026-12-12T01:00:00.000Z' }),
    ],
    [],
    '2026-12-11',
    '2026-12-11',
  )

  strictEqual(rows.find((row) => row.profile_id === 'changer')?.completed_jobs, 0)
  strictEqual(rows.find((row) => row.profile_id === 'caller')?.completed_jobs, 0)
})

test('ignores deleted and dummy jobs when calculating created and current status counts', () => {
  const rows = calculateEmployeeProductivity(
    profiles,
    [
      job({ id: 'deleted', deleted_at: '2026-12-11T00:00:00.000Z' }),
      job({ id: 'dummy-job', is_dummy: true }),
      job({ id: 'dummy-site', site: { is_dummy: true } }),
    ],
    [
      statusChange({
        id: 1,
        job_id: 'deleted',
        job: { deleted_at: '2026-12-11T00:00:00.000Z', is_dummy: false, site: { is_dummy: false } },
      }),
    ],
    [],
    '',
    '',
  )

  strictEqual(rows.find((row) => row.profile_id === 'creator')?.jobs_created, 0)
  strictEqual(rows.find((row) => row.profile_id === 'changer')?.completed_jobs, 0)
})

test('paginates past 20,000 rows without duplicates or omissions', async () => {
  const source = Array.from({ length: 20_123 }, (_, id) => id)
  const rows = await fetchAllPages((from, to) => Promise.resolve({
    data: source.slice(from, to + 1),
    error: null,
  }))

  strictEqual(rows.length, source.length)
  deepEqual(rows, source)
})

test('uses inclusive start and exclusive next-day boundaries in Asia/Kolkata', () => {
  strictEqual(employeeProductivityDateBoundary('2026-12-11'), '2026-12-10T18:30:00.000Z')
  strictEqual(employeeProductivityDateBoundary('2026-12-11', true), '2026-12-11T18:30:00.000Z')
})

test('session date metrics use started_at and Asia/Kolkata calendar days', () => {
  const rows = calculateEmployeeProductivity(
    profiles,
    [],
    [],
    [session({ started_at: '2026-12-10T18:45:00.000Z', ended_at: '2026-12-10T19:45:00.000Z' })],
    '2026-12-11',
    '2026-12-11',
  )

  const creator = rows.find((row) => row.profile_id === 'creator')
  strictEqual(creator?.login_days, 1)
  strictEqual(creator?.active_time, '1h 0m')
})

test('averages only completed availability intervals within the selected date range', () => {
  const intervals: EmployeeProductivityAvailabilityInterval[] = [
    {
      profile_id: 'creator',
      started_at: '2026-12-10T18:40:00.000Z',
      ended_at: '2026-12-10T19:10:00.000Z',
    },
    {
      profile_id: 'creator',
      started_at: '2026-12-10T20:00:00.000Z',
      ended_at: '2026-12-10T20:40:00.000Z',
    },
    {
      profile_id: 'creator',
      started_at: '2026-12-10T21:00:00.000Z',
      ended_at: null,
    },
  ]

  const rows = calculateEmployeeProductivity(
    profiles,
    [],
    [],
    [],
    '2026-12-11',
    '2026-12-11',
    undefined,
    Date.now(),
    intervals,
  )

  strictEqual(rows.find((row) => row.profile_id === 'creator')?.average_call_time, '35m')
})

test('calculates project-specific average call time only for completed matching intervals', () => {
  const intervals: EmployeeProductivityAvailabilityInterval[] = [
    {
      profile_id: 'creator',
      project_id: 'project-a',
      started_at: '2026-12-10T18:40:00.000Z',
      ended_at: '2026-12-10T19:10:00.000Z',
    },
    {
      profile_id: 'creator',
      project_id: 'project-a',
      started_at: '2026-12-10T20:00:00.000Z',
      ended_at: '2026-12-10T20:40:00.000Z',
    },
    {
      profile_id: 'caller',
      project_id: 'project-a',
      started_at: '2026-12-10T20:00:00.000Z',
      ended_at: '2026-12-11T20:00:00.000Z',
    },
    {
      profile_id: 'creator',
      project_id: 'project-b',
      started_at: '2026-12-10T20:00:00.000Z',
      ended_at: '2026-12-11T20:00:00.000Z',
    },
    {
      profile_id: 'creator',
      project_id: null,
      started_at: '2026-12-10T20:00:00.000Z',
      ended_at: '2026-12-11T20:00:00.000Z',
    },
    {
      profile_id: 'creator',
      project_id: 'project-a',
      started_at: '2026-12-10T21:00:00.000Z',
      ended_at: null,
    },
  ]

  strictEqual(
    calculateProjectAverageCallTime(intervals, 'project-a', 'creator'),
    '35m',
  )
  strictEqual(
    calculateProjectAverageCallTime([], 'project-a', 'creator'),
    '0m',
  )
})

test('rejects a failed later page instead of returning accumulated partial rows', async () => {
  let page = 0
  await rejects(
    fetchAllPages<number>((from) => {
      page += 1
      if (from === 2) return Promise.resolve({ data: null, error: new Error('page failed') })
      return Promise.resolve({ data: [from, from + 1], error: null })
    }, 2),
    /page failed/,
  )
  strictEqual(page, 2)
})
