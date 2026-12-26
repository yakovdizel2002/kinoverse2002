create table public.wc_viewing_feed (
  singleton boolean primary key default true check (singleton),
  films text[] not null default '{}'
);
alter table public.wc_viewing_feed enable row level security;
revoke all on public.wc_viewing_feed from public, anon, authenticated;
grant select, update on public.wc_viewing_feed to service_role;
insert into public.wc_viewing_feed default values;

-- A single atomic move-to-front, including concurrent starts. No viewer data.
create function public.wc_start_film(title_id text) returns void
language sql security invoker set search_path = '' as $$
  update public.wc_viewing_feed
  set films = (array_prepend(title_id, array_remove(films, title_id)))[1:100]
  where singleton and films[1] is distinct from title_id and title_id is not null;
$$;
revoke execute on function public.wc_start_film(text) from public, anon, authenticated;
grant execute on function public.wc_start_film(text) to service_role;
