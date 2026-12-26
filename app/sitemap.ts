import type { MetadataRoute } from "next";
import movies from "./movies.json";
import shows from "./shows.json";

const SITE_URL = "https://wcinema.online";

export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  const items: MetadataRoute.Sitemap = [
    {
      url: `${SITE_URL}/`,
      lastModified: now,
      changeFrequency: "daily",
      priority: 1,
    },
  ];
  const seen = new Set<string>();
  for (const row of [...(movies as unknown[][]), ...(shows as unknown[][])]) {
    const id = String(row[0] || "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    items.push({
      url: `${SITE_URL}/film/${encodeURIComponent(id)}`,
      lastModified: now,
      changeFrequency: "weekly",
      priority: 0.7,
    });
  }
  return items;
}
