export interface EmployeeProductivityProfile {
  id: string
  full_name: string
  role: string
  is_active: boolean
}

export interface EmployeeProductivityJob {
  id: string
  created_by: string | null
  created_at: string
  deleted_at: string | null
  is_dummy: boolean
  site: { is_dummy: boolean } | { is_dummy: boolean }[] | null
}

export interface EmployeeProductivityStatusChange {
  id: number
  job_id: string
  field_name: string
  new_value: string | null
  changed_by: string | null
  changed_at: string
  job: {
    deleted_at: string | null
    is_dummy: boolean
    site: { is_dummy: boolean } | { is_dummy: boolean }[] | null
  } | {
    deleted_at: string | null
    is_dummy: boolean
    site: { is_dummy: boolean } | { is_dummy: boolean }[] | null
  }[] | null
}

export interface EmployeeProductivitySession {
  id: string
  user_id: string
  started_at: string
  ended_at: string | null
}

export interface EmployeeProductivityAvailabilityInterval {
  profile_id: string
  project_id?: string | null
  started_at: string
  ended_at: string | null
}

export interface EmployeeProductivityMetric {
  profile_id: string
  full_name: string
  role: string
  is_active: boolean
  jobs_created: number
  completed_jobs: number
  active_time: string
  average_call_time: string
  login_days: number
}

interface PageResult<T> {
  data: T[] | null
  error: unknown | null
}

export async function fetchAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<PageResult<T>>,
  pageSize = 1000,
): Promise<T[]> {
  const rows: T[] = []
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await fetchPage(from, from + pageSize - 1)
    if (error) throw error

    const page = data ?? []
    rows.push(...page)
    if (page.length < pageSize) return rows
  }
}

export function employeeProductivityDateBoundary(value: string, addDay = false): string {
  const date = new Date(`${value}T00:00:00+05:30`)
  if (!Number.isFinite(date.getTime())) throw new Error(`Invalid reporting date: ${value}`)
  if (addDay) date.setUTCDate(date.getUTCDate() + 1)
  return date.toISOString()
}

function kolkataDate(value: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(value))
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

function formatActiveTime(milliseconds: number): string {
  const totalMinutes = Math.floor(milliseconds / 60_000)
  return `${Math.floor(totalMinutes / 60)}h ${totalMinutes % 60}m`
}

export function formatAverageCallTime(milliseconds: number, count: number): string {
  if (count === 0) return "0m"
  const averageMinutes = Math.max(0, Math.round(milliseconds / count / 60_000))
  return `${averageMinutes}m`
}

export function calculateProjectAverageCallTime(
  intervals: EmployeeProductivityAvailabilityInterval[],
  projectId: string,
  profileId: string,
): string {
  let milliseconds = 0
  let count = 0

  for (const interval of intervals) {
    if (
      !interval.ended_at
      || interval.project_id !== projectId
      || interval.profile_id !== profileId
    ) continue

    const started = new Date(interval.started_at).getTime()
    const ended = new Date(interval.ended_at).getTime()
    if (!Number.isFinite(started) || !Number.isFinite(ended) || ended < started) continue

    milliseconds += ended - started
    count += 1
  }

  return formatAverageCallTime(milliseconds, count)
}

function isLaterStatusChange(
  candidate: EmployeeProductivityStatusChange,
  current: EmployeeProductivityStatusChange,
): boolean {
  const candidateTime = Date.parse(candidate.changed_at)
  const currentTime = Date.parse(current.changed_at)
  return candidateTime > currentTime
    || (candidateTime === currentTime && candidate.id > current.id)
}

function hasDummySite(site: { is_dummy: boolean } | { is_dummy: boolean }[] | null): boolean {
  if (!site) return true
  return Array.isArray(site) ? site.length === 0 || site.some((row) => row.is_dummy) : site.is_dummy
}

function firstRelation<T>(value: T | T[] | null): T | null {
  return Array.isArray(value) ? value[0] ?? null : value
}

export function calculateEmployeeProductivity(
  profiles: EmployeeProductivityProfile[],
  jobs: EmployeeProductivityJob[],
  history: EmployeeProductivityStatusChange[],
  sessions: EmployeeProductivitySession[],
  dateFrom: string,
  dateTo: string,
  profileId?: string,
  now = Date.now(),
  availabilityIntervals: EmployeeProductivityAvailabilityInterval[] = [],
): EmployeeProductivityMetric[] {
  const startBoundary = dateFrom ? employeeProductivityDateBoundary(dateFrom) : null
  const endBoundary = dateTo ? employeeProductivityDateBoundary(dateTo, true) : null
  const isWithinDateRange = (value: string) =>
    (!startBoundary || value >= startBoundary) && (!endBoundary || value < endBoundary)

  const jobsByProfile = new Map<string, number>()
  for (const job of jobs) {
    if (
      job.deleted_at === null
      && !job.is_dummy
      && !hasDummySite(job.site)
      && job.created_by
      && (!profileId || job.created_by === profileId)
      && isWithinDateRange(job.created_at)
    ) {
      jobsByProfile.set(job.created_by, (jobsByProfile.get(job.created_by) ?? 0) + 1)
    }
  }

  const latestFinalStatusByJob = new Map<string, EmployeeProductivityStatusChange>()
  for (const change of history) {
    const job = firstRelation(change.job)
    if (
      change.field_name !== 'final_status'
      || !job
      || job.deleted_at !== null
      || job.is_dummy
      || hasDummySite(job.site)
    ) continue

    const current = latestFinalStatusByJob.get(change.job_id)
    if (!current || isLaterStatusChange(change, current)) {
      latestFinalStatusByJob.set(change.job_id, change)
    }
  }

  const completedByProfile = new Map<string, Set<string>>()
  for (const [jobId, change] of latestFinalStatusByJob) {
    if (
      change.changed_by
      && (!profileId || change.changed_by === profileId)
      && (change.new_value === 'Completed' || change.new_value === 'Live')
      && isWithinDateRange(change.changed_at)
    ) {
      const completedJobs = completedByProfile.get(change.changed_by) ?? new Set<string>()
      completedJobs.add(jobId)
      completedByProfile.set(change.changed_by, completedJobs)
    }
  }

  const sessionsByProfile = new Map<string, { milliseconds: number; days: Set<string> }>()
  for (const session of sessions) {
    if (
      (profileId && session.user_id !== profileId)
      || !isWithinDateRange(session.started_at)
    ) continue

    const summary = sessionsByProfile.get(session.user_id) ?? { milliseconds: 0, days: new Set<string>() }
    const started = new Date(session.started_at).getTime()
    const ended = session.ended_at ? new Date(session.ended_at).getTime() : now
    summary.milliseconds += Math.max(0, ended - started)
    summary.days.add(kolkataDate(session.started_at))
    sessionsByProfile.set(session.user_id, summary)
  }

  const callTimeByProfile = new Map<string, { milliseconds: number; count: number }>()
  for (const interval of availabilityIntervals) {
    if (
      !interval.ended_at
      || (profileId && interval.profile_id !== profileId)
      || !isWithinDateRange(interval.started_at)
    ) continue
    const started = new Date(interval.started_at).getTime()
    const ended = new Date(interval.ended_at).getTime()
    const duration = Math.max(0, ended - started)
    const summary = callTimeByProfile.get(interval.profile_id) ?? { milliseconds: 0, count: 0 }
    summary.milliseconds += duration
    summary.count += 1
    callTimeByProfile.set(interval.profile_id, summary)
  }

  return profiles
    .filter((profile) => !profileId || profile.id === profileId)
    .map((profile) => {
      const sessionSummary = sessionsByProfile.get(profile.id)
      return {
        profile_id: profile.id,
        full_name: profile.full_name,
        role: profile.role,
        is_active: profile.is_active,
        jobs_created: jobsByProfile.get(profile.id) ?? 0,
        completed_jobs: completedByProfile.get(profile.id)?.size ?? 0,
        active_time: formatActiveTime(sessionSummary?.milliseconds ?? 0),
        average_call_time: formatAverageCallTime(
          callTimeByProfile.get(profile.id)?.milliseconds ?? 0,
          callTimeByProfile.get(profile.id)?.count ?? 0,
        ),
        login_days: sessionSummary?.days.size ?? 0,
      }
    })
    .sort((a, b) => b.jobs_created - a.jobs_created || a.full_name.localeCompare(b.full_name))
}
