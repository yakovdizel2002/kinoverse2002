-- Run manually in the trusted Supabase SQL editor after moderation.sql.
-- Confirm the displayed Telegram ID belongs to the owner before executing.
-- This is a one-time assignment, never an automatic grant on login/registration.
BEGIN;
DO $$
DECLARE v_id bigint; v_before jsonb;
BEGIN
  SELECT id,jsonb_build_object('is_admin',is_admin,'username',username,'telegram_id',telegram_id)
    INTO STRICT v_id,v_before FROM public.wc_profiles
    WHERE lower(username)='snusaed2002' AND telegram_id IS NOT NULL FOR UPDATE;
  UPDATE public.wc_profiles SET is_admin=true WHERE id=v_id;
  INSERT INTO public.wc_admin_audit(actor,action,target,before_value,after_value,reason)
    VALUES(NULL,'bootstrap_admin',v_id::text,v_before,jsonb_build_object('is_admin',true),
           'Initial administrator assigned by environment owner');
  RAISE NOTICE 'Administrator assigned to existing Telegram-linked profile ID %', v_id;
END;
$$;
COMMIT;
