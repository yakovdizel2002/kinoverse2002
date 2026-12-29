-- Apply after auth_migration.sql, library.sql and scores.sql. Idempotent.
BEGIN;
ALTER TABLE public.wc_profiles
  ADD COLUMN IF NOT EXISTS is_admin boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS banned_until timestamptz,
  ADD COLUMN IF NOT EXISTS ban_reason text;
ALTER TABLE public.wc_reviews
  ADD COLUMN IF NOT EXISTS hidden_at timestamptz,
  ADD COLUMN IF NOT EXISTS moderated_at timestamptz;
CREATE TABLE IF NOT EXISTS public.wc_admin_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor bigint,
  action text NOT NULL,
  target text NOT NULL,
  before_value jsonb,
  after_value jsonb,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.wc_admin_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wc_admin_audit FROM public, anon, authenticated;
GRANT SELECT, INSERT ON public.wc_admin_audit TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.wc_admin_audit_id_seq TO service_role;

CREATE OR REPLACE FUNCTION public.wc_admin_change(p_actor bigint, p_command jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_action text := p_command->>'action';
  v_reason text := trim(p_command->>'reason');
  v_user bigint := (p_command->>'userId')::bigint;
  v_film text := p_command->>'film';
  v_before jsonb;
  v_after jsonb;
  v_until timestamptz;
  v_actor public.wc_profiles%ROWTYPE;
BEGIN
  -- Serialize role and ban decisions, including simultaneous removal of admins.
  PERFORM pg_advisory_xact_lock(74201934);
  SELECT * INTO v_actor FROM public.wc_profiles WHERE id=p_actor FOR UPDATE;
  IF NOT FOUND OR NOT v_actor.is_admin OR v_actor.banned_until > now() THEN
    RAISE EXCEPTION 'Administrator required' USING ERRCODE='42501';
  END IF;
  IF v_reason IS NULL OR length(v_reason) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Reason required';
  END IF;
  IF v_action IN ('ban','unban','profile','role') THEN
    SELECT jsonb_build_object('id',id,'name',name,'username',username,'is_admin',is_admin,
      'banned_until',banned_until,'ban_reason',ban_reason) INTO v_before
      FROM public.wc_profiles WHERE id=v_user FOR UPDATE;
    IF v_before IS NULL THEN RAISE EXCEPTION 'User not found'; END IF;
    IF v_user=p_actor AND (v_action='ban' OR (v_action='role' AND NOT (p_command->>'isAdmin')::boolean)) THEN
      RAISE EXCEPTION 'Cannot remove own administrator access';
    END IF;
    IF v_action='ban' THEN
      v_until := (p_command->>'until')::timestamptz;
      IF v_until IS NULL OR NOT isfinite(v_until) OR v_until <= now() THEN RAISE EXCEPTION 'Future expiry required'; END IF;
      UPDATE public.wc_profiles SET banned_until=v_until,ban_reason=v_reason WHERE id=v_user;
      DELETE FROM public.wc_sessions WHERE user_id=v_user;
    ELSIF v_action='unban' THEN
      UPDATE public.wc_profiles SET banned_until=NULL,ban_reason=NULL WHERE id=v_user;
    ELSIF v_action='role' THEN
      IF jsonb_typeof(p_command->'isAdmin') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Boolean role required'; END IF;
      UPDATE public.wc_profiles SET is_admin=(p_command->>'isAdmin')::boolean WHERE id=v_user;
    ELSE
      IF length(trim(p_command->>'name')) NOT BETWEEN 1 AND 80 OR p_command->>'name' IS NULL THEN RAISE EXCEPTION 'Invalid name'; END IF;
      UPDATE public.wc_profiles SET name=trim(p_command->>'name'),updated_at=now() WHERE id=v_user;
    END IF;
    SELECT jsonb_build_object('id',id,'name',name,'username',username,'is_admin',is_admin,
      'banned_until',banned_until,'ban_reason',ban_reason) INTO v_after FROM public.wc_profiles WHERE id=v_user;
  ELSIF v_action IN ('review_edit','review_hide','review_restore') THEN
    SELECT to_jsonb(r) INTO v_before FROM public.wc_reviews r WHERE author=v_user AND film=v_film FOR UPDATE;
    IF v_before IS NULL THEN RAISE EXCEPTION 'Review not found'; END IF;
    IF v_action='review_edit' THEN
      IF length(trim(p_command->>'body')) NOT BETWEEN 1 AND 3000 OR p_command->>'body' IS NULL THEN RAISE EXCEPTION 'Invalid text'; END IF;
      UPDATE public.wc_reviews SET body=trim(p_command->>'body'),updated_at=now(),moderated_at=now() WHERE author=v_user AND film=v_film;
    ELSE
      UPDATE public.wc_reviews SET hidden_at=CASE WHEN v_action='review_hide' THEN now() ELSE NULL END
        WHERE author=v_user AND film=v_film;
    END IF;
    SELECT to_jsonb(r) INTO v_after FROM public.wc_reviews r WHERE author=v_user AND film=v_film;
  ELSE RAISE EXCEPTION 'Unknown action';
  END IF;
  INSERT INTO public.wc_admin_audit(actor,action,target,before_value,after_value,reason)
    VALUES(p_actor,v_action,v_user::text || coalesce('/' || v_film,''),v_before,v_after,v_reason);
  RETURN jsonb_build_object('ok',true);
END;
$$;
REVOKE ALL ON FUNCTION public.wc_admin_change(bigint,jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wc_admin_change(bigint,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.wc_scores() RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT coalesce(jsonb_object_agg(film,jsonb_build_array(total,votes)),'{}'::jsonb)
  FROM (SELECT film,sum(rating) AS total,count(*) AS votes FROM public.wc_reviews
    WHERE rating IS NOT NULL AND hidden_at IS NULL GROUP BY film) s
$$;
REVOKE ALL ON FUNCTION public.wc_scores() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wc_scores() TO service_role;

-- Compare-and-replace prevents overwriting an existing review without confirmation,
-- including simultaneous submissions from separate devices.
CREATE OR REPLACE FUNCTION public.wc_publish_review(
  p_author bigint, p_film text, p_body text, p_rating smallint,
  p_expected timestamptz DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v_previous public.wc_reviews%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_author::text || '/' || p_film,0));
  PERFORM 1 FROM public.wc_profiles WHERE id=p_author AND (banned_until IS NULL OR banned_until<=now()) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account unavailable' USING ERRCODE='42501'; END IF;
  IF length(trim(p_body)) NOT BETWEEN 1 AND 3000 OR p_body IS NULL THEN RAISE EXCEPTION 'Invalid review'; END IF;
  SELECT * INTO v_previous FROM public.wc_reviews WHERE author=p_author AND film=p_film FOR UPDATE;
  IF FOUND AND v_previous.body IS NOT NULL AND p_expected IS DISTINCT FROM v_previous.updated_at THEN
    RETURN jsonb_build_object('conflict',true,'previous',jsonb_build_object('body',v_previous.body,'rating',v_previous.rating,'updated_at',v_previous.updated_at));
  END IF;
  INSERT INTO public.wc_reviews(author,film,body,rating,updated_at)
    VALUES(p_author,p_film,trim(p_body),p_rating,clock_timestamp())
    ON CONFLICT(author,film) DO UPDATE SET body=excluded.body,rating=excluded.rating,updated_at=excluded.updated_at,moderated_at=NULL;
  -- Hidden content stays hidden until a moderator restores it.
  RETURN jsonb_build_object('ok',true);
END;
$$;
REVOKE ALL ON FUNCTION public.wc_publish_review(bigint,text,text,smallint,timestamptz) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wc_publish_review(bigint,text,text,smallint,timestamptz) TO service_role;
-- Preserve moderation state and uploaded avatars during account linking.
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
    IF EXISTS (SELECT 1 FROM public.wc_profiles WHERE id=v_other_id AND (is_admin OR banned_until>now())) THEN
      RAISE EXCEPTION 'Cannot merge an administrator or blocked account';
    END IF;
    INSERT INTO public.wc_reviews (author, film, body, rating, updated_at, hidden_at, moderated_at)
    SELECT p_current_id, r.film, r.body, r.rating, r.updated_at, r.hidden_at, r.moderated_at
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
      photo = CASE WHEN photo LIKE '/player-api/api/party/avatar/%' THEN photo ELSE p_photo END,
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

COMMIT;
