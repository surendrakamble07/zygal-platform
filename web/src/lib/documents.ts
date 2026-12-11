import type { SupabaseClient } from "@supabase/supabase-js";

export const DOCUMENT_BUCKET = "zygal-documents";
export const MAX_DOCUMENT_SIZE = 25 * 1024 * 1024;
export const DOCUMENT_CATEGORIES = [
  "SOP",
  "User Guide",
  "Technical Document",
  "Site Document",
  "Training",
  "Reports",
  "Forms",
  "Other",
] as const;

export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];
export type DocumentVisibility =
  | "all_employees"
  | "specific_project"
  | "admin_leads_only";
export type DocumentKind = "file" | "link";

export interface DocumentRow {
  id: string;
  title: string;
  purpose: string;
  category: DocumentCategory;
  tags: string[];
  visibility: DocumentVisibility;
  project_id: string | null;
  kind: DocumentKind;
  storage_path: string | null;
  original_filename: string | null;
  file_size_bytes: number | null;
  mime_type: string | null;
  url: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  project: { name: string } | null;
  creator: { full_name: string | null } | null;
}

export interface DocumentDraft {
  title: string;
  purpose: string;
  category: DocumentCategory;
  tags: string[];
  visibility: DocumentVisibility;
  project_id: string | null;
}

const DOCUMENT_SELECT =
  "id,title,purpose,category,tags,visibility,project_id,kind,storage_path,original_filename,file_size_bytes,mime_type,url,created_by,created_at,updated_at,project:projects(name),creator:profiles!documents_created_by_fkey(full_name)";

export async function fetchDocuments(
  supabase: SupabaseClient,
  search = "",
): Promise<DocumentRow[]> {
  const pageSize = 500;
  const documents: DocumentRow[] = [];

  for (let from = 0; ; from += pageSize) {
    let request = supabase.from("documents").select(DOCUMENT_SELECT);
    if (search.trim()) {
      request = request.textSearch("search_vector", search.trim(), {
        config: "simple",
        type: "websearch",
      });
    }
    const { data, error } = await request
      .order("created_at", { ascending: false })
      .range(from, from + pageSize - 1);

    if (error) throw error;
    const page = (data ?? []) as unknown as DocumentRow[];
    documents.push(...page);
    if (page.length < pageSize) return documents;
  }
}

export async function createFileDocument(
  supabase: SupabaseClient,
  userId: string,
  draft: DocumentDraft,
  file: File,
): Promise<void> {
  const path = `${userId}/${crypto.randomUUID()}`;
  const { error: uploadError } = await supabase.storage
    .from(DOCUMENT_BUCKET)
    .upload(path, file, {
      cacheControl: "3600",
      contentType: file.type || "application/octet-stream",
      upsert: false,
    });

  if (uploadError) throw uploadError;

  const { error: insertError } = await supabase.from("documents").insert({
    ...draft,
    kind: "file",
    storage_path: path,
    original_filename: file.name,
    file_size_bytes: file.size,
    mime_type: file.type || "application/octet-stream",
    url: null,
    created_by: userId,
  });

  if (!insertError) return;

  const { error: cleanupError } = await supabase.storage
    .from(DOCUMENT_BUCKET)
    .remove([path]);
  if (cleanupError) {
    throw new Error(
      `Could not save document metadata (${insertError.message}); uploaded-file cleanup also failed (${cleanupError.message}). Contact an Admin.`,
    );
  }
  throw insertError;
}

export async function createLinkDocument(
  supabase: SupabaseClient,
  userId: string,
  draft: DocumentDraft,
  url: string,
): Promise<void> {
  const { error } = await supabase.from("documents").insert({
    ...draft,
    kind: "link",
    storage_path: null,
    original_filename: null,
    file_size_bytes: null,
    mime_type: null,
    url,
    created_by: userId,
  });

  if (error) throw error;
}

export async function updateDocument(
  supabase: SupabaseClient,
  documentId: string,
  draft: Pick<DocumentDraft, "title" | "purpose" | "category" | "tags">
    & Partial<Pick<DocumentDraft, "visibility" | "project_id">>,
): Promise<void> {
  const { data, error } = await supabase
    .from("documents")
    .update(draft)
    .eq("id", documentId)
    .select("id")
    .maybeSingle();

  if (error) throw error;
  if (!data) throw new Error("Document was not updated; it may no longer be accessible.");
}

export async function deleteDocument(
  supabase: SupabaseClient,
  documentId: string,
): Promise<void> {
  const { data: document, error: readError } = await supabase
    .from("documents")
    .select("id,kind,storage_path,created_by")
    .eq("id", documentId)
    .maybeSingle();

  if (readError) throw readError;
  if (!document) throw new Error("Document is no longer available.");

  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError) throw new Error(`Could not verify your session: ${authError.message}`);
  if (!authData.user) throw new Error("Sign in again before deleting a document.");

  const [adminResult, leadResult] = await Promise.all([
    supabase.rpc("is_admin"),
    supabase.rpc("is_lead"),
  ]);
  if (adminResult.error) throw new Error(`Could not verify Admin access: ${adminResult.error.message}`);
  if (leadResult.error) throw new Error(`Could not verify Team Lead access: ${leadResult.error.message}`);

  const canDelete = adminResult.data === true
    || (leadResult.data === true && document.created_by === authData.user.id);
  if (!canDelete) throw new Error("You are not authorized to delete this document.");

  const recoveryDetails = `Document ID: ${document.id}; Storage path: ${document.storage_path ?? "none"}.`;

  if (document.kind === "file" && document.storage_path) {
    const { data: removedObjects, error: storageError } = await supabase.storage
      .from(DOCUMENT_BUCKET)
      .remove([document.storage_path]);
    if (storageError) {
      throw new Error(
        `Storage deletion failed; the document record was retained. ${storageError.message} ${recoveryDetails}`,
      );
    }
    if (!removedObjects?.some((object) => object.name === document.storage_path)) {
      throw new Error(
        `Storage deletion could not be confirmed; the document record was retained. Contact an Admin. ${recoveryDetails}`,
      );
    }
  }

  const { data: deleted, error: deleteError } = await supabase
    .from("documents")
    .delete()
    .eq("id", documentId)
    .select("id")
    .maybeSingle();

  if (deleteError) {
    throw new Error(
      `${document.kind === "file" ? "The Storage object was deleted, but " : ""}the document record could not be deleted: ${deleteError.message} Recovery details: ${recoveryDetails}`,
    );
  }
  if (!deleted) {
    throw new Error(
      `${document.kind === "file" ? "The Storage object was deleted, but " : ""}no document record was deleted. Contact an Admin. Recovery details: ${recoveryDetails}`,
    );
  }
}

export async function createDocumentFileUrl(
  supabase: SupabaseClient,
  documentId: string,
  download: boolean,
): Promise<{ url: string; document: Pick<DocumentRow, "mime_type" | "original_filename"> }> {
  const { data: document, error: readError } = await supabase
    .from("documents")
    .select("id,kind,storage_path,mime_type,original_filename")
    .eq("id", documentId)
    .maybeSingle();

  if (readError) throw readError;
  if (!document || document.kind !== "file" || !document.storage_path) {
    throw new Error("File is no longer available.");
  }

  const { data, error } = await supabase.storage
    .from(DOCUMENT_BUCKET)
    .createSignedUrl(
      document.storage_path,
      60,
      download ? { download: document.original_filename ?? true } : undefined,
    );

  if (error) throw error;
  if (!data?.signedUrl) throw new Error("Could not create a temporary file link.");

  return {
    url: data.signedUrl,
    document: {
      mime_type: document.mime_type,
      original_filename: document.original_filename,
    },
  };
}
