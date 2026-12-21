BEGIN;

CREATE OR REPLACE FUNCTION public.can_read_ticket_chat(p_ticket_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT (
    COALESCE(auth.role() = 'service_role', false)
    OR public.is_staff()
  ) AND (
    EXISTS (
      SELECT 1
      FROM public.ticket_assignments a
      WHERE a.ticket_id = p_ticket_id
        AND a.assigned_to = auth.uid()
    )
    OR (
      public.is_lead()
      AND public.has_project_access(
        auth.uid(),
        public.ticket_project_id(p_ticket_id)
      )
    )
  )
$$;

REVOKE ALL ON FUNCTION public.can_read_ticket_chat(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_ticket_chat(uuid)
  TO authenticated, service_role;

DROP POLICY IF EXISTS ticket_messages_read ON public.ticket_messages;
CREATE POLICY ticket_messages_read
  ON public.ticket_messages
  FOR SELECT
  TO authenticated
  USING (public.can_read_ticket_chat(ticket_id));

DROP POLICY IF EXISTS ticket_chat_attachments_read ON storage.objects;
CREATE POLICY ticket_chat_attachments_read
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'ticket-chat-attachments'
    AND name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.](avif|gif|jpg|png|webp)$'
    AND CASE
      WHEN name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.](avif|gif|jpg|png|webp)$'
      THEN public.can_read_ticket_chat((storage.foldername(name))[1]::uuid)
      ELSE false
    END
  );

NOTIFY pgrst, 'reload schema';

COMMIT;
