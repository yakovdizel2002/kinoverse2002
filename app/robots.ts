import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/api/", "/player-api/"],
      },
    ],
    sitemap: "https://wcinema.online/sitemap.xml",
    host: "https://wcinema.online",
  };
}
