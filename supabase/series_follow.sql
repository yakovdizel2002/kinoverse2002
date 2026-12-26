begin;
create table if not exists public.wc_series_follows (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint not null check (chat_id > 0),
  tmdb_id integer not null check (tmdb_id > 0),
  locale text not null check (locale in ('ru','en')),
  cursor integer not null check (cursor >= 0),
  unique (chat_id, tmdb_id)
);
alter table public.wc_series_follows enable row level security;
revoke all on public.wc_series_follows from public, anon, authenticated;
grant select, insert, update, delete on public.wc_series_follows to service_role;
create index if not exists wc_series_follows_show on public.wc_series_follows (tmdb_id);

-- Pilot cap guarantees one bounded scan instead of silently missing subscriptions.
create or replace function public.wc_series_subscribe(p_chat bigint, p_show integer, p_lang text, p_cursor integer)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  follow_id uuid;
begin
  lock table public.wc_series_follows in share row exclusive mode;
  select id into follow_id from public.wc_series_follows where chat_id = p_chat and tmdb_id = p_show;
  if found then return jsonb_build_object('id',follow_id,'added',false); end if;
  if (select count(*) from public.wc_series_follows) >= 100 then
    return jsonb_build_object('full',true);
  end if;
  insert into public.wc_series_follows(chat_id,tmdb_id,locale,cursor)
  values (p_chat,p_show,p_lang,p_cursor) returning id into follow_id;
  return jsonb_build_object('id',follow_id,'added',true);
end;
$$;
revoke all on function public.wc_series_subscribe(bigint,integer,text,integer) from public, anon, authenticated;
grant execute on function public.wc_series_subscribe(bigint,integer,text,integer) to service_role;
commit;
