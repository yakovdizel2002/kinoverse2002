export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const id = params.get("id") || "";
  const en = params.get("lang") === "en";
  if (!/^[1-9]\d{0,8}$/.test(id)) return Response.json({}, { status: 400 });
  try {
    const response = await fetch("https://www.themoviedb.org/person/" + id + "?language=" + (en ? "en-US" : "ru-RU"), {
      next: { revalidate: 604800 },
      signal: AbortSignal.timeout(8500),
    });
    if (!response.ok) return Response.json({});
    const html = await response.text();
    const text = html.match(/<meta name="description" content="([^"]+)"/i)?.[1]
      ?.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&")
      .replace(/^[^\p{L}]+/u, "").replace(/\s+/g, " ").trim();
    if (!text || !(en ? /[a-z]/i : /[а-яё]/i).test(text)) return Response.json({});
    const brief = text.slice(0, 260);
    const end = brief.lastIndexOf(". ");
    const bio = text.length <= 260 ? text : end > 60 ? brief.slice(0, end + 1) : brief.replace(/\s+\S*$/, "") + "…";
    return Response.json({ bio }, { headers: { "Cache-Control": "public, max-age=86400" } });
  } catch {
    return Response.json({});
  }
}
