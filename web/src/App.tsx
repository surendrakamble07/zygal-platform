import type { ReactNode } from 'react'
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { AuthProvider } from './auth/AuthProvider'
import { useAuth, type Role } from './auth/auth-context'
import Layout from './components/Layout'
import { ToastProvider } from './components/ToastProvider'
import HomePage from './pages/HomePage'
import LoginPage from './pages/LoginPage'
import SitesPage from './pages/SitesPage'
import SiteDetail from './pages/SiteDetail'
import DevicesPage from './pages/DevicesPage'
import JobsPage from './pages/JobsPage'
import JobDetail from './pages/JobDetail'
import UsersPage from './pages/UsersPage'
import ReportsPage from './pages/ReportsPage'
import LogsPage from './pages/LogsPage'
import NotesPage from './pages/NotesPage'
import MyActivityPage from './pages/MyActivityPage'
import TicketsPage from './pages/TicketsPage'
import TicketDetailPage from './pages/TicketDetailPage'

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
function RoleGate({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const location = useLocation()
  const { profile } = useAuth()
  if (!profile) return <Navigate to="/" replace />
  if (profile.role === 'other') {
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
  return <LoginPage />
}

function DashboardHome() {
  const { profile } = useAuth()
  if (profile?.role === 'support') return <Navigate to="/my-activity" replace />
  return <HomePage />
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
              <Route index element={<DashboardHome />} />
              <Route path="sites" element={<SitesPage />} />
              <Route path="sites/:siteId" element={<SiteDetail />} />
              <Route path="devices" element={<DevicesPage />} />
              <Route path="jobs" element={<JobsPage />} />
              <Route path="jobs/:jobId" element={<JobDetail />} />
              <Route path="tickets" element={<TicketsPage />} />
              <Route path="tickets/:ticketId" element={<TicketDetailPage />} />
              <Route path="notes" element={<NotesPage />} />
              <Route path="my-activity" element={<MyActivityPage />} />
              <Route
                path="reports"
                element={
                  <RoleGate roles={['team_lead', 'admin']}>
                    <ReportsPage />
                  </RoleGate>
                }
              />
              <Route
                path="logs"
                element={
                  <RoleGate roles={['team_lead', 'admin']}>
                    <LogsPage />
                  </RoleGate>
                }
              />
              <Route
                path="users"
                element={
                  <RoleGate roles={['team_lead', 'admin']}>
                    <UsersPage />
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
