import type { Metadata } from "next";
import SeoLanding from "../SeoLanding";
import { allShows, isDoramaRow } from "../seoCatalog";

const doramasOnly = allShows.filter(isDoramaRow);

export const metadata: Metadata = {
  title: "Корейские дорамы онлайн с русской озвучкой в HD",
  description: "Смотрите лучшие корейские дорамы онлайн в HD 1080p с русской озвучкой на WCinema: популярные новинки и хиты с сохранением прогресса серий.",
  alternates: { canonical: "/doramas" },
};

export default function DoramasPage() {
  const top = [...doramasOnly].sort((a, b) => (b[6] || 0) - (a[6] || 0)).slice(0, 72);
  return (
    <SeoLanding
      title="Корейские дорамы онлайн в HD | WCinema"
      h1="Корейские дорамы онлайн в HD 1080p"
      intro="Подборка лучших корейских дорам с русской озвучкой и высоким рейтингом. Смотрите все серии онлайн без регистрации на WCinema."
      canonicalPath="/doramas"
      breadcrumbName="Дорамы"
      items={top}
      faqs={[
        { q: "Все ли дорамы с русской озвучкой?", a: "Да, все дорамы в каталоге проверены на наличие русской озвучки и стабильную отдачу видео." },
      ]}
    />
  );
}
