const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
};
const send = (data, status = 200) =>
  Response.json(data, {
    status,
    headers: {
      ...cors,
      "Cache-Control": status === 200 ? "public, max-age=900" : "no-store",
    },
  });
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "GET") return send({}, 405);
  const token = Deno.env.get("TMDB_READ_TOKEN")?.trim();
  if (!token) return send({ error: "missing_token" }, 503);
  const params = new URL(req.url).searchParams;
  const lang = params.get("lang") === "en" ? "en-US" : "ru-RU";
  const q = params.get("q")?.trim() || "",
    page = Number(params.get("page") || 1),
    id = params.get("id");
  if (
    q.length > 100 ||
    !Number.isInteger(page) ||
    page < 1 ||
    page > 500 ||
    (id && !/^(?:[mt][1-9]\d{0,8}|\d{7,9})$/.test(id))
  )
    return send({}, 400);
  const path = id
    ? /^\d/.test(id)
      ? "find/tt" + id
      : (id[0] === "m" ? "movie/" : "tv/") + id.slice(1)
    : q
      ? "search/multi"
      : "trending/all/week";
  const url = new URL("https://api.themoviedb.org/3/" + path);
  url.searchParams.set("language", lang);
  if (!id) {
    url.searchParams.set("page", String(page));
    if (q) {
      url.searchParams.set("query", q);
      url.searchParams.set("include_adult", "false");
    }
  } else if (path.startsWith("find"))
    url.searchParams.set("external_source", "imdb_id");
  else url.searchParams.set("append_to_response", "translations,credits");
  try {
    const r = await fetch(url, {
      headers: { Authorization: "Bearer " + token },
      redirect: "error",
      signal: AbortSignal.timeout(8500),
    });
    if (!r.ok)
      return send(
        { error: "upstream", status: r.status },
        r.status === 429 ? 429 : 502,
      );
    const data = await r.json();
    if (id && path.startsWith("find"))
      return send({
        overview:
          (data.movie_results?.[0] ?? data.tv_results?.[0])?.overview || "",
      });
    function clean(x) {
      const tv = x.media_type === "tv" || path.startsWith("tv/");
      const fallback = x.translations?.translations?.find(
        (z) => z.iso_639_1 === "en" && z.data.overview,
      )?.data.overview;
      return {
        id: (tv ? "t" : "m") + x.id,
        title: x.title || x.name,
        original: x.original_title || x.original_name,
        overview: x.overview || fallback || "",
        year: (x.release_date || x.first_air_date || "").slice(0, 4),
        rating: x.vote_average,
        poster: x.poster_path,
        wide: x.backdrop_path,
        genres: x.genre_ids || x.genres?.map((g) => g.id),
        language: x.original_language,
        country: x.origin_country?.[0],
        cast: x.credits?.cast
          ?.slice(0, 8)
          .map((c) => ({
            name: c.name,
            character: c.character,
            photo: c.profile_path,
          })),
      };
    }
    if (id) return data.adult ? send({}, 404) : send(clean(data));
    return send({
      items: data.results
        .filter(
          (x) =>
            ["movie", "tv"].includes(x.media_type) && !x.adult && x.poster_path,
        )
        .map(clean),
      more: page < Math.min(500, data.total_pages),
    });
  } catch {
    return send({ error: "unavailable" }, 502);
  }
});
