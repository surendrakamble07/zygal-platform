BEGIN;

REVOKE INSERT ON TABLE public.ticket_reviews FROM authenticated;
DROP POLICY IF EXISTS ticket_reviews_insert ON public.ticket_reviews;

REVOKE EXECUTE ON FUNCTION public.submit_ticket(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.close_ticket(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.reopen_ticket(uuid, text) FROM PUBLIC, anon;

COMMIT;
