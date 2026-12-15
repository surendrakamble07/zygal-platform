BEGIN;

CREATE OR REPLACE FUNCTION public.cancel_ticket(p_ticket_id uuid, p_reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_project_id uuid;
  v_status public.ticket_status;
  v_reason text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF p_ticket_id IS NULL THEN
    RAISE EXCEPTION 'Ticket ID is required';
  END IF;

  IF p_reason IS NULL OR pg_catalog.btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'Cancellation reason is required';
  END IF;

  IF NOT public.is_lead() THEN
    RAISE EXCEPTION 'Only Admins and Team Leads can cancel tickets';
  END IF;

  SELECT t.project_id, t.status
  INTO v_project_id, v_status
  FROM public.tickets AS t
  WHERE t.id = p_ticket_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ticket not found or not authorized to cancel';
  END IF;

  IF NOT public.has_project_access(auth.uid(), v_project_id) THEN
    RAISE EXCEPTION 'Ticket not found or not authorized to cancel';
  END IF;

  IF v_status = 'Approved'::public.ticket_status THEN
    RAISE EXCEPTION 'Approved tickets cannot be cancelled';
  END IF;

  IF v_status = 'Cancelled'::public.ticket_status THEN
    RAISE EXCEPTION 'Ticket is already cancelled';
  END IF;

  v_reason := pg_catalog.btrim(p_reason);

  UPDATE public.tickets AS t
  SET status = 'Cancelled'::public.ticket_status,
      cancel_reason = v_reason,
      cancelled_at = pg_catalog.now()
  WHERE t.id = p_ticket_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ticket cancellation could not be completed';
  END IF;

  INSERT INTO public.ticket_reviews (ticket_id, reviewed_by, action, remark)
  VALUES (p_ticket_id, auth.uid(), 'Cancelled', v_reason);
END;
$function$;

ALTER FUNCTION public.cancel_ticket(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.cancel_ticket(uuid, text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_ticket(uuid, text) TO authenticated;

COMMIT;
