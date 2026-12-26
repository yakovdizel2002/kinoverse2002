alter table public.wc_reviews drop constraint wc_reviews_film_check,
add constraint wc_reviews_film_check check(film ~ '^([0-9]{7,9}|[mt][1-9][0-9]{0,8})$');
