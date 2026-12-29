import type { Metadata } from "next";
import SeoLanding from "../SeoLanding";
import { allMovies } from "../seoCatalog";

export const metadata: Metadata = {
  title: "Фильмы онлайн в HD 1080p — смотреть каталог",
  description: `Смотрите лучшие фильмы онлайн в HD 1080p на WCinema: более ${allMovies.length} проверенных фильмов всех жанров с русской озвучкой и быстрым стартом.`,
  alternates: { canonical: "/movies" },
};

export default function MoviesPage() {
  const top = [...allMovies].sort((a, b) => (b[6] || 0) - (a[6] || 0)).slice(0, 72);
  return (
    <SeoLanding
      title="Фильмы онлайн в HD 1080p | WCinema"
      h1="Фильмы онлайн в HD 1080p"
      intro={`В каталоге WCinema собрано ${allMovies.length} популярных фильмов всех жанров — от классики мирового кино до свежих премьер. Все фильмы доступны онлайн в высоком качестве с русской озвучкой.`}
      canonicalPath="/movies"
      breadcrumbName="Фильмы"
      items={top}
      faqs={[
        { q: "В каком качестве доступны фильмы на WCinema?", a: "Большинство фильмов доступны в HD 720p и Full HD 1080p с автоматическим выбором самого быстрого источника." },
        { q: "Нужна ли регистрация для просмотра фильмов?", a: "Нет, смотреть фильмы можно сразу без регистрации. Авторизация через Telegram нужна только для синхронизации списков и оценок между устройствами." },
      ]}
    />
  );
}
