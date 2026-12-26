-- Apply after auth_migration.sql. Only wc-community may reach private playback data.
create table public.wc_library (
  owner_id bigint not null references public.wc_profiles(id) on delete cascade,
  item_key text not null check (length(item_key) between 3 and 90),
  stamp bigint not null check (stamp > 0),
  payload jsonb not null check (octet_length(payload::text) <= 32768),
  primary key (owner_id,item_key)
);
alter table public.wc_library enable row level security;
revoke all on public.wc_library from public,anon,authenticated;
grant select,insert,update,delete on public.wc_library to service_role;

create function public.wc_sync_library(p_owner bigint,p_changes jsonb,p_read boolean)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  snapshot jsonb;
begin
  perform pg_advisory_xact_lock(p_owner);
  insert into public.wc_library as old(owner_id,item_key,stamp,payload)
  select p_owner, x.key, least(x.stamp, floor(extract(epoch from clock_timestamp())*1000)::bigint+60000), x.value
    from jsonb_to_recordset(p_changes) as x(key text,stamp bigint,value jsonb)
  on conflict(owner_id,item_key) do update
    set stamp=excluded.stamp,payload=excluded.payload
    where excluded.stamp>old.stamp;

  -- Retain the newest 120 episodes/movies. False list flags prevent stale devices restoring removals.
  if not p_read or jsonb_array_length(p_changes)>0 then
    delete from public.wc_library where owner_id=p_owner and item_key in (
      select item_key from public.wc_library where owner_id=p_owner and item_key like 'watch:%'
      order by stamp desc,item_key offset 120
    );
  end if;
  if not p_read then return '[]'::jsonb; end if;
  select jsonb_agg(jsonb_build_object('key',item_key,'stamp',stamp,'value',payload) order by stamp desc,item_key)
    into snapshot from public.wc_library where owner_id=p_owner;
  return coalesce(snapshot,'[]'::jsonb);
end;
$$;
revoke all on function public.wc_sync_library(bigint,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.wc_sync_library(bigint,jsonb,boolean) to service_role;

CREATE OR REPLACE FUNCTION public.wc_link_telegram(
  p_current_id bigint,
  p_tg_id bigint,
  p_name text,
  p_username text,
  p_photo text
)
RETURNS public.wc_profiles
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_other_id bigint;
  v_desired text;
  v_candidate text;
  v_i int := 0;
  v_row public.wc_profiles;
BEGIN
  SELECT id INTO v_other_id
  FROM public.wc_profiles
  WHERE telegram_id = p_tg_id AND id <> p_current_id
  LIMIT 1;

  IF v_other_id IS NOT NULL THEN
    INSERT INTO public.wc_reviews (author, film, body, rating, updated_at)
    SELECT p_current_id, r.film, r.body, r.rating, r.updated_at
    FROM public.wc_reviews r
    WHERE r.author = v_other_id
    ON CONFLICT (author, film) DO NOTHING;

    INSERT INTO public.wc_library AS old(owner_id,item_key,stamp,payload)
    SELECT p_current_id,item_key,stamp,payload FROM public.wc_library WHERE owner_id=v_other_id
    ON CONFLICT(owner_id,item_key) DO UPDATE SET stamp=excluded.stamp,payload=excluded.payload
    WHERE excluded.stamp>old.stamp;
    PERFORM public.wc_sync_library(p_current_id,'[]'::jsonb,false);
    DELETE FROM public.wc_sessions WHERE user_id = v_other_id;
    DELETE FROM public.wc_profiles WHERE id = v_other_id;
  END IF;

  v_desired := NULLIF(lower(regexp_replace(coalesce(p_username, ''), '^@+', '')), '');
  IF v_desired IS NOT NULL AND v_desired ~ '^[a-z0-9_]{3,32}$' THEN
    v_candidate := v_desired;
    WHILE EXISTS (
      SELECT 1 FROM public.wc_profiles
      WHERE lower(username) = lower(v_candidate) AND id <> p_current_id
    ) AND v_i < 100 LOOP
      v_i := v_i + 1;
      v_candidate := left(v_desired, 32 - length('_' || v_i)) || '_' || v_i;
    END LOOP;
    IF v_i >= 100 THEN
      SELECT username INTO v_candidate FROM public.wc_profiles WHERE id = p_current_id;
    END IF;
  ELSE
    SELECT username INTO v_candidate FROM public.wc_profiles WHERE id = p_current_id;
  END IF;

  UPDATE public.wc_profiles
  SET telegram_id = p_tg_id,
      name = p_name,
      username = v_candidate,
      photo = p_photo,
      updated_at = now()
  WHERE id = p_current_id
  RETURNING * INTO v_row;

  IF v_row.id IS NULL THEN
    RAISE EXCEPTION 'current profile not found';
  END IF;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.wc_link_telegram(bigint, bigint, text, text, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wc_link_telegram(bigint, bigint, text, text, text) TO service_role;
