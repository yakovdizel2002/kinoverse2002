ALTER TABLE public.wc_profiles
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS password_hash text,
  ADD COLUMN IF NOT EXISTS telegram_id bigint,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

UPDATE public.wc_profiles
SET telegram_id = id
WHERE telegram_id IS NULL AND id > 0;

CREATE UNIQUE INDEX IF NOT EXISTS wc_profiles_email_lower_uidx
  ON public.wc_profiles (lower(email))
  WHERE email IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS wc_profiles_username_lower_uidx
  ON public.wc_profiles (lower(username))
  WHERE username IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS wc_profiles_telegram_id_uidx
  ON public.wc_profiles (telegram_id)
  WHERE telegram_id IS NOT NULL;

CREATE SEQUENCE IF NOT EXISTS public.wc_email_user_id_seq
  INCREMENT BY -1
  MINVALUE -9007199254740991
  MAXVALUE -1
  START WITH -1
  NO CYCLE;

REVOKE ALL ON SEQUENCE public.wc_email_user_id_seq FROM public, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.wc_email_user_id_seq TO service_role;

CREATE TABLE IF NOT EXISTS public.wc_sessions (
  token_hash text PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES public.wc_profiles(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS wc_sessions_user_id_idx ON public.wc_sessions (user_id);
CREATE INDEX IF NOT EXISTS wc_sessions_expires_at_idx ON public.wc_sessions (expires_at);

ALTER TABLE public.wc_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wc_sessions FROM public, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.wc_sessions TO service_role;

ALTER TABLE public.wc_reviews ALTER COLUMN body DROP NOT NULL;
ALTER TABLE public.wc_reviews DROP CONSTRAINT IF EXISTS wc_reviews_body_check;
ALTER TABLE public.wc_reviews ADD CONSTRAINT wc_reviews_body_check
  CHECK (
    (body IS NULL AND rating IS NOT NULL)
    OR (body IS NOT NULL AND length(TRIM(BOTH FROM body)) BETWEEN 1 AND 3000)
  );

CREATE OR REPLACE FUNCTION public.wc_next_email_user_id()
RETURNS bigint
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT nextval('public.wc_email_user_id_seq');
$$;

REVOKE ALL ON FUNCTION public.wc_next_email_user_id() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wc_next_email_user_id() TO service_role;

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
