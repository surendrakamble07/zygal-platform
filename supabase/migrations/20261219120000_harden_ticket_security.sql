BEGIN;

CREATE OR REPLACE FUNCTION public.profile_has_project_access_internal(
  p_profile uuid,
  p_project uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    EXISTS (
      SELECT 1
      FROM public.profiles pr
      WHERE pr.id = p_profile
        AND pr.role = 'admin'
        AND pr.is_active
    )
    OR EXISTS (
      SELECT 1
      FROM public.profile_projects pp
      JOIN public.profiles pr ON pr.id = pp.profile_id
      WHERE pp.profile_id = p_profile
        AND pp.project_id = p_project
        AND pr.is_active
    )
$$;

REVOKE ALL ON FUNCTION public.profile_has_project_access_internal(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.has_project_access(p_profile uuid, p_project uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT (
    COALESCE(auth.role() = 'service_role', false)
    OR (
      auth.uid() IS NOT NULL
      AND public.is_staff()
      AND public.profile_has_project_access_internal(auth.uid(), p_project)
    )
  )
  AND public.profile_has_project_access_internal(p_profile, p_project)
$$;

CREATE OR REPLACE FUNCTION public.ticket_project_id(p_ticket_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT t.project_id
  FROM public.tickets t
  WHERE t.id = p_ticket_id
    AND (
      COALESCE(auth.role() = 'service_role', false)
      OR (
        public.is_staff()
        AND public.has_project_access(auth.uid(), t.project_id)
      )
    )
$$;

CREATE OR REPLACE FUNCTION public.can_access_ticket_chat(p_ticket_id uuid)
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
        AND a.is_current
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

CREATE OR REPLACE FUNCTION public.submit_ticket(p_ticket_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_project uuid;
  v_site text;
  v_employee_name text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_staff() THEN
    RAISE EXCEPTION 'An active staff user is required to submit tickets'
      USING errcode = '42501';
  END IF;

  UPDATE public.tickets
  SET status = 'Submitted'
  WHERE id = p_ticket_id
    AND status IN ('Assigned', 'In Progress', 'Reopened')
    AND EXISTS (
      SELECT 1
      FROM public.ticket_assignments a
      WHERE a.ticket_id = p_ticket_id
        AND a.assigned_to = auth.uid()
        AND a.is_current
    )
  RETURNING project_id INTO v_project;

  IF v_project IS NULL THEN
    RAISE EXCEPTION 'This ticket cannot be submitted right now, or you are not its current assignee.'
      USING errcode = '42501';
  END IF;

  INSERT INTO public.ticket_reviews (ticket_id, reviewed_by, action)
  VALUES (p_ticket_id, auth.uid(), 'Submitted');

  SELECT s.branch_code, p.full_name
  INTO v_site, v_employee_name
  FROM public.tickets t
  JOIN public.sites s ON s.id = t.site_id
  JOIN public.profiles p ON p.id = auth.uid()
  WHERE t.id = p_ticket_id;

  INSERT INTO public.ticket_notifications (ticket_id, recipient_id, type, message)
  SELECT p_ticket_id, pr.id, 'Submitted',
    format('Employee %s has submitted ticket for %s for review.', v_employee_name, v_site)
  FROM public.profiles pr
  WHERE pr.is_active
    AND (
      pr.role = 'admin'
      OR (
        pr.role = 'team_lead'
        AND public.profile_has_project_access_internal(pr.id, v_project)
      )
    );
END
$$;

REVOKE ALL ON FUNCTION public.has_project_access(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_project_access(uuid, uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.ticket_project_id(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ticket_project_id(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.can_access_ticket_chat(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_ticket_chat(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.submit_ticket(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_ticket(uuid) TO authenticated, service_role;

DO $$
DECLARE
  v_table text;
  v_columns text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'ticket_comments',
    'ticket_work_logs',
    'ticket_attachments'
  ] LOOP
    SELECT string_agg(format('%I', column_name), ', ' ORDER BY ordinal_position)
    INTO v_columns
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = v_table;

    IF v_columns IS NULL THEN
      RAISE EXCEPTION 'No columns found for public.%', v_table;
    END IF;

    EXECUTE format(
      'REVOKE UPDATE ON TABLE public.%I FROM PUBLIC, anon, authenticated',
      v_table
    );
    EXECUTE format(
      'REVOKE UPDATE (%s) ON TABLE public.%I FROM PUBLIC, anon, authenticated',
      v_columns,
      v_table
    );
  END LOOP;
END
$$;

DROP POLICY IF EXISTS ticket_comments_rw ON public.ticket_comments;
DROP POLICY IF EXISTS ticket_comments_read ON public.ticket_comments;
CREATE POLICY ticket_comments_read
  ON public.ticket_comments
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.ticket_assignments a
      WHERE a.ticket_id = ticket_comments.ticket_id
        AND a.assigned_to = auth.uid()
    )
    OR (
      public.is_lead()
      AND public.has_project_access(
        auth.uid(),
        public.ticket_project_id(ticket_id)
      )
    )
  );

DROP POLICY IF EXISTS ticket_comments_insert ON public.ticket_comments;
CREATE POLICY ticket_comments_insert
  ON public.ticket_comments
  FOR INSERT
  TO authenticated
  WITH CHECK (
    author_id = auth.uid()
    AND (
      EXISTS (
        SELECT 1
        FROM public.ticket_assignments a
        WHERE a.ticket_id = ticket_comments.ticket_id
          AND a.assigned_to = auth.uid()
          AND a.is_current
      )
      OR (
        public.is_lead()
        AND public.has_project_access(
          auth.uid(),
          public.ticket_project_id(ticket_id)
        )
      )
    )
  );

DROP POLICY IF EXISTS ticket_comments_update ON public.ticket_comments;

DROP POLICY IF EXISTS ticket_comments_delete ON public.ticket_comments;
CREATE POLICY ticket_comments_delete
  ON public.ticket_comments
  FOR DELETE
  TO authenticated
  USING (
    author_id = auth.uid()
    OR (
      public.is_lead()
      AND public.has_project_access(
        auth.uid(),
        public.ticket_project_id(ticket_id)
      )
    )
  );

DROP POLICY IF EXISTS ticket_work_logs_rw ON public.ticket_work_logs;
DROP POLICY IF EXISTS ticket_work_logs_read ON public.ticket_work_logs;
CREATE POLICY ticket_work_logs_read
  ON public.ticket_work_logs
  FOR SELECT
  TO authenticated
  USING (
    author_id = auth.uid()
    OR EXISTS (
      SELECT 1
      FROM public.ticket_assignments a
      WHERE a.ticket_id = ticket_work_logs.ticket_id
        AND a.assigned_to = auth.uid()
    )
    OR (
      public.is_lead()
      AND public.has_project_access(
        auth.uid(),
        public.ticket_project_id(ticket_id)
      )
    )
  );

DROP POLICY IF EXISTS ticket_work_logs_insert ON public.ticket_work_logs;
CREATE POLICY ticket_work_logs_insert
  ON public.ticket_work_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (
    author_id = auth.uid()
    AND (
      EXISTS (
        SELECT 1
        FROM public.ticket_assignments a
        WHERE a.ticket_id = ticket_work_logs.ticket_id
          AND a.assigned_to = auth.uid()
          AND a.is_current
      )
      OR (
        public.is_lead()
        AND public.has_project_access(
          auth.uid(),
          public.ticket_project_id(ticket_id)
        )
      )
    )
  );

DROP POLICY IF EXISTS ticket_work_logs_update ON public.ticket_work_logs;

DROP POLICY IF EXISTS ticket_work_logs_delete ON public.ticket_work_logs;
CREATE POLICY ticket_work_logs_delete
  ON public.ticket_work_logs
  FOR DELETE
  TO authenticated
  USING (
    author_id = auth.uid()
    OR (
      public.is_lead()
      AND public.has_project_access(
        auth.uid(),
        public.ticket_project_id(ticket_id)
      )
    )
  );

DROP POLICY IF EXISTS ticket_attachments_rw ON public.ticket_attachments;
DROP POLICY IF EXISTS ticket_attachments_read ON public.ticket_attachments;
CREATE POLICY ticket_attachments_read
  ON public.ticket_attachments
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.ticket_assignments a
      WHERE a.ticket_id = ticket_attachments.ticket_id
        AND a.assigned_to = auth.uid()
    )
    OR (
      public.is_lead()
      AND public.has_project_access(
        auth.uid(),
        public.ticket_project_id(ticket_id)
      )
    )
  );

DROP POLICY IF EXISTS ticket_attachments_insert ON public.ticket_attachments;
CREATE POLICY ticket_attachments_insert
  ON public.ticket_attachments
  FOR INSERT
  TO authenticated
  WITH CHECK (
    uploaded_by = auth.uid()
    AND (
      EXISTS (
        SELECT 1
        FROM public.ticket_assignments a
        WHERE a.ticket_id = ticket_attachments.ticket_id
          AND a.assigned_to = auth.uid()
          AND a.is_current
      )
      OR (
        public.is_lead()
        AND public.has_project_access(
          auth.uid(),
          public.ticket_project_id(ticket_id)
        )
      )
    )
  );

DROP POLICY IF EXISTS ticket_attachments_update ON public.ticket_attachments;

DROP POLICY IF EXISTS ticket_attachments_delete ON public.ticket_attachments;
CREATE POLICY ticket_attachments_delete
  ON public.ticket_attachments
  FOR DELETE
  TO authenticated
  USING (
    uploaded_by = auth.uid()
    OR (
      public.is_lead()
      AND public.has_project_access(
        auth.uid(),
        public.ticket_project_id(ticket_id)
      )
    )
  );

NOTIFY pgrst, 'reload schema';

COMMIT;
