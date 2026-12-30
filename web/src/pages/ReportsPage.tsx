import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { WorkBook } from 'xlsx'
import { useAuth } from '../auth/auth-context'
import { useProjects, useStates } from '../lib/queries'
import { useEmployees, useFinalStatuses, useSupportEmployees, useVendorTypes } from '../lib/job-queries'
import { fetchProjectDashboard, type ProjectDashboardRow } from '../lib/dashboard-queries'
import {
  fetchEmployeeProductivity,
  fetchJobReportForExport,
  fetchMaterialReport,
  JOB_REPORT_EXPORT_HEADERS,
  useEmployeeTicketProductivity,
  useEmployeeProductivity,
  useJobReport,
  useMaterialReport,
  type ReportFilters,
} from '../lib/report-queries'
import { downloadCsv } from '../lib/csv'
import StatusBadge from '../components/StatusBadge'
import Button from '../components/Button'
import Icon from '../components/Icon'
import PageHeader from '../components/PageHeader'
import Avatar from '../components/Avatar'
import Pagination from '../components/Pagination'
import { TableEmptyState, TableSkeleton } from '../components/TableStates'
import { useToast } from '../components/ToastProvider'
import { handleTabListKeyDown } from '../lib/tablist'

const PAGE_SIZE = 25
const EMPTY_FILTERS: ReportFilters = {
  dateFrom: '',
  dateTo: '',
  projectId: '',
  stateName: '',
  employeeId: '',
  finalStatus: '',
  branchCode: '',
  vendor: '',
}

type Tab = 'jobs' | 'hardware' | 'productivity'
type ReportDateRange = Pick<ReportFilters, 'dateFrom' | 'dateTo'>

function currentMonthRange() {
  const today = new Date()
  const toDateInput = (date: Date) => {
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  }
  return {
    from: toDateInput(new Date(today.getFullYear(), today.getMonth(), 1)),
    to: toDateInput(today),
  }
}

type ReportCell = string | number | boolean | null | undefined

function appendReportSheet(
  xlsx: typeof import('xlsx'),
  workbook: WorkBook,
  name: string,
  title: string,
  subtitle: string,
  headers: readonly string[],
  rows: ReportCell[][],
) {
  const sheet = xlsx.utils.aoa_to_sheet([[title], [subtitle], [], [...headers], ...rows])
  xlsx.utils.book_append_sheet(workbook, sheet, name)
}

function summarizeProjects(rows: ProjectDashboardRow[]) {
  const grouped = new Map<string, {
    project_name: string
    total_sites: number
    live_sites: number
    pending_sites: number
    handover_pending_sites: number
    material_pending_sites: number
  }>()

  for (const row of rows) {
    if (row.total_sites < 1) continue
    let project = grouped.get(row.project_id)
    if (!project) {
      project = {
        project_name: row.project_name,
        total_sites: 0,
        live_sites: 0,
        pending_sites: 0,
        handover_pending_sites: 0,
        material_pending_sites: 0,
      }
      grouped.set(row.project_id, project)
    }
    project.total_sites += row.total_sites
    project.live_sites += row.live_sites
    project.pending_sites += row.pending_sites
    project.handover_pending_sites += row.handover_pending_sites
    project.material_pending_sites += row.material_pending_sites
  }

  return [...grouped.values()].sort(
    (a, b) => b.total_sites - a.total_sites || a.project_name.localeCompare(b.project_name),
  )
}

function formatExportDate(date: Date): string {
  const month = date.toLocaleString('en', { month: 'short' })
  const day = String(date.getDate()).padStart(2, '0')
  const year = date.getFullYear()
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${day}-${month}-${year} ${hours}:${minutes}`
}

function localDateStamp(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

export default function ReportsPage() {
  const [searchParams] = useSearchParams()
  const [tab, setTab] = useState<Tab>(() => {
    const requestedTab = searchParams.get('tab')
    return requestedTab === 'hardware' || requestedTab === 'productivity' ? requestedTab : 'jobs'
  })
  const { profile } = useAuth()
  const toast = useToast()
  const [jobFilters, setJobFilters] = useState<ReportFilters>(() => ({
    ...EMPTY_FILTERS,
    projectId: searchParams.get('projectId') ?? '',
  }))
  const [hardwareDateRange, setHardwareDateRange] = useState<ReportDateRange>(() => ({
    dateFrom: searchParams.get('dateFrom') ?? '',
    dateTo: searchParams.get('dateTo') ?? '',
  }))
  const [productivityDateRange, setProductivityDateRange] = useState<ReportDateRange>(() => {
    const currentMonth = currentMonthRange()
    return { dateFrom: currentMonth.from, dateTo: currentMonth.to }
  })
  const [exporting, setExporting] = useState(false)
  const [exportNote, setExportNote] = useState('')
  const canExport = profile?.role === 'admin' || profile?.role === 'team_lead'
  const exportDateRange = tab === 'jobs'
    ? jobFilters
    : tab === 'hardware' ? hardwareDateRange : productivityDateRange

  async function exportFullReport() {
    if (!profile) {
      toast.error('Could not prepare the full report: your user profile is unavailable.')
      return
    }
    setExporting(true)
    setExportNote('')
    try {
      const hasDateFilter = Boolean(exportDateRange.dateFrom || exportDateRange.dateTo)
      const exportFilters = { ...jobFilters, ...exportDateRange }
      const [projectRows, jobExport, materialRows, employeeRows] = await Promise.all([
        hasDateFilter ? Promise.resolve(null) : fetchProjectDashboard(),
        fetchJobReportForExport(exportFilters, hasDateFilter),
        fetchMaterialReport({
          dateFrom: exportDateRange.dateFrom,
          dateTo: exportDateRange.dateTo,
          projectId: jobFilters.projectId,
          stateName: jobFilters.stateName,
          employeeId: '',
        }, false),
        fetchEmployeeProductivity(exportDateRange.dateFrom, exportDateRange.dateTo),
      ])
      const XLSX = await import('xlsx')
      const exportedAt = formatExportDate(new Date())
      const title = 'ZYGAL Team Operations — Full Report'
      const subtitle = `Exported by ${profile.full_name} on ${exportedAt}`
      const workbook = XLSX.utils.book_new()
      if (projectRows) {
        const summary = summarizeProjects(projectRows)
        const summaryHeaders = ['Project', 'Total Sites', 'Live', 'Pending', 'Handover Pending', 'Material Pending']
        appendReportSheet(XLSX, workbook, 'Summary', title, subtitle, summaryHeaders, summary.map((project) => [
          project.project_name,
          project.total_sites,
          project.live_sites,
          project.pending_sites,
          project.handover_pending_sites,
          project.material_pending_sites,
        ]))
      }
      appendReportSheet(
        XLSX,
        workbook,
        'Job Data',
        title,
        subtitle,
        JOB_REPORT_EXPORT_HEADERS,
        jobExport.rows.map((row) => JOB_REPORT_EXPORT_HEADERS.map((header) => row[header])),
      )
      appendReportSheet(XLSX, workbook, 'Hardware', title, subtitle,
        ['Job #', 'Date', 'Branch', 'Item', 'Problem', 'Quantity', 'Status'],
        materialRows.map((row) => [row.job_no, row.job_date, row.branch_code, row.item, row.problem, row.quantity, row.status]))
      appendReportSheet(XLSX, workbook, 'Productivity', title, subtitle,
        [
          'Full Name',
          'Role',
          'Account Status',
          'Jobs Created (created_at)',
          'Jobs Completed / Live (latest status changed_at)',
          'Active Time (session started_at)',
          'Average Call Time (completed Busy intervals)',
          'Login Days (session started_at, Asia/Kolkata)',
        ],
        employeeRows.map((row) => [
          row.full_name,
          row.role.replace(/_/g, ' '),
          row.is_active ? 'Active' : 'Inactive',
          row.jobs_created,
          row.completed_jobs,
          row.active_time,
          row.average_call_time,
          row.login_days,
        ]))
      XLSX.writeFile(workbook, `zygal-full-report-${localDateStamp(new Date())}.xlsx`)
      toast.success('Full report downloaded.')
      if (jobExport.truncated) {
        setExportNote('The Job Data sheet is limited to the first 5,000 matching rows. Narrow the Job data filters for a complete export.')
      }
    } catch (error) {
      const details = error instanceof Error ? error.message : String(error)
      toast.error(`Could not prepare the full report: ${details}`)
    } finally {
      setExporting(false)
    }
  }

  return (
    <section className="card">
      <PageHeader
        title="Reports"
        description="Review job, hardware, and productivity data."
        actions={canExport && (
          <Button
            type="button"
            variant="secondary"
            icon={<Icon name="download" size={17} />}
            onClick={exportFullReport}
            disabled={exporting}
          >
            {exporting ? 'Preparing report...' : 'Export full report (Excel)'}
          </Button>
        )}
      />
      {exportNote && <div className="banner warn">{exportNote}</div>}
      <div className="tab-row" role="tablist" aria-label="Report views">
        <button
          id="report-tab-jobs"
          type="button"
          role="tab"
          aria-selected={tab === 'jobs'}
          aria-controls="report-panel-jobs"
          tabIndex={tab === 'jobs' ? 0 : -1}
          className={tab === 'jobs' ? 'tab active' : 'tab'}
          onKeyDown={handleTabListKeyDown}
          onClick={() => setTab('jobs')}
        >
          Job data
        </button>
        <button
          id="report-tab-hardware"
          type="button"
          role="tab"
          aria-selected={tab === 'hardware'}
          aria-controls="report-panel-hardware"
          tabIndex={tab === 'hardware' ? 0 : -1}
          className={tab === 'hardware' ? 'tab active' : 'tab'}
          onKeyDown={handleTabListKeyDown}
          onClick={() => setTab('hardware')}
        >
          Hardware
        </button>
        <button
          id="report-tab-productivity"
          type="button"
          role="tab"
          aria-selected={tab === 'productivity'}
          aria-controls="report-panel-productivity"
          tabIndex={tab === 'productivity' ? 0 : -1}
          className={tab === 'productivity' ? 'tab active' : 'tab'}
          onKeyDown={handleTabListKeyDown}
          onClick={() => setTab('productivity')}
        >
          Productivity
        </button>
      </div>

      <div id="report-panel-jobs" role="tabpanel" aria-labelledby="report-tab-jobs" tabIndex={0} hidden={tab !== 'jobs'}>
        {tab === 'jobs' && <JobReportTab filters={jobFilters} onFiltersChange={setJobFilters} />}
      </div>
      <div id="report-panel-hardware" role="tabpanel" aria-labelledby="report-tab-hardware" tabIndex={0} hidden={tab !== 'hardware'}>
        {tab === 'hardware' && (
          <HardwareReportTab dateRange={hardwareDateRange} onDateRangeChange={setHardwareDateRange} />
        )}
      </div>
      <div id="report-panel-productivity" role="tabpanel" aria-labelledby="report-tab-productivity" tabIndex={0} hidden={tab !== 'productivity'}>
        {tab === 'productivity' && (
          <EmployeeProductivityTab dateRange={productivityDateRange} onDateRangeChange={setProductivityDateRange} />
        )}
      </div>
    </section>
  )
}

type JobReportTabProps = {
  filters: ReportFilters
  onFiltersChange: (filters: ReportFilters) => void
}

function JobReportTab({ filters, onFiltersChange }: JobReportTabProps) {
  const projects = useProjects()
  const states = useStates()
  const employees = useEmployees()
  const finalStatuses = useFinalStatuses()
  const vendorTypes = useVendorTypes()

  const [page, setPage] = useState(0)
  const [exporting, setExporting] = useState(false)
  const [exportNote, setExportNote] = useState('')

  const report = useJobReport(filters, page, PAGE_SIZE)
  const rows = report.data?.rows ?? []
  const total = report.data?.total ?? 0
  const first = total === 0 ? 0 : page * PAGE_SIZE + 1
  const last = Math.min((page + 1) * PAGE_SIZE, total)

  function setFilter<K extends keyof ReportFilters>(key: K, value: ReportFilters[K]) {
    onFiltersChange({ ...filters, [key]: value })
    setPage(0)
  }

  async function exportCsv() {
    setExporting(true)
    setExportNote('')
    try {
      const { rows: all, truncated } = await fetchJobReportForExport(filters)
      downloadCsv(`zygal-jobs-${new Date().toISOString().slice(0, 10)}.csv`, all)
      if (truncated) setExportNote('Only the first 5,000 matching rows were exported. Narrow the filters for a complete file.')
    } catch {
      setExportNote('Could not export the report. Please try again.')
    } finally {
      setExporting(false)
    }
  }

  return (
    <>
      <div className="filters">
        <label className="date-field">
          From
          <input type="date" value={filters.dateFrom} onChange={(e) => setFilter('dateFrom', e.target.value)} />
        </label>
        <label className="date-field">
          To
          <input type="date" value={filters.dateTo} onChange={(e) => setFilter('dateTo', e.target.value)} />
        </label>
        <input
          placeholder="Branch code contains..."
          value={filters.branchCode}
          onChange={(e) => setFilter('branchCode', e.target.value)}
        />
        <select value={filters.projectId} onChange={(e) => setFilter('projectId', e.target.value)}>
          <option value="">All projects</option>
          {(projects.data ?? []).map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
        <select value={filters.stateName} onChange={(e) => setFilter('stateName', e.target.value)}>
          <option value="">All states</option>
          {(states.data ?? []).map((s) => (
            <option key={s.name} value={s.name}>{s.name}</option>
          ))}
        </select>
        <select value={filters.employeeId} onChange={(e) => setFilter('employeeId', e.target.value)}>
          <option value="">All employees</option>
          {(employees.data ?? []).map((employee) => (
            <option key={employee.id} value={employee.id}>
              {employee.full_name}{employee.is_active ? '' : ' (Inactive)'}
            </option>
          ))}
        </select>
        <select value={filters.finalStatus} onChange={(e) => setFilter('finalStatus', e.target.value)}>
          <option value="">Any final status</option>
          {(finalStatuses.data ?? []).map((f) => (
            <option key={f.name} value={f.name}>{f.name}</option>
          ))}
        </select>
        <select value={filters.vendor} onChange={(e) => setFilter('vendor', e.target.value)}>
          <option value="">Any vendor</option>
          <option value="In-house">In-house</option>
          {(vendorTypes.data ?? []).map((vendor) => (
            <option key={vendor.name} value={vendor.name}>{vendor.name}</option>
          ))}
        </select>
      </div>

      <div className="head-row">
        <span className="muted small">{total === 0 ? 'No matching records' : `Showing ${first}-${last} of ${total}`}</span>
        <Button
          type="button"
          variant="secondary"
          icon={<Icon name="download" size={17} />}
          onClick={exportCsv}
          disabled={exporting || total === 0}
        >
          {exporting ? 'Preparing CSV...' : 'Export to CSV'}
        </Button>
      </div>
      {exportNote && <div className="banner warn">{exportNote}</div>}
      {report.isError && <div className="banner error">Could not load the report. Please refresh and try again.</div>}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Job #</th><th>Date</th><th>Call type</th><th>Branch</th><th>Project</th>
              <th>State</th><th>Engineer</th><th>Handover</th><th>Final status</th>
            </tr>
          </thead>
          <tbody>
            {report.isLoading && <TableSkeleton columns={9} />}
            {!report.isLoading && rows.length === 0 && <TableEmptyState columns={9} message="No jobs match these filters." />}
            {rows.map((r) => (
              <tr key={r.job_no}>
                <td>#{r.job_no}</td>
                <td>{r.job_date}</td>
                <td>{r.call_type}</td>
                <td>{r.branch_code}</td>
                <td>{r.project_name}</td>
                <td>{r.state ?? '-'}</td>
                <td>{r.engineer_name
                  ? <span className="person-cell"><Avatar name={r.engineer_name} />{r.engineer_name}</span>
                  : 'Not assigned'}</td>
                <td><StatusBadge status={r.handover_status} /></td>
                <td><StatusBadge status={r.final_status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Pagination currentPage={page} totalItems={total} pageSize={PAGE_SIZE} onPageChange={setPage} disabled={report.isFetching} itemLabel="jobs" />
    </>
  )
}

function HardwareReportTab({
  dateRange,
  onDateRangeChange,
}: {
  dateRange: ReportDateRange
  onDateRangeChange: (range: ReportDateRange) => void
}) {
  const [searchParams] = useSearchParams()
  const projects = useProjects()
  const states = useStates()
  const supportEmployees = useSupportEmployees()
  const [projectId, setProjectId] = useState(() => searchParams.get('projectId') ?? '')
  const [employeeId, setEmployeeId] = useState(() => searchParams.get('employeeId') ?? '')
  const [stateName, setStateName] = useState('')
  const [pendingOnly, setPendingOnly] = useState(() => searchParams.get('pending') !== '0')

  const report = useMaterialReport({ ...dateRange, projectId, employeeId, stateName }, pendingOnly)
  const rows = report.data ?? []
  const issueCount = report.isError || report.isLoading || report.isFetching ? null : rows.length
  const totalQuantity = report.isError || report.isLoading || report.isFetching
    ? null
    : rows.reduce((total, row) => total + row.quantity, 0)
  const uniqueJobCount = report.isError || report.isLoading || report.isFetching
    ? null
    : new Set(rows.map((row) => row.job_id)).size

  function exportCsv() {
    const exportRows = rows.map((row) => ({
      'Job #': row.job_no,
      Date: row.job_date,
      Branch: row.branch_code,
      Item: row.item,
      Problem: row.problem,
      Quantity: row.quantity,
      Status: row.status,
    }))
    downloadCsv(`zygal-hardware-${new Date().toISOString().slice(0, 10)}.csv`, exportRows)
  }

  return (
    <>
      <div className="filters">
        <label className="date-field">From<input type="date" value={dateRange.dateFrom} onChange={(e) => {
          onDateRangeChange({ ...dateRange, dateFrom: e.target.value })
        }} /></label>
        <label className="date-field">To<input type="date" value={dateRange.dateTo} onChange={(e) => {
          onDateRangeChange({ ...dateRange, dateTo: e.target.value })
        }} /></label>
        <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          <option value="">All projects</option>
          {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select aria-label="Call Taken By" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
          <option value="">Call Taken By</option>
          {(supportEmployees.data ?? []).map((employee) => (
            <option key={employee.id} value={employee.id}>{employee.full_name}</option>
          ))}
        </select>
        <select value={stateName} onChange={(e) => setStateName(e.target.value)}>
          <option value="">All states</option>
          {(states.data ?? []).map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
        </select>
        <select value={pendingOnly ? 'pending' : 'all'} onChange={(e) => setPendingOnly(e.target.value === 'pending')}>
          <option value="pending">Pending only</option>
          <option value="all">Pending and resolved</option>
        </select>
      </div>

      <div className="head-row">
        <span className="muted small">
          {issueCount === null
            ? '...'
            : `${issueCount} issue${issueCount === 1 ? '' : 's'} · ${totalQuantity} material quantity · ${uniqueJobCount} unique job${uniqueJobCount === 1 ? '' : 's'}`}
        </span>
        <Button
          type="button"
          variant="secondary"
          icon={<Icon name="download" size={17} />}
          disabled={report.isLoading || report.isFetching || report.isError || rows.length === 0}
          onClick={exportCsv}
        >
          Export to CSV
        </Button>
      </div>
      {report.isError && <div className="banner error">Could not load the report. Please refresh and try again.</div>}

      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>Job #</th><th>Date</th><th>Branch</th><th>Item</th><th>Problem</th><th className="numeric">Qty</th><th>Status</th></tr>
          </thead>
          <tbody>
            {report.isLoading && <TableSkeleton columns={7} />}
            {!report.isLoading && !report.isError && rows.length === 0 && <TableEmptyState columns={7} message="No matching material issues." />}
            {!report.isError && rows.map((r) => (
              <tr key={r.id}>
                <td>#{r.job_no}</td><td>{r.job_date}</td><td>{r.branch_code}</td>
                <td>{r.item}</td><td>{r.problem}</td><td className="numeric">{r.quantity}</td><td><StatusBadge status={r.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

function EmployeeProductivityTab({
  dateRange,
  onDateRangeChange,
}: {
  dateRange: ReportDateRange
  onDateRangeChange: (range: ReportDateRange) => void
}) {
  const report = useEmployeeProductivity(dateRange.dateFrom, dateRange.dateTo)
  const rows = report.isError ? [] : report.data ?? []
  const ticketProductivity = useEmployeeTicketProductivity(rows.map((row) => row.profile_id))
  const ticketsByProfile = new Map((ticketProductivity.data ?? []).map((row) => [row.profile_id, row]))

  function exportCsv() {
    const exportRows = rows.map((row) => ({
      'Full Name': row.full_name,
      Role: row.role.replace(/_/g, ' '),
      'Account Status': row.is_active ? 'Active' : 'Inactive',
      'Jobs Created (created_at)': row.jobs_created,
      'Jobs Completed / Live (latest status changed_at)': row.completed_jobs,
      'Tickets In Progress': ticketsByProfile.get(row.profile_id)?.in_progress ?? 0,
      'Tickets Pending Review': ticketsByProfile.get(row.profile_id)?.pending_review ?? 0,
      'Tickets Reopened': ticketsByProfile.get(row.profile_id)?.reopened ?? 0,
      'Completed Tickets': ticketsByProfile.get(row.profile_id)?.completed_tickets ?? 0,
      'Contribution-weighted Completions': ticketsByProfile.get(row.profile_id)?.contribution_weighted_completions ?? 0,
      'Active Time (session started_at)': row.active_time,
      'Average Call Time (completed Busy intervals)': row.average_call_time,
      'Login Days (session started_at, Asia/Kolkata)': row.login_days,
    }))
    downloadCsv(`zygal-employee-productivity-${new Date().toISOString().slice(0, 10)}.csv`, exportRows)
  }

  return (
    <>
      <div className="filters">
        <label className="date-field">From<input type="date" value={dateRange.dateFrom} onChange={(event) => {
          onDateRangeChange({ ...dateRange, dateFrom: event.target.value })
        }} /></label>
        <label className="date-field">To<input type="date" value={dateRange.dateTo} onChange={(event) => {
          onDateRangeChange({ ...dateRange, dateTo: event.target.value })
        }} /></label>
      </div>
      <p className="muted small">
        Date range: Jobs Created uses creation time; Completed / Live uses the latest final-status change; login metrics use session start time (Asia/Kolkata).
      </p>

      <div className="head-row">
        <span className="muted small">
          {report.isError ? 'Unavailable' : report.isLoading ? '...' : `${rows.length} employee${rows.length === 1 ? '' : 's'}`}
        </span>
        <button
          className="secondary"
          disabled={report.isLoading || report.isError || rows.length === 0 || ticketProductivity.isLoading || ticketProductivity.isError}
          onClick={exportCsv}
        >
          Export to CSV
        </button>
      </div>
      {report.isError && <div className="banner error">Could not load employee productivity. Please refresh and try again.</div>}
      {ticketProductivity.isError && (
        <div className="banner error" role="alert">
          Could not load employee ticket productivity: {ticketProductivity.error.message}
        </div>
      )}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Employee</th><th>Role</th><th>Account status</th>
              <th className="numeric">Jobs created</th><th className="numeric">Jobs completed / live</th>
              <th className="numeric">Tickets in progress</th><th className="numeric">Pending review</th>
              <th className="numeric">Reopened</th><th className="numeric">Completed tickets</th>
              <th className="numeric">Contribution-weighted completions</th>
              <th className="numeric">Active time</th><th className="numeric">Average call time</th><th className="numeric">Login days</th>
            </tr>
          </thead>
          <tbody>
            {report.isLoading && <TableSkeleton columns={13} />}
            {!report.isLoading && !report.isError && rows.length === 0 && <TableEmptyState columns={13} message="No employees found." />}
            {!report.isError && rows.map((row) => (
              <tr key={row.profile_id}>
                <td><span className="person-cell"><Avatar name={row.full_name} />{row.full_name}</span></td>
                <td>{row.role.replace(/_/g, ' ')}</td>
                <td><StatusBadge status={row.is_active ? 'Active' : 'Inactive'} /></td>
                <td className="numeric">{row.jobs_created}</td>
                <td className="numeric">{row.completed_jobs}</td>
                <td className="numeric">{ticketProductivity.isLoading ? '...' : ticketsByProfile.get(row.profile_id)?.in_progress ?? 0}</td>
                <td className="numeric">{ticketProductivity.isLoading ? '...' : ticketsByProfile.get(row.profile_id)?.pending_review ?? 0}</td>
                <td className="numeric">{ticketProductivity.isLoading ? '...' : ticketsByProfile.get(row.profile_id)?.reopened ?? 0}</td>
                <td className="numeric">{ticketProductivity.isLoading ? '...' : ticketsByProfile.get(row.profile_id)?.completed_tickets ?? 0}</td>
                <td className="numeric">{ticketProductivity.isLoading ? '...' : ticketsByProfile.get(row.profile_id)?.contribution_weighted_completions ?? 0}</td>
                <td className="numeric">{row.active_time}</td>
                <td className="numeric">{row.average_call_time}</td>
                <td className="numeric">{row.login_days}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
