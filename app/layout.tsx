import "@fontsource/manrope/latin-600.css";
import "@fontsource/manrope/cyrillic-600.css";
import "@fontsource/manrope/latin-800.css";
import "@fontsource/manrope/cyrillic-800.css";
import "./style.css";
import "./history.css";
import "./CinemaPlayer.css";
import "./WatchPartyRoom.css";
export const metadata = {
  title: "WCinema · @WCinemaBot",
  description: "Кино, сериалы и аниме в Telegram",
};
export const viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#0b0b10",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ru">
      <head>
        <link rel="preconnect" href="https://images.metahub.space" />
        <link rel="preconnect" href="https://image.tmdb.org" />
      </head>
      <body>{children}</body>
    </html>
  );
}
