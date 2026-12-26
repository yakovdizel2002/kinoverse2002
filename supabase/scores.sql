create or replace function public.wc_scores() returns jsonb language sql stable security invoker set search_path = '' as $$
 select coalesce(jsonb_object_agg(film,jsonb_build_array(total, votes)), '{}'::jsonb)
 from (select film,sum(rating) as total,count(*) as votes from public.wc_reviews where rating is not null group by film) s
$$;
revoke all on function public.wc_scores() from public, anon, authenticated;
grant execute on function public.wc_scores() to service_role;
