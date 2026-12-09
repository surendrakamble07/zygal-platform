insert into public.project_types (project_id, name)
select p.id, 'BGL'
from public.projects p
where p.name = 'Bajaj'
on conflict (project_id, name) do nothing;
