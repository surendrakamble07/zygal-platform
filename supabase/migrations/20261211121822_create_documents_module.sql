do $migration$
begin
  if to_regclass('public.documents') is not null then
    raise exception 'Table public.documents already exists; inspect it before applying this migration';
  end if;

  if to_regclass('public.projects') is null
     or to_regclass('public.profiles') is null
     or to_regclass('public.profile_projects') is null
     or to_regclass('storage.objects') is null
     or to_regclass('storage.buckets') is null then
    raise exception 'Required project, profile, or Supabase Storage objects are missing';
  end if;

  if to_regrole('anon') is null
     or to_regrole('authenticated') is null
     or not exists (
       select 1
       from pg_catalog.pg_class c
       join pg_catalog.pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'storage'
         and c.relname = 'objects'
         and c.relrowsecurity
     ) then
    raise exception 'Supabase roles or Storage object RLS are missing; refusing to create a private bucket without enforcement';
  end if;

  if to_regprocedure('public.is_staff()') is null
     or to_regprocedure('public.is_lead()') is null
     or to_regprocedure('public.is_admin()') is null
     or to_regprocedure('public.is_active_user()') is null
     or to_regprocedure('public.has_project_access(uuid,uuid)') is null
     or to_regprocedure('public.set_updated_at()') is null then
    raise exception 'Required existing authorization or updated_at helper is missing';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_attribute a
    where a.attrelid = 'public.profiles'::regclass
      and a.attname = 'allowed_pages'
      and not a.attisdropped
  ) then
    raise exception 'Expected public.profiles.allowed_pages column is missing';
  end if;

  if to_regprocedure('public.guard_document_protected_fields()') is not null then
    raise exception 'Function public.guard_document_protected_fields() already exists';
  end if;

  if to_regprocedure('public.can_delete_document_storage_object(text)') is not null then
    raise exception 'Function public.can_delete_document_storage_object(text) already exists';
  end if;

  if to_regprocedure('public.populate_document_search_vector()') is not null then
    raise exception 'Function public.populate_document_search_vector() already exists';
  end if;

  if exists (
    select 1 from pg_catalog.pg_policies
    where schemaname = 'public'
      and tablename = 'documents'
      and policyname like 'documents_%'
  ) or exists (
    select 1 from pg_catalog.pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and policyname like 'zygal_documents_%'
  ) then
    raise exception 'A documents policy name is already in use; inspect existing policies before applying';
  end if;
end
$migration$;

create table public.documents (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  purpose text not null,
  category text not null,
  tags text[] not null default array[]::text[],
  visibility text not null,
  project_id uuid references public.projects(id) on delete restrict,
  kind text not null,
  storage_path text unique,
  original_filename text,
  file_size_bytes bigint,
  mime_type text,
  url text,
  created_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  search_vector tsvector not null,
  constraint documents_title_valid check (
    btrim(title) <> '' and char_length(title) <= 160
  ),
  constraint documents_purpose_valid check (
    btrim(purpose) <> '' and char_length(purpose) <= 2000
  ),
  constraint documents_category_valid check (
    category in (
      'SOP', 'User Guide', 'Technical Document', 'Site Document',
      'Training', 'Reports', 'Forms', 'Other'
    )
  ),
  constraint documents_tags_valid check (
    cardinality(tags) <= 20
    and char_length(array_to_string(tags, ',')) <= 500
    and array_position(tags, '') is null
    and array_position(tags, null) is null
  ),
  constraint documents_visibility_valid check (
    visibility in ('all_employees', 'specific_project', 'admin_leads_only')
  ),
  constraint documents_project_visibility_consistent check (
    (visibility = 'specific_project') = (project_id is not null)
  ),
  constraint documents_kind_valid check (kind in ('file', 'link')),
  constraint documents_payload_consistent check (
    (
      kind = 'file'
      and storage_path is not null
      and storage_path ~ (
        '^' || created_by::text
        || '/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      )
      and original_filename is not null
      and btrim(original_filename) <> ''
      and char_length(original_filename) <= 255
      and file_size_bytes is not null
      and file_size_bytes between 0 and 26214400
      and mime_type is not null
      and btrim(mime_type) <> ''
      and char_length(mime_type) <= 255
      and url is null
    )
    or (
      kind = 'link'
      and storage_path is null
      and original_filename is null
      and file_size_bytes is null
      and mime_type is null
      and url is not null
      and btrim(url) <> ''
      and char_length(url) <= 2048
      and url ~* '^https?://[^[:space:]/?#]+([/?#][^[:space:]]*)?$'
    )
  )
);

create function public.populate_document_search_vector()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  new.search_vector := pg_catalog.to_tsvector(
    'simple'::pg_catalog.regconfig,
    coalesce(new.title, '') || ' ' || coalesce(new.purpose, '') || ' '
    || coalesce(new.original_filename, '') || ' '
    || pg_catalog.array_to_string(new.tags, ' ')
  );
  return new;
end
$function$;

create trigger documents_search_vector_before_write
before insert or update of title, purpose, original_filename, tags
on public.documents
for each row execute function public.populate_document_search_vector();

create index documents_created_at_idx on public.documents (created_at desc);
create index documents_project_id_idx on public.documents (project_id);
create index documents_category_idx on public.documents (category);
create index documents_visibility_idx on public.documents (visibility);
create index documents_created_by_idx on public.documents (created_by);
create index documents_tags_idx on public.documents using gin (tags);
create index documents_search_idx on public.documents using gin (search_vector);

create trigger documents_set_updated_at
before update on public.documents
for each row execute function public.set_updated_at();

create or replace function public.guard_document_protected_fields()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if not public.is_admin() and (
    new.created_by is distinct from old.created_by
    or new.created_at is distinct from old.created_at
    or new.visibility is distinct from old.visibility
    or new.project_id is distinct from old.project_id
    or new.kind is distinct from old.kind
    or new.storage_path is distinct from old.storage_path
    or new.original_filename is distinct from old.original_filename
    or new.file_size_bytes is distinct from old.file_size_bytes
    or new.mime_type is distinct from old.mime_type
    or new.url is distinct from old.url
  ) then
    raise exception 'Only an Admin may change document ownership, visibility, or file/link storage fields'
      using errcode = '42501';
  end if;

  return new;
end
$function$;

revoke all on function public.guard_document_protected_fields()
  from public, anon, authenticated;

create trigger documents_guard_protected_fields
before update on public.documents
for each row execute function public.guard_document_protected_fields();

alter table public.documents enable row level security;
revoke all on public.documents from public, anon, authenticated;
grant select, insert, update, delete on public.documents to authenticated;

create policy documents_select_authorized
on public.documents as permissive for select to authenticated
using (
  public.is_admin()
  or (
    visibility = 'all_employees'
    and (
      public.is_staff()
      or (
        public.is_active_user()
        and exists (
          select 1
          from public.profiles limited_profile
          where limited_profile.id = auth.uid()
            and limited_profile.is_active
            and limited_profile.role::text = 'other'
            and coalesce(
              pg_catalog.to_jsonb(limited_profile.allowed_pages),
              '[]'::jsonb
            ) @> '["documents"]'::jsonb
        )
      )
    )
  )
  or (
    public.is_staff()
    and visibility = 'specific_project'
    and public.has_project_access(auth.uid(), project_id)
  )
  or (
    public.is_staff()
    and visibility = 'admin_leads_only'
    and public.is_lead()
  )
);

create policy documents_insert_leads
on public.documents as permissive for insert to authenticated
with check (
  public.is_lead()
  and created_by = auth.uid()
  and (
    visibility <> 'specific_project'
    or public.has_project_access(auth.uid(), project_id)
  )
);

create policy documents_update_owner_or_admin
on public.documents as permissive for update to authenticated
using (
  public.is_admin()
  or (public.is_lead() and created_by = auth.uid())
)
with check (
  (
    public.is_admin()
    or (public.is_lead() and created_by = auth.uid())
  )
  and (
    visibility <> 'specific_project'
    or public.has_project_access(auth.uid(), project_id)
  )
);

create policy documents_delete_owner_or_admin
on public.documents as permissive for delete to authenticated
using (
  public.is_admin()
  or (public.is_lead() and created_by = auth.uid())
);

create function public.can_delete_document_storage_object(p_storage_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select coalesce(
    public.is_admin()
    or (
      public.is_lead()
      and pg_catalog.split_part(p_storage_path, '/', 1) = auth.uid()::text
      and p_storage_path ~ (
        '^' || auth.uid()::text
        || '/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      )
      and (
        exists (
          select 1
          from public.documents d
          where d.storage_path = p_storage_path
            and d.created_by = auth.uid()
        )
        or not exists (
          select 1
          from public.documents d
          where d.storage_path = p_storage_path
        )
      )
    ),
    false
  )
$function$;

revoke all on function public.can_delete_document_storage_object(text)
  from public, anon, authenticated;
grant execute on function public.can_delete_document_storage_object(text)
  to authenticated;

insert into storage.buckets (id, name, public, file_size_limit)
values ('zygal-documents', 'zygal-documents', false, 26214400)
on conflict (id) do nothing;

do $migration$
begin
  if not exists (
    select 1
    from storage.buckets b
    where b.id = 'zygal-documents'
      and b.name = 'zygal-documents'
      and b.public is false
      and b.file_size_limit = 26214400
  ) then
    raise exception 'Storage bucket zygal-documents is missing, public, or has an unexpected size limit';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname = 'documents'
      and c.relrowsecurity
  ) then
    raise exception 'Row-level security is not enabled for public.documents';
  end if;
end
$migration$;

create policy zygal_documents_select
on storage.objects as permissive for select to authenticated
using (
  bucket_id = 'zygal-documents'
  and exists (
    select 1
    from public.documents d
    where d.storage_path = name
      and (
        (
          public.is_staff()
          and (
            public.is_admin()
            or d.visibility = 'all_employees'
            or (
              d.visibility = 'specific_project'
              and public.has_project_access(auth.uid(), d.project_id)
            )
            or (
              d.visibility = 'admin_leads_only'
              and public.is_lead()
            )
          )
        )
        or (
          d.visibility = 'all_employees'
          and public.is_active_user()
          and exists (
            select 1
            from public.profiles limited_profile
            where limited_profile.id = auth.uid()
              and limited_profile.is_active
              and limited_profile.role::text = 'other'
              and coalesce(
                pg_catalog.to_jsonb(limited_profile.allowed_pages),
                '[]'::jsonb
              ) @> '["documents"]'::jsonb
          )
        )
      )
  )
);

create policy zygal_documents_select_fence
on storage.objects as restrictive for select to authenticated
using (
  bucket_id <> 'zygal-documents'
  or exists (
    select 1
    from public.documents d
    where d.storage_path = name
      and (
        (
          public.is_staff()
          and (
            public.is_admin()
            or d.visibility = 'all_employees'
            or (
              d.visibility = 'specific_project'
              and public.has_project_access(auth.uid(), d.project_id)
            )
            or (
              d.visibility = 'admin_leads_only'
              and public.is_lead()
            )
          )
        )
        or (
          d.visibility = 'all_employees'
          and public.is_active_user()
          and exists (
            select 1
            from public.profiles limited_profile
            where limited_profile.id = auth.uid()
              and limited_profile.is_active
              and limited_profile.role::text = 'other'
              and coalesce(
                pg_catalog.to_jsonb(limited_profile.allowed_pages),
                '[]'::jsonb
              ) @> '["documents"]'::jsonb
          )
        )
      )
  )
);

create policy zygal_documents_insert
on storage.objects as permissive for insert to authenticated
with check (
  bucket_id = 'zygal-documents'
  and public.is_lead()
  and name ~ (
    '^' || auth.uid()::text
    || '/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  )
);

create policy zygal_documents_insert_fence
on storage.objects as restrictive for insert to authenticated
with check (
  bucket_id <> 'zygal-documents'
  or (
    public.is_lead()
    and name ~ (
      '^' || auth.uid()::text
      || '/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    )
  )
);

create policy zygal_documents_update_fence
on storage.objects as restrictive for update to authenticated
using (bucket_id <> 'zygal-documents')
with check (bucket_id <> 'zygal-documents');

create policy zygal_documents_delete
on storage.objects as permissive for delete to authenticated
using (
  bucket_id = 'zygal-documents'
  and public.can_delete_document_storage_object(name)
);

create policy zygal_documents_delete_fence
on storage.objects as restrictive for delete to authenticated
using (
  bucket_id <> 'zygal-documents'
  or public.can_delete_document_storage_object(name)
);

create policy zygal_documents_anon_select_fence
on storage.objects as restrictive for select to anon
using (bucket_id <> 'zygal-documents');

create policy zygal_documents_anon_insert_fence
on storage.objects as restrictive for insert to anon
with check (bucket_id <> 'zygal-documents');

create policy zygal_documents_anon_update_fence
on storage.objects as restrictive for update to anon
using (bucket_id <> 'zygal-documents')
with check (bucket_id <> 'zygal-documents');

create policy zygal_documents_anon_delete_fence
on storage.objects as restrictive for delete to anon
using (bucket_id <> 'zygal-documents');
