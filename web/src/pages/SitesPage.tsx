import { useEffect, useMemo, useRef, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useProjects, useProjectTypes, useStates } from '../lib/queries'
import { useAuth } from '../auth/auth-context'
import type { Site } from '../lib/types'
import Icon from '../components/Icon'
import Button from '../components/Button'
import ActionMenu from '../components/ActionMenu'
import PageHeader from '../components/PageHeader'
import StatusBadge from '../components/StatusBadge'
import { TestDataBadge, TestDataFilter, TestDataToggle, type DummyFilter } from '../components/TestDataControls'
import Pagination from '../components/Pagination'
import { TableEmptyState, TableSkeleton } from '../components/TableStates'
import SiteImportPreview, {
  type SiteImportIssue,
  type SiteImportPreviewRow,
  type SiteImportResult,
} from '../components/SiteImportPreview'
import { matchReference } from '../lib/import/referenceMatcher.ts'
import {
  isSiteImportRowImportable,
  resolveSiteImportState,
} from '../lib/import/resolveSiteImportState.ts'
import { STATE_ALIASES } from '../lib/import/stateAliases.ts'
import {
  createDetailNavigationState,
  createPageContext,
  isRecord,
  readPageContext,
  usePersistedPageContext,
} from '../lib/route-context'
import SiteForm from './SiteForm'
import { useToast } from '../components/ToastProvider'

const PAGE_SIZE = 25
const MAX_UPLOAD_BYTES = 55 * 1024 * 1024
const REQUIRED_SITE_HEADERS = ['Project Name', 'Branch Code', 'Branch Name', 'State'] as const
const SITE_EXPORT_HEADERS = [
  'Site ID',
  'Project',
  'Branch Code',
  'Branch Name',
  'Project Type',
  'State',
  'Latitude',
  'Longitude',
  'Status',
  'Test Data',
]

function uniqueSheetName(projectName: string, usedNames: Set<string>): string {
  const base = [...projectName]
    .map((character) =>
      '[]:*?/\\'.includes(character) || character.charCodeAt(0) < 32
        ? ' '
        : character,
    )
    .join('')
    .replace(/^'+|'+$/g, '')
    .trim()
    .slice(0, 31) || 'Project'
  let name = base
  let suffix = 2
  while (usedNames.has(name.toLocaleLowerCase())) {
    const ending = ` (${suffix})`
    name = `${base.slice(0, 31 - ending.length)}${ending}`
    suffix += 1
  }
  usedNames.add(name.toLocaleLowerCase())
  return name
}

interface SiteImportRow extends SiteImportPreviewRow {
  projectId: string
  branchName: string
}

interface SiteImportPreviewData {
  fileName: string
  totalRows: number
  validRows: number
  rows: SiteImportRow[]
  issues: SiteImportIssue[]
  result: SiteImportResult | null
}

interface SiteListContext {
  page: number
  searchInput: string
  search: string
  projectId: string
  stateName: string
  status: string
  dummyFilter: DummyFilter
}

function isSiteListContext(value: unknown): value is SiteListContext {
  if (!isRecord(value)) return false
  return typeof value.page === 'number'
    && Number.isInteger(value.page)
    && value.page >= 0
    && typeof value.searchInput === 'string'
    && typeof value.search === 'string'
    && typeof value.projectId === 'string'
    && typeof value.stateName === 'string'
    && typeof value.status === 'string'
    && (value.dummyFilter === 'real' || value.dummyFilter === 'test' || value.dummyFilter === 'all')
}

function getImportErrorCode(error: unknown): string | null {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
  ) {
    return error.code
  }
  return null
}

function getImportErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    return error.message
  }
  return 'Unknown database error.'
}

async function fetchExistingSiteKeys(projectIds: string[]): Promise<Set<string>> {
  const existingKeys = new Set<string>()
  if (projectIds.length === 0) return existingKeys

  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase
      .from('sites')
      .select('project_id, branch_code')
      .in('project_id', projectIds)
      .range(offset, offset + 999)
    if (error) throw error
    for (const site of data ?? []) {
      existingKeys.add(`${site.project_id}\u0000${site.branch_code}`)
    }
    if (!data || data.length < 1000) break
  }

  return existingKeys
}

export default function SitesPage() {
  const { profile } = useAuth()
  const queryClient = useQueryClient()
  const toast = useToast()
  const location = useLocation()
  const restoredContext = readPageContext(location.state, 'sites', isSiteListContext)
  const projects = useProjects()
  const types = useProjectTypes()
  const states = useStates()
  const isAdmin = profile?.role === 'admin'

  const [page, setPage] = useState(() => restoredContext?.page ?? 0)
  const [searchInput, setSearchInput] = useState(() => restoredContext?.searchInput ?? '')
  const [search, setSearch] = useState(() => restoredContext?.search ?? '')
  const [projectId, setProjectId] = useState(() => restoredContext?.projectId ?? '')
  const [stateName, setStateName] = useState(() => restoredContext?.stateName ?? '')
  const [status, setStatus] = useState(() => restoredContext?.status ?? '')
  const [dummyFilter, setDummyFilter] = useState<DummyFilter>(() => restoredContext?.dummyFilter ?? 'real')
  const previousSearchInput = useRef(searchInput)
  const [editing, setEditing] = useState<Site | null>(null)
  const [adding, setAdding] = useState(false)
  const [preparingPreview, setPreparingPreview] = useState(false)
  const [importingSites, setImportingSites] = useState(false)
  const [exportingSites, setExportingSites] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [siteImportPreview, setSiteImportPreview] = useState<SiteImportPreviewData | null>(null)
  const siteUploadInput = useRef<HTMLInputElement>(null)
  const siteImportInProgress = useRef(false)
  const importCompleted = Boolean(siteImportPreview?.result)
  const siteListContext = useMemo(
    () => createPageContext('sites', {
      page,
      searchInput,
      search,
      projectId,
      stateName,
      status,
      dummyFilter,
    }),
    [page, searchInput, search, projectId, stateName, status, dummyFilter],
  )
  usePersistedPageContext(siteListContext)

  const toggleTestData = useMutation({
    mutationFn: async ({ id, is_dummy }: { id: string; is_dummy: boolean }) => {
      const { error } = await supabase.from('sites').update({ is_dummy }).eq('id', id)
      if (error) throw error
    },
    onSuccess: (_data, variables) => {
      toast.success(variables.is_dummy ? 'Site marked as test data.' : 'Site removed from test data.')
      void queryClient.invalidateQueries({ queryKey: ['sites'] })
    },
    onError: (error: Error) => toast.error(error.message),
  })

  async function downloadSiteTemplate() {
    setUploadError('')
    try {
      const XLSX = await import('xlsx')
      const workbook = XLSX.utils.book_new()
      const worksheet = XLSX.utils.aoa_to_sheet([[...REQUIRED_SITE_HEADERS]])
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Sites')
      XLSX.writeFile(workbook, 'zygal-sites-template.xlsx')
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : 'Could not create the Excel template.')
    }
  }

  async function downloadSitesByProject() {
    setExportingSites(true)
    try {
      if (projects.isError) throw new Error('Could not load projects for the export.')
      if (types.isError) throw new Error('Could not load project types for the export.')
      if (!projects.data || !types.data) {
        throw new Error('Wait for project data to finish loading, then try again.')
      }

      const allSites: Site[] = []
      for (let offset = 0; ; offset += 1000) {
        let query = supabase
          .from('sites')
          .select('id, project_id, project_type_id, branch_code, branch_name, state, latitude, longitude, status, is_dummy')
          .is('deleted_at', null)
        if (isAdmin && dummyFilter !== 'all') {
          query = query.eq('is_dummy', dummyFilter === 'test')
        }
        const { data, error } = await query
          .order('project_id')
          .order('branch_code')
          .range(offset, offset + 999)
        if (error) throw error
        allSites.push(...((data ?? []) as Site[]))
        if (!data || data.length < 1000) break
      }

      const projectNames = new Map(projects.data.map((project) => [project.id, project.name]))
      const typeNames = new Map(types.data.map((type) => [type.id, type.name]))
      const rowsByProject = new Map<string, (string | number)[][]>()
      for (const project of projects.data) rowsByProject.set(project.id, [])

      for (const site of allSites) {
        const projectName = projectNames.get(site.project_id) ?? 'Unknown project'
        if (!rowsByProject.has(site.project_id)) {
          projectNames.set(site.project_id, projectName)
          rowsByProject.set(site.project_id, [])
        }
        const projectRows = rowsByProject.get(site.project_id) ?? []
        projectRows.push([
          site.id,
          projectName,
          site.branch_code,
          site.branch_name ?? '',
          site.project_type_id ? typeNames.get(site.project_type_id) ?? '' : '',
          site.state ?? '',
          site.latitude ?? '',
          site.longitude ?? '',
          site.status,
          site.is_dummy ? 'Yes' : 'No',
        ])
        rowsByProject.set(site.project_id, projectRows)
      }

      const XLSX = await import('xlsx')
      const workbook = XLSX.utils.book_new()
      const usedNames = new Set<string>()
      for (const [projectId, rows] of rowsByProject) {
        const worksheet = XLSX.utils.aoa_to_sheet([SITE_EXPORT_HEADERS, ...rows])
        worksheet['!cols'] = [
          { wch: 38 },
          { wch: 24 },
          { wch: 22 },
          { wch: 28 },
          { wch: 22 },
          { wch: 18 },
          { wch: 14 },
          { wch: 14 },
          { wch: 14 },
          { wch: 12 },
        ]
        if (worksheet['!ref']) worksheet['!autofilter'] = { ref: worksheet['!ref'] }
        XLSX.utils.book_append_sheet(
          workbook,
          worksheet,
          uniqueSheetName(projectNames.get(projectId) ?? 'Unknown project', usedNames),
        )
      }

      if (workbook.SheetNames.length === 0) {
        XLSX.utils.book_append_sheet(
          workbook,
          XLSX.utils.aoa_to_sheet([SITE_EXPORT_HEADERS]),
          'Sites',
        )
      }
      XLSX.writeFile(
        workbook,
        `zygal-sites-by-project-${new Date().toISOString().slice(0, 10)}.xlsx`,
      )
      toast.success(`Downloaded ${allSites.length} sites across ${workbook.SheetNames.length} project sheets.`)
    } catch (error) {
      toast.error(`Could not download sites: ${getImportErrorMessage(error)}`)
    } finally {
      setExportingSites(false)
    }
  }

  async function previewSiteFile(file: File) {
    setUploadError('')
    setSiteImportPreview(null)
    if (file.size > MAX_UPLOAD_BYTES) {
      setUploadError('The Excel file must be 55 MB or smaller.')
      return
    }
    if (!file.name.toLocaleLowerCase().endsWith('.xlsx')) {
      setUploadError('Choose an .xlsx Excel file.')
      return
    }
    if (!projects.data || projects.isLoading || projects.isError) {
      setUploadError('Could not load projects. Refresh the page before importing sites.')
      return
    }
    if (!states.data || states.isLoading || states.isError || states.data.length === 0) {
      setUploadError('Could not load canonical states. Refresh the page before previewing sites.')
      return
    }

    setPreparingPreview(true)
    try {
      const XLSX = await import('xlsx')
      const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' })
      const firstSheetName = workbook.SheetNames[0]
      if (!firstSheetName) throw new Error('The workbook does not contain a worksheet.')

      const worksheet = workbook.Sheets[firstSheetName]
      const rows = XLSX.utils.sheet_to_json(worksheet, {
        header: 1,
        defval: '',
        raw: false,
      }) as unknown[][]
      if (rows.length === 0) throw new Error('The worksheet is empty.')

      const headerNames = rows[0].map((cell) => String(cell ?? '').trim().toLocaleLowerCase())
      const columnIndexes = REQUIRED_SITE_HEADERS.map((name) =>
        headerNames.indexOf(name.toLocaleLowerCase()),
      )
      const missingHeaders = REQUIRED_SITE_HEADERS.filter(
        (_, index) => columnIndexes[index] === -1,
      )
      if (missingHeaders.length > 0) {
        throw new Error(`Missing required column${missingHeaders.length > 1 ? 's' : ''}: ${missingHeaders.join(', ')}.`)
      }

      const projectIds = new Map(
        projects.data.map((project) => [project.name.trim().toLocaleLowerCase(), project.id]),
      )
      const canonicalStates = states.data.map((state) => state.name)
      const issues: SiteImportIssue[] = []
      const importRows: SiteImportRow[] = []
      let totalRows = 0

      rows.slice(1).forEach((cells, index) => {
        const originalValues = columnIndexes.map((columnIndex) =>
          String(cells[columnIndex] ?? ''),
        )
        const values = originalValues.map((value) => value.trim())
        if (values.every((value) => value === '')) return
        totalRows += 1
        const rowNumber = index + 2
        const [projectName, branchCode, branchName] = values
        const missingValues = REQUIRED_SITE_HEADERS.filter((_, columnIndex) => !values[columnIndex])
        if (missingValues.length > 0) {
          issues.push({ row: rowNumber, reason: `missing ${missingValues.join(', ')}` })
          return
        }
        const projectId = projectIds.get(projectName.toLocaleLowerCase())
        if (!projectId) {
          issues.push({ row: rowNumber, reason: `project '${projectName}' not found` })
          return
        }
        importRows.push({
          row: rowNumber,
          projectId,
          branchCode,
          branchName,
          originalState: originalValues[3],
          stateMatch: matchReference(originalValues[3], canonicalStates, {
            aliases: STATE_ALIASES,
          }),
          duplicate: false,
          reviewDecision: 'pending',
          selectedState: '',
        })
      })

      const uniqueProjectIds = [...new Set(importRows.map((row) => row.projectId))]
      const existingKeys = await fetchExistingSiteKeys(uniqueProjectIds)

      const previewRows = importRows.map((row) => {
        const key = `${row.projectId}\u0000${row.branchCode}`
        const duplicate = existingKeys.has(key)
        existingKeys.add(key)
        return { ...row, duplicate }
      })

      setSiteImportPreview({
        fileName: file.name,
        totalRows,
        validRows: importRows.length,
        rows: previewRows,
        issues,
        result: null,
      })
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : 'Could not prepare the site preview.')
    } finally {
      setPreparingPreview(false)
    }
  }

  function updatePreviewRow(
    rowNumber: number,
    update: (row: SiteImportRow) => SiteImportRow,
  ) {
    setSiteImportPreview((current) =>
      current
        ? {
            ...current,
            rows: current.rows.map((row) => (row.row === rowNumber ? update(row) : row)),
          }
        : current,
    )
  }

  function acceptFuzzySuggestion(rowNumber: number) {
    updatePreviewRow(rowNumber, (row) =>
      row.stateMatch.status === 'suggestion'
        ? {
            ...row,
            reviewDecision: 'accepted',
            selectedState: row.stateMatch.suggestedValue,
          }
        : row,
    )
  }

  function rejectPreviewReview(rowNumber: number) {
    updatePreviewRow(rowNumber, (row) => ({
      ...row,
      reviewDecision: 'rejected',
      selectedState: '',
    }))
  }

  function selectAmbiguousCandidate(rowNumber: number, selectedState: string) {
    updatePreviewRow(rowNumber, (row) =>
      row.stateMatch.status === 'ambiguous'
        ? { ...row, selectedState }
        : row,
    )
  }

  function confirmAmbiguousCandidate(rowNumber: number) {
    updatePreviewRow(rowNumber, (row) =>
      row.stateMatch.status === 'ambiguous' &&
      row.stateMatch.candidates.includes(row.selectedState)
        ? { ...row, reviewDecision: 'accepted' }
        : row,
    )
  }

  function resetPreviewReview(rowNumber: number) {
    updatePreviewRow(rowNumber, (row) => ({
      ...row,
      reviewDecision: 'pending',
      selectedState: '',
    }))
  }

  async function confirmSiteImport() {
    const preview = siteImportPreview
    if (!preview || preview.result || siteImportInProgress.current) return

    const candidates = preview.rows.flatMap((row) => {
      const state = resolveSiteImportState(row)
      return isSiteImportRowImportable(row) && state ? [{ row, state }] : []
    })
    if (candidates.length === 0) return

    siteImportInProgress.current = true
    setImportingSites(true)
    setUploadError('')

    let inserted = 0
    let failed = 0
    const insertPayload = (row: SiteImportRow, state: string) => ({
      project_id: row.projectId,
      project_type_id: null,
      branch_code: row.branchCode,
      branch_name: row.branchName,
      state,
      status: 'Active',
      latitude: null,
      longitude: null,
    })

    try {
      let existingKeys: Set<string>
      try {
        existingKeys = await fetchExistingSiteKeys([
          ...new Set(candidates.map(({ row }) => row.projectId)),
        ])
      } catch (error) {
        setUploadError(
          `Could not re-check existing site codes. No sites were imported. ${getImportErrorMessage(error)}`,
        )
        return
      }

      const lateDuplicateRows: SiteImportRow[] = []
      const candidatesToInsert = candidates.filter(({ row }) => {
        const key = `${row.projectId}\u0000${row.branchCode}`
        if (existingKeys.has(key)) {
          lateDuplicateRows.push(row)
          return false
        }
        existingKeys.add(key)
        return true
      })
      const duplicateRows = [
        ...preview.rows.filter((row) => row.duplicate),
        ...lateDuplicateRows,
      ]
      const duplicateRowNumbers = new Set(duplicateRows.map((row) => row.row))
      const unresolvedRows = preview.rows.filter(
        (row) =>
          !duplicateRowNumbers.has(row.row) && resolveSiteImportState(row) === null,
      )
      const details: SiteImportIssue[] = [
        ...preview.issues,
        ...duplicateRows.map((row) => ({
          row: row.row,
          reason: `duplicate Branch Code '${row.branchCode}' in this project`,
        })),
        ...unresolvedRows.map((row) => ({
          row: row.row,
          reason: `state '${row.originalState}' is unresolved`,
        })),
      ]
      let duplicates = duplicateRows.length

      for (let offset = 0; offset < candidatesToInsert.length; offset += 100) {
        const batch = candidatesToInsert.slice(offset, offset + 100)
        let batchError: unknown = null

        try {
          const { error } = await supabase
            .from('sites')
            .insert(batch.map(({ row, state }) => insertPayload(row, state)))
          batchError = error
        } catch (error) {
          batchError = error
        }

        if (batchError === null) {
          inserted += batch.length
          continue
        }

        for (const candidate of batch) {
          try {
            const { error } = await supabase
              .from('sites')
              .insert(insertPayload(candidate.row, candidate.state))
            if (!error) {
              inserted += 1
            } else if (getImportErrorCode(error) === '23505') {
              duplicates += 1
              duplicateRowNumbers.add(candidate.row.row)
              details.push({
                row: candidate.row.row,
                reason: `duplicate Branch Code '${candidate.row.branchCode}' in this project`,
              })
            } else {
              failed += 1
              details.push({
                row: candidate.row.row,
                reason: `could not create site: ${getImportErrorMessage(error)}`,
              })
            }
          } catch (error) {
            failed += 1
            details.push({
              row: candidate.row.row,
              reason: `could not create site: ${getImportErrorMessage(error)}`,
            })
          }
        }
      }

      const result: SiteImportResult = {
        inserted,
        failed,
        skipped: preview.issues.length + unresolvedRows.length,
        duplicates,
        details,
      }
      setSiteImportPreview((current) =>
        current
          ? {
              ...current,
              rows: current.rows.map((row) =>
                duplicateRowNumbers.has(row.row) ? { ...row, duplicate: true } : row,
              ),
              result,
            }
          : current,
      )

      if (inserted > 0) {
        if (failed > 0) {
          toast.error(`${inserted} site(s) imported; ${failed} could not be imported. Review the row details.`)
        } else {
          toast.success(`${inserted} site(s) imported.`)
        }
      }

      if (candidatesToInsert.length > 0 || lateDuplicateRows.length > 0) {
        try {
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ['sites'] }),
            queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] }),
            queryClient.invalidateQueries({ queryKey: ['project-dashboard'] }),
            queryClient.invalidateQueries({ queryKey: ['project-range-breakdown'] }),
          ])
        } catch (error) {
          setUploadError(
            `Import completed, but refreshed counts could not be loaded: ${getImportErrorMessage(error)}`,
          )
        }
      }
    } catch (error) {
      setUploadError(
        inserted > 0
          ? `Import stopped after ${inserted} site(s) were inserted. Refresh the preview before retrying. ${getImportErrorMessage(error)}`
          : `Import could not be completed. No sites were imported. ${getImportErrorMessage(error)}`,
      )
    } finally {
      siteImportInProgress.current = false
      setImportingSites(false)
    }
  }

  useEffect(() => {
    if (previousSearchInput.current === searchInput) return
    previousSearchInput.current = searchInput
    const t = window.setTimeout(() => {
      setSearch(searchInput.trim())
      setPage(0)
    }, 350)
    return () => window.clearTimeout(t)
  }, [searchInput])

  const projectName = useMemo(() => new Map((projects.data ?? []).map((p) => [p.id, p.name])), [projects.data])
  const typeName = useMemo(() => new Map((types.data ?? []).map((t) => [t.id, t.name])), [types.data])

  const sites = useQuery({
    queryKey: ['sites', { page, search, projectId, stateName, status, dummyFilter, isAdmin }],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      let q = supabase
        .from('sites')
        .select('id, project_id, project_type_id, branch_code, branch_name, state, latitude, longitude, status, is_dummy', {
          count: 'exact',
        })
        .is('deleted_at', null)

      const clean = search.replace(/[,()*%\\"]/g, ' ').trim()
      if (clean) q = q.or(`branch_code.ilike.*${clean}*,branch_name.ilike.*${clean}*`)
      if (projectId) q = q.eq('project_id', projectId)
      if (stateName) q = q.eq('state', stateName)
      if (status) q = q.eq('status', status)
      if (isAdmin && dummyFilter !== 'all') q = q.eq('is_dummy', dummyFilter === 'test')

      const from = page * PAGE_SIZE
      const { data, count, error } = await q.order('branch_code').range(from, from + PAGE_SIZE - 1)
      if (error) throw error
      return { rows: (data ?? []) as Site[], total: count ?? 0 }
    },
  })

  const rows = sites.data?.rows ?? []
  const total = sites.data?.total ?? 0
  return (
    <>
      <section className="card">
        <PageHeader
          title="Sites"
          description="Manage sites and their project details."
          actions={
            <>
              <ActionMenu
                label="Download"
                icon="download"
                items={[
                  {
                    label: exportingSites ? 'Preparing Excel...' : 'Download all sites (Excel)',
                    icon: 'download',
                    disabled: exportingSites || projects.isLoading || types.isLoading,
                    onSelect: () => void downloadSitesByProject(),
                  },
                  ...(isAdmin
                    ? [{
                        label: 'Download template',
                        icon: 'file' as const,
                        onSelect: () => void downloadSiteTemplate(),
                      }]
                    : []),
                ]}
              />
              {isAdmin && (
                <>
                  <input
                    ref={siteUploadInput}
                    type="file"
                    accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    hidden
                    disabled={preparingPreview || importingSites || importCompleted}
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0]
                      event.currentTarget.value = ''
                      if (file) void previewSiteFile(file)
                    }}
                  />
                  <ActionMenu
                    label="Upload"
                    icon="upload"
                    disabled={preparingPreview || importingSites || importCompleted}
                    items={[
                      {
                        label: preparingPreview ? 'Preparing preview...' : 'Preview sites (Excel)',
                        icon: 'view',
                        disabled: preparingPreview || importingSites || importCompleted,
                        onSelect: () => siteUploadInput.current?.click(),
                      },
                    ]}
                  />
                </>
              )}
              <Button type="button" icon={<Icon name="plus" size={17} />} onClick={() => setAdding(true)}>
                Add site
              </Button>
            </>
          }
        />

        {uploadError && <div className="banner error" role="alert">{uploadError}</div>}

        <div className="filters">
          <input
            type="search"
            placeholder="Search branch code or name"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
          <select
            value={projectId}
            onChange={(e) => {
              setProjectId(e.target.value)
              setPage(0)
            }}
          >
            <option value="">All projects</option>
            {(projects.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <select
            value={stateName}
            onChange={(e) => {
              setStateName(e.target.value)
              setPage(0)
            }}
          >
            <option value="">All states</option>
            {(states.data ?? []).map((s) => (
              <option key={s.name} value={s.name}>
                {s.name}
              </option>
            ))}
          </select>
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value)
              setPage(0)
            }}
          >
            <option value="">Any status</option>
            <option value="Active">Active</option>
            <option value="Inactive">Inactive</option>
          </select>
          {isAdmin && (
            <TestDataFilter
              value={dummyFilter}
              onChange={(value) => {
                setDummyFilter(value)
                setPage(0)
              }}
            />
          )}
        </div>

        {sites.isError && <div className="banner error">Could not load sites. Please refresh and try again.</div>}

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Branch code</th>
                <th>Branch name</th>
                <th>Project</th>
                <th>Type</th>
                <th>State</th>
                <th>Lat / Long</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sites.isLoading && <TableSkeleton columns={8} />}
              {!sites.isLoading && rows.length === 0 && (
                <TableEmptyState
                  columns={8}
                  message="No sites match these filters."
                  action={<button onClick={() => setAdding(true)}><Icon name="plus" size={16} />Add a site</button>}
                />
              )}
              {rows.map((s) => (
                <tr key={s.id}>
                  <td>
                    <Link
                      to={`/sites/${s.id}`}
                      state={createDetailNavigationState(location, siteListContext)}
                    >
                      {s.branch_code}
                    </Link>
                    {s.is_dummy && <TestDataBadge />}
                  </td>
                  <td>{s.branch_name ?? '-'}</td>
                  <td>{projectName.get(s.project_id) ?? '-'}</td>
                  <td>{s.project_type_id ? typeName.get(s.project_type_id) ?? '-' : '-'}</td>
                  <td>{s.state ?? '-'}</td>
                  <td>{s.latitude != null && s.longitude != null ? `${s.latitude}, ${s.longitude}` : '-'}</td>
                  <td><StatusBadge status={s.status} /></td>
                  <td>
                    <button className="link icon-action" aria-label={`Edit ${s.branch_code}`} onClick={() => setEditing(s)}>
                      <Icon name="edit" size={16} />
                      Edit
                    </button>
                    {isAdmin && (
                      <TestDataToggle
                        checked={s.is_dummy}
                        disabled={toggleTestData.isPending}
                        itemName={s.branch_code}
                        onChange={(is_dummy) => toggleTestData.mutate({ id: s.id, is_dummy })}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <Pagination currentPage={page} totalItems={total} pageSize={PAGE_SIZE} onPageChange={setPage} disabled={sites.isFetching} itemLabel="sites" />
      </section>

      {siteImportPreview && (
        <SiteImportPreview
          fileName={siteImportPreview.fileName}
          totalRows={siteImportPreview.totalRows}
          validRows={siteImportPreview.validRows}
          rows={siteImportPreview.rows}
          issues={siteImportPreview.issues}
          result={siteImportPreview.result}
          importing={importingSites}
          onConfirmImport={() => void confirmSiteImport()}
          onAcceptSuggestion={acceptFuzzySuggestion}
          onRejectReview={rejectPreviewReview}
          onSelectCandidate={selectAmbiguousCandidate}
          onConfirmCandidate={confirmAmbiguousCandidate}
          onResetReview={resetPreviewReview}
          onClose={() => setSiteImportPreview(null)}
        />
      )}
      {adding && <SiteForm site={null} onClose={() => setAdding(false)} />}
      {editing && <SiteForm site={editing} onClose={() => setEditing(null)} />}
    </>
  )
}
