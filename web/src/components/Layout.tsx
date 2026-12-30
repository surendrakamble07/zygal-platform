import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { NavLink, Outlet } from "react-router-dom";
import { useAuth, type Role } from "../auth/auth-context";
import { LogoMark } from "./Logo";
import Icon, { type IconName } from "./Icon";
import { supabase } from "../lib/supabase";
import {
  type AvailabilityRecord,
} from "../lib/availability";
import {
  BREAK_ACTIONS_DESKTOP_ONLY_MESSAGE,
  getBreakActionAvailability,
  subscribeToBreakActionDevice,
} from "../lib/break-action-device";
import Avatar from "./Avatar";
import TicketNotifications from "./TicketNotifications";
import PushReminderControl from "./PushReminderControl";
import { useToast } from "./ToastProvider";
import SiteAutocomplete, {
  type SiteAutocompleteOption,
} from "./SiteAutocomplete";

interface EngineerOption {
  id: string;
  full_name: string;
  phone: string | null;
  vendor: string | null;
  is_active: boolean;
}

type BreakType = "Lunch" | "Tea";

interface BreakEvent {
  id: string;
  user_id: string;
  break_type: BreakType;
  started_at: string;
  planned_minutes: number;
  ended_at: string | null;
}

const ACTIVE_BREAK_QUERY = "active-break";
const AVAILABILITY_QUERY = "availability-status";
const OPEN_AVAILABILITY_INTERVALS_QUERY = "open-availability-intervals";

interface AvailabilityTaskInterval {
  id: string;
  task_kind: "general" | "site" | "job" | "ticket";
  task_id: string | null;
  project_id: string | null;
  site_id: string | null;
  job_id: string | null;
  ticket_id: string | null;
  engineer_id: string | null;
  remark: string | null;
  started_at: string;
  ended_at: string | null;
}

interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  tooltip?: string;
  roles?: Role[]; // if set, only these roles see the link
}

const NAV: NavItem[] = [
  { to: "/", label: "Dashboard", icon: "dashboard" },
  { to: "/sites", label: "Sites", icon: "building" },
  { to: "/devices", label: "SIM Cards", icon: "smartphone" },
  { to: "/jobs", label: "Jobs", icon: "jobs" },
  { to: "/tickets", label: "Tickets", icon: "clipboard-list", tooltip: "Plans, assignments, and ticket reviews" },
  { to: "/notes", label: "My Notes", icon: "note" },
  { to: "/my-activity", label: "My Activity", icon: "activity", tooltip: "Your assigned tickets and completed work" },
  { to: "/documents", label: "Documents", icon: "file", tooltip: "Shared files and project resources", roles: ["support", "team_lead", "admin"] },
  {
    to: "/reports",
    label: "Reports",
    icon: "chart",
    tooltip: "Project and team performance reports",
    roles: ["team_lead", "admin"],
  },
  { to: "/logs", label: "Logs", icon: "list", tooltip: "Recent sign-ins, breaks, and team activity", roles: ["team_lead", "admin"] },
  { to: "/users", label: "Users", icon: "users", roles: ["team_lead", "admin"] },
];

const ROLE_LABEL: Record<Role, string> = {
  support: "Support",
  team_lead: "Team Lead",
  admin: "Admin",
  other: "Limited",
};

export default function Layout() {
  const { profile, signOut } = useAuth();
  const queryClient = useQueryClient();
  const toast = useToast();
  const breakActionsAvailable = useSyncExternalStore(
    subscribeToBreakActionDevice,
    getBreakActionAvailability,
    () => false,
  );
  const engineersQuery = useQuery({
    queryKey: ["job-form-engineers"],
    staleTime: 10 * 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("engineers")
        .select("id, full_name, phone, vendor, is_active")
        .order("full_name");
      if (error) throw error;
      return (data ?? []) as EngineerOption[];
    },
  });
  const [busy, setBusy] = useState(false);
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    document.documentElement.dataset.theme === "dark" ? "dark" : "light",
  );
  const [breakToStart, setBreakToStart] = useState<BreakType | null>(null);
  const [startRemark, setStartRemark] = useState("");
  const [busyModalOpen, setBusyModalOpen] = useState(false);
  const [availabilityRemark, setAvailabilityRemark] = useState("");
  const [busySite, setBusySite] = useState<SiteAutocompleteOption | null>(null);
  const [busyEngineerName, setBusyEngineerName] = useState("");
  const [busyEngineerNumber, setBusyEngineerNumber] = useState("");
  const [busyEngineerNumberError, setBusyEngineerNumberError] = useState("");
  const matchingBusyEngineer = engineersQuery.data?.find(
    (engineer) =>
      engineer.full_name.trim().toLocaleLowerCase()
      === busyEngineerName.trim().toLocaleLowerCase(),
  );
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackMessage, setFeedbackMessage] = useState("");
  const [feedbackError, setFeedbackError] = useState("");
  const [closeAvailabilityModalOpen, setCloseAvailabilityModalOpen] = useState(false);
  const [selectedAvailabilityIntervalIds, setSelectedAvailabilityIntervalIds] = useState<string[]>([]);
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const activeBreakQuery = useQuery({
    queryKey: [ACTIVE_BREAK_QUERY, profile?.id],
    enabled: !!profile?.id,
    refetchInterval: 30_000,
    queryFn: async () => {
      if (!profile?.id) throw new Error("Your profile is unavailable.");
      const { data, error } = await supabase
        .from("break_events")
        .select("id, user_id, break_type, started_at, planned_minutes, ended_at")
        .eq("user_id", profile.id)
        .is("ended_at", null)
        .order("started_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return data as BreakEvent | null;
    },
  });
  const availabilityQuery = useQuery({
    queryKey: [AVAILABILITY_QUERY, profile?.id],
    enabled: !!profile?.id,
    refetchInterval: 30_000,
    queryFn: async () => {
      if (!profile?.id) throw new Error("Your profile is unavailable.");
      const { data, error } = await supabase
        .from("availability_status")
        .select("user_id, status, remark, since, updated_at")
        .eq("user_id", profile.id)
        .maybeSingle();
      if (error) throw error;
      return data as AvailabilityRecord | null;
    },
  });
  const availability = availabilityQuery.data ?? null;
  const isAvailabilityBusy = availability?.status === "Busy";
  const openAvailabilityIntervalsQuery = useQuery({
    queryKey: [OPEN_AVAILABILITY_INTERVALS_QUERY, profile?.id],
    enabled: !!profile?.id,
    refetchInterval: 30_000,
    queryFn: async () => {
      if (!profile?.id) throw new Error("Your profile is unavailable.");
      const { data, error } = await supabase
        .from("availability_task_intervals")
        .select("id, task_kind, task_id, project_id, site_id, job_id, ticket_id, engineer_id, remark, started_at, ended_at")
        .eq("profile_id", profile.id)
        .is("ended_at", null)
        .order("started_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as AvailabilityTaskInterval[];
    },
  });
  const activeBreak = activeBreakQuery.data ?? null;
  const activeBreakId = activeBreak?.id;
  const startBreak = useMutation({
    mutationFn: async ({ breakType, remark }: { breakType: BreakType; remark: string }) => {
      if (!getBreakActionAvailability()) {
        throw new Error(BREAK_ACTIONS_DESKTOP_ONLY_MESSAGE);
      }
      if (!profile?.id) throw new Error("Your profile is unavailable.");
      const { data: existingBreak, error: existingBreakError } = await supabase
        .from("break_events")
        .select("id")
        .eq("user_id", profile.id)
        .is("ended_at", null)
        .limit(1)
        .maybeSingle();
      if (existingBreakError) throw existingBreakError;
      if (existingBreak) throw new Error("You already have an active break.");

      const { data, error } = await supabase
        .from("break_events")
        .insert({
          user_id: profile.id,
          break_type: breakType,
          started_at: new Date().toISOString(),
          planned_minutes: breakType === "Lunch" ? 40 : 10,
          start_remark: remark.trim(),
        })
        .select("id, user_id, break_type, started_at, planned_minutes, ended_at")
        .single();
      if (error) throw error;
      void supabase.functions.invoke("send-break-start", {
        body: { break_event_id: data.id },
      }).then(({ error: notificationError }) => {
        if (notificationError) {
          console.error("Break started, but the admin notification invocation failed.");
        }
      }).catch(() => {
        console.error("Break started, but the admin notification invocation failed.");
      });
      return data as BreakEvent;
    },
    onSuccess: (event, variables) => {
      setStartRemark("");
      setBreakToStart(null);
      toast.success(
        `Your ${variables.breakType.toLowerCase()} break has started successfully.`,
        { celebration: true },
      );
      queryClient.setQueryData([ACTIVE_BREAK_QUERY, profile?.id], event);
      void queryClient.invalidateQueries({ queryKey: [ACTIVE_BREAK_QUERY, profile?.id] });
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : "Could not start the break.");
      void queryClient.invalidateQueries({ queryKey: [ACTIVE_BREAK_QUERY, profile?.id] });
    },
  });
  const endBreak = useMutation({
    mutationFn: async (event: BreakEvent) => {
      if (!getBreakActionAvailability()) {
        throw new Error(BREAK_ACTIONS_DESKTOP_ONLY_MESSAGE);
      }
      if (!profile?.id) throw new Error("Your profile is unavailable.");
      const { data, error } = await supabase
        .from("break_events")
        .update({ ended_at: new Date().toISOString() })
        .eq("id", event.id)
        .eq("user_id", profile.id)
        .is("ended_at", null)
        .select("id, user_id, break_type, started_at, planned_minutes, ended_at")
        .single();
      if (error) throw error;
      try {
        const { error: notificationError } = await supabase.functions.invoke(
          "send-break-ended",
          { body: { break_event_id: data.id } },
        );
        if (notificationError) {
          console.error("Break ended, but the notification invocation failed.");
        }
      } catch {
        console.error("Break ended, but the notification invocation failed.");
      }
      return data as BreakEvent;
    },
    onSuccess: () => {
      toast.success("Your break has ended successfully.", { celebration: true });
      queryClient.setQueryData([ACTIVE_BREAK_QUERY, profile?.id], null);
      void queryClient.invalidateQueries({ queryKey: [ACTIVE_BREAK_QUERY, profile?.id] });
    },
    onError: (error) => toast.error(
      error instanceof Error ? error.message : "Could not end the break.",
    ),
  });
  const updateAvailability = useMutation({
    mutationFn: async ({
      remark,
      engineerName = "",
      engineerNumber = "",
    }: {
      remark: string | null;
      engineerName?: string;
      engineerNumber?: string;
    }) => {
      if (!profile?.id) throw new Error("Your profile is unavailable.");
      const cleanEngineerName = engineerName.trim();
      if (cleanEngineerName && !engineersQuery.data) {
        throw new Error("Could not verify the engineer. Please try again.");
      }
      const existingEngineer = engineersQuery.data?.find(
        (engineer) =>
          engineer.full_name.trim().toLocaleLowerCase()
          === cleanEngineerName.toLocaleLowerCase(),
      );
      let engineerId: string | null = existingEngineer?.id ?? null;
      if (cleanEngineerName && !existingEngineer) {
        const { data: createdEngineer, error: engineerError } = await supabase
          .from("engineers")
          .insert({
            full_name: cleanEngineerName,
            phone: engineerNumber.trim(),
            vendor: null,
          })
          .select("id")
          .single();
        if (engineerError) throw engineerError;
        engineerId = createdEngineer?.id ?? null;
        await queryClient.invalidateQueries({ queryKey: ["job-form-engineers"] });
        await queryClient.invalidateQueries({ queryKey: ["lookup", "engineers"] });
      }
      const { error } = await supabase.rpc("start_availability_busy", {
        p_task_kind: busySite ? "site" : "general",
        p_task_id: busySite?.id ?? null,
        p_project_id: null,
        p_engineer_id: engineerId,
        p_remark: remark,
      });
      if (error) throw error;

      const { data: availabilityRow, error: availabilityError } = await supabase
        .from("availability_status")
        .select("user_id, status, remark, since, updated_at")
        .eq("user_id", profile.id)
        .maybeSingle();
      if (availabilityError) throw availabilityError;
      if (!availabilityRow) throw new Error("Could not load availability after update.");
      return availabilityRow as AvailabilityRecord;
    },
    onSuccess: (row) => {
      setAvailabilityRemark("");
      setBusySite(null);
      setBusyEngineerName("");
      setBusyEngineerNumber("");
      setBusyEngineerNumberError("");
      setBusyModalOpen(false);
      toast.success("Availability updated to Busy.");
      queryClient.setQueryData([AVAILABILITY_QUERY, profile?.id], row);
      void queryClient.invalidateQueries({ queryKey: [OPEN_AVAILABILITY_INTERVALS_QUERY, profile?.id] });
      void queryClient.invalidateQueries({ queryKey: ["online-now"] });
      void queryClient.invalidateQueries({ queryKey: ["activity-logs"] });
    },
    onError: (error) => {
      toast.error(
        error instanceof Error ? error.message : "Could not update your availability.",
      );
    },
  });
  const closeAvailabilityIntervals = useMutation({
    mutationFn: async (intervalIds: string[]) => {
      if (!profile?.id) throw new Error("Your profile is unavailable.");
      const { data, error } = await supabase.rpc(
        "close_availability_task_intervals",
        { p_interval_ids: intervalIds },
      );
      if (error) throw error;
      return data as {
        closed_count: number
        open_count: number
        status: "Busy" | "Free"
      };
    },
    onSuccess: (result) => {
      setCloseAvailabilityModalOpen(false);
      setSelectedAvailabilityIntervalIds([]);
      toast.success(
        result.status === "Free"
          ? "You are now marked Free."
          : `You are still Busy on ${result.open_count} open task${result.open_count === 1 ? "" : "s"}.`,
      );
      void queryClient.invalidateQueries({ queryKey: [AVAILABILITY_QUERY, profile?.id] });
      void queryClient.invalidateQueries({ queryKey: [OPEN_AVAILABILITY_INTERVALS_QUERY, profile?.id] });
      void queryClient.invalidateQueries({ queryKey: ["online-now"] });
      void queryClient.invalidateQueries({ queryKey: ["activity-logs"] });
    },
    onError: (error) => {
      toast.error(
        error instanceof Error
          ? error.message
          : "Could not close the selected availability intervals.",
      );
    },
  });
  const sendFeedback = useMutation({
    mutationFn: async (message: string) => {
      const { data, error } = await supabase.functions.invoke<{
        error?: string;
        message?: string;
        success?: boolean;
      }>("send-feedback", { body: { message } });
      if (error) {
        let responseMessage = "";
        if ("context" in error && error.context instanceof Response) {
          try {
            const body: unknown = await error.context.clone().json();
            if (body && typeof body === "object") {
              if ("error" in body && typeof body.error === "string") {
                responseMessage = body.error;
              } else if ("message" in body && typeof body.message === "string") {
                responseMessage = body.message;
              }
            }
          } catch {
            // Use the clear fallback below when the function response is not JSON.
          }
        }
        throw new Error(responseMessage || "Could not send feedback. Please try again.");
      }
      if (data?.error || data?.success === false) {
        throw new Error(data.error ?? data.message ?? "Could not send feedback.");
      }
    },
    onSuccess: () => {
      setFeedbackMessage("");
      setFeedbackError("");
      setFeedbackOpen(false);
      toast.success("Thanks, your feedback was sent successfully.", { celebration: true });
    },
    onError: (error) => toast.error(
      error instanceof Error ? error.message : "Could not send feedback.",
    ),
  });

  useEffect(() => {
    if (!activeBreakId && !isAvailabilityBusy) return;
    const timer = window.setInterval(() => setClockNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [activeBreakId, isAvailabilityBusy]);

  useEffect(() => {
    if (!busyModalOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !updateAvailability.isPending) {
        setBusyModalOpen(false);
        setAvailabilityRemark("");
        setBusySite(null);
        setBusyEngineerName("");
        setBusyEngineerNumber("");
        setBusyEngineerNumberError("");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busyModalOpen, updateAvailability.isPending]);

  useEffect(() => {
    if (!profileMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(event.target as Node)) {
        setProfileMenuOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setProfileMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [profileMenuOpen]);

  if (!profile) return null;

  // Hiding a link is only a convenience. The database rules are the real protection.
  const items = NAV.filter((n) => {
    if (!n.roles || n.roles.includes(profile.role)) return true;
    if (profile.role === 'other') {
      const pageKey = n.to.replace(/^\//, '').replace(/\/$/, '') || 'dashboard';
      const allowed = profile.allowed_pages ?? [];
      return allowed.includes(pageKey);
    }
    return false;
  });
  const breakMinutesLeft = activeBreak
    ? Math.ceil(
        (new Date(activeBreak.started_at).getTime()
          + activeBreak.planned_minutes * 60_000
          - clockNow) / 60_000,
      )
    : null;

  function toggleTheme() {
    const nextTheme = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = nextTheme;
    window.localStorage.setItem("zygal-theme", nextTheme);
    setTheme(nextTheme);
  }

  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar-brand">
          <LogoMark size={30} />
          <div>
            <div className="brand-word">ZYGAL</div>
            <span className="muted small">Team Operations</span>
          </div>
        </div>
        <div className="topbar-right">
          <TicketNotifications profileId={profile.id} />
          <a
            href={`${import.meta.env.BASE_URL}ZYGAL_User_Guide.pdf`}
            target="_blank"
            rel="noopener"
            className="topbar-action guide-action"
          >
            <span className="topbar-action-icon guide-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4.5 5.5A2.5 2.5 0 0 1 7 3h12v17H7a2.5 2.5 0 0 0-2.5 2z" />
                <path d="M4.5 5.5v16A2.5 2.5 0 0 1 7 19h12M9 7h6m-6 4h6" />
                <path d="m16 3 1 1 1-1" />
              </svg>
            </span>
            <span>User Guide</span>
            <svg className="topbar-action-arrow" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M4 12 12 4M5 4h7v7" />
            </svg>
          </a>
          <button
            className="secondary topbar-action theme-toggle"
            type="button"
            onClick={toggleTheme}
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            aria-pressed={theme === "dark"}
            title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
          >
            <svg
              aria-hidden="true"
              className="topbar-action-icon theme-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              {theme === "dark" ? (
                <>
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" />
                  <circle cx="12" cy="12" r="9" strokeDasharray="1 3" />
                </>
              ) : (
                <>
                  <path d="M20.2 15.4A8.3 8.3 0 0 1 8.6 3.8 8.6 8.6 0 1 0 20.2 15.4Z" />
                  <path d="m16.5 4 .5 1.5 1.5.5-1.5.5-.5 1.5-.5-1.5-1.5-.5 1.5-.5z" />
                </>
              )}
            </svg>
          </button>
          <div className="profile-menu-wrap" ref={profileMenuRef}>
            <button
              type="button"
              className="profile-menu-trigger"
              aria-haspopup="menu"
              aria-expanded={profileMenuOpen}
              onClick={() => setProfileMenuOpen((open) => !open)}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setProfileMenuOpen(true);
                }
              }}
            >
              <Avatar name={profile.full_name} size={38} />
              <span className="profile-menu-person">
                <strong>{profile.full_name}</strong>
                <span>{profile.job_title || ROLE_LABEL[profile.role]}</span>
              </span>
              <svg className="profile-menu-arrow" viewBox="0 0 16 16" aria-hidden="true">
                <path d="m3.5 6 4.5 4.5L12.5 6" />
              </svg>
            </button>
            {profileMenuOpen && (
              <div className="profile-menu" role="menu">
                <div className="profile-status-card" role="status">
                  {activeBreak ? (
                    <>
                      <span className="profile-status-dot break" />
                      <strong>{activeBreak.break_type === "Lunch" ? "On Lunch Break" : "On Tea Break"}</strong>
                      <small>{breakMinutesLeft !== null && breakMinutesLeft <= 0 ? "Break overdue" : `${breakMinutesLeft}m remaining`}</small>
                    </>
                  ) : isAvailabilityBusy ? (
                    <>
                      <span className="profile-status-dot busy" />
                      <strong>Busy</strong>
                      {availability?.remark && <small>{availability.remark}</small>}
                    </>
                  ) : (
                    <>
                      <span className="profile-status-dot free" />
                      <strong>Free</strong>
                      <small>{availabilityQuery.isLoading ? "Loading status" : "Available for work"}</small>
                    </>
                  )}
                </div>
                {isAvailabilityBusy ? (
                  <button type="button" role="menuitem" className="profile-menu-action" disabled={closeAvailabilityIntervals.isPending} onClick={() => {
                    setProfileMenuOpen(false);
                    setSelectedAvailabilityIntervalIds([]);
                    void openAvailabilityIntervalsQuery.refetch();
                    setCloseAvailabilityModalOpen(true);
                  }}>
                    <span className="profile-action-icon profile-action-icon-green"><Icon name="activity" size={17} /></span>
                    <span>Mark Free</span>
                  </button>
                ) : (
                  <button type="button" role="menuitem" className="profile-menu-action" disabled={availabilityQuery.isLoading || availabilityQuery.isError || updateAvailability.isPending} onClick={() => {
                    setProfileMenuOpen(false);
                    setAvailabilityRemark("");
                    setBusySite(null);
                    setBusyEngineerName("");
                    setBusyEngineerNumber("");
                    setBusyEngineerNumberError("");
                    setBusyModalOpen(true);
                  }}>
                    <span className="profile-action-icon profile-action-icon-orange"><Icon name="activity" size={17} /></span>
                    <span>Mark Busy</span>
                  </button>
                )}
                {!breakActionsAvailable ? (
                  <p className="profile-menu-break-notice" role="note">
                    {BREAK_ACTIONS_DESKTOP_ONLY_MESSAGE}
                  </p>
                ) : activeBreak ? (
                  <button type="button" role="menuitem" className="profile-menu-action" disabled={endBreak.isPending} onClick={() => {
                    setProfileMenuOpen(false);
                    endBreak.mutate(activeBreak);
                  }}>
                    <span className={`profile-action-icon ${activeBreak.break_type === "Lunch" ? "profile-action-icon-orange" : "profile-action-icon-blue"}`}>
                      <Icon name={activeBreak.break_type === "Lunch" ? "utensils" : "coffee"} size={17} />
                    </span>
                    <span>{endBreak.isPending ? "Ending..." : `End ${activeBreak.break_type} Break`}</span>
                  </button>
                ) : (
                  <>
                    <button type="button" role="menuitem" className="profile-menu-action" disabled={activeBreakQuery.isLoading || activeBreakQuery.isError || startBreak.isPending} onClick={() => {
                      setProfileMenuOpen(false);
                      setStartRemark("");
                      setBreakToStart("Lunch");
                    }}>
                      <span className="profile-action-icon profile-action-icon-orange"><Icon name="utensils" size={17} /></span>
                      <span>Start Lunch Break</span>
                    </button>
                    <button type="button" role="menuitem" className="profile-menu-action" disabled={activeBreakQuery.isLoading || activeBreakQuery.isError || startBreak.isPending} onClick={() => {
                      setProfileMenuOpen(false);
                      setStartRemark("");
                      setBreakToStart("Tea");
                    }}>
                      <span className="profile-action-icon profile-action-icon-blue"><Icon name="coffee" size={17} /></span>
                      <span>Start Tea Break</span>
                    </button>
                  </>
                )}
                <PushReminderControl />
                <button type="button" role="menuitem" className="profile-menu-action" onClick={() => {
                  setProfileMenuOpen(false);
                  setFeedbackError("");
                  setFeedbackOpen(true);
                }}>
                  <span className="profile-action-icon profile-action-icon-blue"><Icon name="message-square" size={17} /></span>
                  <span>Send Feedback</span>
                </button>
                <div className="profile-menu-divider" />
                <button type="button" role="menuitem" className="profile-menu-action" onClick={() => setProfileMenuOpen(false)}>
                  <span className="profile-action-icon profile-action-icon-neutral"><Icon name="users" size={17} /></span>
                  <span className="profile-action-details">{profile.full_name}<small>{profile.email}</small></span>
                </button>
                <button type="button" role="menuitem" className="profile-menu-action danger" disabled={busy} onClick={async () => {
                  setProfileMenuOpen(false);
                  setBusy(true);
                  await signOut();
                }}>
                  <span className="profile-action-icon profile-action-icon-red"><Icon name="logout" size={17} /></span>
                  <span>{busy ? "Signing out..." : "Logout"}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {activeBreakQuery.isError && (
        <div className="break-error" role="alert">Could not load your break status.</div>
      )}
      {availabilityQuery.isError && (
        <div className="break-error" role="alert">Could not load your availability status.</div>
      )}
      {breakToStart && breakActionsAvailable && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !startBreak.isPending) setBreakToStart(null);
          }}
        >
          <section className="modal break-confirmation" role="dialog" aria-modal="true" aria-labelledby="break-confirmation-title">
            <h2 id="break-confirmation-title">Start a {breakToStart.toLowerCase()} break?</h2>
            <p>
              Start your {breakToStart === "Lunch" ? "40-minute lunch" : "10-minute tea"} break?
            </p>
            <label>
              What are you stepping away from? (required)
              <textarea
                rows={4}
                required
                value={startRemark}
                onChange={(event) => setStartRemark(event.target.value)}
                aria-required="true"
                disabled={startBreak.isPending}
              />
            </label>
            <div className="actions">
              <button
                type="button"
                className="secondary"
                disabled={startBreak.isPending}
                onClick={() => {
                  setBreakToStart(null);
                  setStartRemark("");
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={startBreak.isPending || !startRemark.trim()}
                onClick={() => startBreak.mutate({ breakType: breakToStart, remark: startRemark })}
              >
                {startBreak.isPending ? "Starting..." : "Confirm"}
              </button>
            </div>
          </section>
        </div>
      )}
      {busyModalOpen && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !updateAvailability.isPending) {
              setBusyModalOpen(false);
            }
          }}
        >
          <section
            className="modal break-confirmation"
            role="dialog"
            aria-modal="true"
            aria-labelledby="availability-confirmation-title"
          >
            <h2 id="availability-confirmation-title">Mark yourself Busy?</h2>
            <p>Your availability and remark will be visible to the team.</p>
            <SiteAutocomplete
              label="Site (optional)"
              selectedSite={busySite}
              onSelect={setBusySite}
              disabled={updateAvailability.isPending}
            />
            <label>
              Engineer (optional)
              <input
                list="busy-engineer-names"
                value={busyEngineerName}
                onChange={(event) => {
                  setBusyEngineerName(event.target.value);
                  setBusyEngineerNumberError("");
                }}
                placeholder="Type engineer name"
                disabled={updateAvailability.isPending}
              />
              <datalist id="busy-engineer-names">
                {engineersQuery.data?.filter((engineer) => engineer.is_active).map((engineer) => (
                  <option key={engineer.id} value={engineer.full_name} />
                ))}
              </datalist>
              {engineersQuery.isError && (
                <span className="hint bad" role="alert">
                  Could not load engineers. You can still mark yourself Busy without one.
                </span>
              )}
            </label>
            {busyEngineerName.trim() && !matchingBusyEngineer && (
              <label>
                Engineer number <span className="field-required">*</span>
                <input
                  type="tel"
                  value={busyEngineerNumber}
                  onChange={(event) => {
                    setBusyEngineerNumber(event.target.value);
                    if (event.target.value.trim()) setBusyEngineerNumberError("");
                  }}
                  placeholder="Type engineer number"
                  aria-required="true"
                  aria-invalid={!!busyEngineerNumberError}
                  disabled={updateAvailability.isPending}
                />
                {busyEngineerNumberError && (
                  <span className="hint bad" role="alert">{busyEngineerNumberError}</span>
                )}
              </label>
            )}
            <label>
              Additional context <span className="field-optional">Optional</span>
              <textarea
                rows={4}
                placeholder="Add any other context"
                value={availabilityRemark}
                onChange={(event) => setAvailabilityRemark(event.target.value)}
                disabled={updateAvailability.isPending}
              />
            </label>
            <div className="actions">
              <button
                type="button"
                className="secondary"
                disabled={updateAvailability.isPending}
                onClick={() => {
                  setBusyModalOpen(false);
                  setAvailabilityRemark("");
                  setBusySite(null);
                  setBusyEngineerName("");
                  setBusyEngineerNumber("");
                  setBusyEngineerNumberError("");
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={updateAvailability.isPending}
                onClick={() => {
                  const cleanEngineerName = busyEngineerName.trim();
                  if (cleanEngineerName && !matchingBusyEngineer && !busyEngineerNumber.trim()) {
                    setBusyEngineerNumberError("Engineer number is required for a new engineer.");
                    return;
                  }
                  if (cleanEngineerName && engineersQuery.isError) {
                    toast.error("Could not load engineers. Try again before adding a name.");
                    return;
                  }
                  const details = [
                    busySite
                      ? `Site: ${busySite.branch_code} (${busySite.project_name})`
                      : "",
                    cleanEngineerName
                      ? `Engineer: ${matchingBusyEngineer?.full_name ?? cleanEngineerName}`
                      : "",
                  ].filter(Boolean);
                  const context = availabilityRemark.trim();
                  const remark = details.length
                    ? `${details.join(", ")}${context ? ` — ${context}` : ""}`
                    : context || null;
                  updateAvailability.mutate({
                    remark,
                    engineerName: cleanEngineerName,
                    engineerNumber: busyEngineerNumber,
                  });
                }}
              >
                {updateAvailability.isPending ? "Updating..." : "Confirm"}
              </button>
            </div>
          </section>
        </div>
      )}
      {closeAvailabilityModalOpen && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (
              event.target === event.currentTarget
              && !closeAvailabilityIntervals.isPending
            ) {
              setCloseAvailabilityModalOpen(false);
            }
          }}
        >
          <section
            className="modal break-confirmation"
            role="dialog"
            aria-modal="true"
            aria-labelledby="close-availability-title"
          >
            <h2 id="close-availability-title">Mark selected tasks Free?</h2>
            <p>
              Closing an interval calculates its call time. Your overall availability stays Busy until all open intervals are closed.
            </p>
            {openAvailabilityIntervalsQuery.isLoading ? (
              <p className="muted small">Loading open intervals...</p>
            ) : openAvailabilityIntervalsQuery.isError ? (
              <div className="banner error" role="alert">Could not load open intervals.</div>
            ) : (openAvailabilityIntervalsQuery.data ?? []).length === 0 ? (
              <p className="hint">No open intervals are recorded.</p>
            ) : (
              <div className="availability-interval-list">
                {(openAvailabilityIntervalsQuery.data ?? []).map((interval) => {
                  const checked = selectedAvailabilityIntervalIds.includes(interval.id);
                  const elapsedMinutes = Math.max(
                    0,
                    Math.round((Date.now() - new Date(interval.started_at).getTime()) / 60_000),
                  );
                  const label = interval.task_kind === "job"
                    ? "Job"
                    : interval.task_kind === "ticket"
                      ? "Ticket"
                      : interval.task_kind === "site"
                        ? "Site"
                        : "General";
                  return (
                    <label className="availability-interval-option" key={interval.id}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={closeAvailabilityIntervals.isPending}
                        onChange={(event) => {
                          setSelectedAvailabilityIntervalIds((ids) =>
                            event.target.checked
                              ? [...ids, interval.id]
                              : ids.filter((id) => id !== interval.id),
                          );
                        }}
                      />
                      <span>
                        <strong>{label} task</strong>
                        <small>{elapsedMinutes}m open{interval.remark ? ` — ${interval.remark}` : ""}</small>
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
            <div className="actions">
              <button
                type="button"
                className="secondary"
                disabled={closeAvailabilityIntervals.isPending}
                onClick={() => {
                  setCloseAvailabilityModalOpen(false);
                  setSelectedAvailabilityIntervalIds([]);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  closeAvailabilityIntervals.isPending
                  || openAvailabilityIntervalsQuery.isLoading
                  || openAvailabilityIntervalsQuery.isError
                  || (
                    (openAvailabilityIntervalsQuery.data ?? []).length > 0
                    && selectedAvailabilityIntervalIds.length === 0
                  )
                }
                onClick={() => closeAvailabilityIntervals.mutate(selectedAvailabilityIntervalIds)}
              >
                {closeAvailabilityIntervals.isPending ? "Updating..." : "Mark Free"}
              </button>
            </div>
          </section>
        </div>
      )}
      {feedbackOpen && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !sendFeedback.isPending) {
              setFeedbackOpen(false);
            }
          }}
        >
          <form
            className="modal feedback-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="feedback-title"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              const message = feedbackMessage.trim();
              if (!message) {
                setFeedbackError("Enter a feedback message before sending.");
                return;
              }
              sendFeedback.mutate(message);
            }}
          >
            <h2 id="feedback-title">Send feedback</h2>
            <label>
              Feedback message
              <textarea
                rows={6}
                maxLength={2000}
                value={feedbackMessage}
                onChange={(event) => {
                  setFeedbackMessage(event.target.value);
                  if (event.target.value.trim()) setFeedbackError("");
                }}
                aria-required="true"
                aria-invalid={!!feedbackError}
                disabled={sendFeedback.isPending}
              />
            </label>
            {feedbackError && <div className="banner error" role="alert">{feedbackError}</div>}
            <div className="actions">
              <button
                type="button"
                className="secondary"
                disabled={sendFeedback.isPending}
                onClick={() => setFeedbackOpen(false)}
              >
                Cancel
              </button>
              <button type="submit" disabled={sendFeedback.isPending}>
                {sendFeedback.isPending ? "Sending..." : "Send"}
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="body">
        <nav className="sidebar" aria-label="Main">
          {items.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.to === "/"}
              className={({ isActive }) => (isActive ? "active" : "")}
              title={n.tooltip}
            >
              <Icon name={n.icon} size={20} />
              {n.label}
            </NavLink>
          ))}
        </nav>
        <main className="content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
