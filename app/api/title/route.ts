import { remote } from "../transport";
import { extra } from "../../cast";
import { films } from "../../data";
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const id = params.get("id");
  const lang = params.get("lang");
  if (
    ![...films, ...extra[0]].some((f) => f[0] === id) ||
    !["ru", "en"].includes(lang || "")
  )
    return Response.json({}, { status: 400 });
  const token = process.env.TMDB_READ_TOKEN;
  if (!token) return Response.json({});
  try {
    const result = await remote(
      "https://api.themoviedb.org/3/find/tt" +
        id +
        "?external_source=imdb_id&language=" +
        (lang === "ru" ? "ru-RU" : "en-US"),
      {
        headers: { Authorization: "Bearer " + token },
        redirect: "error",
        signal: AbortSignal.timeout(6000),
        next: { revalidate: 86400 },
      },
    );
    if (!result.ok) return Response.json({}, { status: 502 });
    const data = await result.json();
    const overview = (data.movie_results?.[0] ?? data.tv_results?.[0])
      ?.overview;
    if (
      typeof overview !== "string" ||
      (lang === "ru" ? !/[а-яё]/i.test(overview) : !/[a-z]/i.test(overview))
    )
      return Response.json({});
    return Response.json({ overview: overview.trim() });
  } catch {
    return Response.json({}, { status: 502 });
  }
}
