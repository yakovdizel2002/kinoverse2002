export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("id") || "";
  if (!/^[mt][1-9]\d{0,8}$/.test(id)) return Response.json([], { status: 400 });
  const kind = id.startsWith("m") ? "movie" : "tv";
  try {
    const response = await fetch(
      "https://www.themoviedb.org/" + kind + "/" + id.slice(1) + "/images/backdrops",
      { next: { revalidate: 86400 }, signal: AbortSignal.timeout(8500) },
    );
    if (!response.ok) throw Error();
    const html = await response.text();
    const frames = new Set<string>();
    for (const [tag] of html.matchAll(/<li\b[^>]*data-image-kind="backdrop"[^>]*>/g)) {
      if (!tag.includes('data-language="xx-XX"')) continue;
      const file = tag.match(/data-image-url="https:\/\/image\.tmdb\.org\/t\/p\/original\/([a-zA-Z0-9_-]+\.jpg)"/)?.[1];
      if (file) frames.add(file);
      if (frames.size === 6) break;
    }
    return Response.json([...frames], { headers: { "Cache-Control": "public, max-age=86400" } });
  } catch {
    return Response.json([], { status: 502 });
  }
}
