import { useState } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../auth/auth-context'
import PageHeader from '../components/PageHeader'
import StatusBadge from '../components/StatusBadge'
import { TableEmptyState, TableSkeleton } from '../components/TableStates'
import { supabase } from '../lib/supabase'
import { resolveDetailNavigationState } from '../lib/route-context'
import {
  invalidateTicketNotificationQueries,
} from '../lib/ticket-notifications'
import { useToast } from '../components/ToastProvider'
import TicketChat from '../components/TicketChat'

interface TicketRecord {
  id: string
  project_id: string
  site_id: string
  status: string
  created_at: string
  cancelled_at: string | null
  cancel_reason: string | null
}

interface AssignmentRecord {
  id: string
  assigned_to: string
  assigned_at: string
  unassigned_at: string | null
  is_current: boolean
  full_name: string
}

interface TicketReviewRecord {
  id: number
  reviewed_by: string | null
  action: string
  remark: string | null
  created_at: string
  reviewer_name: string
}

interface ContributorDraft {
  profile_id: string
  full_name: string
  percent: string
}

interface TicketEmployee {
  id: string
  full_name: string
}

async function loadNames(ids: (string | null)[]) {
  const profileIds = [...new Set(ids.filter((id): id is string => !!id))]
  if (!profileIds.length) return new Map<string, string>()
  const { data, error } = await supabase.from('profiles').select('id, full_name').in('id', profileIds)
  if (error) throw error
  return new Map((data ?? []).map((profile) => [profile.id as string, profile.full_name as string]))
}

function formatTimestamp(value: string) {
  return new Date(value).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

export default function TicketDetailPage() {
  const { ticketId } = useParams()
  const location = useLocation()
  const { profile } = useAuth()
  const queryClient = useQueryClient()
  const toast = useToast()
  const [cancelReason, setCancelReason] = useState('')
  const [reopenRemark, setReopenRemark] = useState('')
  const [isReopenModalOpen, setIsReopenModalOpen] = useState(false)
  const [cancelReasonError, setCancelReasonError] = useState('')
  const [contributionDraft, setContributionDraft] = useState<ContributorDraft[] | null>(null)
  const [newContributorId, setNewContributorId] = useState('')
  const [contributionReason, setContributionReason] = useState('')
  const isLeadOrAdmin = profile?.role === 'team_lead' || profile?.role === 'admin'
  const backNavigation = resolveDetailNavigationState(
    location.state,
    '/tickets',
    (pathname) => pathname === '/tickets',
  )

  const ticket = useQuery({
    queryKey: ['ticket', ticketId],
    enabled: !!ticketId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('tickets')
        .select('id, project_id, site_id, status, created_at, cancelled_at, cancel_reason')
        .eq('id', ticketId!)
        .maybeSingle()
      if (error) throw error
      if (!data) throw new Error('Ticket not found or you do not have access.')
      return data as TicketRecord
    },
  })
  const site = useQuery({
    queryKey: ['ticket-site', ticket.data?.site_id],
    enabled: !!ticket.data,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('sites')
        .select('id, branch_code, branch_name, state, status')
        .eq('id', ticket.data!.site_id)
        .maybeSingle()
      if (error) throw error
      return data
    },
  })
  const projectAccess = useQuery({
    queryKey: ['ticket-project-access', profile?.id, ticket.data?.project_id],
    enabled: !!profile?.id && !!ticket.data && isLeadOrAdmin && profile.role !== 'admin',
    queryFn: async () => {
      const { count, error } = await supabase
        .from('profile_projects')
        .select('project_id', { count: 'exact', head: true })
        .eq('profile_id', profile!.id)
        .eq('project_id', ticket.data!.project_id)
      if (error) throw error
      if (count === null) throw new Error('Project access check did not return a count.')
      return count > 0
    },
  })
  const assignmentHistory = useQuery({
    queryKey: ['ticket-assignment-history', ticketId],
    enabled: !!ticket.data,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ticket_assignments')
        .select('id, assigned_to, assigned_at, unassigned_at, is_current')
        .eq('ticket_id', ticket.data!.id)
        .order('assigned_at', { ascending: true })
      if (error) throw error
      const rows = data ?? []
      const names = await loadNames(rows.map((row) => row.assigned_to as string))
      return rows.map((row) => ({
        ...row,
        id: row.id as string,
        assigned_to: row.assigned_to as string,
        assigned_at: row.assigned_at as string,
        unassigned_at: row.unassigned_at as string | null,
        is_current: row.is_current as boolean,
        full_name: names.get(row.assigned_to as string) ?? 'Unknown employee',
      })) as AssignmentRecord[]
    },
  })
  const reviewHistory = useQuery({
    queryKey: ['ticket-reviews', ticketId],
    enabled: !!ticket.data,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ticket_reviews')
        .select('id, reviewed_by, action, remark, created_at')
        .eq('ticket_id', ticket.data!.id)
        .order('created_at', { ascending: true })
      if (error) throw error
      const rows = data ?? []
      const names = await loadNames(rows.map((row) => row.reviewed_by as string | null))
      return rows.map((row) => ({
        ...row,
        id: row.id as number,
        reviewed_by: row.reviewed_by as string | null,
        action: row.action as string,
        remark: row.remark as string | null,
        created_at: row.created_at as string,
        reviewer_name: names.get(row.reviewed_by as string) ?? 'Unknown reviewer',
      })) as TicketReviewRecord[]
    },
  })
  const currentAssignment = assignmentHistory.data?.find((assignment) => assignment.is_current)
  const isCurrentAssignee = !!profile?.id && currentAssignment?.assigned_to === profile.id
  const canManageProject = profile?.role === 'admin' || (isLeadOrAdmin && projectAccess.data === true)
  const contributions = useQuery({
    queryKey: ['ticket-contributions', ticketId],
    enabled: !!ticket.data && canManageProject && !assignmentHistory.isLoading,
    queryFn: async () => {
      const { data: savedContributors, error: savedError } = await supabase
        .from('ticket_contributors')
        .select('profile_id, contribution_percent')
        .eq('ticket_id', ticket.data!.id)
      if (savedError) throw savedError
      const { data: projectAccessRows, error: accessError } = await supabase
        .from('profile_projects')
        .select('profile_id')
        .eq('project_id', ticket.data!.project_id)
      if (accessError) throw accessError

      const assignedIds = (assignmentHistory.data ?? []).map((assignment) => assignment.assigned_to)
      const savedIds = (savedContributors ?? []).map((row) => row.profile_id as string)
      const memberIds = (projectAccessRows ?? []).map((row) => row.profile_id as string)
      const allIds = [...new Set([...assignedIds, ...savedIds, ...memberIds])]
      if (!allIds.length) return { rows: [] as ContributorDraft[], candidates: [] as TicketEmployee[] }

      const { data: people, error: peopleError } = await supabase
        .from('profiles')
        .select('id, full_name')
        .in('id', allIds)
        .order('full_name')
      if (peopleError) throw peopleError
      const names = new Map((people ?? []).map((person) => [person.id as string, person.full_name as string]))
      const savedByProfile = new Map((savedContributors ?? []).map((row) => [
        row.profile_id as string,
        String(row.contribution_percent),
      ]))
      const participantIds = [...new Set([...assignedIds, ...savedIds])]
      return {
        rows: participantIds.map((id) => ({
          profile_id: id,
          full_name: names.get(id) ?? 'Unknown employee',
          percent: savedByProfile.get(id) ?? '0',
        })),
        candidates: memberIds
          .filter((id) => names.has(id))
          .map((id) => ({ id, full_name: names.get(id)! })),
      }
    },
  })
  const baseContributors = contributions.data?.rows ?? []
  const contributorDraft = contributionDraft ?? baseContributors
  const contributorIds = new Set(contributorDraft.map((row) => row.profile_id))
  const availableContributors = (contributions.data?.candidates ?? [])
    .filter((person) => !contributorIds.has(person.id))
  const contributionValues = contributorDraft.map((contributor) => contributor.percent.trim())
  const contributionDecimalPlaces = Math.max(
    0,
    ...contributionValues.map((value) => value.split('.')[1]?.length ?? 0),
  )
  const contributionScale = 10n ** BigInt(contributionDecimalPlaces)
  const contributionUnits = contributionValues.reduce((total, value) => {
    if (!/^\d+(?:\.\d*)?$/.test(value)) return total
    const [whole, fraction = ''] = value.split('.')
    return total + BigInt(whole) * contributionScale
      + BigInt(fraction.padEnd(contributionDecimalPlaces, '0') || '0')
  }, 0n)
  const hasValidContributionValues = contributorDraft.every((contributor) => {
    const value = Number(contributor.percent)
    return /^\d+(?:\.\d*)?$/.test(contributor.percent.trim())
      && Number.isFinite(value) && value >= 0 && value <= 100
  })
  const contributionTotalIsValid = contributionUnits === 100n * contributionScale && hasValidContributionValues
  const contributionWhole = contributionUnits / contributionScale
  const contributionFraction = (contributionUnits % contributionScale)
    .toString()
    .padStart(contributionDecimalPlaces, '0')
    .replace(/0+$/, '')
  const contributionTotalLabel = contributionFraction
    ? `${contributionWhole}.${contributionFraction}`
    : contributionWhole.toString()

  const refreshTicket = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: ['ticket', ticketId] }),
    queryClient.invalidateQueries({ queryKey: ['project-tickets'] }),
    queryClient.invalidateQueries({ queryKey: ['ticket-assignment-history', ticketId] }),
    queryClient.invalidateQueries({ queryKey: ['ticket-reviews', ticketId] }),
  ]).then(() => undefined)
  const refreshMyTicketNotifications = () => {
    if (profile?.id) invalidateTicketNotificationQueries(queryClient, [profile.id])
  }
  const lifecycleAction = useMutation({
    mutationFn: async ({ action, remark }: { action: 'Submit' | 'Close' | 'Reopen'; remark?: string }) => {
      if (!ticket.data) throw new Error('Ticket is unavailable.')
      if (action === 'Submit') {
        const { error } = await supabase.rpc('submit_ticket', { p_ticket_id: ticket.data.id })
        if (error) throw error
      } else if (action === 'Close') {
        const { error } = await supabase.rpc('close_ticket', { p_ticket_id: ticket.data.id })
        if (error) throw error
      } else {
        if (!remark?.trim()) throw new Error('Enter a remark before reopening this ticket.')
        const { error } = await supabase.rpc('reopen_ticket', {
          p_ticket_id: ticket.data.id,
          p_remark: remark.trim(),
        })
        if (error) throw error
      }
    },
    onSuccess: async (_data, variables) => {
      if (variables.action === 'Reopen') {
        setReopenRemark('')
        setIsReopenModalOpen(false)
      }
      toast.success(
        variables.action === 'Submit'
          ? 'Ticket submitted for review successfully!'
          : variables.action === 'Close'
            ? 'Ticket approved successfully!'
            : 'Ticket reopened successfully!',
        { celebration: true },
      )
      await refreshTicket()
    },
    onError: async (error: Error, variables) => {
      toast.error(error.message)
      if (error.message.includes('This ticket was already closed or reopened by someone else. Refresh to see the latest status.')) {
        await refreshTicket()
        if (variables.action === 'Reopen') setIsReopenModalOpen(false)
      }
    },
    onSettled: () => refreshMyTicketNotifications(),
  })
  const statusAction = useMutation({
    mutationFn: async ({ reason }: { reason: string }) => {
      if (!ticket.data) throw new Error('Ticket is unavailable.')
      const { error: reviewError } = await supabase.from('ticket_reviews').insert({
        ticket_id: ticket.data.id,
        action: 'Cancelled',
        remark: reason,
      })
      if (reviewError) throw reviewError
      const { error: updateError } = await supabase
        .from('tickets')
        .update({
          status: 'Cancelled',
          cancel_reason: reason,
          cancelled_at: new Date().toISOString(),
        })
        .eq('id', ticket.data.id)
      if (updateError) throw updateError
    },
    onSuccess: async () => {
      setCancelReason('')
      setCancelReasonError('')
      toast.success('Ticket cancelled.')
      await refreshTicket()
    },
    onError: (error: Error) => toast.error(error.message),
    onSettled: () => refreshMyTicketNotifications(),
  })
  const saveContributions = useMutation({
    mutationFn: async () => {
      if (!ticket.data) throw new Error('Ticket is unavailable.')
      if (!contributionTotalIsValid) throw new Error('Contribution percentages must total exactly 100%.')
      if (ticket.data.status === 'Approved' && !contributionReason.trim()) {
        throw new Error('Enter a change reason for this approved ticket.')
      }
      const { error } = await supabase.rpc('set_ticket_contributions', {
        p_ticket_id: ticket.data.id,
        p_contributions: contributorDraft.map((contributor) => ({
          profile_id: contributor.profile_id,
          percent: Number(contributor.percent),
        })),
        p_change_reason: ticket.data.status === 'Approved' ? contributionReason.trim() : null,
      })
      if (error) throw error
    },
    onSuccess: () => {
      setContributionDraft(null)
      setContributionReason('')
      toast.success('Contribution percentages saved successfully!', { celebration: true })
      void queryClient.invalidateQueries({ queryKey: ['ticket-contributions', ticketId] })
    },
    onError: (error: Error) => toast.error(error.message),
  })

  if (ticket.isLoading) return <section className="card">Loading ticket...</section>
  if (ticket.isError) {
    return (
      <section className="card">
        <div className="banner error" role="alert">{ticket.error.message}</div>
        <Link className="link" to={backNavigation.returnTo} state={backNavigation.context}>Back to Tickets</Link>
      </section>
    )
  }
  if (!ticket.data) return null

  const status = ticket.data.status
  const canSubmit = isCurrentAssignee && ['Assigned', 'In Progress', 'Reopened'].includes(status)
  const canReview = canManageProject && status === 'Submitted'
  const canCancel = canManageProject && !['Approved', 'Cancelled'].includes(status)

  return (
    <div className="ticket-detail-page">
      <section className="card">
        <PageHeader
          title="Ticket details"
          description={`Created ${formatTimestamp(ticket.data.created_at)}`}
          breadcrumbs={[
            { label: 'Tickets', to: backNavigation.returnTo, state: backNavigation.context },
            {
              label: site.data
                ? `${site.data.branch_code}${site.data.branch_name ? ` — ${site.data.branch_name}` : ''}`
                : 'Ticket details',
            },
          ]}
          actions={
            <>
              <Link
                className="link"
                to={backNavigation.returnTo}
                state={backNavigation.context}
              >
                ← Tickets
              </Link>
              <StatusBadge status={status} />
            </>
          }
        />
        {projectAccess.isError && <div className="banner error" role="alert">Could not verify project access: {projectAccess.error.message}</div>}
        {site.isError ? <div className="banner error" role="alert">Could not load site: {site.error.message}</div> : (
          <dl className="ticket-site-info">
            <div><dt>Site</dt><dd>{site.isLoading ? 'Loading...' : site.data ? `${site.data.branch_code}${site.data.branch_name ? ` — ${site.data.branch_name}` : ''}` : 'Site details unavailable'}</dd></div>
            <div><dt>State</dt><dd>{site.data?.state ?? '—'}</dd></div>
            <div><dt>Site status</dt><dd>{site.data?.status ?? '—'}</dd></div>
          </dl>
        )}
      </section>

      <section className="card">
        <div className="section-heading"><h2>Assignment history</h2></div>
        {assignmentHistory.isError && <div className="banner error" role="alert">Could not load assignment history: {assignmentHistory.error.message}</div>}
        <div className="table-wrap">
          <table>
            <thead><tr><th>Employee</th><th>Assigned</th><th>Unassigned</th><th>State</th></tr></thead>
            <tbody>
              {assignmentHistory.isLoading && <TableSkeleton columns={4} />}
              {!assignmentHistory.isLoading && assignmentHistory.data?.length === 0 && <TableEmptyState columns={4} message="No assignment history." />}
              {assignmentHistory.data?.map((assignment) => (
                <tr key={assignment.id}>
                  <td>{assignment.full_name}</td>
                  <td>{formatTimestamp(assignment.assigned_at)}</td>
                  <td>{assignment.unassigned_at ? formatTimestamp(assignment.unassigned_at) : '—'}</td>
                  <td><StatusBadge status={assignment.is_current ? 'Current' : 'Historical'} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <h2>Review history</h2>
        {reviewHistory.isError && <div className="banner error" role="alert">Could not load review history: {reviewHistory.error.message}</div>}
        <div className="ticket-entry-list">
          {reviewHistory.data?.map((entry) => (
            <article className="ticket-entry" key={entry.id}>
              <div><strong>{entry.action} · {entry.reviewer_name}</strong><time>{formatTimestamp(entry.created_at)}</time></div>
              <p>{entry.remark || 'No remark.'}</p>
            </article>
          ))}
          {!reviewHistory.isLoading && !reviewHistory.isError && reviewHistory.data?.length === 0 && (
            <p className="muted small">No review history.</p>
          )}
        </div>
      </section>

      <TicketChat
        ticketId={ticket.data.id}
        projectId={ticket.data.project_id}
        currentAssigneeId={currentAssignment?.assigned_to ?? null}
        ticketLabel={site.data?.branch_name || site.data?.branch_code || ticket.data.id}
      />

      {(canSubmit || canReview || canCancel) && (
        <section className="card">
          <h2>Status actions</h2>
          <div className="actions">
            {canSubmit && (
              <button
                type="button"
                disabled={lifecycleAction.isPending}
                onClick={() => lifecycleAction.mutate({ action: 'Submit' })}
              >
                {lifecycleAction.isPending ? 'Submitting...' : 'Submit for Review'}
              </button>
            )}
            {canReview && (
              <>
                <button
                  type="button"
                  disabled={lifecycleAction.isPending}
                  onClick={() => lifecycleAction.mutate({ action: 'Close' })}
                >
                  {lifecycleAction.isPending ? 'Closing...' : 'Close Ticket'}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={lifecycleAction.isPending}
                  onClick={() => {
                    setIsReopenModalOpen(true)
                  }}
                >
                  Reopen Ticket
                </button>
              </>
            )}

          </div>
          {canCancel && (
            <form className="grid-form" onSubmit={(event) => {
              event.preventDefault()
              if (!cancelReason.trim()) {
                setCancelReasonError('Enter a cancellation reason.')
                return
              }
              setCancelReasonError('')
              statusAction.mutate({ reason: cancelReason.trim() })
            }}>
              <label className="full">
                <span className="field-caption">Cancellation reason</span>
                <textarea
                  value={cancelReason}
                  onChange={(event) => {
                    setCancelReason(event.target.value)
                    if (event.target.value.trim()) setCancelReasonError('')
                  }}
                  aria-invalid={!!cancelReasonError}
                  required
                  rows={2}
                />
                {cancelReasonError && <span className="hint bad" role="alert">{cancelReasonError}</span>}
              </label>
              <div className="actions full">
                <button type="submit" className="danger" disabled={statusAction.isPending || !cancelReason.trim()}>{statusAction.isPending ? 'Cancelling...' : 'Cancel ticket'}</button>
              </div>
            </form>
          )}
        </section>
      )}

      {isReopenModalOpen && (
        <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !lifecycleAction.isPending && setIsReopenModalOpen(false)}>
          <form
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="reopen-ticket-title"
            onSubmit={(event) => {
              event.preventDefault()
              lifecycleAction.mutate({ action: 'Reopen', remark: reopenRemark.trim() })
            }}
          >
            <h2 id="reopen-ticket-title">Reopen ticket</h2>
            <p className="muted small">Add a remark explaining why this ticket is being returned to the employee.</p>
            <label>
              <span className="field-caption">Remark</span>
              <textarea
                autoFocus
                required
                rows={4}
                value={reopenRemark}
                onChange={(event) => setReopenRemark(event.target.value)}
              />
            </label>
            <div className="actions">
              <button type="button" className="secondary" disabled={lifecycleAction.isPending} onClick={() => setIsReopenModalOpen(false)}>
                Cancel
              </button>
              <button type="submit" disabled={lifecycleAction.isPending || !reopenRemark.trim()}>
                {lifecycleAction.isPending ? 'Reopening...' : 'Reopen Ticket'}
              </button>
            </div>
          </form>
        </div>
      )}

      {canManageProject && (
        <section className="card">
          <h2>Contribution percentages</h2>
          {contributions.isError && <div className="banner error" role="alert">Could not load contributors: {contributions.error.message}</div>}
          {contributions.isLoading ? <p className="muted small">Loading contributors...</p> : (
            <>
              {contributorDraft.map((contributor) => (
                <label className="contributor-editor-row" key={contributor.profile_id}>
                  <span>{contributor.full_name}</span>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="any"
                    value={contributor.percent}
                    aria-label={`${contributor.full_name} contribution percentage`}
                    onChange={(event) => {
                      const percent = event.target.value
                      setContributionDraft((current) => (current ?? baseContributors).map((row) =>
                        row.profile_id === contributor.profile_id ? { ...row, percent } : row,
                      ))
                    }}
                  />
                </label>
              ))}
              {availableContributors.length > 0 && (
                <div className="actions">
                  <select value={newContributorId} onChange={(event) => setNewContributorId(event.target.value)} aria-label="Add contributor">
                    <option value="">Add someone with project access</option>
                    {availableContributors.map((person) => <option key={person.id} value={person.id}>{person.full_name}</option>)}
                  </select>
                  <button type="button" className="secondary" disabled={!newContributorId} onClick={() => {
                    const person = availableContributors.find((candidate) => candidate.id === newContributorId)
                    if (!person) return
                    setContributionDraft((current) => [
                      ...(current ?? baseContributors),
                      { profile_id: person.id, full_name: person.full_name, percent: '0' },
                    ])
                    setNewContributorId('')
                  }}>Add contributor</button>
                </div>
              )}
              <p className="muted small">
                Total: {contributionTotalLabel}%{contributionTotalIsValid ? '' : ' — must equal 100%'}
              </p>
              {ticket.data.status === 'Approved' && (
                <label>
                  <span className="field-caption">Change reason</span>
                  <textarea value={contributionReason} onChange={(event) => setContributionReason(event.target.value)} required rows={2} />
                </label>
              )}
              <div className="actions">
                <button
                  type="button"
                  disabled={!contributionTotalIsValid || saveContributions.isPending || contributions.isError || (ticket.data.status === 'Approved' && !contributionReason.trim())}
                  onClick={() => saveContributions.mutate()}
                >
                  {saveContributions.isPending ? 'Saving...' : 'Save contributions'}
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  )
}
