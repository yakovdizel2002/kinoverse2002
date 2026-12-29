import type { Metadata } from "next";
import SeoLanding from "../SeoLanding";
import { allShows, isAnimeRow } from "../seoCatalog";

const animeOnly = allShows.filter(isAnimeRow);

export const metadata: Metadata = {
  title: "Аниме онлайн с русской озвучкой в HD 1080p",
  description: `Смотрите лучшие аниме-сериалы онлайн с русской озвучкой в HD 1080p на WCinema: ${animeOnly.length} проверенных тайтлов по рейтингу, быстрый плеер и все серии.`,
  alternates: { canonical: "/anime" },
};

export default function AnimePage() {
  const top = [...animeOnly].sort((a, b) => (b[6] || 0) - (a[6] || 0)).slice(0, 72);
  return (
    <SeoLanding
      title="Аниме онлайн с русской озвучкой | WCinema"
      h1="Аниме онлайн с русской озвучкой в HD"
      intro={`Каталог из ${animeOnly.length} популярных аниме-сериалов с русской озвучкой (AniLibria, Kodik, HDRezka и др.). Все серии с удобным переключением и сохранением прогресса.`}
      canonicalPath="/anime"
      breadcrumbName="Аниме"
      items={top}
      faqs={[
        { q: "Какие озвучки аниме есть на WCinema?", a: "Поддерживаются популярные русские озвучки через AniLibria, Kodik, HDRezka и Seasonvar в качестве до 1080p." },
      ]}
    />
  );
}
