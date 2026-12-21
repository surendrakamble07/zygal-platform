BEGIN;

CREATE POLICY staff_only_ticket_access
  ON public.ticket_assignments
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

CREATE POLICY staff_only_ticket_access
  ON public.ticket_contributors
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

CREATE POLICY staff_only_ticket_access
  ON public.ticket_reviews
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

CREATE POLICY staff_only_ticket_access
  ON public.ticket_notifications
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING (public.is_staff())
  WITH CHECK (public.is_staff());

COMMIT;
