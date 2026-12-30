import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useAuth } from "../auth/auth-context";
import {
  calculateProjectAverageCallTime,
  employeeProductivityDateBoundary,
  fetchAllPages,
  type EmployeeProductivityAvailabilityInterval,
} from "../lib/employee-productivity";
import {
  currentMonthStart,
  kolkataDateRange,
  kolkataTodayDate,
  kolkataTodayRange,
  useDashboardStats,
  useProjectDashboard,
} from "../lib/dashboard-queries";
import { useProjects } from "../lib/queries";
import Icon, { type IconName } from "../components/Icon";
import Avatar from "../components/Avatar";
import { TableEmptyState, TableSkeleton } from "../components/TableStates";
import { supabase } from "../lib/supabase";
import { createPageContext } from "../lib/route-context";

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

function previousDay(dateValue: string): string {
  const date = new Date(`${dateValue}T00:00:00`);
  date.setDate(date.getDate() - 1);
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
  state,
}: {
  label: string;
  value: number | string | undefined;
  icon: IconName;
  tone?: "blue" | "neutral" | "ok" | "warn" | "bad" | "purple" | "teal";
  to?: string;
  onClick?: () => void;
  isLoading: boolean;
  isUnavailable: boolean;
  state?: unknown;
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
  if (to) return <Link to={to} state={state} className={className} aria-busy={isLoading}>{content}</Link>;
  if (onClick) return <button type="button" className={`${className} kpi-button`} onClick={onClick} aria-busy={isLoading}>{content}</button>;
  return <div className={className} aria-busy={isLoading}>{content}</div>;
}

function getProfileName(
  profile: { full_name: string } | { full_name: string }[] | null | undefined,
): string | undefined {
  return Array.isArray(profile) ? profile[0]?.full_name : profile?.full_name;
}

interface PortfolioJob {
  id: string;
  call_taken_by: string | null;
  final_status: string;
  handover_status: string;
  material_issues: { problem: string; status: string }[] | null;
}

type PortfolioRelation<T> = T | T[] | null;

interface PortfolioSiteRow {
  id: string;
  project_id: string;
}

interface PortfolioProjectJobRow {
  id: string;
  site_id: string;
  final_status: string;
  handover_status: string;
  site: PortfolioRelation<{ project_id: string }>;
}

interface PortfolioProjectMaterialRow {
  id: string;
  job: PortfolioRelation<{
    site: PortfolioRelation<{ project_id: string }>;
  }>;
}

interface PortfolioProjectMetrics {
  totalSites: number;
  liveJobs: number;
  pendingJobs: number;
  handoverPendingJobs: number;
  materialPending: number;
  progress: number;
}

interface PortfolioSupportEmployee {
  id: string;
  full_name: string;
}

function resolvePortfolioRelation<T>(relation: PortfolioRelation<T>): T | undefined {
  return Array.isArray(relation) ? relation[0] : relation ?? undefined;
}

async function fetchPortfolioPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{
    data: T[] | null;
    error: { message: string } | null;
  }>,
): Promise<T[]> {
  const pageSize = 500;
  const rows: T[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await fetchPage(offset, offset + pageSize - 1);
    if (error) throw error;
    const page = data ?? [];
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}

function summarizePortfolioJobs(jobs: PortfolioJob[]) {
  const jobIds = new Set<string>();
  const liveJobIds = new Set<string>();
  const liveCompletedJobIds = new Set<string>();
  const faultyJobIds = new Set<string>();
  const handoverPendingJobIds = new Set<string>();
  let materialPending = 0;

  for (const job of jobs) {
    jobIds.add(job.id);
    if (job.final_status === "Live") liveJobIds.add(job.id);
    if (job.final_status === "Live" || job.final_status === "Completed") {
      liveCompletedJobIds.add(job.id);
    }
    if (job.handover_status === "Pending") handoverPendingJobIds.add(job.id);
    materialPending += job.material_issues?.filter((issue) => issue.status === "Pending").length ?? 0;
    if (job.material_issues?.some((issue) => issue.problem === "Faulty" && issue.status === "Pending")) {
      faultyJobIds.add(job.id);
    }
  }

  return {
    totalJobs: jobIds.size,
    liveJobs: liveJobIds.size,
    liveCompletedJobs: liveCompletedJobIds.size,
    faultyJobs: faultyJobIds.size,
    handoverPendingJobs: handoverPendingJobIds.size,
    materialPending,
  };
}

function formatPortfolioRatio(numerator: number, denominator: number): string {
  if (!denominator) return "0%";
  return `${Number(((numerator / denominator) * 100).toFixed(1))}%`;
}

function createPortfolioJobNavigation(
  projectId: string,
  range: { start: string; end: string },
  employeeId = "",
  finalStatus = "",
  handover = "",
) {
  const dateTo = previousDay(range.end);
  const params = new URLSearchParams({
    projectId,
    dateFrom: range.start,
    dateTo,
  });
  if (employeeId) params.set("callTakenBy", employeeId);
  if (finalStatus) params.set("finalStatus", finalStatus);
  if (handover) params.set("handover", handover);
  return {
    to: `/jobs?${params.toString()}`,
    state: createPageContext("jobs", {
      page: 0,
      searchInput: "",
      search: "",
      projectId,
      callTakenBy: employeeId,
      callType: "",
      handover,
      finalStatus,
      vendorType: "",
      dateFrom: range.start,
      dateTo,
      dummyFilter: "real",
    }),
  };
}

function PortfolioRatioCards({
  summary,
  isLoading,
  isUnavailable,
}: {
  summary: ReturnType<typeof summarizePortfolioJobs>;
  isLoading: boolean;
  isUnavailable: boolean;
}) {
  return (
    <div className="kpi-row">
      <KpiCard label="Live Ratio" value={formatPortfolioRatio(summary.liveJobs, summary.totalJobs)} icon="chart" tone="blue" isLoading={isLoading} isUnavailable={isUnavailable} />
      <KpiCard label="Faulty Material Ratio" value={formatPortfolioRatio(summary.faultyJobs, summary.totalJobs)} icon="smartphone" tone="purple" isLoading={isLoading} isUnavailable={isUnavailable} />
      <KpiCard label="Handover Pending Ratio" value={formatPortfolioRatio(summary.handoverPendingJobs, summary.totalJobs)} icon="clipboard-list" tone="warn" isLoading={isLoading} isUnavailable={isUnavailable} />
    </div>
  );
}

function PortfolioEmployeeMetricCards({
  summary,
  isLoading,
  isUnavailable,
  projectId,
  employeeId,
  range,
  averageCallTime,
}: {
  summary: ReturnType<typeof summarizePortfolioJobs>;
  isLoading: boolean;
  isUnavailable: boolean;
  projectId: string;
  employeeId: string;
  range: { start: string; end: string };
  averageCallTime: string;
}) {
  const totalJobsNavigation = createPortfolioJobNavigation(projectId, range, employeeId);
  const liveCompletedNavigation = createPortfolioJobNavigation(projectId, range, employeeId, "Completed,Live");
  const handoverPendingNavigation = createPortfolioJobNavigation(projectId, range, employeeId, "", "Pending");
  const materialParams = new URLSearchParams({
    tab: "hardware",
    pending: "1",
    projectId,
    employeeId,
    dateFrom: range.start,
    dateTo: previousDay(range.end),
  });
  return (
    <div className="kpi-row premium-kpi-row" aria-label="Employee Portfolio metrics">
      <KpiCard label="Total Jobs" value={summary.totalJobs} icon="clipboard-list" tone="neutral" to={totalJobsNavigation.to} state={totalJobsNavigation.state} isLoading={isLoading} isUnavailable={isUnavailable} />
      <KpiCard label="Live + Completed" value={summary.liveCompletedJobs} icon="chart" tone="ok" to={liveCompletedNavigation.to} state={liveCompletedNavigation.state} isLoading={isLoading} isUnavailable={isUnavailable} />
      <KpiCard label="Material Status" value={summary.materialPending} icon="smartphone" tone="bad" to={`/reports?${materialParams.toString()}`} isLoading={isLoading} isUnavailable={isUnavailable} />
      <KpiCard label="Handover Pending" value={summary.handoverPendingJobs} icon="clipboard-list" tone="warn" to={handoverPendingNavigation.to} state={handoverPendingNavigation.state} isLoading={isLoading} isUnavailable={isUnavailable} />
      <KpiCard label="Average Call Time" value={averageCallTime} icon="activity" tone="blue" isLoading={isLoading} isUnavailable={isUnavailable} />
    </div>
  );
}

export default function HomePage() {
  const { profile } = useAuth();
  const [selectedMonth, setSelectedMonth] = useState(() => currentMonthStart().slice(0, 7));
  const [selectedDay, setSelectedDay] = useState("");
  const [selectedPortfolioProjectId, setSelectedPortfolioProjectId] = useState("");
  const [selectedPortfolioEmployeeId, setSelectedPortfolioEmployeeId] = useState("");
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
  const dailyDate = selectedDay || today;
  const rangeLabel = formatRangeLabel(selectedRange.start, selectedDay);
  const dailyLabel = selectedDay ? rangeLabel : "Today";
  const dailyPhrase = selectedDay ? `on ${rangeLabel}` : "today";
  const dailyRange = selectedDay
    ? kolkataDateRange(selectedRange.start, selectedRange.end)
    : todayRange;
  const liveAndCompletedJobsUrl = `/jobs?dateFrom=${selectedRange.start}&dateTo=${previousDay(selectedRange.end)}&finalStatus=Completed%2CLive`;
  const stats = useDashboardStats(selectedRange, dailyRange);
  const projectDashboard = useProjectDashboard();
  const projectLookup = useProjects();
  const activeProjects = (projectLookup.data ?? []).filter((project) => project.is_active);
  const portfolioProjectIds = [...new Set((projectDashboard.data ?? []).map((project) => project.project_id))];
  const allProjectsPortfolioStats = useQuery({
    queryKey: [
      "portfolio-all-project-reporting-stats",
      selectedRange.start,
      selectedRange.end,
      portfolioProjectIds.join(","),
    ],
    enabled: !selectedPortfolioProjectId && projectDashboard.data !== undefined,
    queryFn: async (): Promise<Record<string, PortfolioProjectMetrics>> => {
      if (!portfolioProjectIds.length) return {};

      const [siteRows, jobRows, materialRows] = await Promise.all([
        fetchPortfolioPages<PortfolioSiteRow>((from, to) => supabase
          .from("sites")
          .select("id, project_id")
          .is("deleted_at", null)
          .eq("is_dummy", false)
          .eq("status", "Active")
          .in("project_id", portfolioProjectIds)
          .order("project_id")
          .order("id")
          .range(from, to)),
        fetchPortfolioPages<PortfolioProjectJobRow>((from, to) => supabase
          .from("jobs")
          .select("id, site_id, final_status, handover_status, site:sites!inner ( project_id, is_dummy )")
          .is("deleted_at", null)
          .eq("is_dummy", false)
          .eq("site.is_dummy", false)
          .in("site.project_id", portfolioProjectIds)
          .gte("job_date", selectedRange.start)
          .lt("job_date", selectedRange.end)
          .order("id")
          .range(from, to)),
        fetchPortfolioPages<PortfolioProjectMaterialRow>((from, to) => supabase
          .from("material_issues")
          .select("id, job:jobs!inner ( is_dummy, deleted_at, job_date, site:sites!inner ( project_id, is_dummy ) )")
          .eq("status", "Pending")
          .eq("job.is_dummy", false)
          .is("job.deleted_at", null)
          .eq("job.site.is_dummy", false)
          .in("job.site.project_id", portfolioProjectIds)
          .gte("job.job_date", selectedRange.start)
          .lt("job.job_date", selectedRange.end)
          .order("id")
          .range(from, to)),
      ]);

      const aggregates = new Map<string, {
        siteIds: Set<string>;
        jobIds: Set<string>;
        liveJobIds: Set<string>;
        pendingJobIds: Set<string>;
        handoverPendingJobIds: Set<string>;
        materialIssueIds: Set<string>;
      }>();
      for (const projectId of portfolioProjectIds) {
        aggregates.set(projectId, {
          siteIds: new Set(),
          jobIds: new Set(),
          liveJobIds: new Set(),
          pendingJobIds: new Set(),
          handoverPendingJobIds: new Set(),
          materialIssueIds: new Set(),
        });
      }

      for (const site of siteRows) {
        aggregates.get(site.project_id)?.siteIds.add(site.id);
      }
      for (const job of jobRows) {
        const projectId = resolvePortfolioRelation(job.site)?.project_id;
        const aggregate = projectId ? aggregates.get(projectId) : undefined;
        if (!aggregate) continue;
        aggregate.jobIds.add(job.id);
        if (job.final_status === "Live") aggregate.liveJobIds.add(job.id);
        if (job.final_status === "Pending") aggregate.pendingJobIds.add(job.id);
        if (job.handover_status === "Pending") aggregate.handoverPendingJobIds.add(job.id);
      }
      for (const material of materialRows) {
        const job = resolvePortfolioRelation(material.job);
        const projectId = job ? resolvePortfolioRelation(job.site)?.project_id : undefined;
        if (projectId) aggregates.get(projectId)?.materialIssueIds.add(material.id);
      }

      const result: Record<string, PortfolioProjectMetrics> = {};
      for (const [projectId, aggregate] of aggregates) {
        const totalJobs = aggregate.jobIds.size;
        const liveJobs = aggregate.liveJobIds.size;
        result[projectId] = {
          totalSites: aggregate.siteIds.size,
          liveJobs,
          pendingJobs: aggregate.pendingJobIds.size,
          handoverPendingJobs: aggregate.handoverPendingJobIds.size,
          materialPending: aggregate.materialIssueIds.size,
          progress: totalJobs ? Math.round((liveJobs / totalJobs) * 100) : 0,
        };
      }
      return result;
    },
  });
  const projectSupportEmployees = useQuery({
    queryKey: ["portfolio-project-support-employees", selectedPortfolioProjectId],
    enabled: Boolean(selectedPortfolioProjectId),
    queryFn: async (): Promise<PortfolioSupportEmployee[]> => {
      if (!selectedPortfolioProjectId) return [];
      const { data: assignmentRows, error: assignmentError } = await supabase
        .from("profile_projects")
        .select("profile_id")
        .eq("project_id", selectedPortfolioProjectId);
      if (assignmentError) throw assignmentError;

      const profileIds = [...new Set((assignmentRows ?? []).map((row) => row.profile_id as string))];
      if (!profileIds.length) return [];

      const { data, error } = await supabase
        .from("profiles")
        .select("id, full_name")
        .in("id", profileIds)
        .eq("role", "support")
        .eq("is_active", true)
        .eq("is_dummy", false)
        .order("full_name");
      if (error) throw error;
      return (data ?? []) as PortfolioSupportEmployee[];
    },
  });
  const projectReportingStats = useQuery({
    queryKey: [
      "portfolio-project-reporting-stats",
      selectedPortfolioProjectId,
      selectedRange.start,
      selectedRange.end,
    ],
    enabled: Boolean(selectedPortfolioProjectId),
    queryFn: async () => {
      if (!selectedPortfolioProjectId) {
        return {
          activeSites: 0,
          liveCompletedJobs: 0,
          totalJobs: 0,
          materialPending: 0,
          handoverPending: 0,
        };
      }
      const projectJobsQuery = () => supabase
        .from("jobs")
        .select("id, site:sites!inner ( project_id, is_dummy )", { count: "exact", head: true })
        .is("deleted_at", null)
        .eq("is_dummy", false)
        .eq("site.is_dummy", false)
        .eq("site.project_id", selectedPortfolioProjectId);
      const [activeSites, liveCompletedJobs, totalJobs, handoverPending, materialPending] = await Promise.all([
        supabase
          .from("sites")
          .select("id", { count: "exact", head: true })
          .is("deleted_at", null)
          .eq("is_dummy", false)
          .eq("status", "Active")
          .eq("project_id", selectedPortfolioProjectId),
        projectJobsQuery()
          .gte("job_date", selectedRange.start)
          .lt("job_date", selectedRange.end)
          .in("final_status", ["Completed", "Live"]),
        projectJobsQuery()
          .gte("job_date", selectedRange.start)
          .lt("job_date", selectedRange.end),
        projectJobsQuery()
          .eq("handover_status", "Pending")
          .gte("job_date", selectedRange.start.slice(0, 10))
          .lt("job_date", selectedRange.end.slice(0, 10)),
        supabase
          .from("material_issues")
          .select("id, job:jobs!inner ( is_dummy, deleted_at, job_date, site:sites!inner ( project_id, is_dummy ) )", { count: "exact", head: true })
          .eq("status", "Pending")
          .eq("job.is_dummy", false)
          .is("job.deleted_at", null)
          .eq("job.site.is_dummy", false)
          .eq("job.site.project_id", selectedPortfolioProjectId)
          .gte("job.job_date", selectedRange.start.slice(0, 10))
          .lt("job.job_date", selectedRange.end.slice(0, 10)),
      ]);
      const failedResult = [
        activeSites,
        liveCompletedJobs,
        totalJobs,
        handoverPending,
        materialPending,
      ].find((result) => result.error);
      if (failedResult?.error) throw failedResult.error;
      return {
        activeSites: activeSites.count ?? 0,
        liveCompletedJobs: liveCompletedJobs.count ?? 0,
        totalJobs: totalJobs.count ?? 0,
        materialPending: materialPending.count ?? 0,
        handoverPending: handoverPending.count ?? 0,
      };
    },
  });
  const projectJobs = useQuery({
    queryKey: [
      "portfolio-project-employee-jobs",
      selectedPortfolioProjectId,
      selectedPortfolioEmployeeId,
      selectedRange.start,
      selectedRange.end,
    ],
    enabled: Boolean(selectedPortfolioProjectId && selectedPortfolioEmployeeId),
    queryFn: async (): Promise<PortfolioJob[]> => {
      if (!selectedPortfolioProjectId || !selectedPortfolioEmployeeId) return [];
      const pageSize = 500;
      const jobs: PortfolioJob[] = [];
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabase
          .from("jobs")
          .select("id, call_taken_by, final_status, handover_status, site:sites!inner ( project_id, is_dummy ), material_issues ( problem, status )")
          .is("deleted_at", null)
          .eq("is_dummy", false)
          .eq("site.is_dummy", false)
          .eq("site.project_id", selectedPortfolioProjectId)
          .eq("call_taken_by", selectedPortfolioEmployeeId)
          .gte("job_date", selectedRange.start)
          .lt("job_date", selectedRange.end)
          .order("id")
          .range(offset, offset + pageSize - 1);
        if (error) throw error;
        const page = (data ?? []) as PortfolioJob[];
        jobs.push(...page);
        if (page.length < pageSize) return jobs;
      }
    },
  });
  const projectAverageCallTime = useQuery({
    queryKey: [
      "portfolio-project-employee-average-call-time",
      selectedPortfolioProjectId,
      selectedPortfolioEmployeeId,
      selectedRange.start,
      selectedRange.end,
    ],
    enabled: Boolean(selectedPortfolioProjectId && selectedPortfolioEmployeeId),
    queryFn: async (): Promise<string> => {
      if (!selectedPortfolioProjectId || !selectedPortfolioEmployeeId) return "0m";

      const intervals = await fetchAllPages<EmployeeProductivityAvailabilityInterval>((from, to) => {
        let query = supabase
          .from("availability_task_intervals")
          .select("profile_id, project_id, started_at, ended_at")
          .eq("profile_id", selectedPortfolioEmployeeId)
          .eq("project_id", selectedPortfolioProjectId)
          .not("ended_at", "is", null)
          .gte("started_at", employeeProductivityDateBoundary(selectedRange.start))
          .lt("started_at", employeeProductivityDateBoundary(selectedRange.end));

        return query
          .order("started_at", { ascending: false })
          .order("id")
          .range(from, to);
      });

      return calculateProjectAverageCallTime(
        intervals,
        selectedPortfolioProjectId,
        selectedPortfolioEmployeeId,
      );
    },
  });
  const attendance = useQuery({
    queryKey: ["dashboard-attendance", dailyDate],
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
          .gte("started_at", dailyRange.start)
          .lt("started_at", dailyRange.end),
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
    queryKey: ["dashboard-top-callers", dailyDate],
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
          .eq("job_date", dailyDate)
          .range(offset, offset + pageSize - 1);
        if (error) throw error;

        for (const row of data ?? []) {
          if (!row.call_taken_by) continue;
          const name = getProfileName(row.taken_by) || "Unknown employee";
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
  const selectedPortfolioEmployee = projectSupportEmployees.data?.find(
    (employee) => employee.id === selectedPortfolioEmployeeId,
  );
  const selectedEmployeeJobSummary = summarizePortfolioJobs(projectJobs.data ?? []);
  const statsLoading = stats.isPending && !stats.data;
  const statsUnavailable = stats.isError && !stats.data;
  const allProjectsStatsLoading = allProjectsPortfolioStats.isPending && !allProjectsPortfolioStats.data;
  const totalJobsToday = stats.data?.jobsToday ?? 0;
  const liveJobsToday = stats.data?.liveToday ?? 0;
  const completionRate = totalJobsToday
    ? `${Math.round((liveJobsToday / totalJobsToday) * 100)}%`
    : "0%";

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
              <p className="dashboard-eyebrow">{dailyLabel}</p>
              <h2 id="dashboard-today-heading">{dailyLabel}</h2>
            </div>
          </div>
          <div className="kpi-row premium-kpi-row" aria-label={`${dailyLabel} metrics`}>
            <KpiCard label="Active Employees" value={stats.data?.activeEmployees} icon="users" tone="teal" to="/users" isLoading={statsLoading} isUnavailable={statsUnavailable} />
            <KpiCard label={`Logged In ${dailyLabel}`} value={attendance.data?.present.length} icon="activity" tone="blue" onClick={() => setAttendanceOpen(true)} isLoading={attendance.isPending && !attendance.data} isUnavailable={attendance.isError && !attendance.data} />
            <KpiCard label={`Jobs ${dailyLabel}`} value={stats.data?.jobsToday} icon="clipboard-list" tone="purple" to={`/jobs?dateFrom=${dailyDate}&dateTo=${dailyDate}`} isLoading={statsLoading} isUnavailable={statsUnavailable} />
            <KpiCard label="Completion Rate" value={completionRate} icon="chart" tone="ok" to={`/jobs?dateFrom=${dailyDate}&dateTo=${dailyDate}&finalStatus=Completed`} isLoading={statsLoading} isUnavailable={statsUnavailable} />
            <KpiCard label={`Handover Pending ${dailyLabel}`} value={stats.data?.handoverPendingToday} icon="clipboard-list" tone="warn" to={`/jobs?dateFrom=${dailyDate}&dateTo=${dailyDate}&handover=Pending`} isLoading={statsLoading} isUnavailable={statsUnavailable} />
            <KpiCard label={`Material Pending ${dailyLabel}`} value={stats.data?.materialPendingToday} icon="smartphone" tone="bad" to={`/reports?tab=hardware&pending=1&dateFrom=${dailyDate}&dateTo=${dailyDate}`} isLoading={statsLoading} isUnavailable={statsUnavailable} />
            <KpiCard label={`Live ${dailyLabel}`} value={stats.data?.liveToday} icon="chart" tone="ok" to={`/jobs?dateFrom=${dailyDate}&dateTo=${dailyDate}&finalStatus=Live`} isLoading={statsLoading} isUnavailable={statsUnavailable} />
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
          <KpiCard label="Live + Completed" value={stats.data?.completedThisMonth} icon="chart" tone="ok" to={liveAndCompletedJobsUrl} isLoading={statsLoading} isUnavailable={statsUnavailable} />
          <KpiCard label="Handover pending" value={stats.data?.pendingHandover} icon="clipboard-list" tone="warn" to="/jobs?handover=Pending" isLoading={statsLoading} isUnavailable={statsUnavailable} />
          <KpiCard label="Material Status" value={stats.data?.pendingMaterial} icon="smartphone" tone="bad" to="/reports?tab=hardware&pending=1" isLoading={statsLoading} isUnavailable={statsUnavailable} />
        </div>
      </section>
      {attendanceOpen && (
        <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setAttendanceOpen(false)}>
          <section className="modal attendance-modal" role="dialog" aria-modal="true" aria-labelledby="attendance-title">
            <div className="attendance-modal-heading">
              <h2 id="attendance-title">Logged In {dailyLabel}</h2>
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
                  { id: "present", title: `Logged in ${dailyPhrase}`, employees: attendance.data?.present ?? [] },
                  { id: "absent", title: `Not logged in ${dailyPhrase}`, employees: attendance.data?.absent ?? [] },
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

      {(profile.role === "team_lead" || profile.role === "admin") && (
        <section className="card top-callers-card">
          <div className="section-heading">
            <div><p className="dashboard-eyebrow">{dailyLabel}</p><h2>Top callers {dailyPhrase}</h2></div>
          </div>
          {topCallers.isError ? (
            <div className="banner error">Could not load today&apos;s top callers.</div>
          ) : topCallers.isPending ? (
            <div className="activity-skeleton">{[1, 2, 3].map((item) => <span className="skeleton-bar" key={item} />)}</div>
          ) : (topCallers.data?.length ?? 0) === 0 ? (
            <div className="empty-state compact"><Icon name="empty" /><span>No calls taken {dailyPhrase}.</span></div>
          ) : (
            <ol className="top-callers-list">
              {topCallers.data?.map((caller) => (
                <li key={caller.id}>
                  <Avatar name={caller.name} size={34} />
                  <div><strong>{caller.name}</strong><span>{caller.count === 1 ? "call" : "calls"} taken {dailyPhrase}</span></div>
                  <strong className="top-caller-count">{caller.count}</strong>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      <section className="card projects-overview">
        <div className="section-heading" style={{ flexWrap: "wrap" }}>
          <div><p className="dashboard-eyebrow">Portfolio</p><h2>Projects Overview</h2></div>
          <select
            aria-label="Portfolio project"
            style={{ width: "min(100%, 260px)" }}
            value={selectedPortfolioProjectId}
            onChange={(event) => {
              setSelectedPortfolioProjectId(event.target.value);
              setSelectedPortfolioEmployeeId("");
            }}
            disabled={projectLookup.isLoading}
          >
            <option value="">All Projects</option>
            {activeProjects.map((project) => (
              <option key={project.id} value={project.id}>{project.name}</option>
            ))}
          </select>
        </div>
        {projectDashboard.isError && <div className="banner error" role="alert">
          {projectDashboard.data ? "Could not refresh project data. Showing the last loaded results." : "Could not load project data."}
          {" "}<button type="button" className="secondary" onClick={() => void projectDashboard.refetch()}>Retry</button>
        </div>}
        {!selectedPortfolioProjectId && allProjectsPortfolioStats.isError && <div className="banner error" role="alert">
          Could not load Reporting Period metrics for the portfolio.
          {" "}<button type="button" className="secondary" onClick={() => void allProjectsPortfolioStats.refetch()}>Retry</button>
        </div>}
        {projectLookup.isError && <div className="banner error" role="alert">
          Could not load active projects.
          {" "}<button type="button" className="secondary" onClick={() => void projectLookup.refetch()}>Retry</button>
        </div>}
        {!selectedPortfolioProjectId && (projectDashboard.data || projectDashboard.isLoading) && (
          <div className="table-wrap projects-table-wrap">
            <table>
              <thead><tr><th>Project Name</th><th>Total Sites</th><th>Live</th><th>Pending</th><th>Handover Pending</th><th>Material Pending</th><th>Progress</th></tr></thead>
              <tbody>
                {(projectDashboard.isLoading || allProjectsStatsLoading) && <TableSkeleton columns={7} rows={5} />}
                {!projectDashboard.isLoading && !allProjectsStatsLoading && projects.length === 0 && <TableEmptyState columns={7} message="No project data available." />}
                {!projectDashboard.isLoading && !allProjectsStatsLoading && projects.map((project) => {
                  const metrics = allProjectsPortfolioStats.data?.[project.project_id];
                  const progress = metrics?.progress ?? 0;
                  return (
                    <tr key={project.project_id}>
                      <td><strong>{project.project_name}</strong><span className="project-type-subtitle">{project.project_type_name}</span></td>
                      <td>{metrics?.totalSites ?? "—"}</td><td><span className="table-status live">{metrics?.liveJobs ?? "—"}</span></td>
                      <td>{metrics?.pendingJobs ?? "—"}</td><td>{metrics?.handoverPendingJobs ?? "—"}</td><td>{metrics?.materialPending ?? "—"}</td>
                      <td><div className="project-progress"><span><i style={{ width: `${progress}%` }} /></span><strong>{metrics ? `${progress}%` : "—"}</strong></div></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {selectedPortfolioProjectId && (
          <div>
            <div className="dashboard-kpi-group-heading">
              <div>
                <p className="dashboard-eyebrow">Project Overview</p>
                <h3>{activeProjects.find((project) => project.id === selectedPortfolioProjectId)?.name ?? "Selected project"}</h3>
              </div>
            </div>
            <section className="dashboard-filter card" aria-label="Project reporting period">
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
            {projectReportingStats.isError && <div className="banner error" role="alert">
              Could not load this project&apos;s reporting-period metrics.
              {" "}<button type="button" className="secondary" onClick={() => void projectReportingStats.refetch()}>Retry</button>
            </div>}
            <div className="kpi-row premium-kpi-row" aria-label="Selected project Sites and Jobs Overview metrics">
              <KpiCard
                label="Total Active Sites"
                value={projectReportingStats.data?.activeSites}
                icon="building"
                tone="blue"
                to="/sites"
                state={createPageContext("sites", {
                  page: 0,
                  searchInput: "",
                  search: "",
                  projectId: selectedPortfolioProjectId,
                  stateName: "",
                  status: "Active",
                  dummyFilter: "real",
                })}
                isLoading={projectReportingStats.isPending && !projectReportingStats.data}
                isUnavailable={projectReportingStats.isError && !projectReportingStats.data}
              />
              <KpiCard
                label="Live + Completed"
                value={projectReportingStats.data?.liveCompletedJobs}
                icon="chart"
                tone="ok"
                to={createPortfolioJobNavigation(selectedPortfolioProjectId, selectedRange, "", "Completed,Live").to}
                state={createPortfolioJobNavigation(selectedPortfolioProjectId, selectedRange, "", "Completed,Live").state}
                isLoading={projectReportingStats.isPending && !projectReportingStats.data}
                isUnavailable={projectReportingStats.isError && !projectReportingStats.data}
              />
              <KpiCard
                label="Total Jobs"
                value={projectReportingStats.data?.totalJobs}
                icon="clipboard-list"
                tone="neutral"
                to={createPortfolioJobNavigation(selectedPortfolioProjectId, selectedRange).to}
                state={createPortfolioJobNavigation(selectedPortfolioProjectId, selectedRange).state}
                isLoading={projectReportingStats.isPending && !projectReportingStats.data}
                isUnavailable={projectReportingStats.isError && !projectReportingStats.data}
              />
              <KpiCard
                label="Material Status"
                value={projectReportingStats.data?.materialPending}
                icon="smartphone"
                tone="bad"
                to={`/reports?${new URLSearchParams({
                  tab: "hardware",
                  pending: "1",
                  projectId: selectedPortfolioProjectId,
                  dateFrom: selectedRange.start,
                  dateTo: previousDay(selectedRange.end),
                }).toString()}`}
                isLoading={projectReportingStats.isPending && !projectReportingStats.data}
                isUnavailable={projectReportingStats.isError && !projectReportingStats.data}
              />
              <KpiCard
                label="Handover pending"
                value={projectReportingStats.data?.handoverPending}
                icon="clipboard-list"
                tone="warn"
                to={createPortfolioJobNavigation(selectedPortfolioProjectId, selectedRange, "", "", "Pending").to}
                state={createPortfolioJobNavigation(selectedPortfolioProjectId, selectedRange, "", "", "Pending").state}
                isLoading={projectReportingStats.isPending && !projectReportingStats.data}
                isUnavailable={projectReportingStats.isError && !projectReportingStats.data}
              />
            </div>

            <div className="dashboard-kpi-group-heading">
              <div><p className="dashboard-eyebrow">Project team</p><h3>Project Support Employees</h3></div>
            </div>
            {projectSupportEmployees.isError ? (
              <div className="banner error" role="alert">
                Could not load Support employees assigned to this project.
                {" "}<button type="button" className="secondary" onClick={() => void projectSupportEmployees.refetch()}>Retry</button>
              </div>
            ) : projectSupportEmployees.isPending ? (
              <div className="activity-skeleton"><span className="skeleton-bar" /></div>
            ) : (projectSupportEmployees.data?.length ?? 0) === 0 ? (
              <div className="empty-state compact">No active Support employees assigned to this project.</div>
            ) : (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {projectSupportEmployees.data?.map((employee) => {
                  const selected = employee.id === selectedPortfolioEmployeeId;
                  return (
                    <button
                      key={employee.id}
                      type="button"
                      className="secondary"
                      aria-pressed={selected}
                      onClick={() => setSelectedPortfolioEmployeeId(selected ? "" : employee.id)}
                      style={{
                        alignItems: "center",
                        background: selected ? "var(--progress-bg)" : undefined,
                        borderColor: selected ? "var(--zy-blue)" : undefined,
                        color: selected ? "var(--zy-blue-dark)" : undefined,
                        display: "inline-flex",
                        gap: 8,
                      }}
                    >
                      <Avatar name={employee.full_name} size={26} />
                      {employee.full_name}
                    </button>
                  );
                })}
              </div>
            )}

            {selectedPortfolioEmployee && (
              <>
                <div className="dashboard-kpi-group-heading" style={{ flexWrap: "wrap", gap: 8 }}>
                  <div><p className="dashboard-eyebrow">Employee Performance</p><h3>{selectedPortfolioEmployee.full_name}</h3></div>
                </div>
                <PortfolioEmployeeMetricCards
                  summary={selectedEmployeeJobSummary}
                  isLoading={(projectJobs.isPending && !projectJobs.data) || (projectAverageCallTime.isPending && !projectAverageCallTime.data)}
                  isUnavailable={(projectJobs.isError && !projectJobs.data) || (projectAverageCallTime.isError && !projectAverageCallTime.data)}
                  projectId={selectedPortfolioProjectId}
                  employeeId={selectedPortfolioEmployeeId}
                  range={selectedRange}
                  averageCallTime={projectAverageCallTime.data ?? "0m"}
                />
                <PortfolioRatioCards
                  summary={selectedEmployeeJobSummary}
                  isLoading={projectJobs.isPending && !projectJobs.data}
                  isUnavailable={projectJobs.isError && !projectJobs.data}
                />
                {projectJobs.isError && <div className="banner error" role="alert">
                  Could not load this employee&apos;s project performance.
                  {" "}<button type="button" className="secondary" onClick={() => void projectJobs.refetch()}>Retry</button>
                </div>}
              </>
            )}
          </div>
        )}
      </section>

    </div>
  );
}
