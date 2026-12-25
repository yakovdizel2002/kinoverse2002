import type { Metadata, Viewport } from "next";
import "@fontsource/manrope/latin-600.css";
import "@fontsource/manrope/cyrillic-600.css";
import "@fontsource/manrope/latin-800.css";
import "@fontsource/manrope/cyrillic-800.css";
import "./style.css";
import "./history.css";
import "./CinemaPlayer.css";
import "./WatchPartyRoom.css";

const SITE_URL = "https://wcinema.online";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "WCinema — смотреть фильмы, сериалы и аниме онлайн в HD",
    template: "%s | WCinema",
  },
  description:
    "WCinema (wcinema.online) — онлайн-кинотеатр с каталогом более 2 000 фильмов, сериалов и аниме в HD 1080p. Быстрый поиск, история просмотров, оценки и совместный просмотр.",
  keywords: [
    "WCinema",
    "wcinema.online",
    "WCinemaBot",
    "смотреть фильмы онлайн",
    "смотреть сериалы онлайн",
    "аниме онлайн",
    "фильмы в HD 1080p",
    "онлайн кинотеатр",
  ],
  applicationName: "WCinema",
  alternates: {
    canonical: "/",
  },
  openGraph: {
    type: "website",
    locale: "ru_RU",
    url: SITE_URL,
    siteName: "WCinema",
    title: "WCinema — смотреть фильмы, сериалы и аниме онлайн в HD",
    description:
      "Каталог более 2 000 фильмов, сериалов и аниме в HD 1080p на wcinema.online. Быстрый старт, история просмотров и Watch Party.",
  },
  twitter: {
    card: "summary_large_image",
    title: "WCinema — смотреть фильмы, сериалы и аниме онлайн",
    description:
      "Онлайн-кинотеатр WCinema: более 2 000 фильмов, сериалов и аниме в HD 1080p.",
  },
  verification: {
    google: "550uw2E-dXh0lNfxa6_KiFr91tVPZcPFIhW44hsOk5I",
    yandex: "1a2a174c8b5923ba",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#0b0b10",
};

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebSite",
      "@id": `${SITE_URL}/#website`,
      url: SITE_URL,
      name: "WCinema",
      alternateName: ["WCinema Online", "wcinema.online", "WCinemaBot"],
      inLanguage: "ru-RU",
      description:
        "Онлайн-кинотеатр WCinema с каталогом более 2 000 фильмов, сериалов и аниме в HD 1080p.",
    },
    {
      "@type": "Organization",
      "@id": `${SITE_URL}/#organization`,
      name: "WCinema",
      url: SITE_URL,
      sameAs: ["https://t.me/WCinemaBot"],
    },
  ],
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ru">
      <head>
        <link rel="preconnect" href="https://images.metahub.space" />
        <link rel="preconnect" href="https://image.tmdb.org" />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
