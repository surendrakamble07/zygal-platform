drop trigger if exists documents_search_vector_before_write
on public.documents;

create trigger documents_search_vector_before_write
before insert or update
on public.documents
for each row execute function public.populate_document_search_vector();
