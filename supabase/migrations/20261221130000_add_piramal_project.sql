insert into public.projects (name)
values ('Piramal')
on conflict do nothing;

insert into public.project_types (project_id, name)
select p.id, 'Piramal'
from public.projects p
where p.name = 'Piramal'
on conflict (project_id, name) do nothing;
