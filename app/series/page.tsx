import type { Metadata } from "next";
import SeoLanding from "../SeoLanding";
import { allShows, isAnimeRow, isDoramaRow } from "../seoCatalog";

const seriesOnly = allShows.filter(r => !isAnimeRow(r) && !isDoramaRow(r));

export const metadata: Metadata = {
  title: "Сериалы онлайн в HD 1080p — все сезоны и серии",
  description: "Смотрите популярные зарубежные и культовые сериалы онлайн в HD 1080p на WCinema: удобный выбор сезонов, серий и озвучек с сохранением прогресса.",
  alternates: { canonical: "/series" },
};

export default function SeriesPage() {
  const top = [...seriesOnly].sort((a, b) => (b[6] || 0) - (a[6] || 0)).slice(0, 72);
  return (
    <SeoLanding
      title="Сериалы онлайн в HD 1080p | WCinema"
      h1="Сериалы онлайн в HD 1080p"
      intro="Культовые и популярные сериалы со всеми сезонами и сериями. Плеер WCinema запоминает серию и минуту, на которой вы остановились."
      canonicalPath="/series"
      breadcrumbName="Сериалы"
      items={top}
      faqs={[
        { q: "Сохраняется ли просмотренная серия?", a: "Да, история просмотров автоматически запоминает сезон, серию и точную позицию в плеере." },
        { q: "Можно ли переключать озвучку в сериалах?", a: "Да, в плеере доступны альтернативные источники и выбор озвучек." },
      ]}
    />
  );
}
