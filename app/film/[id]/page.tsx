import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import movies from "../../movies.json";
import shows from "../../shows.json";

type Row = [
  string,
  string,
  string,
  string,
  string,
  number[],
  number,
  string,
  string,
  string,
  string,
];

const SITE_URL = "https://wcinema.online";
const allRows = [...(movies as Row[]), ...(shows as Row[])];
const byId = new Map<string, Row>(allRows.map(r => [r[0], r]));

function posterUrl(path: string) {
  if (!path) return "";
  if (path.startsWith("http")) return path.replace(/^https:\/\/image\.tmdb\.org\/t\/p\//, "/tmdb-art/");
  return `/tmdb-art/w500${path.startsWith("/") ? "" : "/"}${path}`;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const row = byId.get(id);
  if (!row) return { title: "Не найдено" };
  const [, ru, eng, original, year, , rating, poster] = row;
  const isSeries = id.startsWith("t");
  const kindLabel = isSeries ? "сериал" : "фильм";
  const title = `${ru}${year ? ` (${year})` : ""} — смотреть ${kindLabel} онлайн в HD`;
  const description = `Смотреть ${kindLabel} «${ru}»${original && original !== ru ? ` (${original})` : ""}${year ? ` ${year} года` : ""} онлайн в HD 1080p на WCinema. Рейтинг TMDB ${rating ? rating.toFixed(1) : "—"}.`;
  const img = posterUrl(poster);
  return {
    title,
    description,
    alternates: { canonical: `/film/${encodeURIComponent(id)}` },
    openGraph: {
      type: isSeries ? "video.tv_show" : "video.movie",
      url: `${SITE_URL}/film/${encodeURIComponent(id)}`,
      title: `${title} | WCinema`,
      description,
      images: img ? [{ url: img, alt: ru }] : undefined,
    },
    twitter: {
      card: "summary_large_image",
      title: `${ru}${year ? ` (${year})` : ""} — смотреть онлайн | WCinema`,
      description,
      images: img ? [img] : undefined,
    },
    keywords: [ru, eng, original, `${ru} смотреть онлайн`, "WCinema"].filter(Boolean),
  };
}

export default async function FilmSeoPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const row = byId.get(id);
  if (!row) notFound();
  const [, ru, eng, original, year, , rating, poster, , , country] = row;
  const isSeries = id.startsWith("t");
  const img = posterUrl(poster);
  const idx = allRows.findIndex(r => r[0] === id);
  const related = allRows
    .slice(Math.max(0, idx - 3), Math.min(allRows.length, idx + 7))
    .filter(r => r[0] !== id)
    .slice(0, 6);

  const schema = {
    "@context": "https://schema.org",
    "@type": isSeries ? "TVSeries" : "Movie",
    name: ru,
    alternateName: original || eng || undefined,
    datePublished: year || undefined,
    image: img || undefined,
    url: `${SITE_URL}/film/${encodeURIComponent(id)}`,
    aggregateRating: rating
      ? {
          "@type": "AggregateRating",
          ratingValue: Number(rating.toFixed(1)),
          bestRating: 10,
          worstRating: 1,
          ratingCount: 100,
        }
      : undefined,
  };

  return (
    <main style={{ maxWidth: 860, margin: "0 auto", padding: "32px 20px 64px", color: "#f4f4f8" }}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }}
      />
      <p style={{ marginBottom: 20 }}>
        <Link href="/" style={{ color: "#9da5b4", textDecoration: "none" }}>
          ← WCinema · Главная
        </Link>
      </p>
      <article style={{ display: "flex", gap: 28, flexWrap: "wrap", alignItems: "flex-start" }}>
        {img && (
          <img
            src={img}
            alt={ru}
            width={240}
            height={360}
            style={{ borderRadius: 14, objectFit: "cover", flexShrink: 0 }}
          />
        )}
        <div style={{ flex: "1 1 300px" }}>
          <h1 style={{ fontSize: "2rem", margin: "0 0 8px", lineHeight: 1.2 }}>
            {ru} {year ? `(${year})` : ""}
          </h1>
          {original && original !== ru && (
            <p style={{ color: "#9da5b4", margin: "0 0 14px" }}>{original}</p>
          )}
          <p style={{ color: "#c9d0dc", margin: "0 0 20px", lineHeight: 1.5 }}>
            {isSeries ? "Сериал" : "Фильм"} · {year || "—"}
            {country ? ` · ${country}` : ""}
            {rating ? ` · TMDB ${rating.toFixed(1)}` : ""}
          </p>
          <p style={{ color: "#d5dbe6", margin: "0 0 24px", lineHeight: 1.6 }}>
            Смотрите {isSeries ? "сериал" : "фильм"} «{ru}» онлайн в высоком качестве HD 1080p на
            WCinema — без регистрации, с сохранением прогресса просмотра и возможностью смотреть
            вместе с друзьями.
          </p>
          <Link
            href={`/?film=${encodeURIComponent(id)}`}
            style={{
              display: "inline-block",
              padding: "13px 26px",
              borderRadius: 12,
              background: "#e50914",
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
          <h2 style={{ fontSize: "1.2rem", marginBottom: 14 }}>Похожие в каталоге WCinema</h2>
          <ul style={{ listStyle: "none", padding: 0, display: "grid", gap: 10 }}>
            {related.map(r => (
              <li key={r[0]}>
                <Link href={`/film/${encodeURIComponent(r[0])}`} style={{ color: "#cfd6e4" }}>
                  {r[1]} {r[4] ? `(${r[4]})` : ""} — смотреть онлайн
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
