import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../auth/auth-context'
import { useProjects } from '../lib/queries'
import { jobsSelect, useCallTypes, useFinalStatuses, useHandoverStatuses, useSupportEmployees, useVendorTypes, type JoinedJob } from '../lib/job-queries'
import Icon from '../components/Icon'
import Button from '../components/Button'
import PageHeader from '../components/PageHeader'
import Avatar from '../components/Avatar'
import StatusBadge from '../components/StatusBadge'
import { TestDataBadge, TestDataFilter, TestDataToggle, type DummyFilter } from '../components/TestDataControls'
import Pagination from '../components/Pagination'
import { TableEmptyState, TableSkeleton } from '../components/TableStates'
import type { JobTestingValues } from '../lib/job-testing'
import {
  createDetailNavigationState,
  createPageContext,
  isRecord,
  readPageContext,
  usePersistedPageContext,
} from '../lib/route-context'
import JobForm from './JobForm'
import { useToast } from '../components/ToastProvider'

const PAGE_SIZE = 25
const COLUMN_STORAGE_KEY = 'zygal-jobs-visible-columns'
const LIVE_AND_COMPLETED_FILTER = 'Completed,Live'

interface JobTableRow {
  id: string
  is_dummy: boolean
  job_no: number
  job_date: string
  call_type: string
  project: string | null
  projectType: string | null
  branchCode: string
  branchName: string | null
  state: string | null
  latLong: string | null
  simName: string | null
  simNumber: string | null
  linkIp: string | null
  linkMacId: string | null
  vaultTam: string | null
  cashCounterTam: string | null
  mainDoorTam: string | null
  nglMainDoor: string | null
  takenBy: string | null
  engineerName: string | null
  engineerNumber: string | null
  vendor: string | null
  remark: string | null
  handoverStatus: string
  pendingMaterials: number
  finalStatus: string
  linkPlotted: string | null
  armDisarmSchedule: string | null
  nvrCount: string | null
  ipcCameraCount: string | null
  intrusionPanel: string | null
  assetTracker: string | null
  jioTag: string | null
  jioTagTesting: string | null
  emPanel: string | null
  aiApplied: string | null
  otherDevices: string | null
  broadbandActive: string | null
  backendFilled: string | null
  frTesting: string | null
  ipPanelTesting: string | null
}

type JobTestingRow = { job_id: string } & Partial<
  Record<keyof JobTestingValues, string | null>
>

interface JobColumn {
  id: string
  label: string
  defaultVisible?: boolean
  render: (job: JobTableRow) => ReactNode
}

interface JobListContext {
  page: number
  searchInput: string
  search: string
  projectId: string
  callTakenBy?: string
  callType: string
  handover: string
  finalStatus: string
  vendorType: string
  dateFrom: string
  dateTo: string
  dummyFilter: DummyFilter
}

function isJobListContext(value: unknown): value is JobListContext {
  if (!isRecord(value)) return false
  return typeof value.page === 'number'
    && Number.isInteger(value.page)
    && value.page >= 0
    && typeof value.searchInput === 'string'
    && typeof value.search === 'string'
    && typeof value.projectId === 'string'
    && (value.callTakenBy === undefined || typeof value.callTakenBy === 'string')
    && typeof value.callType === 'string'
    && typeof value.handover === 'string'
    && typeof value.finalStatus === 'string'
    && typeof value.vendorType === 'string'
    && typeof value.dateFrom === 'string'
    && typeof value.dateTo === 'string'
    && (value.dummyFilter === 'real' || value.dummyFilter === 'test' || value.dummyFilter === 'all')
}

const COLUMNS: JobColumn[] = [
  { id: 'jobDate', label: 'Date', defaultVisible: true, render: (j) => j.job_date },
  { id: 'callType', label: 'Call Type', defaultVisible: true, render: (j) => j.call_type },
  { id: 'project', label: 'Project', defaultVisible: true, render: (j) => j.project ?? '-' },
  { id: 'projectType', label: 'Project Type', render: (j) => j.projectType ?? '-' },
  {
    id: 'branchCode',
    label: 'Branch Code',
    defaultVisible: true,
    render: (j) => j.branchName ? `${j.branchCode} — ${j.branchName}` : j.branchCode,
  },
  { id: 'state', label: 'State', defaultVisible: true, render: (j) => j.state ?? '-' },
  { id: 'latLong', label: 'Lat/Long', render: (j) => j.latLong ?? '-' },
  { id: 'simName', label: 'SIM Name', render: (j) => j.simName ?? '-' },
  { id: 'simNumber', label: 'SIM Card No.', render: (j) => j.simNumber ?? '-' },
  { id: 'linkIp', label: 'Link IP', render: (j) => j.linkIp ?? '-' },
  { id: 'linkMacId', label: 'Link Device MAC ID', render: (j) => j.linkMacId ?? '-' },
  { id: 'vaultTam', label: 'Vault TAM', render: (j) => j.vaultTam ?? '-' },
  { id: 'cashCounterTam', label: 'Cash Counter TAM', render: (j) => j.cashCounterTam ?? '-' },
  { id: 'mainDoorTam', label: 'Main Door TAM', render: (j) => j.mainDoorTam ?? '-' },
  { id: 'nglMainDoor', label: 'NGL Main Door', render: (j) => j.nglMainDoor ?? '-' },
  { id: 'takenBy', label: 'Call Taken By', render: (j) => j.takenBy ? <span className="person-cell"><Avatar name={j.takenBy} />{j.takenBy}</span> : '-' },
  { id: 'engineerName', label: 'Engineer Name', defaultVisible: true, render: (j) => j.engineerName ? <span className="person-cell"><Avatar name={j.engineerName} />{j.engineerName}</span> : 'Not assigned' },
  { id: 'engineerNumber', label: 'Engineer Number', render: (j) => j.engineerNumber ?? '-' },
  { id: 'vendor', label: 'Vendor', defaultVisible: true, render: (j) => j.vendor || 'In-house' },
  {
    id: 'remark',
    label: 'Site Remark',
    render: (j) => j.remark ? <span title={j.remark}>{j.remark.length > 40 ? `${j.remark.slice(0, 40)}...` : j.remark}</span> : '-',
  },
  { id: 'handoverStatus', label: 'Handover Status', defaultVisible: true, render: (j) => <StatusBadge status={j.handoverStatus} /> },
  {
    id: 'materialIssue',
    label: 'Material Issue',
    render: (j) => j.pendingMaterials > 0 ? <StatusBadge status={`${j.pendingMaterials} pending`} /> : '-',
  },
  { id: 'finalStatus', label: 'Final Status', defaultVisible: true, render: (j) => <StatusBadge status={j.finalStatus} /> },
  { id: 'linkPlotted', label: 'Link Plotted', render: (j) => j.linkPlotted || '-' },
  { id: 'armDisarmSchedule', label: 'ARM-DISARM Schedule', render: (j) => j.armDisarmSchedule || '-' },
  { id: 'nvrCount', label: 'NVR', render: (j) => j.nvrCount || '-' },
  { id: 'ipcCameraCount', label: 'IPC Vault Room Cameras', render: (j) => j.ipcCameraCount || '-' },
  { id: 'intrusionPanel', label: 'Intrusion Panel', render: (j) => j.intrusionPanel || '-' },
  { id: 'assetTracker', label: 'Asset Tracker', render: (j) => j.assetTracker || '-' },
  { id: 'jioTag', label: 'Jio Tag', render: (j) => j.jioTag || '-' },
  { id: 'jioTagTesting', label: 'Jio Tag Testing', render: (j) => j.jioTagTesting || '-' },
  { id: 'emPanel', label: 'EM Panel', render: (j) => j.emPanel || '-' },
  { id: 'aiApplied', label: 'AI Applied', render: (j) => j.aiApplied || '-' },
  { id: 'otherDevices', label: 'Other Devices', render: (j) => j.otherDevices || '-' },
  { id: 'broadbandActive', label: 'Broadband Active', render: (j) => j.broadbandActive || '-' },
  { id: 'backendFilled', label: 'Backend Filled', render: (j) => j.backendFilled || '-' },
  { id: 'frTesting', label: 'FR Testing', render: (j) => j.frTesting || '-' },
  { id: 'ipPanelTesting', label: 'IP Panel Testing', render: (j) => j.ipPanelTesting || '-' },
]

const DEFAULT_VISIBLE_COLUMNS = COLUMNS.filter((column) => column.defaultVisible).map((column) => column.id)

function initialVisibleColumns(): string[] {
  try {
    const stored = window.localStorage.getItem(COLUMN_STORAGE_KEY)
    if (stored === null) return DEFAULT_VISIBLE_COLUMNS
    const validIds = new Set(COLUMNS.map((column) => column.id))
    return stored.split('|').filter((id) => validIds.has(id))
  } catch {
    return DEFAULT_VISIBLE_COLUMNS
  }
}

function toJobTableRow(
  row: JoinedJob,
  testing: JobTestingRow | undefined,
): JobTableRow {
  const site = row.site
  const activeDevices = (site?.devices ?? []).filter(
    (device) => device.device_status === 'Active' && device.deleted_at === null,
  )
  const device = activeDevices.length === 1 ? activeDevices[0] : null
  const pendingMaterials = (row.material_issues ?? []).filter((issue) => issue.status === 'Pending').length
  return {
    id: row.id,
    is_dummy: row.is_dummy,
    job_no: row.job_no,
    job_date: row.job_date,
    call_type: row.call_type,
    project: site?.project?.name ?? null,
    projectType: site?.project_type?.name ?? null,
    branchCode: site?.branch_code ?? '-',
    branchName: site?.branch_name ?? null,
    state: site?.state ?? null,
    latLong: site?.latitude != null && site.longitude != null ? `${site.latitude}, ${site.longitude}` : null,
    simName: device?.sim_name ?? null,
    simNumber: device?.sim_number ?? null,
    linkIp: device?.link_ip ?? null,
    linkMacId: device?.link_mac_id ?? null,
    vaultTam: device?.vault_tam ?? null,
    cashCounterTam: device?.cash_counter_tam ?? null,
    mainDoorTam: device?.main_door_tam ?? null,
    nglMainDoor: device?.ngl_main_door_tam ?? null,
    takenBy: row.taken_by?.full_name ?? null,
    engineerName: row.engineer?.full_name ?? null,
    engineerNumber: row.engineer?.phone ?? null,
    vendor: row.engineer?.vendor ?? null,
    remark: row.remark,
    handoverStatus: row.handover_status,
    pendingMaterials,
    finalStatus: row.final_status,
    linkPlotted: testing?.link_plotted ?? null,
    armDisarmSchedule: testing?.arm_disarm_schedule ?? null,
    nvrCount: testing?.nvr_count ?? null,
    ipcCameraCount: testing?.ipc_camera_count ?? null,
    intrusionPanel: testing?.intrusion_panel ?? null,
    assetTracker: testing?.asset_tracker ?? null,
    jioTag: testing?.jio_tag ?? null,
    jioTagTesting: testing?.jio_tag_testing ?? null,
    emPanel: testing?.em_panel ?? null,
    aiApplied: testing?.ai_applied ?? null,
    otherDevices: testing?.other_devices ?? null,
    broadbandActive: testing?.broadband_active ?? null,
    backendFilled: testing?.backend_filled ?? null,
    frTesting: testing?.fr_testing ?? null,
    ipPanelTesting: testing?.ip_panel_testing ?? null,
  }
}

export default function JobsPage() {
  const { profile } = useAuth()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const toast = useToast()
  const restoredContext = readPageContext(location.state, 'jobs', isJobListContext)
  const isAdmin = profile?.role === 'admin'
  const canFilterByEmployee = profile?.role === 'admin' || profile?.role === 'team_lead'
  const isSupport = profile?.role === 'support'
  const queryClient = useQueryClient()
  const projects = useProjects()
  const callTypes = useCallTypes()
  const handoverStatuses = useHandoverStatuses()
  const finalStatuses = useFinalStatuses()
  const vendorTypes = useVendorTypes()
  const supportEmployees = useSupportEmployees(canFilterByEmployee)

  const [page, setPage] = useState(() => restoredContext?.page ?? 0)
  const [searchInput, setSearchInput] = useState(() => restoredContext?.searchInput ?? '')
  const [search, setSearch] = useState(() => restoredContext?.search ?? '')
  const [projectId, setProjectId] = useState(() => restoredContext?.projectId ?? searchParams.get('projectId') ?? '')
  const [callTakenBy, setCallTakenBy] = useState(() => restoredContext?.callTakenBy ?? '')
  const [callType, setCallType] = useState(() => restoredContext?.callType ?? '')
  const [handover, setHandover] = useState(() => restoredContext?.handover ?? searchParams.get('handover') ?? '')
  const [finalStatus, setFinalStatus] = useState(() => restoredContext?.finalStatus ?? searchParams.get('finalStatus') ?? '')
  const [vendorType, setVendorType] = useState(() => restoredContext?.vendorType ?? '')
  const [dateFrom, setDateFrom] = useState(() => restoredContext?.dateFrom ?? searchParams.get('dateFrom') ?? '')
  const [dateTo, setDateTo] = useState(() => restoredContext?.dateTo ?? searchParams.get('dateTo') ?? '')
  const [dummyFilter, setDummyFilter] = useState<DummyFilter>(() => restoredContext?.dummyFilter ?? 'real')
  const previousSearchInput = useRef(searchInput)
  const [adding, setAdding] = useState(false)
  const [columnsOpen, setColumnsOpen] = useState(false)
  const [visibleColumns, setVisibleColumns] = useState<string[]>(initialVisibleColumns)
  const [columnPreferenceError, setColumnPreferenceError] = useState(false)
  const selectedCallTakenBy = isSupport
    ? callTakenBy === 'mine' ? profile?.id ?? '' : ''
    : canFilterByEmployee ? callTakenBy : ''

  const toggleTestData = useMutation({
    mutationFn: async ({ id, is_dummy }: { id: string; is_dummy: boolean }) => {
      const { error } = await supabase.from('jobs').update({ is_dummy }).eq('id', id)
      if (error) throw error
    },
    onSuccess: (_data, variables) => {
      toast.success(variables.is_dummy ? 'Job marked as test data.' : 'Job removed from test data.')
      void queryClient.invalidateQueries({ queryKey: ['jobs'] })
    },
    onError: (error: Error) => toast.error(error.message),
  })

  useEffect(() => {
    if (previousSearchInput.current === searchInput) return
    previousSearchInput.current = searchInput
    const t = window.setTimeout(() => {
      setSearch(searchInput.trim())
      setPage(0)
    }, 350)
    return () => window.clearTimeout(t)
  }, [searchInput])

  const jobs = useQuery({
    queryKey: ['jobs', { page, search, projectId, callTakenBy: selectedCallTakenBy, callType, handover, finalStatus, vendorType, dateFrom, dateTo, dummyFilter, isAdmin }],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      let q = supabase
        .from('jobs')
        .select(jobsSelect(), { count: 'exact' })
        .is('deleted_at', null)

      if (callType) q = q.eq('call_type', callType)
      if (projectId) q = q.eq('site.project_id', projectId)
      if (selectedCallTakenBy) q = q.eq('call_taken_by', selectedCallTakenBy)
      if (handover) q = q.eq('handover_status', handover)
      if (finalStatus === LIVE_AND_COMPLETED_FILTER) q = q.in('final_status', ['Completed', 'Live'])
      else if (finalStatus) q = q.eq('final_status', finalStatus)
      if (dateFrom) q = q.gte('job_date', dateFrom)
      if (dateTo) q = q.lte('job_date', dateTo)
      if (isAdmin && dummyFilter !== 'all') q = q.eq('is_dummy', dummyFilter === 'test')
      if (vendorType === 'In-house') q = q.is('engineer.vendor', null)
      else if (vendorType) q = q.ilike('engineer.vendor', vendorType)

      const clean = search.replace(/[,()*%\\"]/g, ' ').trim()
      if (clean) {
        q = q.or(`branch_code.ilike.*${clean}*,branch_name.ilike.*${clean}*`, { referencedTable: 'site' })
      }

      const from = page * PAGE_SIZE
      const { data, count, error } = await q
        .order('job_date', { ascending: false })
        .order('job_no', { ascending: false })
        .range(from, from + PAGE_SIZE - 1)
      if (error) throw error

      const jobsForPage = (data ?? []) as unknown as JoinedJob[]
      const testingByJob = new Map<string, JobTestingRow>()
      const jobIds = jobsForPage.map((row) => row.id)
      if (jobIds.length > 0) {
        const { data: testingRows, error: testingError } = await supabase
          .from('job_testing_details')
          .select(
            'job_id, link_plotted, arm_disarm_schedule, nvr_count, ipc_camera_count, intrusion_panel, asset_tracker, jio_tag, jio_tag_testing, em_panel, ai_applied, other_devices, broadband_active, backend_filled, fr_testing, ip_panel_testing',
          )
          .in('job_id', jobIds)
        if (testingError) throw testingError
        for (const testingRow of (testingRows ?? []) as unknown as JobTestingRow[]) {
          testingByJob.set(testingRow.job_id, testingRow)
        }
      }

      const rows = jobsForPage.map((row) =>
        toJobTableRow(row, testingByJob.get(row.id)),
      )
      return { rows, total: count ?? 0 }
    },
  })

  const rows = jobs.data?.rows ?? []
  const total = jobs.data?.total ?? 0
  const shownColumns = COLUMNS.filter((column) => visibleColumns.includes(column.id))
  const jobListContext = useMemo(
    () => createPageContext('jobs', {
      page,
      searchInput,
      search,
      projectId,
      callTakenBy,
      callType,
      handover,
      finalStatus,
      vendorType,
      dateFrom,
      dateTo,
      dummyFilter,
    }),
    [page, searchInput, search, projectId, callTakenBy, callType, handover, finalStatus, vendorType, dateFrom, dateTo, dummyFilter],
  )
  usePersistedPageContext(jobListContext)

  function toggleColumn(columnId: string) {
    const next = visibleColumns.includes(columnId)
      ? visibleColumns.filter((id) => id !== columnId)
      : [...visibleColumns, columnId]
    setVisibleColumns(next)
    try {
      window.localStorage.setItem(COLUMN_STORAGE_KEY, next.join('|'))
      setColumnPreferenceError(false)
    } catch {
      setColumnPreferenceError(true)
    }
  }

  return (
    <>
      <section className="card">
        <PageHeader
          title="Jobs"
          description="Review field work and manage job progress."
          actions={
            <>
              <div className="column-picker">
                <button
                  type="button"
                  className="secondary"
                  aria-expanded={columnsOpen}
                  aria-controls="jobs-column-options"
                  onClick={() => setColumnsOpen((open) => !open)}
                >
                  Columns
                </button>
                {columnsOpen && (
                  <div className="column-options" id="jobs-column-options">
                    {COLUMNS.map((column) => (
                      <label key={column.id} className="column-option">
                        <input
                          type="checkbox"
                          checked={visibleColumns.includes(column.id)}
                          onChange={() => toggleColumn(column.id)}
                        />
                        {column.label}
                      </label>
                    ))}
                  </div>
                )}
              </div>
              <Button type="button" icon={<Icon name="plus" size={17} />} onClick={() => setAdding(true)}>
                New job
              </Button>
            </>
          }
        />

        {columnPreferenceError && (
          <div className="banner warn" role="status">Column choices could not be saved in this browser.</div>
        )}

        <div className="filters">
          <input
            type="search"
            placeholder="Search site branch code or name"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
          <select value={callType} onChange={(e) => { setCallType(e.target.value); setPage(0) }}>
            <option value="">All call types</option>
            {callTypes.data?.map((c) => (
              <option key={c.name} value={c.name}>{c.name}</option>
            ))}
          </select>
          <select value={projectId} onChange={(e) => { setProjectId(e.target.value); setPage(0) }}>
            <option value="">All projects</option>
            {(projects.data ?? []).map((project) => (
              <option key={project.id} value={project.id}>{project.name}</option>
            ))}
          </select>
          {(isSupport || canFilterByEmployee) && (
            <label className="date-field">
              Call Taken By
              <select
                aria-label="Call Taken By"
                value={callTakenBy}
                onChange={(e) => { setCallTakenBy(e.target.value); setPage(0) }}
              >
                <option value="">All Jobs</option>
                {isSupport
                  ? <option value="mine">My Jobs</option>
                  : (supportEmployees.data ?? []).map((employee) => (
                    <option key={employee.id} value={employee.id}>{employee.full_name}</option>
                  ))}
              </select>
            </label>
          )}
          {isAdmin && (
            <TestDataFilter
              value={dummyFilter}
              onChange={(value) => {
                setDummyFilter(value)
                setPage(0)
              }}
            />
          )}
          <select value={handover} onChange={(e) => { setHandover(e.target.value); setPage(0) }}>
            <option value="">Any handover</option>
            {handoverStatuses.data?.map((h) => (
              <option key={h.name} value={h.name}>{h.name}</option>
            ))}
          </select>
          <select value={finalStatus} onChange={(e) => { setFinalStatus(e.target.value); setPage(0) }}>
            <option value="">Any final status</option>
            <option value={LIVE_AND_COMPLETED_FILTER}>Live + Completed</option>
            {finalStatuses.data?.map((f) => (
              <option key={f.name} value={f.name}>{f.name}</option>
            ))}
          </select>
          <select value={vendorType} onChange={(e) => { setVendorType(e.target.value); setPage(0) }}>
            <option value="">Any vendor</option>
            <option value="In-house">In-house</option>
            {vendorTypes.data?.map((v) => (
              <option key={v.name} value={v.name}>{v.name}</option>
            ))}
          </select>
          <label className="date-field">
            From
            <input type="date" value={dateFrom} onChange={(e) => { setDateFrom(e.target.value); setPage(0) }} />
          </label>
          <label className="date-field">
            To
            <input type="date" value={dateTo} onChange={(e) => { setDateTo(e.target.value); setPage(0) }} />
          </label>
        </div>

        {canFilterByEmployee && supportEmployees.isError && (
          <div className="banner error">Could not load Support Employee filter options.</div>
        )}
        {jobs.isError && <div className="banner error">Could not load jobs. Please refresh and try again.</div>}

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th
                  aria-label="Job number: permanent unique reference, not a continuous count"
                  title="Permanent unique reference, not a continuous count. Gaps can remain after deleted test jobs or failed inserts."
                >
                  Job # (ID)
                </th>
                {shownColumns.map((column) => <th key={column.id}>{column.label}</th>)}
                {isAdmin && <th>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {jobs.isLoading && <TableSkeleton columns={shownColumns.length + 1 + Number(isAdmin)} />}
              {!jobs.isLoading && rows.length === 0 && (
                <TableEmptyState
                  columns={shownColumns.length + 1 + Number(isAdmin)}
                  message="No jobs match these filters."
                  action={<button onClick={() => setAdding(true)}><Icon name="plus" size={16} />Create a job</button>}
                />
              )}
              {rows.map((job) => (
                <tr key={job.id}>
                  <td>
                    <Link
                      className="icon-action table-link"
                      aria-label={`View job ${job.job_no}`}
                      to={`/jobs/${job.id}`}
                      state={createDetailNavigationState(location, jobListContext)}
                    >
                      <Icon name="view" size={16} />#{job.job_no}
                    </Link>
                    {job.is_dummy && <TestDataBadge />}
                  </td>
                  {shownColumns.map((column) => (
                    <td key={column.id}>{column.render(job)}</td>
                  ))}
                  {isAdmin && (
                    <td className="row-actions">
                      <TestDataToggle
                        checked={job.is_dummy}
                        disabled={toggleTestData.isPending}
                        itemName={`job ${job.job_no}`}
                        onChange={(is_dummy) => toggleTestData.mutate({ id: job.id, is_dummy })}
                      />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <Pagination currentPage={page} totalItems={total} pageSize={PAGE_SIZE} onPageChange={setPage} disabled={jobs.isFetching} itemLabel="jobs" />
      </section>

      {adding && <JobForm job={null} onClose={() => setAdding(false)} />}
    </>
  )
}
