import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { useAuth } from "../auth/auth-context";
import PageHeader from "../components/PageHeader";
import Button from "../components/Button";
import Icon from "../components/Icon";
import StatusBadge from "../components/StatusBadge";
import Pagination from "../components/Pagination";
import { TestDataBadge, TestDataFilter, TestDataToggle, type DummyFilter } from "../components/TestDataControls";
import {
  createDetailNavigationState,
  createPageContext,
  isRecord,
  readPageContext,
  usePersistedPageContext,
} from "../lib/route-context";
import { useToast } from "../components/ToastProvider";

const PAGE_SIZE = 25;

interface DeviceRow {
  id: string;
  is_dummy: boolean;
  site_id: string;
  sim_name: string | null;
  sim_number: string | null;
  sim_photo_url: string | null;
  link_ip: string | null;
  link_mac_id: string | null;
  device_status: string;
  branch_code: string;
  project_name: string;
}

interface DeviceListContext {
  page: number
  searchInput: string
  search: string
  status: string
  dummyFilter: DummyFilter
}

function isDeviceListContext(value: unknown): value is DeviceListContext {
  if (!isRecord(value)) return false
  return typeof value.page === 'number'
    && Number.isInteger(value.page)
    && value.page >= 0
    && typeof value.searchInput === 'string'
    && typeof value.search === 'string'
    && typeof value.status === 'string'
    && (value.dummyFilter === 'real' || value.dummyFilter === 'test' || value.dummyFilter === 'all')
}

function NoPhoto() {
  return (
    <svg className="sim-photo-placeholder-icon" viewBox="0 0 48 48" role="img" aria-label="No photo">
      <rect x="5" y="8" width="38" height="32" rx="4" fill="none" stroke="currentColor" strokeWidth="2.5" />
      <circle cx="17" cy="19" r="3.5" fill="none" stroke="currentColor" strokeWidth="2.5" />
      <path d="m8 35 11-11 7 7 5-5 9 9" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" />
    </svg>
  );
}

function SimPhoto({ src, name }: { src: string | null; name: string | null }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return <div className="sim-photo-placeholder"><NoPhoto /></div>;
  }
  return (
    <img
      className="sim-card-photo"
      src={src}
      alt={name ? `${name} SIM card` : "SIM card"}
      onError={() => setFailed(true)}
    />
  );
}

export default function DevicesPage() {
  const { profile } = useAuth();
  const toast = useToast();
  const location = useLocation();
  const restoredContext = readPageContext(location.state, "devices", isDeviceListContext);
  const isAdmin = profile?.role === "admin";
  const queryClient = useQueryClient();
  const [page, setPage] = useState(() => restoredContext?.page ?? 0);
  const [searchInput, setSearchInput] = useState(() => restoredContext?.searchInput ?? "");
  const [search, setSearch] = useState(() => restoredContext?.search ?? "");
  const [status, setStatus] = useState(() => restoredContext?.status ?? "");
  const [dummyFilter, setDummyFilter] = useState<DummyFilter>(() => restoredContext?.dummyFilter ?? "real");
  const previousSearchInput = useRef(searchInput);
  const [exporting, setExporting] = useState(false);

  const toggleTestData = useMutation({
    mutationFn: async ({ id, is_dummy }: { id: string; is_dummy: boolean }) => {
      const { error } = await supabase.from("devices").update({ is_dummy }).eq("id", id);
      if (error) throw error;
    },
    onSuccess: (_data, variables) => {
      toast.success(variables.is_dummy ? "SIM card marked as test data." : "SIM card removed from test data.");
      void queryClient.invalidateQueries({ queryKey: ["devices-all"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  useEffect(() => {
    if (previousSearchInput.current === searchInput) return;
    previousSearchInput.current = searchInput;
    const t = window.setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(0);
    }, 350);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const devices = useQuery({
    queryKey: ["devices-all", { page, search, status, dummyFilter, isAdmin }],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      let q = supabase
        .from("devices")
        .select(
          "id, site_id, sim_name, sim_number, sim_photo_path, link_ip, link_mac_id, device_status, is_dummy, site:sites!inner ( branch_code, project:projects!sites_project_id_fkey ( name ) )",
          { count: "exact" },
        )
        .is("deleted_at", null);

      if (status) q = q.eq("device_status", status);
      if (isAdmin && dummyFilter !== "all") q = q.eq("is_dummy", dummyFilter === "test");
      const clean = search.replace(/[,()*%\\"]/g, " ").trim();
      if (clean) q = q.ilike("site.branch_code", `*${clean}*`);

      const from = page * PAGE_SIZE;
      const { data, count, error } = await q
        .order("device_status")
        .range(from, from + PAGE_SIZE - 1);
      if (error) throw error;

      const rows = await Promise.all((data ?? []).map(async (r): Promise<DeviceRow> => {
        const site = Array.isArray(r.site) ? r.site[0] : r.site;
        const project = site?.project
          ? Array.isArray(site.project) ? site.project[0] : site.project
          : null;
        let photoUrl: string | null = null;
        if (r.sim_photo_path) {
          const { data: signedUrl, error: photoError } = await supabase.storage
            .from("sim-photos")
            .createSignedUrl(r.sim_photo_path, 3600);
          if (photoError) throw photoError;
          photoUrl = signedUrl.signedUrl;
        }
        return {
          id: r.id,
          site_id: r.site_id,
          sim_name: r.sim_name,
          sim_number: r.sim_number,
          sim_photo_url: photoUrl,
          link_ip: r.link_ip,
          link_mac_id: r.link_mac_id,
          device_status: r.device_status,
          is_dummy: r.is_dummy,
          branch_code: site?.branch_code ?? "-",
          project_name: project?.name ?? "-",
        };
      }));
      return { rows, total: count ?? 0 };
    },
  });

  const rows = useMemo(() => devices.data?.rows ?? [], [devices.data]);
  const total = devices.data?.total ?? 0;
  const deviceListContext = useMemo(
    () => createPageContext("devices", {
      page,
      searchInput,
      search,
      status,
      dummyFilter,
    }),
    [page, searchInput, search, status, dummyFilter],
  );
  usePersistedPageContext(deviceListContext);

  const exportRows = useMemo(() => rows.map((row) => ({
    branch_code: row.branch_code,
    project_name: row.project_name,
    sim_name: row.sim_name ?? "",
    sim_number: row.sim_number ?? "",
    link_ip: row.link_ip ?? "",
    link_mac_id: row.link_mac_id ?? "",
    device_status: row.device_status,
    site_id: row.site_id,
  })), [rows]);

  async function exportSimZip() {
    if (!rows.length) return;
    setExporting(true);
    try {
      const { default: JSZip } = await import("jszip");
      const zip = new JSZip();
      const csvHeader = [
        "branch_code",
        "project_name",
        "sim_name",
        "sim_number",
        "link_ip",
        "link_mac_id",
        "device_status",
        "site_id",
      ];
      const csvRows = exportRows.map((row) => csvHeader.map((key) => {
        const value = row[key as keyof typeof row];
        const text = value == null ? "" : String(value).replace(/"/g, '""');
        return /[",\n]/.test(text) ? `"${text}"` : text;
      }).join(","));
      zip.file("sim-cards.csv", [csvHeader.join(","), ...csvRows].join("\r\n"));

      let photoCount = 0;
      const photoFetches = await Promise.allSettled(
        rows.map(async (row) => {
          if (!row.sim_photo_url || !row.sim_name) return null;
          const response = await fetch(row.sim_photo_url);
          if (!response.ok) throw new Error(`Failed to fetch ${row.sim_name}`);
          const blob = await response.blob();
          const safeName = (row.sim_name || row.id).replace(/[^a-zA-Z0-9_.-]/g, "_");
          zip.file(`photos/${safeName}-${row.id}.${blob.type.includes("png") ? "png" : blob.type.includes("jpeg") ? "jpg" : "jpg"}`, blob);
          photoCount += 1;
          return row.id;
        }),
      );
      const failures = photoFetches.filter((result) => result.status === "rejected").length;
      if (failures > 0 && photoCount === 0) {
        throw new Error("Could not fetch any SIM photos for export.");
      }
      if (failures > 0) {
        console.warn(`${failures} photo(s) could not be downloaded; the ZIP was created with the remaining files.`);
      }

      const blob = await zip.generateAsync({ type: "blob" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `zygal-sim-cards-${new Date().toISOString().slice(0, 10)}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      if (failures > 0) {
        toast.error(`SIM card ZIP downloaded, but ${failures} photo(s) could not be included.`);
      } else {
        toast.success("SIM card export downloaded.");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "The SIM ZIP export failed.";
      toast.error(message);
    } finally {
      setExporting(false);
    }
  }

  return (
    <section className="card">
      <PageHeader
        title="SIM Cards"
        description={'To add a SIM card, open its site under Sites and use "Add SIM card" there.'}
        actions={
          <Button
            type="button"
            variant="secondary"
            icon={<Icon name="download" size={17} />}
            onClick={exportSimZip}
            disabled={exporting || rows.length === 0}
          >
            {exporting ? "Preparing ZIP..." : "Export ZIP"}
          </Button>
        }
      />

      <div className="filters">
        <input
          type="search"
          placeholder="Search by branch code"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
        />
        <select
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(0);
          }}
        >
          <option value="">Any status</option>
          <option value="Active">Active</option>
          <option value="Replaced">Replaced</option>
        </select>
        {isAdmin && (
          <TestDataFilter
            value={dummyFilter}
            onChange={(value) => {
              setDummyFilter(value);
              setPage(0);
            }}
          />
        )}
      </div>

      {devices.isError && (
        <div className="banner error" role="alert">
          Could not load SIM cards. Please refresh and try again.
        </div>
      )}

      {devices.isLoading ? (
        <div className="sim-card-grid" aria-label="Loading SIM cards">
          {Array.from({ length: 6 }, (_, index) => (
            <div className="sim-card sim-card-loading" key={index}>
              <span className="skeleton-bar" />
              <span className="skeleton-bar" />
              <span className="skeleton-bar" />
            </div>
          ))}
        </div>
      ) : rows.length === 0 ? (
        <div className="empty-state">
          <NoPhoto />
          <span>No SIM cards match these filters.</span>
        </div>
      ) : (
        <div className="sim-card-grid">
          {rows.map((sim) => (
            <article className="sim-card" key={sim.id}>
              <SimPhoto src={sim.sim_photo_url} name={sim.sim_name} />
              <div className="sim-card-content">
                <div className="sim-card-heading">
                  <h3>{sim.sim_name || "Unnamed SIM"}{sim.is_dummy && <TestDataBadge />}</h3>
                  <StatusBadge status={sim.device_status} />
                </div>
                <p className="sim-card-number">{sim.sim_number || "No SIM number"}</p>
                <div className="sim-card-site">
                  <Link
                    to={`/sites/${sim.site_id}`}
                    state={createDetailNavigationState(location, deviceListContext)}
                  >
                    {sim.branch_code}
                  </Link>
                  <span>{sim.project_name}</span>
                </div>
                <dl className="sim-card-details">
                  <div><dt>Link IP</dt><dd>{sim.link_ip || "-"}</dd></div>
                  <div><dt>MAC ID</dt><dd>{sim.link_mac_id || "-"}</dd></div>
                </dl>
                {isAdmin && (
                  <TestDataToggle
                    checked={sim.is_dummy}
                    disabled={toggleTestData.isPending}
                    itemName={`SIM ${sim.sim_name || sim.id}`}
                    onChange={(is_dummy) => toggleTestData.mutate({ id: sim.id, is_dummy })}
                  />
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      <Pagination currentPage={page} totalItems={total} pageSize={PAGE_SIZE} onPageChange={setPage} disabled={devices.isFetching} itemLabel="SIM cards" />
    </section>
  );
}
