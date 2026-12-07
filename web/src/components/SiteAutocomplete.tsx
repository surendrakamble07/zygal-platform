import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getJoinedProjectName } from "../lib/queries";
import { supabase } from "../lib/supabase";

export interface SiteAutocompleteOption {
  id: string;
  branch_code: string;
  branch_name: string | null;
  project_name: string;
}

interface SiteAutocompleteProps {
  label: string;
  selectedSite: SiteAutocompleteOption | null;
  onSelect: (site: SiteAutocompleteOption | null) => void;
  required?: boolean;
  disabled?: boolean;
  clearAfterSelect?: boolean;
}

export default function SiteAutocomplete({
  label,
  selectedSite,
  onSelect,
  required = false,
  disabled = false,
  clearAfterSelect = false,
}: SiteAutocompleteProps) {
  const [searchText, setSearchText] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedSearch(searchText.trim()),
      300,
    );
    return () => window.clearTimeout(timer);
  }, [searchText]);

  const sites = useQuery({
    queryKey: ["site-autocomplete", debouncedSearch],
    enabled: debouncedSearch.length > 0,
    queryFn: async () => {
      const clean = debouncedSearch.replace(/[%_]/g, "\\$&");
      const select = "id, branch_code, branch_name, project:projects!sites_project_id_fkey(name)";
      const exactFilter = `branch_code.ilike.${clean},branch_name.ilike.${clean}`;
      const containsFilter = `branch_code.ilike.*${clean}*,branch_name.ilike.*${clean}*`;
      const [exact, matching] = await Promise.all([
        supabase
          .from("sites")
          .select(select)
          .is("deleted_at", null)
          .eq("is_dummy", false)
          .eq("status", "Active")
          .or(exactFilter)
          .order("branch_code")
          .limit(50),
        supabase
          .from("sites")
          .select(select)
          .is("deleted_at", null)
          .eq("is_dummy", false)
          .eq("status", "Active")
          .or(containsFilter)
          .order("branch_code")
          .limit(50),
      ]);
      if (exact.error) throw exact.error;
      if (matching.error) throw matching.error;

      const orderedSites = [
        ...(exact.data ?? []),
        ...(matching.data ?? []).filter(
          (site) => !(exact.data ?? []).some((exactSite) => exactSite.id === site.id),
        ),
      ].slice(0, 50);

      return orderedSites.map((site) => ({
        id: site.id as string,
        branch_code: site.branch_code as string,
        branch_name: site.branch_name as string | null,
        project_name: getJoinedProjectName(site.project) ?? "Unknown project",
      })) satisfies SiteAutocompleteOption[];
    },
  });

  const searching = searchText.trim().length > 0
    && debouncedSearch !== searchText.trim();

  return (
    <div className="site-autocomplete">
      <label>
        <span className="field-caption">
          {label} {required && <span className="field-required">*</span>}
        </span>
        <input
          aria-label={label}
          aria-required={required}
          autoComplete="off"
          value={selectedSite?.branch_code ?? searchText}
          disabled={disabled}
          onChange={(event) => {
            setSearchText(event.target.value);
            if (selectedSite) onSelect(null);
          }}
          placeholder="Search by branch code or name"
        />
      </label>
      {selectedSite ? (
        <div className="site-autocomplete-selected">
          <span className="hint ok" role="status">
            Found: {selectedSite.branch_name ?? selectedSite.branch_code}
          </span>
          <button
            type="button"
            className="site-autocomplete-clear"
            disabled={disabled}
            onClick={() => {
              setSearchText("");
              onSelect(null);
            }}
          >
            Clear
          </button>
        </div>
      ) : searchText.trim() && (searching || sites.isFetching) ? (
        <span className="hint" role="status">Searching sites...</span>
      ) : sites.isError && debouncedSearch ? (
        <span className="hint bad" role="alert">
          Could not search sites. Please try again.
        </span>
      ) : sites.isSuccess && debouncedSearch && !sites.data.length ? (
        <span className="hint bad" role="status">
          No active matching site — check its status under Sites or add it there first.
        </span>
      ) : !selectedSite && searchText.trim() && sites.data?.length ? (
        <div className="site-autocomplete-results" role="listbox" aria-label="Matching sites">
          {sites.data.map((site) => (
            <button
              key={site.id}
              type="button"
              role="option"
              aria-selected="false"
              onClick={() => {
                setSearchText(clearAfterSelect ? "" : site.branch_code);
                onSelect(site);
              }}
            >
              <strong>{site.branch_code}</strong>
              <span>{site.branch_name || "Unnamed site"} · {site.project_name}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
