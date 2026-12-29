import type { Metadata, Viewport } from "next";
import "@fontsource/manrope/latin-600.css";
import "@fontsource/manrope/cyrillic-600.css";
import "@fontsource/manrope/latin-800.css";
import "@fontsource/manrope/cyrillic-800.css";
import "./style.css";
import "./film.css";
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
    "WCinema (wcinema.online) — онлайн-кинотеатр с каталогом более 2 500 фильмов, сериалов, аниме и дорам в HD 1080p с русской озвучкой. Быстрый старт и история просмотров.",
  keywords: [
    "WCinema",
    "wcinema.online",
    "WCinemaBot",
    "смотреть фильмы онлайн",
    "смотреть сериалы онлайн",
    "аниме онлайн",
    "дорамы онлайн",
    "фильмы в HD 1080p",
  ],
  applicationName: "WCinema",
  alternates: {
    canonical: "/",
  },
  icons: {
    icon: [{ url: "/design-brand.svg", type: "image/svg+xml" }],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  openGraph: {
    type: "website",
    locale: "ru_RU",
    url: SITE_URL,
    siteName: "WCinema",
    title: "WCinema — смотреть фильмы, сериалы и аниме онлайн в HD",
    description:
      "Каталог более 2 500 фильмов, сериалов, аниме и дорам в HD 1080p на wcinema.online. Быстрый старт, история просмотров и Watch Party.",
    images: [
      {
        url: `${SITE_URL}/og-graphite.png`,
        width: 1200,
        height: 630,
        alt: "WCinema — онлайн-кинотеатр HD 1080p",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "WCinema — смотреть фильмы, сериалы и аниме онлайн",
    description:
      "Онлайн-кинотеатр WCinema: более 2 500 фильмов, сериалов, аниме и дорам в HD 1080p.",
    images: [`${SITE_URL}/og-graphite.png`],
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
        "Онлайн-кинотеатр WCinema с каталогом более 2 500 фильмов, сериалов, аниме и дорам в HD 1080p.",
      potentialAction: {
        "@type": "SearchAction",
        target: `${SITE_URL}/?q={search_term_string}`,
        "query-input": "required name=search_term_string",
      },
    },
    {
      "@type": "Organization",
      "@id": `${SITE_URL}/#organization`,
      name: "WCinema",
      url: SITE_URL,
      logo: {
        "@type": "ImageObject",
        url: `${SITE_URL}/favicon-120.png`,
        width: 120,
        height: 120,
      },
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
