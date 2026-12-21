BEGIN;

CREATE OR REPLACE FUNCTION public.assign_ticket(
  p_ticket_id uuid,
  p_employee_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_project uuid;
  v_employee_name text;
  v_project_name text;
  v_target_active boolean;
  v_target_role text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_lead() THEN
    RAISE EXCEPTION 'An active Team Lead or Admin is required to assign tickets'
      USING errcode = '42501';
  END IF;

  SELECT project_id
  INTO v_project
  FROM public.tickets
  WHERE id = p_ticket_id;

  IF v_project IS NULL THEN
    RAISE EXCEPTION 'Ticket not found'
      USING errcode = '02000';
  END IF;

  IF NOT public.has_project_access(auth.uid(), v_project) THEN
    RAISE EXCEPTION 'You are not authorized to assign tickets for this project'
      USING errcode = '42501';
  END IF;

  SELECT full_name, is_active, role::text
  INTO v_employee_name, v_target_active, v_target_role
  FROM public.profiles
  WHERE id = p_employee_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Employee not found'
      USING errcode = '02000';
  END IF;

  IF NOT COALESCE(v_target_active, false) THEN
    RAISE EXCEPTION 'This employee account is not active.'
      USING errcode = '42501';
  END IF;

  IF v_target_role IS NULL
     OR v_target_role NOT IN ('support', 'team_lead', 'admin') THEN
    RAISE EXCEPTION 'Only active staff employees can be assigned tickets'
      USING errcode = '42501';
  END IF;

  IF NOT public.profile_has_project_access_internal(p_employee_id, v_project) THEN
    SELECT name
    INTO v_project_name
    FROM public.projects
    WHERE id = v_project;

    RAISE EXCEPTION '% is not authorized for %. Please ask Admin to grant project access first.',
      v_employee_name, v_project_name
      USING errcode = '42501';
  END IF;

  UPDATE public.ticket_assignments
  SET is_current = false, unassigned_at = now()
  WHERE ticket_id = p_ticket_id
    AND is_current;

  INSERT INTO public.ticket_assignments (ticket_id, assigned_to)
  VALUES (p_ticket_id, p_employee_id);

  UPDATE public.tickets
  SET status = 'Assigned'
  WHERE id = p_ticket_id
    AND status = 'Unassigned';
END
$$;

REVOKE ALL ON FUNCTION public.assign_ticket(uuid, uuid)
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.assign_ticket(uuid, uuid)
  TO authenticated;

DROP POLICY IF EXISTS ticket_comments_delete ON public.ticket_comments;
CREATE POLICY ticket_comments_delete
  ON public.ticket_comments
  FOR DELETE
  TO authenticated
  USING (
    (
      author_id = auth.uid()
      AND EXISTS (
        SELECT 1
        FROM public.ticket_assignments a
        WHERE a.ticket_id = ticket_comments.ticket_id
          AND a.assigned_to = auth.uid()
          AND a.is_current
      )
    )
    OR (
      public.is_lead()
      AND public.has_project_access(
        auth.uid(),
        public.ticket_project_id(ticket_id)
      )
    )
  );

DROP POLICY IF EXISTS ticket_work_logs_delete ON public.ticket_work_logs;
CREATE POLICY ticket_work_logs_delete
  ON public.ticket_work_logs
  FOR DELETE
  TO authenticated
  USING (
    (
      author_id = auth.uid()
      AND EXISTS (
        SELECT 1
        FROM public.ticket_assignments a
        WHERE a.ticket_id = ticket_work_logs.ticket_id
          AND a.assigned_to = auth.uid()
          AND a.is_current
      )
    )
    OR (
      public.is_lead()
      AND public.has_project_access(
        auth.uid(),
        public.ticket_project_id(ticket_id)
      )
    )
  );

DROP POLICY IF EXISTS ticket_attachments_delete ON public.ticket_attachments;
CREATE POLICY ticket_attachments_delete
  ON public.ticket_attachments
  FOR DELETE
  TO authenticated
  USING (
    (
      uploaded_by = auth.uid()
      AND EXISTS (
        SELECT 1
        FROM public.ticket_assignments a
        WHERE a.ticket_id = ticket_attachments.ticket_id
          AND a.assigned_to = auth.uid()
          AND a.is_current
      )
    )
    OR (
      public.is_lead()
      AND public.has_project_access(
        auth.uid(),
        public.ticket_project_id(ticket_id)
      )
    )
  );

REVOKE INSERT, DELETE ON TABLE
  public.ticket_comments,
  public.ticket_work_logs,
  public.ticket_attachments
  FROM PUBLIC, anon;

GRANT INSERT, DELETE ON TABLE
  public.ticket_comments,
  public.ticket_work_logs,
  public.ticket_attachments
  TO authenticated;

REVOKE DELETE ON TABLE public.ticket_messages
  FROM PUBLIC, anon, authenticated;

COMMIT;
