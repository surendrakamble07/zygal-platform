import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useAuth } from "../auth/auth-context";
import {
  currentMonthStart,
  kolkataTodayDate,
  kolkataTodayRange,
  useDashboardStats,
  useProjectDashboard,
} from "../lib/dashboard-queries";
import Icon, { type IconName } from "../components/Icon";
import Avatar from "../components/Avatar";
import { TableEmptyState, TableSkeleton } from "../components/TableStates";
import { supabase } from "../lib/supabase";

const STATUS_COLORS: Record<string, string> = {
  Completed: "var(--zy-blue)",
  Live: "var(--zy-green)",
  WIP: "var(--danger-text)",
  "Partially Live": "var(--purple-text)",
  Pending: "var(--err)",
  Other: "var(--muted)",
};

function kolkataDate() {
  const now = new Date();
  return {
    date: now.toLocaleDateString("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "long",
      year: "numeric",
    }),
    weekday: now.toLocaleDateString("en-IN", {
      timeZone: "Asia/Kolkata",
      weekday: "long",
    }),
  };
}

function toDateInputValue(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function nextDay(dateValue: string): string {
  const date = new Date(`${dateValue}T00:00:00`);
  date.setDate(date.getDate() + 1);
  return toDateInputValue(date);
}

function formatRangeLabel(start: string, day: string): string {
  if (day) {
    return new Date(`${day}T00:00:00`).toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  }
  return new Date(`${start}T00:00:00`).toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
  });
}

function KpiCard({
  label,
  value,
  icon,
  tone,
  to,
  onClick,
  isLoading,
  isUnavailable,
}: {
  label: string;
  value: number | string | undefined;
  icon: IconName;
  tone?: "blue" | "neutral" | "ok" | "warn" | "bad" | "purple" | "teal";
  to?: string;
  onClick?: () => void;
  isLoading: boolean;
  isUnavailable: boolean;
}) {
  const valueContent = isLoading ? (
    <span className="skeleton-bar kpi-skeleton" role="status" aria-label={`Loading ${label}`} />
  ) : isUnavailable ? (
    <span className="kpi-state-message kpi-state-error">Unavailable</span>
  ) : value === undefined ? (
    <span className="kpi-state-message">No data</span>
  ) : value;
  const content = (
    <>
      <div className="kpi-heading">
        <span className={`kpi-icon kpi-icon-${tone ?? "blue"}`}><Icon name={icon} size={20} /></span>
        <span className="kpi-label">{label}</span>
      </div>
      <div className="kpi-number">{valueContent}</div>
    </>
  );
  const className = `kpi premium-kpi${to || onClick ? " kpi-clickable" : ""}`;
  if (to) return <Link to={to} className={className} aria-busy={isLoading}>{content}</Link>;
  if (onClick) return <button type="button" className={`${className} kpi-button`} onClick={onClick} aria-busy={isLoading}>{content}</button>;
  return <div className={className} aria-busy={isLoading}>{content}</div>;
}

export default function HomePage() {
  const { profile } = useAuth();
  const [selectedMonth, setSelectedMonth] = useState(() => currentMonthStart().slice(0, 7));
  const [selectedDay, setSelectedDay] = useState("");
  const today = kolkataTodayDate();
  const todayRange = kolkataTodayRange();
  const currentMonth = currentMonthStart().slice(0, 7);
  const [attendanceOpen, setAttendanceOpen] = useState(false);
  const selectedRange = useMemo(() => {
    if (selectedDay) return { start: selectedDay, end: nextDay(selectedDay) };
    const monthStart = `${selectedMonth}-01`;
    const [year, month] = selectedMonth.split("-").map(Number);
    const nextMonth = new Date(year, month, 1);
    return { start: monthStart, end: toDateInputValue(nextMonth) };
  }, [selectedDay, selectedMonth]);
  const stats = useDashboardStats(selectedRange);
  const projectDashboard = useProjectDashboard();
  const attendance = useQuery({
    queryKey: ["dashboard-today-attendance", today],
    enabled: Boolean(profile && profile.role !== "support"),
    queryFn: async () => {
      const [employeesResult, sessionsResult] = await Promise.all([
        supabase
          .from("profiles")
          .select("id, full_name")
          .eq("is_active", true)
          .eq("is_dummy", false)
          .order("full_name"),
        supabase
          .from("user_sessions")
          .select("user_id")
          .gte("started_at", todayRange.start)
          .lt("started_at", todayRange.end),
      ]);
      if (employeesResult.error) throw employeesResult.error;
      if (sessionsResult.error) throw sessionsResult.error;
      const employees = employeesResult.data ?? [];
      const presentIds = new Set(
        (sessionsResult.data ?? []).map((session) => session.user_id).filter(Boolean),
      );
      return {
        present: employees.filter((employee) => presentIds.has(employee.id)),
        absent: employees.filter((employee) => !presentIds.has(employee.id)),
      };
    },
  });
  const topCallers = useQuery({
    queryKey: ["dashboard-top-callers-today", today],
    queryFn: async () => {
      const callers = new Map<string, { id: string; name: string; count: number }>();
      const pageSize = 1000;
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabase
          .from("jobs")
          .select("call_taken_by, taken_by:profiles!jobs_call_taken_by_fkey ( full_name ), site:sites!inner ( is_dummy )")
          .is("deleted_at", null)
          .eq("is_dummy", false)
          .eq("site.is_dummy", false)
          .eq("job_date", today)
          .range(offset, offset + pageSize - 1);
        if (error) throw error;

        for (const row of data ?? []) {
          if (!row.call_taken_by) continue;
          const name = row.taken_by?.[0]?.full_name || "Unknown employee";
          const caller = callers.get(row.call_taken_by);
          if (caller) caller.count += 1;
          else callers.set(row.call_taken_by, { id: row.call_taken_by, name, count: 1 });
        }
        if ((data ?? []).length < pageSize) break;
      }
      return [...callers.values()]
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
        .slice(0, 5);
    },
    enabled: profile?.role === "team_lead" || profile?.role === "admin",
  });
  useEffect(() => {
    if (!attendanceOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAttendanceOpen(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [attendanceOpen]);
  const rangeLabel = formatRangeLabel(selectedRange.start, selectedDay);
  const kolkata = kolkataDate();

  if (!profile) return null;

  const statusRows = stats.data?.byFinalStatus ?? [];
  const totalStatusCount = statusRows.reduce((total, row) => total + row.count, 0);
  const circumference = 2 * Math.PI * 48;
  const statusSegments = statusRows.map((row, index) => {
    const length = totalStatusCount ? (row.count / totalStatusCount) * circumference : 0;
    const offset = statusRows.slice(0, index).reduce(
      (total, previous) => total + (previous.count / totalStatusCount) * circumference,
      0,
    );
    return { ...row, length, offset };
  });
  const projects = [...(projectDashboard.data ?? [])].sort((a, b) =>
    b.total_sites - a.total_sites ||
    a.project_name.localeCompare(b.project_name),
  );
  const statsLoading = stats.isPending && !stats.data;
  const statsUnavailable = stats.isError && !stats.data;
  const totalJobsToday = stats.data?.jobsToday ?? 0;
  const completedJobsToday = stats.data?.completedToday ?? 0;
  const completionRate = totalJobsToday
    ? `${Math.round((completedJobsToday / totalJobsToday) * 100)}%`
    : "No jobs";

  return (
    <div className="dashboard-page">
      <header className="dashboard-header">
        <div>
          <p className="dashboard-eyebrow">Team Operations</p>
          <h1>Dashboard</h1>
          <p className="dashboard-welcome">Welcome back, <strong>{profile.full_name}</strong></p>
        </div>
        <div className="dashboard-header-actions">
          <div className="dashboard-date">
            <strong>{kolkata.weekday}</strong>
            <span>{kolkata.date} · Asia/Kolkata</span>
          </div>
          <button type="button" className="secondary dashboard-refresh" onClick={() => void stats.refetch()} disabled={stats.isFetching}>
            <Icon name="reports" size={17} />
            {stats.isFetching ? "Refreshing" : "Refresh"}
          </button>
        </div>
      </header>

      <section className="dashboard-filter card" aria-label="Reporting period">
        <div className="dashboard-filter-fields">
          <label>Reporting month
            <input type="month" value={selectedMonth} max={currentMonth} onChange={(event) => {
              if (event.target.value && event.target.value <= currentMonth) {
                setSelectedMonth(event.target.value);
                setSelectedDay("");
              }
            }} />
          </label>
          <label>Specific day
            <input type="date" value={selectedDay} max={today} onChange={(event) => {
              if (event.target.value && event.target.value <= today) setSelectedDay(event.target.value);
            }} />
          </label>
          {selectedDay && <button type="button" className="secondary" onClick={() => setSelectedDay("")}>Clear day</button>}
        </div>
        <span className="reporting-period">Showing: <strong>{rangeLabel}</strong></span>
      </section>

      {stats.isError && <div className="banner error" role="alert">
        {stats.data ? "Could not refresh dashboard data. Showing the last loaded values." : "Could not load dashboard data."}
        {" "}<button type="button" className="secondary" onClick={() => void stats.refetch()}>Retry</button>
      </div>}

      {profile.role !== "support" && (
        <section className="dashboard-kpi-group" aria-labelledby="dashboard-today-heading">
          <div className="dashboard-kpi-group-heading">
            <div>
              <p className="dashboard-eyebrow">Today</p>
              <h2 id="dashboard-today-heading">Today</h2>
            </div>
          </div>
          <div className="kpi-row premium-kpi-row" aria-label="Today metrics">
            <KpiCard label="Active Employees" value={stats.data?.activeEmployees} icon="users" tone="teal" to="/users" isLoading={statsLoading} isUnavailable={statsUnavailable} />
            <KpiCard label="Logged In Today" value={attendance.data?.present.length} icon="activity" tone="blue" onClick={() => setAttendanceOpen(true)} isLoading={attendance.isPending && !attendance.data} isUnavailable={attendance.isError && !attendance.data} />
            <KpiCard label="Jobs Today" value={stats.data?.jobsToday} icon="clipboard-list" tone="purple" to={`/jobs?dateFrom=${today}&dateTo=${today}`} isLoading={statsLoading} isUnavailable={statsUnavailable} />
            <KpiCard label="Completion Rate" value={completionRate} icon="chart" tone="ok" to={`/jobs?dateFrom=${today}&dateTo=${today}&finalStatus=Completed`} isLoading={statsLoading} isUnavailable={statsUnavailable} />
            <KpiCard label="Handover Pending Today" value={stats.data?.handoverPendingToday} icon="clipboard-list" tone="warn" to={`/jobs?dateFrom=${today}&dateTo=${today}&handover=Pending`} isLoading={statsLoading} isUnavailable={statsUnavailable} />
            <KpiCard label="Material Pending Today" value={stats.data?.materialPendingToday} icon="smartphone" tone="bad" to={`/reports?tab=hardware&pending=1&dateFrom=${today}&dateTo=${today}`} isLoading={statsLoading} isUnavailable={statsUnavailable} />
            <KpiCard label="Live Today" value={stats.data?.liveToday} icon="chart" tone="ok" to={`/jobs?dateFrom=${today}&dateTo=${today}&finalStatus=Live`} isLoading={statsLoading} isUnavailable={statsUnavailable} />
          </div>
        </section>
      )}
      <section className="dashboard-kpi-group" aria-labelledby="dashboard-overview-heading">
        <div className="dashboard-kpi-group-heading">
          <div>
            <p className="dashboard-eyebrow">Reporting period</p>
            <h2 id="dashboard-overview-heading">Sites &amp; Jobs Overview</h2>
          </div>
        </div>
        <div className="kpi-row premium-kpi-row" aria-label="Sites and jobs overview metrics">
          <KpiCard label="Active sites" value={stats.data?.activeSites} icon="building" tone="blue" to="/sites?status=Active" isLoading={statsLoading} isUnavailable={statsUnavailable} />
          <KpiCard label="Total Job" value={stats.data?.totalJobsThisMonth} icon="clipboard-list" tone="neutral" to="/jobs" isLoading={statsLoading} isUnavailable={statsUnavailable} />
          <KpiCard label="Total Live" value={stats.data?.completedThisMonth} icon="chart" tone="ok" to="/jobs" isLoading={statsLoading} isUnavailable={statsUnavailable} />
          <KpiCard label="Handover pending" value={stats.data?.pendingHandover} icon="clipboard-list" tone="warn" to="/jobs?handover=Pending" isLoading={statsLoading} isUnavailable={statsUnavailable} />
          <KpiCard label="Material Status" value={stats.data?.pendingMaterial} icon="smartphone" tone="bad" to="/reports?tab=hardware&pending=1" isLoading={statsLoading} isUnavailable={statsUnavailable} />
        </div>
      </section>
      {attendanceOpen && (
        <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setAttendanceOpen(false)}>
          <section className="modal attendance-modal" role="dialog" aria-modal="true" aria-labelledby="attendance-title">
            <div className="attendance-modal-heading">
              <h2 id="attendance-title">Logged In Today</h2>
              <button type="button" className="secondary" onClick={() => setAttendanceOpen(false)}>Close</button>
            </div>
            {attendance.isError ? (
              <div className="banner error" role="alert">
                Could not load today&apos;s attendance.
                {" "}<button type="button" className="secondary" onClick={() => void attendance.refetch()}>Retry</button>
              </div>
            ) : attendance.isPending ? (
              <div className="empty-state compact" role="status">Loading attendance…</div>
            ) : (
              <div className="attendance-lists">
                {([
                  { id: "present", title: "Present today", employees: attendance.data?.present ?? [] },
                  { id: "absent", title: "Absent today", employees: attendance.data?.absent ?? [] },
                ]).map((group) => (
                  <section className="attendance-list-panel" key={group.id} aria-labelledby={`attendance-${group.id}-heading`}>
                    <h3 id={`attendance-${group.id}-heading`}>{group.title}<span>{group.employees.length}</span></h3>
                    {group.employees.length === 0 ? (
                      <p className="attendance-empty">No employees in this list.</p>
                    ) : (
                      <ul className="attendance-list">
                        {group.employees.map((employee) => (
                          <li key={employee.id}>
                            <Avatar name={employee.full_name || "Unknown employee"} size={32} />
                            <span>{employee.full_name || "Unknown employee"}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
      <section className="card quick-actions">
        <div className="section-heading"><div><p className="dashboard-eyebrow">Shortcuts</p><h2>Quick Actions</h2></div></div>
        <div className="quick-action-grid">
          <Link className="quick-action" to="/jobs"><span><Icon name="plus" /></span><strong>New Job</strong></Link>
          <Link className="quick-action" to="/sites"><span><Icon name="sites" /></span><strong>Add Site</strong></Link>
          {(profile.role === "team_lead" || profile.role === "admin") && (
            <Link className="quick-action" to="/reports"><span><Icon name="reports" /></span><strong>View Reports</strong></Link>
          )}
        </div>
      </section>

      <section className="dashboard-summary-grid">
        <section className="card today-summary">
          <div className="section-heading"><div><p className="dashboard-eyebrow">Operations</p><h2>Today’s Work Summary</h2></div></div>
          <div className="summary-rows">
            {[
              { label: "Jobs created today", count: stats.data?.jobsToday, icon: "clipboard-list" as IconName, to: "/jobs" },
              { label: "Jobs completed today", count: stats.data?.completedToday, icon: "chart" as IconName, to: "/jobs?finalStatus=Completed" },
              { label: "Live jobs today", count: stats.data?.liveToday, icon: "clipboard-list" as IconName, to: "/jobs?finalStatus=Live" },
              { label: "Pending jobs today", count: stats.data?.pendingToday, icon: "list" as IconName, to: "/jobs?finalStatus=Pending" },
            ].map((row) => (
              <Link className="summary-row" to={row.to} key={row.label}>
                <span className="summary-icon"><Icon name={row.icon} size={18} /></span>
                <span>{row.label}</span>
                <strong>{row.count ?? (stats.isLoading ? "..." : "—")}</strong>
              </Link>
            ))}
          </div>
        </section>

        <section className="card final-status-card">
          <div className="section-heading"><div><p className="dashboard-eyebrow">Reporting period</p><h2>Final Status Overview</h2></div><strong className="section-total">{stats.data ? totalStatusCount : "—"}</strong></div>
          {!stats.data ? (
            <div className="empty-state compact" role={stats.isError ? "alert" : "status"}>
              <span>{stats.isError ? "Status overview unavailable." : "Loading status overview…"}</span>
            </div>
          ) : statusRows.length === 0 ? (
            <div className="empty-state compact"><Icon name="empty" /><span>No jobs logged in this period.</span></div>
          ) : (
            <div className="status-donut-layout">
              <div className="status-donut-wrap">
                <svg className="status-donut" viewBox="0 0 120 120" role="img" aria-label={`Final status breakdown, ${totalStatusCount} jobs`}>
                  <circle className="status-donut-track" cx="60" cy="60" r="48" />
                  <g transform="rotate(-90 60 60)">
                    {statusSegments.map((segment) => (
                      <circle key={segment.name} className="status-donut-segment" cx="60" cy="60" r="48"
                        stroke={STATUS_COLORS[segment.name] ?? "var(--zy-blue)"}
                        strokeDasharray={`${segment.length} ${circumference - segment.length}`}
                        strokeDashoffset={-segment.offset} />
                    ))}
                  </g>
                </svg>
                <span className="status-donut-total">{totalStatusCount}<small>jobs</small></span>
              </div>
              <ul className="status-donut-legend">
                {statusRows.map((row) => (
                  <li key={row.name}>
                    <span className="status-donut-swatch" style={{ background: STATUS_COLORS[row.name] ?? "var(--zy-blue)" }} />
                    <span>{row.name}</span><strong>{row.count}</strong>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </section>

      {(profile.role === "team_lead" || profile.role === "admin") && (
        <section className="card top-callers-card">
          <div className="section-heading">
            <div><p className="dashboard-eyebrow">Today</p><h2>Top callers today</h2></div>
          </div>
          {topCallers.isError ? (
            <div className="banner error">Could not load today&apos;s top callers.</div>
          ) : topCallers.isPending ? (
            <div className="activity-skeleton">{[1, 2, 3].map((item) => <span className="skeleton-bar" key={item} />)}</div>
          ) : (topCallers.data?.length ?? 0) === 0 ? (
            <div className="empty-state compact"><Icon name="empty" /><span>No calls taken today.</span></div>
          ) : (
            <ol className="top-callers-list">
              {topCallers.data?.map((caller) => (
                <li key={caller.id}>
                  <Avatar name={caller.name} size={34} />
                  <div><strong>{caller.name}</strong><span>{caller.count === 1 ? "call" : "calls"} taken today</span></div>
                  <strong className="top-caller-count">{caller.count}</strong>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      <section className="card projects-overview">
        <div className="section-heading">
          <div><p className="dashboard-eyebrow">Portfolio</p><h2>Projects Overview</h2></div>
          <span className="muted small">{projectDashboard.data ? `${projects.length} projects` : projectDashboard.isError ? "Unavailable" : "Loading projects…"}</span>
        </div>
        {projectDashboard.isError && <div className="banner error" role="alert">
          {projectDashboard.data ? "Could not refresh project data. Showing the last loaded results." : "Could not load project data."}
          {" "}<button type="button" className="secondary" onClick={() => void projectDashboard.refetch()}>Retry</button>
        </div>}
        {(projectDashboard.data || projectDashboard.isLoading) && (
          <div className="table-wrap projects-table-wrap">
            <table>
              <thead><tr><th>Project Name</th><th>Total Sites</th><th>Live</th><th>Pending</th><th>Handover Pending</th><th>Material Pending</th><th>Progress</th></tr></thead>
              <tbody>
                {projectDashboard.isLoading && <TableSkeleton columns={7} rows={5} />}
                {!projectDashboard.isLoading && projects.length === 0 && <TableEmptyState columns={7} message="No project data available." />}
                {projects.map((project) => {
                  const progress = project.total_sites ? Math.round((project.live_sites / project.total_sites) * 100) : 0;
                  return (
                    <tr key={project.project_id}>
                      <td><strong>{project.project_name}</strong><span className="project-type-subtitle">{project.project_type_name}</span></td>
                      <td>{project.total_sites}</td><td><span className="table-status live">{project.live_sites}</span></td>
                      <td>{project.pending_sites}</td><td>{project.handover_pending_sites}</td><td>{project.material_pending_sites}</td>
                      <td><div className="project-progress"><span><i style={{ width: `${progress}%` }} /></span><strong>{progress}%</strong></div></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

    </div>
  );
}
