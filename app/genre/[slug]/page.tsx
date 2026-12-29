import type { Metadata } from "next";
import { notFound } from "next/navigation";
import SeoLanding from "../../SeoLanding";
import { GENRES, GENRE_BY_SLUG, allTitles } from "../../seoCatalog";

export function generateStaticParams() {
  return GENRES.map(g => ({ slug: g.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const genre = GENRE_BY_SLUG.get(slug);
  if (!genre) return { title: "Жанр не найден" };
  return {
    title: `${genre.name} — смотреть онлайн в HD 1080p`,
    description: genre.description,
    alternates: { canonical: `/genre/${genre.slug}` },
  };
}

export default async function GenrePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const genre = GENRE_BY_SLUG.get(slug);
  if (!genre) notFound();
  const idSet = new Set(genre.ids);
  const items = allTitles
    .filter(r => (r[5] || []).some(id => idSet.has(id)))
    .sort((a, b) => (b[6] || 0) - (a[6] || 0))
    .slice(0, 72);

  return (
    <SeoLanding
      title={`${genre.name} онлайн в HD | WCinema`}
      h1={`${genre.name} — смотреть онлайн в HD 1080p`}
      intro={genre.description}
      canonicalPath={`/genre/${genre.slug}`}
      breadcrumbName={genre.name}
      parentCrumb={{ name: "Фильмы", path: "/movies" }}
      items={items}
      faqs={[
        {
          q: `Сколько тайтлов в жанре «${genre.name}» доступно на WCinema?`,
          a: `В каталоге собраны десятки и сотни лучших фильмов и сериалов жанра «${genre.name}» в HD 1080p с русской озвучкой.`,
        },
      ]}
    />
  );
}
