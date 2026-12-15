BEGIN;

DO $migration$
BEGIN
  IF to_regclass('storage.buckets') IS NULL
     OR to_regclass('storage.objects') IS NULL
     OR to_regprocedure('public.can_access_ticket_chat(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Required Supabase Storage or ticket chat authorization objects are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'storage'
      AND c.relname = 'objects'
      AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'Storage object row-level security is not enabled';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname IN (
        'ticket_chat_attachments_read',
        'ticket_chat_attachments_upload',
        'ticket_chat_attachments_delete'
      )
  ) THEN
    RAISE EXCEPTION 'A ticket chat attachment policy name is already in use';
  END IF;
END;
$migration$;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'ticket-chat-attachments',
  'ticket-chat-attachments',
  false,
  5242880,
  ARRAY['image/avif', 'image/gif', 'image/jpeg', 'image/png', 'image/webp']::text[]
)
ON CONFLICT (id) DO NOTHING;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM storage.buckets b
    WHERE b.id = 'ticket-chat-attachments'
      AND b.name = 'ticket-chat-attachments'
      AND b.public IS FALSE
      AND b.file_size_limit = 5242880
      AND b.allowed_mime_types =
        ARRAY['image/avif', 'image/gif', 'image/jpeg', 'image/png', 'image/webp']::text[]
  ) THEN
    RAISE EXCEPTION 'Ticket chat bucket is missing or has unexpected privacy, size, or MIME settings';
  END IF;
END;
$migration$;

CREATE POLICY ticket_chat_attachments_read
ON storage.objects
FOR SELECT TO authenticated
USING (
  bucket_id = 'ticket-chat-attachments'
  AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.](avif|gif|jpg|png|webp)$'
  AND CASE
    WHEN name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.](avif|gif|jpg|png|webp)$'
    THEN public.can_access_ticket_chat((storage.foldername(name))[1]::uuid)
    ELSE false
  END
);

CREATE POLICY ticket_chat_attachments_upload
ON storage.objects
FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'ticket-chat-attachments'
  AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.](avif|gif|jpg|png|webp)$'
  AND CASE
    WHEN name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.](avif|gif|jpg|png|webp)$'
    THEN public.can_access_ticket_chat((storage.foldername(name))[1]::uuid)
    ELSE false
  END
);

CREATE POLICY ticket_chat_attachments_delete
ON storage.objects
FOR DELETE TO authenticated
USING (
  bucket_id = 'ticket-chat-attachments'
  AND (owner = auth.uid() OR owner_id = auth.uid()::text)
  AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.](avif|gif|jpg|png|webp)$'
  AND CASE
    WHEN name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.](avif|gif|jpg|png|webp)$'
    THEN public.can_access_ticket_chat((storage.foldername(name))[1]::uuid)
    ELSE false
  END
);

COMMIT;
