create table public.wc_profiles(
 id bigint primary key, name text not null, username text, photo text
);
create table public.wc_reviews(
 author bigint not null references public.wc_profiles(id) on delete cascade,
 film text not null check(film ~ '^[0-9]{7,9}$'), body text not null check(length(trim(body)) between 1 and 3000),
 rating smallint check(rating between 1 and 10), updated_at timestamptz not null default now(),primary key(author,film)
);
create index wc_feed_time on public.wc_reviews(updated_at desc);
alter table public.wc_profiles enable row level security;
alter table public.wc_reviews enable row level security;
revoke all on public.wc_profiles,public.wc_reviews from anon,authenticated,public;
grant select,insert,update,delete on public.wc_profiles,public.wc_reviews to service_role;
