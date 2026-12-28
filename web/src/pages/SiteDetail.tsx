import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useLocation, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useProjects, useProjectTypes } from '../lib/queries'
import type { Site } from '../lib/types'
import Avatar from '../components/Avatar'
import PageHeader from '../components/PageHeader'
import RemarkPreview from '../components/RemarkPreview'
import StatusBadge from '../components/StatusBadge'
import { TableEmptyState, TableSkeleton } from '../components/TableStates'
import { createDetailNavigationState, resolveDetailNavigationState } from '../lib/route-context'
import SiteForm from './SiteForm'

interface SiteJob {
  id: string
  job_no: number
  job_date: string
  call_type: string
  handover_status: string
  final_status: string
  engineer_name: string | null
  taken_by_name: string | null
  remark: string | null
}

interface SiteJobs {
  rows: SiteJob[]
  totalCount: number
  pendingHandoverCount: number
}

function useSite(siteId: string | undefined) {
  return useQuery({
    queryKey: ['site', siteId],
    enabled: !!siteId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('sites')
        .select('id, project_id, project_type_id, branch_code, branch_name, state, latitude, longitude, status')
        .eq('id', siteId)
        .single()
      if (error) throw error
      return data as Site
    },
  })
}

function useSiteJobs(siteId: string | undefined) {
  return useQuery({
    queryKey: ['site-jobs', siteId],
    enabled: !!siteId,
    queryFn: async (): Promise<SiteJobs> => {
      const [jobsResult, totalCountResult, pendingHandoverResult] = await Promise.all([
        supabase
          .from('jobs')
          .select('id, job_no, job_date, call_type, handover_status, final_status, remark, taken_by:profiles!jobs_call_taken_by_fkey ( full_name ), engineer:engineers ( full_name )')
          .eq('site_id', siteId)
          .is('deleted_at', null)
          .order('job_date', { ascending: false })
          .limit(100),
        supabase
          .from('jobs')
          .select('id', { count: 'exact', head: true })
          .eq('site_id', siteId)
          .is('deleted_at', null),
        supabase
          .from('jobs')
          .select('id', { count: 'exact', head: true })
          .eq('site_id', siteId)
          .is('deleted_at', null)
          .eq('handover_status', 'Pending'),
      ])
      if (jobsResult.error) throw jobsResult.error
      if (totalCountResult.error) throw totalCountResult.error
      if (pendingHandoverResult.error) throw pendingHandoverResult.error
      if (totalCountResult.count === null) {
        throw new Error('The exact site job count was not returned.')
      }
      if (pendingHandoverResult.count === null) {
        throw new Error('The exact pending handover count was not returned.')
      }

      const rows = (jobsResult.data ?? []).map((r) => ({
        id: r.id,
        job_no: r.job_no,
        job_date: r.job_date,
        call_type: r.call_type,
        handover_status: r.handover_status,
        final_status: r.final_status,
        engineer_name: r.engineer?.[0]?.full_name ?? null,
        taken_by_name: r.taken_by?.[0]?.full_name ?? null,
        remark: r.remark,
      })) as SiteJob[]
      return {
        rows,
        totalCount: totalCountResult.count,
        pendingHandoverCount: pendingHandoverResult.count,
      }
    },
  })
}

export default function SiteDetail() {
  const { siteId } = useParams()
  const location = useLocation()
  const qc = useQueryClient()
  const site = useSite(siteId)
  const jobs = useSiteJobs(siteId)
  const projects = useProjects()
  const types = useProjectTypes()

  const [editingSite, setEditingSite] = useState(false)
  const backNavigation = resolveDetailNavigationState(
    location.state,
    '/sites',
    (pathname) => pathname === '/sites' || pathname === '/devices',
  )
  const backLabel = backNavigation.returnTo.pathname === '/devices' ? 'Back to SIM Cards' : 'Back to Sites'

  if (site.isLoading) {
    return (
      <section className="card loading-card" aria-label="Loading site details">
        <span className="skeleton-bar" />
        <span className="skeleton-bar" />
        <span className="skeleton-bar" />
      </section>
    )
  }
  if (site.isError || !site.data) {
    return (
      <section className="card">
        <Link to={backNavigation.returnTo} state={backNavigation.context} className="link">← {backLabel}</Link>
        <p className="muted">Site not found.</p>
      </section>
    )
  }
  const s = site.data

  const projectName = (projects.data ?? []).find((p) => p.id === s.project_id)?.name ?? '-'
  const typeName = (types.data ?? []).find((t) => t.id === s.project_type_id)?.name ?? '-'

  const jobRows = jobs.data?.rows ?? []

  return (
    <>
      <section className="card">
        <PageHeader
          title={`${s.branch_code}${s.branch_name ? ` — ${s.branch_name}` : ''}`}
          description={typeName !== '-' ? `${typeName} site details.` : 'Site information and job history.'}
          breadcrumbs={[
            {
              label: backLabel.replace(/^Back to /, ''),
              to: backNavigation.returnTo,
              state: backNavigation.context,
            },
            ...(projectName !== '-' ? [{ label: projectName }] : []),
            { label: `${s.branch_code}${s.branch_name ? ` — ${s.branch_name}` : ''}` },
          ]}
          actions={<button type="button" className="secondary" onClick={() => setEditingSite(true)}>Edit site</button>}
        />

        <div className="detail-grid">
          <div><span className="muted small">Project</span><div>{projectName}</div></div>
          <div><span className="muted small">Type</span><div>{typeName}</div></div>
          <div><span className="muted small">State</span><div>{s.state ?? '-'}</div></div>
          <div><span className="muted small">Status</span><div><StatusBadge status={s.status} /></div></div>
          <div><span className="muted small">Lat / Long</span><div>{s.latitude != null ? `${s.latitude}, ${s.longitude}` : '-'}</div></div>
          <div><span className="muted small">Total jobs</span><div>{jobs.data?.totalCount ?? (jobs.isError ? 'Unavailable' : '...')}</div></div>
        </div>
        {jobs.isError && (
          <div className="banner error" role="alert">
            {jobs.data
              ? 'Could not refresh site job counts and history. Showing previously loaded results.'
              : 'Could not load site job counts and history.'}
            {' '}{jobs.error.message}
            {' '}<button type="button" className="secondary" onClick={() => void jobs.refetch()} disabled={jobs.isFetching}>Retry</button>
          </div>
        )}
        {jobs.data && jobs.data.pendingHandoverCount > 0 && (
          <div className="banner warn">
            {jobs.data.pendingHandoverCount} job{jobs.data.pendingHandoverCount === 1 ? '' : 's'} at this site still have Handover Pending.
          </div>
        )}
      </section>

      <section className="card">
        <h3>Job history</h3>
        <p className="muted small">Showing up to 100 jobs for this site, most recent first.</p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Job #</th><th>Date</th><th>Call type</th><th>Engineer</th><th>Handover</th><th>Final status</th><th>Call Taken By</th><th>Remark</th></tr>
            </thead>
            <tbody>
              {jobs.isLoading && <TableSkeleton columns={8} />}
              {!jobs.isLoading && !jobs.isError && jobRows.length === 0 && (
                <TableEmptyState columns={8} message="No jobs have been logged for this site yet." />
              )}
              {jobRows.map((j) => (
                <tr key={j.id}>
                  <td>
                    <Link
                      to={`/jobs/${j.id}`}
                      state={createDetailNavigationState(location, location.state)}
                    >
                      #{j.job_no}
                    </Link>
                  </td>
                  <td>{j.job_date}</td>
                  <td>{j.call_type}</td>
                  <td>{j.engineer_name
                    ? <span className="person-cell"><Avatar name={j.engineer_name} />{j.engineer_name}</span>
                    : 'Not assigned'}</td>
                  <td><StatusBadge status={j.handover_status} /></td>
                  <td><StatusBadge status={j.final_status} /></td>
                  <td>{j.taken_by_name
                    ? <span className="person-cell"><Avatar name={j.taken_by_name} />{j.taken_by_name}</span>
                    : '—'}</td>
                  <td><RemarkPreview remark={j.remark} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {editingSite && (
        <SiteForm
          site={s}
          onClose={() => {
            setEditingSite(false)
            void qc.invalidateQueries({ queryKey: ['site', siteId] })
            void qc.invalidateQueries({ queryKey: ['sites'] })
          }}
        />
      )}
    </>
  )
}
