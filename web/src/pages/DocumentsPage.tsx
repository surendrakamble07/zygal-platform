import { useMemo, useState, type DragEvent, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Icon from "../components/Icon";
import PageHeader from "../components/PageHeader";
import { useToast } from "../components/ToastProvider";
import { useAuth } from "../auth/auth-context";
import { supabase } from "../lib/supabase";
import { useProjects } from "../lib/queries";
import {
  createDocumentFileUrl,
  createFileDocument,
  createLinkDocument,
  deleteDocument,
  DOCUMENT_CATEGORIES,
  fetchDocuments,
  MAX_DOCUMENT_SIZE,
  updateDocument,
  type DocumentCategory,
  type DocumentDraft,
  type DocumentRow,
  type DocumentVisibility,
} from "../lib/documents";

type ModalMode = "upload" | "link" | "edit";
type FileFilter = "all" | "links" | "pdf" | "images" | "other-files";
type SortMode = "newest" | "oldest" | "title" | "largest";

const DOCUMENT_QUERY = "documents";
const EMPTY_DOCUMENTS: DocumentRow[] = [];
const EMPTY_DRAFT: DocumentDraft = {
  title: "",
  purpose: "",
  category: "Other",
  tags: [],
  visibility: "all_employees",
  project_id: null,
};

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function visibilityLabel(visibility: DocumentVisibility): string {
  if (visibility === "specific_project") return "Specific project";
  if (visibility === "admin_leads_only") return "Admin & Team Lead";
  return "All employees";
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function extensionOf(filename: string | null): string {
  const extension = filename?.split(".").pop()?.toLowerCase();
  return extension && extension !== filename?.toLowerCase() ? extension : "";
}

function fileGroup(document: DocumentRow): "link" | "pdf" | "image" | "other" {
  if (document.kind === "link") return "link";
  const extension = extensionOf(document.original_filename);
  if (document.mime_type === "application/pdf" || extension === "pdf") return "pdf";
  if (document.mime_type?.startsWith("image/") || ["jpg", "jpeg", "png", "gif", "webp", "svg"].includes(extension)) {
    return "image";
  }
  return "other";
}

function previewKind(document: DocumentRow): "image" | "pdf" | "text" | "none" {
  const extension = extensionOf(document.original_filename);
  if (document.mime_type?.startsWith("image/") || ["jpg", "jpeg", "png", "gif", "webp"].includes(extension)) {
    return "image";
  }
  if (document.mime_type === "application/pdf" || extension === "pdf") return "pdf";
  if (document.mime_type === "text/plain" || extension === "txt") return "text";
  return "none";
}

function cleanTags(value: string): string[] {
  return [...new Set(value.split(",").map((tag) => tag.trim()).filter(Boolean))].slice(0, 20);
}

function DocumentForm({
  mode,
  document,
  projects,
  isAdmin,
  onClose,
  onSave,
}: {
  mode: ModalMode;
  document: DocumentRow | null;
  projects: Array<{ id: string; name: string }>;
  isAdmin: boolean;
  onClose: () => void;
  onSave: (draft: DocumentDraft, file: File | null, url: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<DocumentDraft>(() =>
    document
      ? {
          title: document.title,
          purpose: document.purpose,
          category: document.category,
          tags: document.tags ?? [],
          visibility: document.visibility,
          project_id: document.project_id,
        }
      : EMPTY_DRAFT,
  );
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState(document?.url ?? "");
  const [tagText, setTagText] = useState((document?.tags ?? []).join(", "));
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const isEdit = mode === "edit";
  const title = isEdit ? "Edit document details" : mode === "link" ? "Add a link" : "Upload a document";

  function chooseFile(nextFile: File | null) {
    setError("");
    if (nextFile && nextFile.size > MAX_DOCUMENT_SIZE) {
      setFile(null);
      setError("Files must be 25 MB or smaller.");
      return;
    }
    setFile(nextFile);
    if (nextFile && !draft.title.trim()) {
      setDraft((current) => ({ ...current, title: nextFile.name.replace(/\.[^.]+$/, "") || nextFile.name }));
    }
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    chooseFile(event.dataTransfer.files[0] ?? null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");

    const trimmedTitle = draft.title.trim();
    const trimmedPurpose = draft.purpose.trim();
    if (!trimmedTitle || !trimmedPurpose) {
      setError("Add a title and purpose before saving.");
      return;
    }
    if (draft.visibility === "specific_project" && !draft.project_id) {
      setError("Choose the project that can access this document.");
      return;
    }
    if (mode === "upload" && !file) {
      setError("Choose a file to upload.");
      return;
    }

    let safeUrl = "";
    if (mode === "link") {
      try {
        const parsed = new URL(url.trim());
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
          throw new Error("Use an http or https link.");
        }
        safeUrl = parsed.toString();
      } catch (validationError) {
        setError(errorText(validationError, "Enter a valid http or https link."));
        return;
      }
    }

    try {
      setIsSaving(true);
      await onSave(
        {
          ...draft,
          title: trimmedTitle,
          purpose: trimmedPurpose,
          tags: cleanTags(tagText),
          project_id: draft.visibility === "specific_project" ? draft.project_id : null,
        },
        file,
        safeUrl,
      );
    } catch (saveError) {
      setError(errorText(saveError, "Could not save this document."));
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="documents-overlay" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget && !isSaving) onClose();
    }}>
      <section className="documents-dialog" role="dialog" aria-modal="true" aria-labelledby="document-form-title">
        <div className="documents-dialog-heading">
          <div>
            <span className="documents-eyebrow">{isEdit ? "DOCUMENT DETAILS" : "DOCUMENT LIBRARY"}</span>
            <h2 id="document-form-title">{title}</h2>
          </div>
          <button type="button" className="documents-icon-button" onClick={onClose} disabled={isSaving} aria-label="Close dialog">×</button>
        </div>
        <form className="documents-form" onSubmit={handleSubmit}>
          <label>
            Title
            <input maxLength={160} required value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
          </label>
          <label>
            Purpose
            <textarea maxLength={2000} required rows={3} value={draft.purpose} onChange={(event) => setDraft({ ...draft, purpose: event.target.value })} />
          </label>
          <div className="documents-form-row">
            <label>
              Category
              <select value={draft.category} onChange={(event) => setDraft({ ...draft, category: event.target.value as DocumentCategory })}>
                {DOCUMENT_CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}
              </select>
            </label>
            <label>
              Tags <span className="documents-label-note">comma separated</span>
              <input maxLength={500} value={tagText} onChange={(event) => setTagText(event.target.value)} placeholder="e.g. onboarding, safety" />
            </label>
          </div>
          {(!isEdit || isAdmin) && (
            <label>
              Visibility
              <select
                value={draft.visibility}
                onChange={(event) => setDraft({
                  ...draft,
                  visibility: event.target.value as DocumentVisibility,
                  project_id: event.target.value === "specific_project" ? draft.project_id : null,
                })}
              >
                <option value="all_employees">All employees</option>
                <option value="admin_leads_only">Admin & Team Lead</option>
                <option value="specific_project">Specific project</option>
              </select>
            </label>
          )}
          {(!isEdit || isAdmin) && draft.visibility === "specific_project" && (
            <label>
              Project
              <select
                required
                value={draft.project_id ?? ""}
                onChange={(event) => setDraft({ ...draft, project_id: event.target.value || null })}
              >
                <option value="">Select a project</option>
                {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
              </select>
              {projects.length === 0 && <span className="documents-field-help">No active projects are assigned to your account.</span>}
            </label>
          )}
          {mode === "upload" && (
            <div
              className={`documents-dropzone${dragging ? " is-dragging" : ""}${file ? " has-file" : ""}`}
              onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
            >
              <Icon name="upload" size={25} />
              <strong>{file ? file.name : "Drop a file here or choose a file"}</strong>
              <span>{file ? formatBytes(file.size) : "All common formats · maximum 25 MB"}</span>
              <input
                type="file"
                aria-label="Choose a document file"
                onChange={(event) => chooseFile(event.target.files?.[0] ?? null)}
                disabled={isSaving}
              />
            </div>
          )}
          {mode === "link" && (
            <label>
              Link URL
              <input type="url" required maxLength={2048} value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://example.com/document" />
              <span className="documents-field-help">Only http and https links are accepted.</span>
            </label>
          )}
          {isEdit && document && (
            <div className="documents-form-file">
              <Icon name={document.kind === "link" ? "view" : "file"} size={18} />
              <span>{document.original_filename ?? document.url}</span>
              <span>{isAdmin ? "File source is fixed after upload." : "Visibility and file source can only be changed by an Admin."}</span>
            </div>
          )}
          {error && <p className="documents-form-error" role="alert">{error}</p>}
          {isSaving && mode === "upload" && <progress className="documents-progress" aria-label="Uploading document" />}
          <div className="documents-dialog-actions">
            <button type="button" className="documents-secondary-button" onClick={onClose} disabled={isSaving}>Cancel</button>
            <button type="submit" className="documents-primary-button" disabled={isSaving || (mode === "upload" && projects.length === 0 && draft.visibility === "specific_project")}>
              {isSaving ? (mode === "upload" ? "Uploading…" : "Saving…") : isEdit ? "Save changes" : mode === "link" ? "Add link" : "Upload document"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

export default function DocumentsPage() {
  const { profile } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [projectFilter, setProjectFilter] = useState("all");
  const [fileFilter, setFileFilter] = useState<FileFilter>("all");
  const [sortMode, setSortMode] = useState<SortMode>("newest");
  const [layoutMode, setLayoutMode] = useState<"grid" | "list">("grid");
  const [menuOpen, setMenuOpen] = useState(false);
  const [modalMode, setModalMode] = useState<ModalMode | null>(null);
  const [editingDocument, setEditingDocument] = useState<DocumentRow | null>(null);
  const [previewDocument, setPreviewDocument] = useState<DocumentRow | null>(null);
  const [deletingDocument, setDeletingDocument] = useState<DocumentRow | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const isAdmin = profile?.role === "admin";
  const isLead = profile?.role === "team_lead" || isAdmin;

  const documentsQuery = useQuery({
    queryKey: [DOCUMENT_QUERY, profile?.id, profile?.role, search.trim()],
    enabled: !!profile?.id,
    queryFn: () => fetchDocuments(supabase, search),
  });
  const projectsQuery = useProjects();
  const projectAccessQuery = useQuery({
    queryKey: ["documents-project-access", profile?.id],
    enabled: !!profile?.id && profile?.role === "team_lead" && projectsQuery.isSuccess,
    queryFn: async () => {
      if (!profile?.id) throw new Error("Your profile is unavailable.");
      const projects = projectsQuery.data ?? [];
      const access = await Promise.all(projects.map(async (project) => {
        const { data, error } = await supabase.rpc("has_project_access", {
          p_profile: profile.id,
          p_project: project.id,
        });
        if (error) throw error;
        return data === true ? project.id : null;
      }));
      return access.filter((projectId): projectId is string => projectId !== null);
    },
  });
  const previewQuery = useQuery({
    queryKey: ["document-preview", profile?.id, profile?.role, previewDocument?.id],
    enabled: !!previewDocument && previewDocument.kind === "file",
    queryFn: async () => {
      if (!previewDocument) throw new Error("Choose a document to preview.");
      const result = await createDocumentFileUrl(supabase, previewDocument.id, false);
      if (previewKind(previewDocument) !== "text") return { ...result, text: null };
      const response = await fetch(result.url);
      if (!response.ok) throw new Error("Could not load this text preview.");
      return { ...result, text: await response.text() };
    },
  });

  const allDocuments = documentsQuery.data ?? EMPTY_DOCUMENTS;
  const visibleProjects = useMemo(() => {
    const projects = (projectsQuery.data ?? []).filter((project) => project.is_active);
    if (isAdmin) return projects;
    const assigned = new Set(projectAccessQuery.data ?? []);
    return projects.filter((project) => assigned.has(project.id));
  }, [isAdmin, projectAccessQuery.data, projectsQuery.data]);
  const projectNames = useMemo(
    () => new Map((projectsQuery.data ?? []).map((project) => [project.id, project.name])),
    [projectsQuery.data],
  );
  const projectFilterOptions = useMemo(() => {
    const ids = new Set(allDocuments.map((document) => document.project_id).filter((id): id is string => !!id));
    return [...ids].map((id) => ({ id, name: projectNames.get(id) ?? "Project" })).sort((a, b) => a.name.localeCompare(b.name));
  }, [allDocuments, projectNames]);

  const filteredDocuments = useMemo(() => {
    const matching = allDocuments.filter((document) => {
      const group = fileGroup(document);
      return (categoryFilter === "all" || document.category === categoryFilter)
        && (projectFilter === "all" || document.project_id === projectFilter)
        && (
          fileFilter === "all"
          || (fileFilter === "links" && group === "link")
          || (fileFilter === "pdf" && group === "pdf")
          || (fileFilter === "images" && group === "image")
          || (fileFilter === "other-files" && group === "other")
        );
    });

    return matching.sort((a, b) => {
      if (sortMode === "oldest") return a.created_at.localeCompare(b.created_at);
      if (sortMode === "title") return a.title.localeCompare(b.title);
      if (sortMode === "largest") return (b.file_size_bytes ?? -1) - (a.file_size_bytes ?? -1);
      return b.created_at.localeCompare(a.created_at);
    });
  }, [allDocuments, categoryFilter, fileFilter, projectFilter, sortMode]);

  async function saveDocument(draft: DocumentDraft, file: File | null, url: string) {
    if (!profile?.id) throw new Error("Your profile is unavailable.");
    if (modalMode === "edit" && editingDocument) {
      const metadata = {
        title: draft.title,
        purpose: draft.purpose,
        category: draft.category,
        tags: draft.tags,
      };
      await updateDocument(
        supabase,
        editingDocument.id,
        isAdmin ? { ...metadata, visibility: draft.visibility, project_id: draft.project_id } : metadata,
      );
      toast.success("Document details updated.");
    } else if (modalMode === "link") {
      await createLinkDocument(supabase, profile.id, draft, url);
      toast.success("Link added to the document library.");
    } else {
      if (!file) throw new Error("Choose a file to upload.");
      await createFileDocument(supabase, profile.id, draft, file);
      toast.success("Document uploaded.");
    }
    await queryClient.invalidateQueries({ queryKey: [DOCUMENT_QUERY, profile.id] });
    setModalMode(null);
    setEditingDocument(null);
  }

  async function confirmDelete() {
    if (!deletingDocument) return;
    setDeletePending(true);
    try {
      await deleteDocument(supabase, deletingDocument.id);
      await queryClient.invalidateQueries({ queryKey: [DOCUMENT_QUERY, profile?.id] });
      toast.success("Document deleted.");
      setDeletingDocument(null);
    } catch (error) {
      toast.error(errorText(error, "Could not delete this document."));
    } finally {
      setDeletePending(false);
    }
  }

  async function downloadDocument(document: DocumentRow) {
    if (document.kind === "link" && document.url) {
      window.open(document.url, "_blank", "noopener,noreferrer");
      return;
    }
    try {
      const { url } = await createDocumentFileUrl(supabase, document.id, true);
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (error) {
      toast.error(errorText(error, "Could not open this document."));
    }
  }

  function resetFilters() {
    setSearch("");
    setCategoryFilter("all");
    setProjectFilter("all");
    setFileFilter("all");
    setSortMode("newest");
  }

  const hasFilters = !!search || categoryFilter !== "all" || projectFilter !== "all" || fileFilter !== "all";

  return (
    <div className="page documents-page">
      <PageHeader
        title="Documents"
        description="A central library for guides, reports, and project resources."
      />
      <section className="documents-library">
        <div className="documents-toolbar">
          <div className="documents-toolbar-search">
            <span aria-hidden="true">⌕</span>
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search title, tags, or purpose"
              aria-label="Search documents"
            />
          </div>
          {isLead && (
            <div className="documents-add-menu">
              <button
                type="button"
                className="documents-primary-button"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((open) => !open)}
              >
                <Icon name="plus" size={18} /> Add document <Icon name="chevron-down" size={16} />
              </button>
              {menuOpen && (
                <div className="documents-add-options">
                  <button type="button" onClick={() => { setMenuOpen(false); setModalMode("upload"); }}>
                    <Icon name="upload" size={17} /> Upload a file
                  </button>
                  <button type="button" onClick={() => { setMenuOpen(false); setModalMode("link"); }}>
                    <Icon name="view" size={17} /> Add a link
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        <div className="documents-filters">
          <label>
            <span>Category</span>
            <select aria-label="Filter by category" value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}>
              <option value="all">All categories</option>
              {DOCUMENT_CATEGORIES.map((category) => <option value={category} key={category}>{category}</option>)}
            </select>
          </label>
          <label>
            <span>Project</span>
            <select aria-label="Filter by project" value={projectFilter} onChange={(event) => setProjectFilter(event.target.value)}>
              <option value="all">All projects</option>
              {projectFilterOptions.map((project) => <option value={project.id} key={project.id}>{project.name}</option>)}
            </select>
          </label>
          <label>
            <span>Type</span>
            <select aria-label="Filter by file type" value={fileFilter} onChange={(event) => setFileFilter(event.target.value as FileFilter)}>
              <option value="all">All types</option>
              <option value="links">Links</option>
              <option value="pdf">PDF</option>
              <option value="images">Images</option>
              <option value="other-files">Other files</option>
            </select>
          </label>
          <label>
            <span>Sort by</span>
            <select aria-label="Sort documents" value={sortMode} onChange={(event) => setSortMode(event.target.value as SortMode)}>
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="title">Title A–Z</option>
              <option value="largest">Largest file</option>
            </select>
          </label>
          <div className="documents-view-switch" role="group" aria-label="Document layout">
            <button type="button" className={layoutMode === "grid" ? "is-active" : ""} onClick={() => setLayoutMode("grid")} aria-pressed={layoutMode === "grid"}>Grid</button>
            <button type="button" className={layoutMode === "list" ? "is-active" : ""} onClick={() => setLayoutMode("list")} aria-pressed={layoutMode === "list"}>List</button>
          </div>
          {hasFilters && <button type="button" className="documents-reset-button" onClick={resetFilters}>Reset filters</button>}
        </div>
        {projectsQuery.isError && (
          <div className="documents-inline-error" role="alert">
            Project names could not be loaded. <button type="button" onClick={() => void projectsQuery.refetch()}>Retry</button>
          </div>
        )}
        {profile?.role === "team_lead" && projectAccessQuery.isError && (
          <div className="documents-inline-error" role="alert">
            Project access could not be loaded; project-specific uploads are unavailable. <button type="button" onClick={() => void projectAccessQuery.refetch()}>Retry</button>
          </div>
        )}

        <div className="documents-results-heading">
          <strong>{documentsQuery.isLoading ? "Loading library…" : `${filteredDocuments.length} ${filteredDocuments.length === 1 ? "document" : "documents"}`}</strong>
          <span>Files and links you are authorized to view</span>
        </div>

        {documentsQuery.isLoading && <div className="documents-state" role="status">Loading documents…</div>}
        {documentsQuery.isError && (
          <div className="documents-state documents-state-error" role="alert">
            <strong>Could not load the document library.</strong>
            <span>{errorText(documentsQuery.error, "Check your access and try again.")}</span>
            <button type="button" className="documents-secondary-button" onClick={() => void documentsQuery.refetch()}>Retry</button>
          </div>
        )}
        {!documentsQuery.isLoading && !documentsQuery.isError && filteredDocuments.length === 0 && (
          <div className="documents-empty">
            <span className="documents-empty-icon"><Icon name="file" size={28} /></span>
            <h2>{allDocuments.length === 0 ? "Your library is ready" : "No matching documents"}</h2>
            <p>{allDocuments.length === 0 ? "Upload a file or add a link to make shared resources easy to find." : "Try changing the search or filters."}</p>
            {hasFilters && <button type="button" className="documents-secondary-button" onClick={resetFilters}>Clear filters</button>}
          </div>
        )}
        {filteredDocuments.length > 0 && (
          <div className={`documents-items documents-items-${layoutMode}`}>
            {filteredDocuments.map((document) => {
              const canEdit = isLead && (isAdmin || document.created_by === profile?.id);
              const canDelete = canEdit;
              return (
                <article className="documents-card" key={document.id}>
                  <button type="button" className="documents-preview-tile" onClick={() => document.kind === "file" ? setPreviewDocument(document) : void downloadDocument(document)} aria-label={`Preview ${document.title}`}>
                    <span className={`documents-file-badge documents-file-${fileGroup(document)}`}>
                      <Icon name={document.kind === "link" ? "view" : "file"} size={27} />
                      <span>{document.kind === "link" ? "LINK" : extensionOf(document.original_filename).toUpperCase() || "FILE"}</span>
                    </span>
                    <span className="documents-preview-hint">{document.kind === "link" ? "Open link" : "Preview"}</span>
                  </button>
                  <div className="documents-card-body">
                    <div className="documents-card-topline">
                      <span className="documents-category">{document.category}</span>
                      <span className="documents-date">{new Date(document.created_at).toLocaleDateString()}</span>
                    </div>
                    <h2 title={document.title}>{document.title}</h2>
                    <p className="documents-purpose">{document.purpose}</p>
                    <div className="documents-file-meta">
                      <span>{document.kind === "link" ? "External link" : document.original_filename}</span>
                      {document.kind === "file" && <span>{formatBytes(document.file_size_bytes)}</span>}
                    </div>
                    <div className="documents-uploaded-by">Uploaded by {document.creator?.full_name || "team member"}</div>
                    {document.tags.length > 0 && (
                      <div className="documents-tags">
                        {document.tags.slice(0, 4).map((tag) => <span key={tag}>{tag}</span>)}
                        {document.tags.length > 4 && <span>+{document.tags.length - 4}</span>}
                      </div>
                    )}
                    <div className="documents-card-footer">
                      <span className="documents-visibility" title={visibilityLabel(document.visibility)}>
                        {visibilityLabel(document.visibility)}
                        {document.project_id && <span> · {projectNames.get(document.project_id) ?? "Project"}</span>}
                      </span>
                      <div className="documents-card-actions">
                        <button type="button" onClick={() => void downloadDocument(document)} aria-label={document.kind === "link" ? "Open link" : "Download file"} title={document.kind === "link" ? "Open link" : "Download"}>
                          <Icon name={document.kind === "link" ? "view" : "download"} size={17} />
                        </button>
                        {canEdit && <button type="button" onClick={() => { setEditingDocument(document); setModalMode("edit"); }} aria-label="Edit document" title="Edit"><Icon name="edit" size={17} /></button>}
                        {canDelete && <button type="button" className="documents-delete-action" onClick={() => setDeletingDocument(document)} aria-label="Delete document" title="Delete">×</button>}
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {modalMode && (
        <DocumentForm
          key={`${modalMode}-${editingDocument?.id ?? "new"}`}
          mode={modalMode}
          document={editingDocument}
          projects={visibleProjects}
          isAdmin={!!isAdmin}
          onClose={() => { setModalMode(null); setEditingDocument(null); }}
          onSave={saveDocument}
        />
      )}

      {previewDocument && (
        <div className="documents-overlay" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setPreviewDocument(null);
        }}>
          <section className="documents-dialog documents-preview-dialog" role="dialog" aria-modal="true" aria-labelledby="document-preview-title">
            <div className="documents-dialog-heading">
              <div>
                <span className="documents-eyebrow">{previewDocument.category}</span>
                <h2 id="document-preview-title">{previewDocument.title}</h2>
              </div>
              <button type="button" className="documents-icon-button" onClick={() => setPreviewDocument(null)} aria-label="Close preview">×</button>
            </div>
            {previewQuery.isLoading && <div className="documents-state" role="status">Preparing secure preview…</div>}
            {previewQuery.isError && <div className="documents-state documents-state-error" role="alert">{errorText(previewQuery.error, "Preview is unavailable.")}</div>}
            {previewQuery.data && (
              <div className="documents-preview-content">
                {previewKind(previewDocument) === "image" && <img src={previewQuery.data.url} alt={previewDocument.title} />}
                {previewKind(previewDocument) === "pdf" && <iframe src={previewQuery.data.url} title={`Preview: ${previewDocument.title}`} />}
                {previewKind(previewDocument) === "text" && <pre>{previewQuery.data.text}</pre>}
                {previewKind(previewDocument) === "none" && (
                  <div className="documents-state">
                    <Icon name="file" size={32} />
                    <strong>Inline preview is unavailable for this format.</strong>
                    <span>Download the file to open it on your device.</span>
                  </div>
                )}
              </div>
            )}
            <div className="documents-dialog-actions">
              <button type="button" className="documents-secondary-button" onClick={() => setPreviewDocument(null)}>Close</button>
              <button type="button" className="documents-primary-button" onClick={() => void downloadDocument(previewDocument)}>
                <Icon name="download" size={17} /> Download file
              </button>
            </div>
          </section>
        </div>
      )}

      {deletingDocument && (
        <div className="documents-overlay" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !deletePending) setDeletingDocument(null);
        }}>
          <section className="documents-dialog documents-confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="document-delete-title" aria-describedby="document-delete-description">
            <span className="documents-delete-symbol">!</span>
            <h2 id="document-delete-title">Delete this document?</h2>
            <p id="document-delete-description">“{deletingDocument.title}” will be removed from the library. This cannot be undone.</p>
            <div className="documents-dialog-actions">
              <button type="button" className="documents-secondary-button" onClick={() => setDeletingDocument(null)} disabled={deletePending}>Cancel</button>
              <button type="button" className="documents-danger-button" onClick={() => void confirmDelete()} disabled={deletePending}>{deletePending ? "Deleting…" : "Delete document"}</button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
