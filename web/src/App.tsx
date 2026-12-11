import { lazy, Suspense, type ReactNode } from 'react'
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { AuthProvider } from './auth/AuthProvider'
import { useAuth, type Role } from './auth/auth-context'
import Layout from './components/Layout'
import { ToastProvider } from './components/ToastProvider'
import HomePage from './pages/HomePage'

const LoginPage = lazy(() => import('./pages/LoginPage'))
const SitesPage = lazy(() => import('./pages/SitesPage'))
const SiteDetail = lazy(() => import('./pages/SiteDetail'))
const DevicesPage = lazy(() => import('./pages/DevicesPage'))
const JobsPage = lazy(() => import('./pages/JobsPage'))
const JobDetail = lazy(() => import('./pages/JobDetail'))
const UsersPage = lazy(() => import('./pages/UsersPage'))
const ReportsPage = lazy(() => import('./pages/ReportsPage'))
const LogsPage = lazy(() => import('./pages/LogsPage'))
const NotesPage = lazy(() => import('./pages/NotesPage'))
const MyActivityPage = lazy(() => import('./pages/MyActivityPage'))
const TicketsPage = lazy(() => import('./pages/TicketsPage'))
const TicketDetailPage = lazy(() => import('./pages/TicketDetailPage'))
const DocumentsPage = lazy(() => import('./pages/DocumentsPage'))

function PageSuspense({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={(
        <div className="center auth-loading" role="status" aria-label="Loading page">
          <span className="auth-loading-mark" />
          <span>Preparing your workspace</span>
        </div>
      )}
    >
      {children}
    </Suspense>
  )
}

function Protected({ children }: { children: ReactNode }) {
  const { status } = useAuth()
  if (status === 'loading') {
    return (
      <div className="center auth-loading" role="status" aria-label="Checking your session">
        <span className="auth-loading-mark" />
        <span>Preparing your workspace</span>
      </div>
    )
  }
  if (status === 'signed_out') return <Navigate to="/login" replace />
  return <>{children}</>
}

// Convenience only: the database rules enforce who can really do what.
function RoleGate({
  roles,
  children,
  allowLimited = true,
}: {
  roles: Role[]
  children: ReactNode
  allowLimited?: boolean
}) {
  const location = useLocation()
  const { profile } = useAuth()
  if (!profile) return <Navigate to="/" replace />
  if (profile.role === 'other') {
    if (!allowLimited) return <Navigate to="/" replace />
    const pageKey = location.pathname.replace(/^\//, '').replace(/\/$/, '') || 'dashboard'
    const allowed = profile.allowed_pages ?? []
    if (!allowed.includes(pageKey)) return <Navigate to="/" replace />
    return <>{children}</>
  }
  if (!roles.includes(profile.role)) return <Navigate to="/" replace />
  return <>{children}</>
}

function LoginGate() {
  const { status } = useAuth()
  if (status === 'loading') {
    return (
      <div className="center auth-loading" role="status" aria-label="Checking your session">
        <span className="auth-loading-mark" />
        <span>Preparing sign in</span>
      </div>
    )
  }
  return <PageSuspense><LoginPage /></PageSuspense>
}

export default function App() {
  return (
    <AuthProvider>
      {/* HashRouter works on GitHub Pages without server settings */}
      <ToastProvider>
        <HashRouter>
            <Routes>
              <Route path="/login" element={<LoginGate />} />
              <Route
                element={
                  <Protected>
                    <Layout />
                  </Protected>
                }
              >
                <Route index element={<HomePage />} />
                <Route path="sites" element={<PageSuspense><SitesPage /></PageSuspense>} />
                <Route path="sites/:siteId" element={<PageSuspense><SiteDetail /></PageSuspense>} />
                <Route path="devices" element={<PageSuspense><DevicesPage /></PageSuspense>} />
                <Route path="jobs" element={<PageSuspense><JobsPage /></PageSuspense>} />
                <Route path="jobs/:jobId" element={<PageSuspense><JobDetail /></PageSuspense>} />
                <Route
                  path="tickets"
                  element={
                    <RoleGate roles={['support', 'team_lead', 'admin']} allowLimited={false}>
                      <PageSuspense><TicketsPage /></PageSuspense>
                    </RoleGate>
                  }
                />
                <Route
                  path="tickets/:ticketId"
                  element={
                    <RoleGate roles={['support', 'team_lead', 'admin']} allowLimited={false}>
                      <PageSuspense><TicketDetailPage /></PageSuspense>
                    </RoleGate>
                  }
                />
                <Route path="notes" element={<PageSuspense><NotesPage /></PageSuspense>} />
                <Route path="my-activity" element={<PageSuspense><MyActivityPage /></PageSuspense>} />
                <Route
                  path="documents"
                  element={
                    <RoleGate roles={['support', 'team_lead', 'admin']}>
                      <PageSuspense><DocumentsPage /></PageSuspense>
                    </RoleGate>
                  }
                />
                <Route
                  path="reports"
                  element={
                    <RoleGate roles={['team_lead', 'admin']}>
                      <PageSuspense><ReportsPage /></PageSuspense>
                    </RoleGate>
                  }
                />
                <Route
                  path="logs"
                  element={
                    <RoleGate roles={['team_lead', 'admin']}>
                      <PageSuspense><LogsPage /></PageSuspense>
                    </RoleGate>
                  }
                />
                <Route
                  path="users"
                  element={
                    <RoleGate roles={['team_lead', 'admin']}>
                      <PageSuspense><UsersPage /></PageSuspense>
                    </RoleGate>
                  }
                />
              </Route>
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
        </HashRouter>
      </ToastProvider>
    </AuthProvider>
  )
}
