import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/api/", "/player-api/", "/*?party=*", "/*?sort=*", "/*?q=*"],
      },
    ],
    sitemap: "https://wcinema.online/sitemap.xml",
  };
}
