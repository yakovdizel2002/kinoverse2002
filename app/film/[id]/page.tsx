import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import {
  GENRES,
  SITE_URL,
  categoryForRow,
  filmSlug,
  filmUrl,
  findFilmByParam,
  genresForRow,
  posterUrl,
  relatedForRow,
} from "../../seoCatalog";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const row = findFilmByParam(id);
  if (!row) return { title: "Не найдено", robots: { index: false, follow: false } };
  const [, ru, eng, original, year, , rating, poster, wide] = row;
  const isSeries = row[0].startsWith("t");
  const kindLabel = isSeries ? "сериал" : "фильм";
  const canonical = filmUrl(row);
  const title = `${ru}${year ? ` (${year})` : ""} — смотреть ${kindLabel} онлайн в HD`;
  const description = `Смотреть ${kindLabel} «${ru}»${original && original !== ru ? ` (${original})` : ""}${year ? ` ${year} года` : ""} онлайн в HD 1080p с русской озвучкой на WCinema. Рейтинг TMDB ${rating ? rating.toFixed(1) : "—"}.`;
  const ogImg = posterUrl(wide || poster, wide ? "w1280" : "w500") || `${SITE_URL}/og-graphite.png`;
  return {
    title,
    description,
    alternates: { canonical },
    openGraph: {
      type: isSeries ? "video.tv_show" : "video.movie",
      locale: "ru_RU",
      siteName: "WCinema",
      url: `${SITE_URL}${canonical}`,
      title: `${title} | WCinema`,
      description,
      images: [{ url: ogImg, alt: `${ru} (${year})` }],
    },
    twitter: {
      card: "summary_large_image",
      title: `${ru}${year ? ` (${year})` : ""} — смотреть онлайн | WCinema`,
      description,
      images: [ogImg],
    },
    keywords: [ru, eng, original, `${ru} смотреть онлайн`, `${ru} ${year}`, "WCinema"].filter(Boolean),
  };
}

export default async function FilmSeoPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const row = findFilmByParam(id);
  if (!row) notFound();

  const expectedSlug = filmSlug(row);
  if (decodeURIComponent(id) !== expectedSlug) {
    permanentRedirect(filmUrl(row));
  }

  const [rawId, ru, eng, original, year, , rating, poster, , , country] = row;
  const isSeries = rawId.startsWith("t");
  const cat = categoryForRow(row);
  const genres = genresForRow(row);
  const related = relatedForRow(row, 8);
  const img = posterUrl(poster, "w500");
  const canonical = `${SITE_URL}${filmUrl(row)}`;

  const breadcrumbs = [
    { "@type": "ListItem", position: 1, name: "Главная", item: `${SITE_URL}/` },
    { "@type": "ListItem", position: 2, name: cat.name, item: `${SITE_URL}/${cat.slug}` },
    ...(genres[0]
      ? [{ "@type": "ListItem", position: 3, name: genres[0].name, item: `${SITE_URL}/genre/${genres[0].slug}` }]
      : []),
    { "@type": "ListItem", position: genres[0] ? 4 : 3, name: ru, item: canonical },
  ];

  const schema = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "BreadcrumbList", itemListElement: breadcrumbs },
      {
        "@type": isSeries ? "TVSeries" : "Movie",
        name: ru,
        alternateName: original || eng || undefined,
        datePublished: year || undefined,
        image: img || undefined,
        url: canonical,
        genre: genres.map(g => g.name),
        description: `Смотреть ${isSeries ? "сериал" : "фильм"} «${ru}» (${year}) онлайн в HD 1080p с русской озвучкой на WCinema.`,
        aggregateRating: rating
          ? {
              "@type": "AggregateRating",
              ratingValue: Number(rating.toFixed(1)),
              bestRating: 10,
              worstRating: 1,
              ratingCount: 100,
            }
          : undefined,
      },
    ],
  };

  return (
    <main className="filmLanding" style={{ maxWidth: 960, margin: "0 auto", padding: "28px 20px 64px", color: "#f4f4f8" }}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }}
      />
      <nav aria-label="Хлебные крошки" style={{ fontSize: "0.9rem", color: "#9da5b4", marginBottom: 20 }}>
        <Link href="/" style={{ color: "#9da5b4", textDecoration: "none" }}>Главная</Link>
        {" / "}
        <Link href={`/${cat.slug}`} style={{ color: "#9da5b4", textDecoration: "none" }}>{cat.name}</Link>
        {genres[0] && (
          <>
            {" / "}
            <Link href={`/genre/${genres[0].slug}`} style={{ color: "#9da5b4", textDecoration: "none" }}>
              {genres[0].name}
            </Link>
          </>
        )}
        {" / "}
        <span style={{ color: "#e6ebf4" }}>{ru}</span>
      </nav>

      <article style={{ display: "flex", gap: 28, flexWrap: "wrap", alignItems: "flex-start" }}>
        {img && (
          <img
            src={img}
            alt={`${ru} (${year}) — постер`}
            width={240}
            height={360}
            fetchPriority="high"
            style={{ borderRadius: 14, objectFit: "cover", flexShrink: 0 }}
          />
        )}
        <div style={{ flex: "1 1 320px" }}>
          <h1 style={{ fontSize: "2rem", margin: "0 0 8px", lineHeight: 1.2 }}>
            {ru} {year ? `(${year})` : ""}
          </h1>
          {original && original !== ru && (
            <p style={{ color: "#9da5b4", margin: "0 0 12px" }}>{original}</p>
          )}
          <p style={{ color: "#c9d0dc", margin: "0 0 14px", lineHeight: 1.5 }}>
            {cat.name} · {year || "—"}
            {country ? ` · ${country}` : ""}
            {rating ? ` · TMDB ★ ${rating.toFixed(1)}` : ""}
          </p>
          {genres.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 18 }}>
              {genres.map(g => (
                <Link
                  key={g.slug}
                  href={`/genre/${g.slug}`}
                  style={{
                    padding: "4px 11px",
                    borderRadius: 999,
                    background: "rgba(255,255,255,0.08)",
                    color: "#e6ebf4",
                    fontSize: "0.84rem",
                    textDecoration: "none",
                  }}
                >
                  {g.name}
                </Link>
              ))}
            </div>
          )}
          <p style={{ color: "#d5dbe6", margin: "0 0 24px", lineHeight: 1.6 }}>
            Смотрите {isSeries ? "сериал" : "фильм"} «{ru}»{year ? ` (${year})` : ""} онлайн в
            высоком качестве HD 1080p с русской озвучкой на WCinema — без регистрации, с сохранением
            прогресса и возможностью совместного просмотра.
          </p>
          <Link
            href={`/?film=${encodeURIComponent(rawId)}`}
            style={{
              display: "inline-block",
              padding: "13px 26px",
              borderRadius: 12,
              background: "#7542cb",
              color: "#fff",
              fontWeight: 700,
              textDecoration: "none",
            }}
          >
            Смотреть «{ru}» онлайн
          </Link>
        </div>
      </article>

      {related.length > 0 && (
        <section style={{ marginTop: 48 }}>
          <h2 style={{ fontSize: "1.25rem", marginBottom: 16 }}>Похожие в каталоге WCinema</h2>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(132px, 100%), 1fr))", gap: 16 }}>
            {related.map(r => {
              const rImg = posterUrl(r[7], "w342");
              return (
                <Link key={r[0]} href={filmUrl(r)} style={{ textDecoration: "none", color: "inherit" }}>
                  <div style={{ aspectRatio: "2 / 3", borderRadius: 10, overflow: "hidden", background: "#171722", marginBottom: 6 }}>
                    {rImg && (
                      <img
                        src={rImg}
                        alt={`${r[1]} (${r[4]}) — постер`}
                        loading="lazy"
                        decoding="async"
                        width={180}
                        height={270}
                        style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                      />
                    )}
                  </div>
                  <div style={{ fontSize: "0.9rem", fontWeight: 600, lineHeight: 1.3 }}>{r[1]}</div>
                  <div style={{ fontSize: "0.8rem", color: "#9da5b4" }}>{r[4] || "—"}</div>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      <footer style={{ marginTop: 48, borderTop: "1px solid rgba(255,255,255,0.1)", paddingTop: 22 }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginBottom: 10 }}>
          <Link href="/movies" style={{ color: "#cfd6e4", textDecoration: "none", fontWeight: 600 }}>Фильмы</Link>
          <Link href="/series" style={{ color: "#cfd6e4", textDecoration: "none", fontWeight: 600 }}>Сериалы</Link>
          <Link href="/anime" style={{ color: "#cfd6e4", textDecoration: "none", fontWeight: 600 }}>Аниме</Link>
          <Link href="/doramas" style={{ color: "#cfd6e4", textDecoration: "none", fontWeight: 600 }}>Дорамы</Link>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          {GENRES.map(g => (
            <Link key={g.slug} href={`/genre/${g.slug}`} style={{ color: "#9da5b4", textDecoration: "none", fontSize: "0.88rem" }}>
              {g.name}
            </Link>
          ))}
        </div>
      </footer>
    </main>
  );
}
