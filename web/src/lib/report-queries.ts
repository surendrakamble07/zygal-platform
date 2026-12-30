import { useQuery } from '@tanstack/react-query'
import {
  calculateEmployeeProductivity,
  employeeProductivityDateBoundary,
  fetchAllPages,
  type EmployeeProductivityAvailabilityInterval,
  type EmployeeProductivityMetric,
} from './employee-productivity'
import { jobsSelect, type JoinedJob } from './job-queries'
import { supabase } from './supabase'

export interface JobMasterCsvRow {
  Date: string
  'Call Type': string
  Project: string
  'Project Type': string
  'Branch Code': string
  State: string
  'Longitude / Latitude': string
  'SIM Name': string
  'SIM Card No.': string
  'Link IP': string
  'Link Device MAC ID': string
  'Vault TAM': string
  'Cash Counter TAM': string
  'Main Door TAM': string
  'NGL Main Door': string
  'Call Taken By': string
  'Engineer Name': string
  'Engineer Number': string
  'Site Remark': string
  'Handover Status': string
  'Material Issue': string
  'Final Status': string
}

export const JOB_REPORT_EXPORT_HEADERS: (keyof JobMasterCsvRow)[] = [
  'Date',
  'Call Type',
  'Project',
  'Project Type',
  'Branch Code',
  'State',
  'Longitude / Latitude',
  'SIM Name',
  'SIM Card No.',
  'Link IP',
  'Link Device MAC ID',
  'Vault TAM',
  'Cash Counter TAM',
  'Main Door TAM',
  'NGL Main Door',
  'Call Taken By',
  'Engineer Name',
  'Engineer Number',
  'Site Remark',
  'Handover Status',
  'Material Issue',
  'Final Status',
]

export interface JobReportRow {
  job_no: number
  job_date: string
  call_type: string
  handover_status: string
  final_status: string
  branch_code: string
  branch_name: string | null
  project_name: string
  state: string | null
  engineer_name: string | null
  taken_by_name: string | null
}

export interface ReportFilters {
  dateFrom: string
  dateTo: string
  projectId: string
  stateName: string
  employeeId: string
  finalStatus: string
  branchCode: string
  vendor: string
}

const CSV_ROW_LIMIT = 5000

// One page of job rows for the on-screen table, joined with readable names.
export function useJobReport(filters: ReportFilters, page: number, pageSize: number) {
  return useQuery({
    queryKey: ['report-jobs', filters, page, pageSize],
    queryFn: async () => {
      let q = supabase
        .from('jobs')
        .select(
          `job_no, job_date, call_type, handover_status, final_status,
           site:sites!inner ( branch_code, branch_name, state, project_id, project:projects!inner ( name ) ),
           engineer:engineers${filters.vendor ? '!inner' : ''} ( full_name, vendor ),
           taken_by:profiles!jobs_call_taken_by_fkey ( full_name )`,
          { count: 'exact' },
        )
        .is('deleted_at', null)
        .eq('is_dummy', false)
        .eq('site.is_dummy', false)

      if (filters.dateFrom) q = q.gte('job_date', filters.dateFrom)
      if (filters.dateTo) q = q.lte('job_date', filters.dateTo)
      if (filters.finalStatus) q = q.eq('final_status', filters.finalStatus)
      if (filters.employeeId) q = q.eq('call_taken_by', filters.employeeId)
      if (filters.projectId) q = q.eq('site.project_id', filters.projectId)
      if (filters.stateName) q = q.eq('site.state', filters.stateName)
      if (filters.branchCode.trim()) q = q.ilike('site.branch_code', `*${filters.branchCode.trim()}*`)
      if (filters.vendor === 'In-house') q = q.is('engineer.vendor', null)
      else if (filters.vendor) q = q.ilike('engineer.vendor', filters.vendor)

      const from = page * pageSize
      const { data, count, error } = await q
        .order('job_date', { ascending: false })
        .range(from, from + pageSize - 1)
      if (error) throw error

      const rows: JobReportRow[] = (data ?? []).map((r: any) => ({
        job_no: r.job_no,
        job_date: r.job_date,
        call_type: r.call_type,
        handover_status: r.handover_status,
        final_status: r.final_status,
        branch_code: r.site?.branch_code ?? '-',
        branch_name: r.site?.branch_name ?? null,
        project_name: r.site?.project?.name ?? '-',
        state: r.site?.state ?? null,
        engineer_name: r.engineer?.full_name ?? null,
        taken_by_name: r.taken_by?.full_name ?? null,
      }))
      return { rows, total: count ?? 0 }
    },
  })
}

// CSV exports are capped by default; full report exports can request every matching job.
export async function fetchJobReportForExport(
  filters: ReportFilters,
  includeAllMatchingRows = false,
): Promise<{ rows: JobMasterCsvRow[]; truncated: boolean }> {
  let q = supabase
    .from('jobs')
    .select(jobsSelect({
      includeDevices: false,
      includeMaterials: false,
      includeEngineerInner: !!filters.vendor,
    }))
    .is('deleted_at', null)
    .eq('is_dummy', false)
    .eq('site.is_dummy', false)

  if (filters.dateFrom) q = q.gte('job_date', filters.dateFrom)
  if (filters.dateTo) q = q.lte('job_date', filters.dateTo)
  if (filters.finalStatus) q = q.eq('final_status', filters.finalStatus)
  if (filters.employeeId) q = q.eq('call_taken_by', filters.employeeId)
  if (filters.projectId) q = q.eq('site.project_id', filters.projectId)
  if (filters.stateName) q = q.eq('site.state', filters.stateName)
  if (filters.branchCode.trim()) q = q.ilike('site.branch_code', `*${filters.branchCode.trim()}*`)
  if (filters.vendor === 'In-house') q = q.is('engineer.vendor', null)
  else if (filters.vendor) q = q.ilike('engineer.vendor', filters.vendor)

  const orderedQuery = q
    .order('job_date', { ascending: false })
    .order('job_no', { ascending: false })
  let data: unknown[]
  let truncated = false
  if (includeAllMatchingRows) {
    data = await fetchAllPages((from, to) => orderedQuery.range(from, to))
  } else {
    const result = await orderedQuery.limit(CSV_ROW_LIMIT + 1)
    if (result.error) throw result.error
    const matchingRows = result.data ?? []
    truncated = matchingRows.length > CSV_ROW_LIMIT
    data = matchingRows.slice(0, CSV_ROW_LIMIT)
  }
  const jobs = data as unknown as JoinedJob[]
  const siteIds = [...new Set(jobs.map((job) => job.site?.id).filter((id): id is string => !!id))]
  const jobIds = jobs.map((job) => job.id)

  const [deviceResult, materialResult] = await Promise.all([
    siteIds.length
      ? supabase
        .from('devices')
        .select('site_id, sim_name, sim_number, link_ip, link_mac_id, vault_tam, cash_counter_tam, main_door_tam, ngl_main_door_tam, device_status, deleted_at, created_at')
        .in('site_id', siteIds)
        .eq('device_status', 'Active')
        .is('deleted_at', null)
        .eq('is_dummy', false)
        .order('created_at', { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    jobIds.length
      ? supabase
        .from('material_issues')
        .select('job_id, item, problem, status, created_at')
        .in('job_id', jobIds)
        .order('created_at', { ascending: true })
      : Promise.resolve({ data: [], error: null }),
  ])
  if (deviceResult.error) throw deviceResult.error
  if (materialResult.error) throw materialResult.error

  const devicesBySite = new Map<string, (typeof deviceResult.data)[number]>()
  for (const device of deviceResult.data ?? []) {
    if (!devicesBySite.has(device.site_id)) devicesBySite.set(device.site_id, device)
  }
  const materialsByJob = new Map<string, string[]>()
  for (const material of materialResult.data ?? []) {
    const rows = materialsByJob.get(material.job_id) ?? []
    rows.push(`${material.item}: ${material.problem} (${material.status})`)
    materialsByJob.set(material.job_id, rows)
  }

  const rows: JobMasterCsvRow[] = jobs.map((job) => {
    const site = job.site
    const device = site ? devicesBySite.get(site.id) : undefined
    return {
      Date: job.job_date,
      'Call Type': job.call_type,
      Project: site?.project?.name ?? '',
      'Project Type': site?.project_type?.name ?? '',
      'Branch Code': site?.branch_code ?? '',
      State: site?.state ?? '',
      'Longitude / Latitude': site?.latitude != null && site.longitude != null ? `${site.latitude}, ${site.longitude}` : '',
      'SIM Name': device?.sim_name ?? '',
      'SIM Card No.': device?.sim_number ?? '',
      'Link IP': device?.link_ip ?? '',
      'Link Device MAC ID': device?.link_mac_id ?? '',
      'Vault TAM': device?.vault_tam ?? '',
      'Cash Counter TAM': device?.cash_counter_tam ?? '',
      'Main Door TAM': device?.main_door_tam ?? '',
      'NGL Main Door': device?.ngl_main_door_tam ?? '',
      'Call Taken By': job.taken_by?.full_name ?? '',
      'Engineer Name': job.engineer?.full_name ?? '',
      'Engineer Number': job.engineer?.phone ?? '',
      'Site Remark': job.remark ?? '',
      'Handover Status': job.handover_status,
      'Material Issue': (materialsByJob.get(job.id) ?? []).join('; '),
      'Final Status': job.final_status,
    }
  })
  return { rows, truncated }
}

export interface MaterialReportRow {
  id: string
  job_id: string
  job_no: number
  job_date: string
  branch_code: string
  item: string
  problem: string
  quantity: number
  status: string
}

interface MaterialReportDataRow {
  id: string
  job_id: string
  item: string
  problem: string
  quantity: number
  status: string
  job: {
    job_no: number
    job_date: string
    site: {
      branch_code: string
    }
  }
}

// "All hardware issues for X" — material issues joined back to their job and site.
export function useMaterialReport(filters: Pick<ReportFilters, 'dateFrom' | 'dateTo' | 'stateName' | 'projectId' | 'employeeId'>, pendingOnly: boolean) {
  return useQuery({
    queryKey: ['report-materials', filters, pendingOnly],
    queryFn: () => fetchMaterialReport(filters, pendingOnly),
  })
}

export async function fetchMaterialReport(
  filters: Pick<ReportFilters, 'dateFrom' | 'dateTo' | 'stateName' | 'projectId' | 'employeeId'>,
  pendingOnly: boolean,
): Promise<MaterialReportRow[]> {
  let q = supabase
    .from('material_issues')
    .select(
      `id, job_id, item, problem, quantity, status,
       job:jobs!inner ( job_no, job_date, is_dummy, deleted_at, call_taken_by,
         site:sites!inner ( branch_code, state, project_id, is_dummy ) )`,
    )

  if (pendingOnly) q = q.eq('status', 'Pending')
  q = q.is('job.deleted_at', null).eq('job.is_dummy', false).eq('job.site.is_dummy', false)
  if (filters.dateFrom) q = q.gte('job.job_date', filters.dateFrom)
  if (filters.dateTo) q = q.lte('job.job_date', filters.dateTo)
  if (filters.stateName) q = q.eq('job.site.state', filters.stateName)
  if (filters.projectId) q = q.eq('job.site.project_id', filters.projectId)
  if (filters.employeeId) q = q.eq('job.call_taken_by', filters.employeeId)

  const pageSize = 1000
  const rows: MaterialReportRow[] = []
  let offset = 0

  while (true) {
    const { data, error } = await q
      .order('status', { ascending: false })
      .order('job_id', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + pageSize - 1)
    if (error) throw error

    const page = data ?? []
    for (const r of page as unknown as MaterialReportDataRow[]) {
      rows.push({
        id: r.id,
        job_id: r.job_id,
        job_no: r.job.job_no,
        job_date: r.job.job_date,
        branch_code: r.job.site.branch_code,
        item: r.item,
        problem: r.problem,
        quantity: r.quantity,
        status: r.status,
      })
    }

    if (page.length < pageSize) break
    offset += pageSize
  }

  return rows
}

export interface EngineerStat {
  engineer_id: string | null
  engineer_name: string
  total_jobs: number
  completed_jobs: number
  pending_handover: number
}

// Engineer productivity: counted from the jobs already loaded by the date filter.
// Fine at this company's volume (a few thousand jobs a month); if that grows a lot,
// this would move into a database view instead.
export function useEngineerStats(dateFrom: string, dateTo: string) {
  return useQuery({
    queryKey: ['report-engineer-stats', dateFrom, dateTo],
    queryFn: () => fetchEngineerStats(dateFrom, dateTo),
  })
}

export async function fetchEngineerStats(dateFrom: string, dateTo: string): Promise<EngineerStat[]> {
  let q = supabase
    .from('jobs')
    .select('engineer_id, final_status, handover_status, engineer:engineers ( full_name ), site:sites!inner ( is_dummy )')
    .is('deleted_at', null)
    .eq('is_dummy', false)
    .eq('site.is_dummy', false)
  if (dateFrom) q = q.gte('job_date', dateFrom)
  if (dateTo) q = q.lte('job_date', dateTo)

  const { data, error } = await q.limit(20000)
  if (error) throw error

  const map = new Map<string, EngineerStat>()
  for (const r of (data ?? []) as any[]) {
    const key = r.engineer_id ?? 'unassigned'
    const name = r.engineer?.full_name ?? 'Not assigned'
    if (!map.has(key)) {
      map.set(key, { engineer_id: r.engineer_id, engineer_name: name, total_jobs: 0, completed_jobs: 0, pending_handover: 0 })
    }
    const s = map.get(key)!
    s.total_jobs += 1
    if (r.final_status === 'Completed' || r.final_status === 'Live') s.completed_jobs += 1
    if (r.handover_status === 'Pending') s.pending_handover += 1
  }
  return [...map.values()].sort((a, b) => b.total_jobs - a.total_jobs)
}

export type EmployeeProductivityRow = EmployeeProductivityMetric

export function useEmployeeProductivity(dateFrom: string, dateTo: string) {
  return useQuery({
    queryKey: ['report-employee-productivity', dateFrom, dateTo],
    queryFn: () => fetchEmployeeProductivity(dateFrom, dateTo),
  })
}

export function useMyProductivity(profileId: string | null, dateFrom: string, dateTo: string) {
  return useQuery({
    queryKey: ['report-my-productivity', profileId, dateFrom, dateTo],
    enabled: profileId !== null,
    queryFn: () => {
      if (!profileId) throw new Error('A signed-in profile is required to load personal activity.')
      return fetchEmployeeProductivity(dateFrom, dateTo, profileId)
    },
  })
}

export interface EmployeeTicketProductivityRow {
  profile_id: string
  in_progress: number
  pending_review: number
  reopened: number
  completed_tickets: number
  contribution_weighted_completions: number
}

export function useEmployeeTicketProductivity(profileIds: string[]) {
  const uniqueProfileIds = [...new Set(profileIds)].sort()
  return useQuery({
    queryKey: ['employee-ticket-productivity', uniqueProfileIds],
    enabled: uniqueProfileIds.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('v_employee_ticket_productivity')
        .select('profile_id, in_progress, pending_review, reopened, completed_tickets, contribution_weighted_completions')
        .in('profile_id', uniqueProfileIds)
      if (error) throw error
      return (data ?? []).map((row) => ({
        profile_id: row.profile_id as string,
        in_progress: Number(row.in_progress),
        pending_review: Number(row.pending_review),
        reopened: Number(row.reopened),
        completed_tickets: Number(row.completed_tickets),
        contribution_weighted_completions: Number(row.contribution_weighted_completions),
      })) as EmployeeTicketProductivityRow[]
    },
  })
}

export async function fetchEmployeeProductivity(
  dateFrom: string,
  dateTo: string,
  profileId?: string,
): Promise<EmployeeProductivityRow[]> {
  const [profiles, jobs, history, sessions, availabilityIntervals] = await Promise.all([
    fetchAllPages((from, to) => {
      let query = supabase
        .from('profiles')
        .select('id, full_name, role, is_active')
        .eq('is_dummy', false)
      if (profileId) query = query.eq('id', profileId)
      return query.order('full_name').order('id').range(from, to)
    }),
    fetchAllPages((from, to) => {
      let query = supabase
        .from('jobs')
        .select('id, created_by, created_at, deleted_at, is_dummy, site:sites!inner ( is_dummy )')
        .is('deleted_at', null)
        .eq('is_dummy', false)
        .eq('site.is_dummy', false)
      if (dateFrom) query = query.gte('created_at', employeeProductivityDateBoundary(dateFrom))
      if (dateTo) query = query.lt('created_at', employeeProductivityDateBoundary(dateTo, true))
      if (profileId) query = query.eq('created_by', profileId)
      return query.order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, to)
    }),
    fetchAllPages((from, to) => supabase
      .from('job_status_history')
      .select('id, job_id, field_name, new_value, changed_by, changed_at, job:jobs!inner ( deleted_at, is_dummy, site:sites!inner ( is_dummy ) )')
      .eq('field_name', 'final_status')
      .is('job.deleted_at', null)
      .eq('job.is_dummy', false)
      .eq('job.site.is_dummy', false)
      .order('changed_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, to)),
    fetchAllPages((from, to) => {
      let query = supabase
        .from('user_sessions')
        .select('id, user_id, started_at, ended_at')
      if (dateFrom) query = query.gte('started_at', employeeProductivityDateBoundary(dateFrom))
      if (dateTo) query = query.lt('started_at', employeeProductivityDateBoundary(dateTo, true))
      if (profileId) query = query.eq('user_id', profileId)
      return query.order('started_at', { ascending: false }).order('id', { ascending: false }).range(from, to)
    }),
    fetchAllPages<EmployeeProductivityAvailabilityInterval>((from, to) => {
      let query = supabase
        .from('availability_task_intervals')
        .select('profile_id, started_at, ended_at')
        .not('ended_at', 'is', null)
      if (dateFrom) query = query.gte('started_at', employeeProductivityDateBoundary(dateFrom))
      if (dateTo) query = query.lt('started_at', employeeProductivityDateBoundary(dateTo, true))
      if (profileId) query = query.eq('profile_id', profileId)
      return query.order('started_at', { ascending: false }).order('id').range(from, to)
    }),
  ])

  return calculateEmployeeProductivity(
    profiles,
    jobs,
    history,
    sessions,
    dateFrom,
    dateTo,
    profileId,
    Date.now(),
    availabilityIntervals,
  )
}
